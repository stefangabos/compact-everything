/* global ChromeUtils, Ci, Cr, IOUtils, Services */
'use strict';

// Ci, Cr, IOUtils and Services come from the sandbox Thunderbird loads experiment scripts into
var { ExtensionCommon } = ChromeUtils.importESModule('resource://gre/modules/ExtensionCommon.sys.mjs');
var { MailServices } = ChromeUtils.importESModule('resource:///modules/MailServices.sys.mjs');
var { AddonManager } = ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs');
var { setTimeout, clearTimeout } = ChromeUtils.importESModule('resource://gre/modules/Timer.sys.mjs');

// accounts are processed in parallel, the folders of one account one after the other
const MAX_PARALLEL_ACCOUNTS = 3;

// a folder whose compaction has not reported back after this long is recorded as timed out
const FOLDER_TIMEOUT_MS = 30 * 60 * 1000;

// a trash or spam folder whose emptying has not reported back after this long is recorded as timed out
const EMPTY_TIMEOUT_MS = 10 * 60 * 1000;

// a server folder fetching its message list is waited for while new messages keep arriving, up to the overall limit;
// one where none arrive for the idle limit is emptied with the messages already known
const SYNC_IDLE_TIMEOUT_MS = 30 * 1000;
const SYNC_TIMEOUT_MS = 10 * 60 * 1000;

// a check for updates that has not answered after this long is given up, so it neither holds an update back in the
// background page nor keeps later clicks waiting on it
const UPDATE_CHECK_TIMEOUT_MS = 5 * 60 * 1000;

// minimum delay between two update events sent to the popup and the background page
const UPDATE_THROTTLE_MS = 150;

// a run reuses a scan younger than this, and walks all accounts again for an older one
const SCAN_REUSE_MS = 60 * 1000;

// after this many failures in a row the rest of the account is skipped, as its server usually cannot be reached
const MAX_CONSECUTIVE_FAILURES = 3;

// failures listed in the result; the total is always counted
const MAX_LISTED_FAILURES = 100;

// how many file sizes are read at the same time during a scan
const STAT_BATCH_SIZE = 64;

// server types whose folders cannot be compacted
const SKIPPED_SERVER_TYPES = new Set(['nntp']);

// folder roles that can be emptied before compacting, named after the folder flags Thunderbird gives them
const EMPTY_KINDS = ['trash', 'junk'];

// mail error codes for a folder index that is out of date, as when it is being rebuilt, and for one that is missing;
// they are not among the Cr constants
const SUMMARY_OUT_OF_DATE_ERROR = 0x80550005;
const SUMMARY_MISSING_ERROR = 0x80550006;

// phases during which no new scan or run is started
const BUSY_PHASES = new Set(['scanning', 'emptying', 'running', 'stopping']);

const update_listeners = new Set();

let phase = 'idle';
let scan_result = null;
let scan_error = null;
let progress = null;
let emptying = null;
let run_result = null;
let stop_requested = false;
let shut_down = false;
let update_timer = null;
let update_check = null;

// states of an add-on update that is on its way: downloading, downloaded, waiting to be installed, or installing
const WAITING_INSTALL_STATES = new Set([
    AddonManager.STATE_DOWNLOADING,
    AddonManager.STATE_DOWNLOADED,
    AddonManager.STATE_POSTPONED,
    AddonManager.STATE_INSTALLING,
]);

// states in which an update has not been handed to Thunderbird for installing yet
const CANCELLABLE_INSTALL_STATES = new Set([
    AddonManager.STATE_AVAILABLE,
    AddonManager.STATE_DOWNLOADING,
    AddonManager.STATE_DOWNLOADED,
]);

// mail stores are rewritten one at a time, as each rewrite needs temporary free space about the size of the folder
let store_rewrite_queue = Promise.resolve();

// size of a regular file, read off the main thread; a missing or unreadable file counts as zero bytes
async function file_size(file) {
    if (!file) {
        return 0;
    }
    try {
        const info = await IOUtils.stat(file.path);
        return info.type === 'regular' ? info.size : 0;
    } catch (error) {
        return 0;
    }
}

function store_file(folder) {
    try {
        return folder.filePath;
    } catch (error) {
        return null;
    }
}

function summary_file(folder) {
    try {
        return folder.summaryFile;
    } catch (error) {
        return null;
    }
}

// bytes a folder takes on disk: the mbox file (the messages of a local folder, or the offline store of an IMAP
// folder) and the total with the .msf index
async function folder_disk_size(folder) {
    const [store, summary] = await Promise.all([file_size(store_file(folder)), file_size(summary_file(folder))]);
    return { store, total: store + summary };
}

function read_expunged_bytes(folder) {
    try {
        return Math.max(0, folder.expungedBytes);
    } catch (error) {
        return 0;
    }
}

function is_imap_folder(folder) {
    return Boolean(folder.flags & Ci.nsMsgFolderFlags.ImapBox) || folder.server.type === 'imap';
}

function is_offline_imap_folder(folder) {
    return Boolean(folder.flags & Ci.nsMsgFolderFlags.Offline);
}

// local folders keep their messages on disk, IMAP folders only when they are set for offline use
function keeps_messages_on_disk(folder) {
    return !is_imap_folder(folder) || is_offline_imap_folder(folder);
}

// local, POP and RSS folders finish emptying before the call returns, without reporting to a listener
function is_local_mail_folder(folder) {
    try {
        folder.QueryInterface(Ci.nsIMsgLocalMailFolder);
        return true;
    } catch (error) {
        return false;
    }
}

// bytes compaction can give back on disk. IMAP folders not set for offline use keep no messages locally, yet
// Thunderbird keeps adding deleted bytes to their counter and never resets it, so they count as zero. the counter
// of any other folder is capped at the size of the store file it refers to
function recoverable_bytes(folder, store_size) {
    try {
        if (!keeps_messages_on_disk(folder)) {
            return 0;
        }
    } catch (error) {
        return 0;
    }
    return Math.min(read_expunged_bytes(folder), store_size);
}

// mirrors the rules Thunderbird uses for its own compact command
function is_compactable(folder) {
    try {
        if (folder.isServer) {
            return false;
        }
        if (folder.flags & Ci.nsMsgFolderFlags.Virtual) {
            return false;
        }
        if (is_imap_folder(folder)) {
            return !(folder.flags & Ci.nsMsgFolderFlags.ImapNoselect);
        }
        return folder.canCompact;
    } catch (error) {
        return false;
    }
}

// a local folder without deleted bytes has nothing to compact; Thunderbird skips it the same way
function has_nothing_to_compact(folder) {
    try {
        return !is_imap_folder(folder) && read_expunged_bytes(folder) === 0;
    } catch (error) {
        return false;
    }
}

// compacting rewrites a local folder or the offline store of an IMAP folder when there are deleted bytes; IMAP
// folders without offline use are only expunged on the server
function rewrites_store(folder) {
    try {
        return keeps_messages_on_disk(folder) && read_expunged_bytes(folder) > 0;
    } catch (error) {
        return false;
    }
}

function with_store_rewrite_slot(task) {
    const run = store_rewrite_queue.then(task);
    store_rewrite_queue = run.catch(() => {});
    return run;
}

function folder_label(folder) {
    try {
        return folder.prettyPath || folder.prettyName || folder.name;
    } catch (error) {
        return folder.URI;
    }
}

// messages in a folder and all the folders below it
function message_count(folder) {
    try {
        return Math.max(0, folder.getTotalMessages(true));
    } catch (error) {
        return 0;
    }
}

// the folders an emptying takes messages from: the folder itself first, then every folder below it
function folder_tree_uris(folder) {
    const uris = [folder.URI];
    try {
        for (const descendant of folder.descendants) {
            uris.push(descendant.URI);
        }
    } catch (error) {
        return uris;
    }
    return uris;
}

// the folders emptied for each kind: the trash that Thunderbird's own "empty trash" uses, which is the first folder
// flagged as trash, and every folder flagged as spam. virtual folders only show messages kept elsewhere
function empty_candidates(root_folder) {
    const candidates = { trash: [], junk: [] };
    try {
        const trash = root_folder.getFolderWithFlags(Ci.nsMsgFolderFlags.Trash);
        if (trash && !(trash.flags & Ci.nsMsgFolderFlags.Virtual)) {
            candidates.trash.push(trash);
        }
        for (const junk of root_folder.getFoldersWithFlags(Ci.nsMsgFolderFlags.Junk)) {
            if (!(junk.flags & Ci.nsMsgFolderFlags.Virtual)) {
                candidates.junk.push(junk);
            }
        }
    } catch (error) {
        return { trash: [], junk: [] };
    }
    return candidates;
}

// bytes an emptying adds to the estimate on top of compacting: what is left in the store of the folder itself, and
// all of every folder below it, which is deleted together with its index
function emptying_estimate(target, sizes) {
    let bytes = 0;
    target.tree_uris.forEach((uri, index) => {
        const size = sizes.get(uri);
        if (size) {
            bytes += Math.max(0, (index === 0 ? size.store : size.total) - size.recoverable);
        }
    });
    return bytes;
}

function error_text(error) {
    return String(error && error.message ? error.message : error);
}

function yield_to_event_loop() {
    return new Promise(resolve => setTimeout(resolve, 0));
}

function status_to_text(status, timeout_ms) {
    if (status === 'timeout') {
        return 'did not finish within ' + Math.round(timeout_ms / 60000) + ' minutes';
    }
    if (status === 'missing') {
        return 'folder no longer exists';
    }
    if (status === 'offline') {
        return 'Thunderbird is offline';
    }
    if (status === 'delete_failed') {
        return 'the messages could not be deleted';
    }
    if (status === SUMMARY_OUT_OF_DATE_ERROR || status === SUMMARY_MISSING_ERROR) {
        return 'the folder index could not be rebuilt';
    }
    if (status === Cr.NS_ERROR_FILE_NO_DEVICE_SPACE) {
        return 'not enough free disk space';
    }
    if (status === Cr.NS_ERROR_NOT_IMPLEMENTED) {
        return 'not supported for this account type';
    }
    if (typeof status === 'number') {
        return 'error 0x' + (status >>> 0).toString(16);
    }
    return String(status);
}

// walks every account and collects the folders that can be compacted and the trash and spam folders that can be
// emptied, then reads the sizes of the compactable folders in batches
async function scan_accounts() {
    const accounts = [];
    const measurements = [];
    const sizes = new Map();
    const empty_targets = { trash: [], junk: [] };
    const seen_targets = new Set();
    let visited = 0;

    for (const account of MailServices.accounts.accounts) {
        let server = null;
        try {
            server = account.incomingServer;
        } catch (error) {
            server = null;
        }
        if (!server || SKIPPED_SERVER_TYPES.has(server.type)) {
            continue;
        }

        const account_entry = { key: server.key, name: server.prettyName, folders: [], saved_bytes: 0 };
        let root_folder = null;
        let descendants = [];
        try {
            root_folder = server.rootFolder;
            descendants = root_folder.descendants;
        } catch (error) {
            descendants = [];
        }

        for (const folder of descendants) {
            visited++;
            if (visited % 200 === 0) {
                await yield_to_event_loop();
            }
            if (!is_compactable(folder)) {
                continue;
            }
            const folder_entry = { uri: folder.URI, label: folder_label(folder), size_bytes: 0, recoverable_bytes: 0 };
            account_entry.folders.push(folder_entry);
            measurements.push({ folder, folder_entry });
        }

        // accounts that share the folders of another account, like POP accounts using Local Folders, list them once
        const candidates = root_folder ? empty_candidates(root_folder) : { trash: [], junk: [] };
        for (const kind of EMPTY_KINDS) {
            for (const folder of candidates[kind]) {
                if (seen_targets.has(folder.URI)) {
                    continue;
                }
                seen_targets.add(folder.URI);
                empty_targets[kind].push({
                    uri: folder.URI,
                    label: folder_label(folder),
                    account_key: server.key,
                    account_name: server.prettyName,
                    message_count: message_count(folder),
                    tree_uris: folder_tree_uris(folder),
                    on_server: !is_local_mail_folder(folder),
                });
            }
        }

        if (account_entry.folders.length) {
            accounts.push(account_entry);
        }
    }

    for (let index = 0; index < measurements.length; index += STAT_BATCH_SIZE) {
        await Promise.all(measurements.slice(index, index + STAT_BATCH_SIZE).map(async ({ folder, folder_entry }) => {
            const size = await folder_disk_size(folder);
            folder_entry.size_bytes = size.total;
            folder_entry.recoverable_bytes = recoverable_bytes(folder, size.store);
            sizes.set(folder_entry.uri, {
                store: size.store,
                total: size.total,
                recoverable: folder_entry.recoverable_bytes,
            });
        }));
    }

    let folder_count = 0;
    let size_bytes = 0;
    let recoverable_total = 0;
    for (const account_entry of accounts) {
        for (const folder_entry of account_entry.folders) {
            folder_count++;
            size_bytes += folder_entry.size_bytes;
            recoverable_total += folder_entry.recoverable_bytes;
        }
    }

    const empty = {};
    for (const kind of EMPTY_KINDS) {
        empty[kind] = {
            folder_count: empty_targets[kind].length,
            message_count: empty_targets[kind].reduce((total, target) => total + target.message_count, 0),
            bytes: empty_targets[kind].reduce((total, target) => total + emptying_estimate(target, sizes), 0),
        };
    }

    return {
        accounts,
        sizes,
        empty_targets,
        empty,
        account_count: accounts.length,
        folder_count,
        size_bytes,
        recoverable_bytes: recoverable_total,
        scanned_at: Date.now(),
    };
}

// runs nsIMsgFolder.compact() and resolves with the status reported to the url listener
function compact_folder(folder) {
    return new Promise(resolve => {
        let settled = false;
        let timer = null;
        const finish = status => {
            if (settled) {
                return;
            }
            settled = true;
            if (timer) {
                clearTimeout(timer);
            }
            resolve(status);
        };
        const listener = {
            QueryInterface: ChromeUtils.generateQI(['nsIUrlListener']),
            OnStartRunningUrl() {},
            OnStopRunningUrl(url, status) {
                finish(status);
            },
        };
        timer = setTimeout(() => finish('timeout'), FOLDER_TIMEOUT_MS);
        try {
            // no message window: no status bar text and no modal alerts, failures arrive through the listener
            folder.compact(listener, null);
        } catch (error) {
            finish(typeof error.result === 'number' ? error.result : Cr.NS_ERROR_FAILURE);
        }
    });
}

// runs an emptying operation and resolves with the status Thunderbird reports. local folders are done when the call
// returns, IMAP reports through the url listener, other account types through whichever listener they use. a failed
// delete on those also sends a folder event, the only report Exchange gives when the server refuses it; success
// comes from the listeners alone, as a delete made by hand in the same folder sends the same success event. an
// operation that returns false had nothing to do
function run_emptying_operation(folder, operation) {
    return new Promise(resolve => {
        let settled = false;
        let timer = null;
        let reports_through_url = false;
        try {
            reports_through_url = is_imap_folder(folder);
        } catch (error) {
            reports_through_url = false;
        }
        // IMAP reports a failed delete through its url listener
        const folder_listener = {
            QueryInterface: ChromeUtils.generateQI(['nsIFolderListener']),
            onFolderEvent(event_folder, event) {
                if (reports_through_url || event_folder.URI !== folder.URI) {
                    return;
                }
                if (event === 'DeleteOrMoveMsgFailed') {
                    finish('delete_failed');
                }
            },
        };
        const finish = status => {
            if (settled) {
                return;
            }
            settled = true;
            if (timer) {
                clearTimeout(timer);
            }
            MailServices.mailSession.RemoveFolderListener(folder_listener);
            resolve(status);
        };
        MailServices.mailSession.AddFolderListener(folder_listener, Ci.nsIFolderListener.event);
        const listener = {
            QueryInterface: ChromeUtils.generateQI(['nsIUrlListener', 'nsIMsgCopyServiceListener']),
            OnStartRunningUrl() {},
            OnStopRunningUrl(url, status) {
                finish(status);
            },
            onStartCopy() {},
            onProgress() {},
            setMessageKey() {},
            getMessageId() {
                return '';
            },
            onStopCopy(status) {
                if (!reports_through_url) {
                    finish(status);
                }
            },
        };
        timer = setTimeout(() => finish('timeout'), EMPTY_TIMEOUT_MS);
        try {
            const started = operation(listener);
            if (!started || is_local_mail_folder(folder)) {
                finish(Cr.NS_OK);
            }
        } catch (error) {
            finish(typeof error.result === 'number' ? error.result : Cr.NS_ERROR_FAILURE);
        }
    });
}

// one attempt at opening the index of a local folder: resolves with NS_OK when it is valid, with the status of the
// rebuild Thunderbird starts when it is missing or out of date, or with 'busy' when a rebuild is already going
function open_local_index(local_folder) {
    return new Promise(resolve => {
        let settled = false;
        const finish = status => {
            if (!settled) {
                settled = true;
                clearTimeout(timer);
                resolve(status);
            }
        };
        const listener = {
            QueryInterface: ChromeUtils.generateQI(['nsIUrlListener']),
            OnStartRunningUrl() {},
            OnStopRunningUrl(url, status) {
                finish(status);
            },
        };
        const timer = setTimeout(() => finish('timeout'), EMPTY_TIMEOUT_MS);
        try {
            // the second parameter is a message window in older versions, newer ones take only the listener
            local_folder.getDatabaseWithReparse(listener, null);
            finish(Cr.NS_OK);
        } catch (error) {
            if (error.result === Cr.NS_ERROR_NOT_INITIALIZED) {
                return;
            }
            // a folder without a mailbox file has no messages, so there is nothing to index or empty
            if (error.result === Cr.NS_ERROR_NULL_POINTER) {
                finish(Cr.NS_OK);
                return;
            }
            if (error.result === SUMMARY_OUT_OF_DATE_ERROR) {
                finish('busy');
                return;
            }
            finish(typeof error.result === 'number' ? error.result : Cr.NS_ERROR_FAILURE);
        }
    });
}

// a local folder whose index is missing or out of date has its messages read again, as when it is opened in
// Thunderbird; until then they cannot be listed, and a trash without them counts as empty. a rebuild already going
// is waited for
async function reindex_local_folder(folder) {
    const local_folder = folder.QueryInterface(Ci.nsIMsgLocalMailFolder);
    const started_at = Date.now();
    while (Date.now() - started_at < EMPTY_TIMEOUT_MS) {
        const status = await open_local_index(local_folder);
        if (status !== 'busy') {
            return status;
        }
        await new Promise(resolve => setTimeout(resolve, 1000));
    }
    return 'timeout';
}

// a folder on a server can hold messages Thunderbird has not fetched yet, which an emptying that works from the local
// message list leaves behind; the list is brought up to date first. Exchange reports only syncs that succeed, so a
// sync where no message arrives for a while is taken as failed, and the emptying goes on with the messages known
function sync_server_folder(folder) {
    return new Promise(resolve => {
        let settled = false;
        let idle_timer = null;
        const finish = () => {
            if (!settled) {
                settled = true;
                clearTimeout(overall_timer);
                clearTimeout(idle_timer);
                MailServices.mailSession.RemoveFolderListener(folder_listener);
                resolve();
            }
        };
        const restart_idle_timer = () => {
            clearTimeout(idle_timer);
            idle_timer = setTimeout(finish, SYNC_IDLE_TIMEOUT_MS);
        };
        const listener = {
            QueryInterface: ChromeUtils.generateQI(['nsIUrlListener']),
            OnStartRunningUrl() {},
            OnStopRunningUrl() {
                finish();
            },
        };
        const folder_listener = {
            QueryInterface: ChromeUtils.generateQI(['nsIFolderListener']),
            // the "added" notifications cover new folders too
            onFolderAdded() {},
            onMessageAdded(parent) {
                if (parent && parent.URI === folder.URI) {
                    restart_idle_timer();
                }
            },
        };
        const overall_timer = setTimeout(finish, SYNC_TIMEOUT_MS);
        restart_idle_timer();
        MailServices.mailSession.AddFolderListener(folder_listener, Ci.nsIFolderListener.added);
        try {
            // the first parameter is a message window in older versions and a boolean in newer ones, null fits both
            if (is_imap_folder(folder)) {
                folder.QueryInterface(Ci.nsIMsgImapMailFolder).updateFolderWithListener(null, listener);
            } else {
                folder.getNewMessages(null, listener);
            }
        } catch (error) {
            finish();
        }
    });
}

// the number of messages an IMAP trash holds on the server, from a status request that fetches none of them: the
// server's count for the trash itself, plus the local counts of its subfolders. a request that fails or does not
// answer in time leaves the local count
function imap_trash_message_count(folder) {
    return new Promise(resolve => {
        let settled = false;
        const finish = () => {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(timer);
            const local_count = message_count(folder);
            try {
                const server_total = folder.QueryInterface(Ci.nsIMsgImapMailFolder).serverTotal;
                const own_local_total = Math.max(0, folder.getTotalMessages(false));
                resolve(server_total >= 0 ? local_count - own_local_total + server_total : local_count);
            } catch (error) {
                resolve(local_count);
            }
        };
        const listener = {
            QueryInterface: ChromeUtils.generateQI(['nsIUrlListener']),
            OnStartRunningUrl() {},
            OnStopRunningUrl() {
                finish();
            },
        };
        const timer = setTimeout(finish, SYNC_IDLE_TIMEOUT_MS);
        try {
            // the second parameter is a message window in older versions, newer ones take only the listener
            folder.QueryInterface(Ci.nsIMsgImapMailFolder).updateStatus(listener, null);
        } catch (error) {
            finish();
        }
    });
}

// empties one folder the way Thunderbird's own commands do: a trash through the account's own routine, a spam folder
// by deleting its subfolders and then all its messages, without moving them to the trash
async function empty_target(kind, target) {
    const folder = MailServices.folderLookup.getFolderForURL(target.uri);
    if (!folder) {
        return { status: 'missing', message_count: 0 };
    }
    if (Services.io.offline && !is_local_mail_folder(folder)) {
        return { status: 'offline', message_count: 0 };
    }
    if (is_local_mail_folder(folder)) {
        const index_status = await reindex_local_folder(folder);
        if (index_status !== Cr.NS_OK) {
            return { status: index_status, message_count: 0 };
        }
    }
    // an IMAP trash is emptied on the server as a whole, so only its count is asked for; every other server folder is
    // emptied from its message list, which is brought up to date first
    let count = null;
    if (!is_local_mail_folder(folder)) {
        if (kind === 'trash' && is_imap_folder(folder)) {
            count = await imap_trash_message_count(folder);
        } else {
            await sync_server_folder(folder);
        }
    }
    if (count === null) {
        count = message_count(folder);
    }
    let deleted_messages = false;
    let status = await run_emptying_operation(folder, listener => {
        if (kind === 'trash') {
            folder.emptyTrash(listener);
            return true;
        }
        for (const subfolder of folder.subFolders) {
            folder.propagateDelete(subfolder, true);
        }
        const messages = [...folder.messages];
        if (!messages.length) {
            return false;
        }
        // the second parameter is a message window in older versions and a boolean in newer ones, null fits both
        folder.deleteMessages(messages, null, true, false, listener, false);
        deleted_messages = true;
        return true;
    });
    // IMAP only marks the deleted spam messages, an expunge on the server takes them away, so they are gone even when
    // the run stops before compacting or the account is skipped then
    if (status === Cr.NS_OK && deleted_messages && is_imap_folder(folder)) {
        status = await compact_folder(folder);
    }
    return { status, message_count: status === Cr.NS_OK ? count : 0 };
}

function record_failure(account_name, folder_label_text, reason) {
    progress.failed_count++;
    if (progress.failed.length < MAX_LISTED_FAILURES) {
        progress.failed.push({ account_name, folder_label: folder_label_text, reason });
    }
}

// gains are listed once per folder, adding up what emptying and compacting each recovered from it
function add_saving(account_name, folder_label_text, saved_bytes) {
    const existing = progress.savings.find(saving =>
        saving.account_name === account_name && saving.folder_label === folder_label_text
    );
    if (existing) {
        existing.saved_bytes += saved_bytes;
    } else {
        progress.savings.push({ account_name, folder_label: folder_label_text, saved_bytes });
    }
}

// empties the chosen trash and spam folders one after the other and resolves with the ones that were emptied
async function run_emptying() {
    const work = emptying.kinds.flatMap(kind => scan_result.empty_targets[kind].map(target => ({ kind, target })));
    const emptied_targets = [];
    for (const { kind, target } of work) {
        if (stop_requested || shut_down) {
            break;
        }
        const current = {
            account_name: target.account_name,
            folder_label: target.label,
            started_at: Date.now(),
            on_server: target.on_server,
        };
        emptying.current.push(current);
        schedule_update();
        let outcome;
        try {
            outcome = await empty_target(kind, target);
        } catch (error) {
            outcome = { status: error_text(error), message_count: 0 };
        }
        emptying.current.splice(emptying.current.indexOf(current), 1);
        emptying.done++;
        if (outcome.status === Cr.NS_OK) {
            emptying.emptied_messages += outcome.message_count;
            emptied_targets.push(target);
        } else {
            progress.empty_failed_count++;
            record_failure(
                target.account_name,
                target.label,
                'not emptied: ' + status_to_text(outcome.status, EMPTY_TIMEOUT_MS)
            );
        }
        schedule_update();
    }
    return emptied_targets;
}

// what emptying freed: the size of each emptied folder tree before and after, a folder in two trees counted once
function record_emptying_gains(before, after, emptied_targets) {
    const counted = new Set();
    for (const target of emptied_targets) {
        let freed = 0;
        for (const uri of target.tree_uris) {
            if (counted.has(uri)) {
                continue;
            }
            counted.add(uri);
            const size_before = before.sizes.get(uri);
            const size_after = after.sizes.get(uri);
            freed += (size_before ? size_before.total : 0) - (size_after ? size_after.total : 0);
        }
        if (freed <= 0) {
            continue;
        }
        progress.recovered_bytes += freed;
        progress.emptied_bytes += freed;
        const account_entry = after.accounts.find(entry => entry.key === target.account_key);
        if (account_entry) {
            account_entry.saved_bytes += freed;
        }
        add_saving(target.account_name, target.label, freed);
    }
}

// compacts one folder and resolves with { status, saved_bytes }, or { skipped: true } when the run was stopped
// before the folder started
async function compact_entry(account_entry, folder_entry) {
    const folder = MailServices.folderLookup.getFolderForURL(folder_entry.uri);
    if (!folder) {
        return { status: 'missing', saved_bytes: 0 };
    }
    if (has_nothing_to_compact(folder)) {
        return { status: Cr.NS_OK, saved_bytes: 0 };
    }

    const task = async () => {
        if (stop_requested || shut_down) {
            return { skipped: true };
        }
        const current = {
            account_name: account_entry.name,
            folder_label: folder_entry.label,
            started_at: Date.now(),
        };
        progress.current.push(current);
        schedule_update();
        try {
            const before = await folder_disk_size(folder);
            const status = await compact_folder(folder);
            // after a timeout the compaction may still be running, so the size is not measured
            if (status === 'timeout') {
                return { status, saved_bytes: 0 };
            }
            const after = await folder_disk_size(folder);
            // only shrinkage counts as recovered: a folder with nothing to compact can still grow by a few bytes
            // while it is processed, as Thunderbird writes bookkeeping to its .msf index or new mail arrives
            return { status, saved_bytes: Math.max(0, before.total - after.total) };
        } finally {
            progress.current.splice(progress.current.indexOf(current), 1);
        }
    };

    return rewrites_store(folder) ? with_store_rewrite_slot(task) : task();
}

function record_outcome(account_entry, folder_entry, outcome) {
    progress.done++;
    progress.recovered_bytes += outcome.saved_bytes;
    account_entry.saved_bytes += outcome.saved_bytes;
    if (outcome.status !== Cr.NS_OK) {
        record_failure(account_entry.name, folder_entry.label, status_to_text(outcome.status, FOLDER_TIMEOUT_MS));
    } else if (outcome.saved_bytes > 0) {
        add_saving(account_entry.name, folder_entry.label, outcome.saved_bytes);
    }
    schedule_update();
}

async function process_account(account_entry) {
    let consecutive_failures = 0;
    for (let index = 0; index < account_entry.folders.length; index++) {
        if (stop_requested || shut_down) {
            return;
        }
        const folder_entry = account_entry.folders[index];
        let outcome;
        try {
            outcome = await compact_entry(account_entry, folder_entry);
        } catch (error) {
            outcome = { status: error_text(error), saved_bytes: 0 };
        }
        if (outcome.skipped) {
            return;
        }
        record_outcome(account_entry, folder_entry, outcome);
        consecutive_failures = outcome.status === Cr.NS_OK ? 0 : consecutive_failures + 1;

        // a timeout, or several failures in a row, usually means the server cannot be reached
        if (outcome.status === 'timeout' || consecutive_failures >= MAX_CONSECUTIVE_FAILURES) {
            const reason = outcome.status === 'timeout'
                ? 'skipped after a folder of this account timed out'
                : 'skipped after ' + consecutive_failures + ' failures in a row in this account';
            for (const skipped_entry of account_entry.folders.slice(index + 1)) {
                record_outcome(account_entry, skipped_entry, { status: reason, saved_bytes: 0 });
            }
            return;
        }
    }
}

function finish_run() {
    const accounts = scan_result.accounts
        .map(account_entry => ({ name: account_entry.name, saved_bytes: account_entry.saved_bytes }))
        .filter(account_entry => account_entry.saved_bytes > 0)
        .sort((first, second) => second.saved_bytes - first.saved_bytes);

    const top_folders = progress.savings
        .slice()
        .sort((first, second) => second.saved_bytes - first.saved_bytes)
        .slice(0, 10);

    run_result = {
        recovered_bytes: progress.recovered_bytes,
        emptied_bytes: progress.emptied_bytes,
        emptied_kinds: emptying ? emptying.kinds.slice() : [],
        emptied_messages: emptying ? emptying.emptied_messages : 0,
        folder_count: progress.done,
        shrunk_count: progress.savings.length,
        accounts,
        top_folders,
        failed: progress.failed.slice(),
        failed_count: progress.failed_count,
        empty_failed_count: progress.empty_failed_count,
        rescan_failed: progress.rescan_failed,
        trigger: progress.trigger,
        started_at: progress.started_at,
        finished_at: Date.now(),
        // a stop only counts when it actually left folders out
        stopped: stop_requested && progress.done < progress.total,
    };
    phase = 'done';
    stop_requested = false;
    emit_update();
}

async function run_compaction() {
    const queue = scan_result.accounts.slice();
    const worker = async () => {
        while (queue.length && !stop_requested && !shut_down) {
            await process_account(queue.shift());
        }
    };
    await Promise.all(Array.from({ length: Math.min(MAX_PARALLEL_ACCOUNTS, queue.length) }, worker));
    finish_run();
}

// empties the chosen folders, rescans to measure what that freed and to compact current folders, then compacts; a
// stop during the emptying leaves the compacting out
async function run() {
    if (emptying) {
        const emptied_targets = await run_emptying();
        if (shut_down) {
            return;
        }
        // a rescan that fails ends the run with what the emptying did, and the failure listed, as the folders to
        // compact are not known
        const before = scan_result;
        let rescan_failed = false;
        try {
            scan_result = await scan_accounts();
            record_emptying_gains(before, scan_result, emptied_targets);
            progress.total = scan_result.folder_count;
        } catch (error) {
            rescan_failed = true;
            progress.rescan_failed = true;
            console.error('compact everything: scan after emptying failed', error);
            record_failure('all accounts', 'all folders', 'could not be read after emptying: ' + error_text(error));
        }
        emptying.active = false;
        if (stop_requested || rescan_failed) {
            finish_run();
            return;
        }
        phase = 'running';
        emit_update();
    }
    await run_compaction();
}

function snapshot() {
    return {
        phase,
        error: scan_error,
        scan: scan_result
            ? {
                  account_count: scan_result.account_count,
                  folder_count: scan_result.folder_count,
                  size_bytes: scan_result.size_bytes,
                  recoverable_bytes: scan_result.recoverable_bytes,
                  empty: scan_result.empty,
              }
            : null,
        emptying: emptying
            ? {
                  kinds: emptying.kinds.slice(),
                  total: emptying.total,
                  done: emptying.done,
                  emptied_messages: emptying.emptied_messages,
                  current: emptying.current.slice(),
                  active: emptying.active,
              }
            : null,
        progress: progress
            ? {
                  total: progress.total,
                  done: progress.done,
                  recovered_bytes: progress.recovered_bytes,
                  current: progress.current.slice(),
                  trigger: progress.trigger,
              }
            : null,
        result: run_result,
    };
}

function emit_update() {
    if (update_timer) {
        clearTimeout(update_timer);
        update_timer = null;
    }
    const state = snapshot();
    for (const fire of update_listeners) {
        // a popup that closes while an update is on its way rejects the delivery, which needs no handling
        Promise.resolve(fire.async(state)).catch(() => {});
    }
}

function schedule_update() {
    if (!update_timer) {
        update_timer = setTimeout(emit_update, UPDATE_THROTTLE_MS);
    }
}

function update_check_error_text(status) {
    if (status === AddonManager.UPDATE_STATUS_TIMEOUT || status === AddonManager.UPDATE_STATUS_DOWNLOAD_ERROR) {
        return 'GitHub could not be reached';
    }
    if (status === AddonManager.UPDATE_STATUS_PARSE_ERROR || status === AddonManager.UPDATE_STATUS_UNKNOWN_FORMAT) {
        return 'the update list could not be read';
    }
    return 'the update check failed (error ' + status + ')';
}

// the texts are short enough to fit on the single line the popup shows them on
function install_error_text(error) {
    if (error === AddonManager.ERROR_NETWORK_FAILURE) {
        return 'the update could not be downloaded';
    }
    if (error === AddonManager.ERROR_INCORRECT_HASH) {
        return 'the download has a bad checksum';
    }
    if (error === AddonManager.ERROR_CORRUPT_FILE) {
        return 'the downloaded file is damaged';
    }
    return 'the update failed (error ' + error + ')';
}

// installs an update and resolves once Thunderbird has taken it on: postponed, as the background page holds updates
// back until no run is going, or already installed. the install is kept on the attempt so it can be cancelled
function install_update(install, attempt) {
    attempt.install = install;
    return new Promise(resolve => {
        let settled = false;
        const finish = result => {
            if (settled) {
                return;
            }
            settled = true;
            install.removeListener(listener);
            resolve(result);
        };
        const listener = {
            onDownloadFailed: () => finish({ status: 'error', reason: install_error_text(install.error) }),
            onDownloadCancelled: () => finish({ status: 'error', reason: 'the update was cancelled' }),
            onInstallFailed: () => finish({ status: 'error', reason: install_error_text(install.error) }),
            onInstallCancelled: () => finish({ status: 'error', reason: 'the update was cancelled' }),
            onInstallPostponed: () => finish({ status: 'updating', version: install.version }),
            onInstallEnded: () => finish({ status: 'updating', version: install.version }),
        };
        install.addListener(listener);
        try {
            // failures arrive through the listener, the promise some versions return is not needed
            Promise.resolve(install.install()).catch(() => {});
        } catch (error) {
            finish({ status: 'error', reason: error_text(error) });
        }
    });
}

// checks this add-on for an update the way Thunderbird's add-ons manager does when asked to, and installs an update
// that is found; resolves with { status: 'latest' }, { status: 'updating', version } or { status: 'error', reason }.
// an attempt given up before the update is found does not install it
async function find_and_install_update(addon_id, attempt) {
    const addon = await AddonManager.getAddonByID(addon_id);
    if (!addon) {
        return { status: 'error', reason: 'the add-on is not installed' };
    }
    const check = await new Promise(resolve => {
        let found_install = null;
        addon.findUpdates(
            {
                onUpdateAvailable(updated_addon, install) {
                    found_install = install;
                },
                onUpdateFinished(updated_addon, status) {
                    resolve({ status, found_install });
                },
            },
            AddonManager.UPDATE_WHEN_USER_REQUESTED
        );
    });
    if (check.status !== AddonManager.UPDATE_STATUS_NO_ERROR) {
        return { status: 'error', reason: update_check_error_text(check.status) };
    }
    if (!check.found_install) {
        // Thunderbird reports no update when the newest version is already being downloaded or waits to be installed,
        // as when a run holds it back
        const waiting_install = (await AddonManager.getAllInstalls()).find(install =>
            install.existingAddon && install.existingAddon.id === addon_id && WAITING_INSTALL_STATES.has(install.state)
        );
        return waiting_install ? { status: 'updating', version: waiting_install.version } : { status: 'latest' };
    }
    if (attempt.given_up) {
        return { status: 'error', reason: 'the update check did not finish' };
    }
    return install_update(check.found_install, attempt);
}

// an update check past its time limit does not install anything later: an update still downloading is cancelled, as
// installing it would reload the add-on and close the popup without warning
function give_up_update_attempt(attempt) {
    attempt.given_up = true;
    const install = attempt.install;
    if (!install || !CANCELLABLE_INSTALL_STATES.has(install.state)) {
        return;
    }
    try {
        install.cancel();
    } catch (error) {
        console.error('compact everything: could not cancel the update', error);
    }
}

// a failed scan keeps the previous result and reports the error; "ready" is only announced when asked for, so a
// scan made right before a run goes straight from "scanning" to "running"
async function do_scan(announce_ready) {
    phase = 'scanning';
    emit_update();
    try {
        scan_result = await scan_accounts();
        scan_error = null;
    } catch (error) {
        scan_error = error_text(error);
        console.error('compact everything: scan failed', error);
    }
    phase = 'ready';
    if (announce_ready) {
        emit_update();
    }
}

// whether a locale writes the day before the month
function is_day_first(locale) {
    const format = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' });
    const parts = format.formatToParts().map(part => part.type);
    return parts.indexOf('day') < parts.indexOf('month');
}

function locale_hour_cycle(locale) {
    return new Intl.DateTimeFormat(locale, { hour: 'numeric' }).resolvedOptions().hourCycle;
}

// Thunderbird shows dates by the regional settings of the system or by its own language, depending on its settings, and
// pages of add-ons only know the language. the locale is the first one, in the language of the dates, that writes dates
// and hours like Thunderbird, or at least dates; English has one more for the day before the month. the hour cycle is
// given too, for a locale that has another one
function thunderbird_date_format() {
    const time_options = new Services.intl.DateTimeFormat(undefined, { timeStyle: 'short' }).resolvedOptions();
    const date_options = new Services.intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).resolvedOptions();
    const hour_cycle = time_options.hourCycle;
    const day_first = date_options.pattern
        ? date_options.pattern.search(/d/) < date_options.pattern.search(/[ML]/)
        : null;
    const known_locales = [...Services.locale.regionalPrefsLocales, Services.locale.appLocaleAsBCP47];
    const language = new Intl.Locale(known_locales[0]).language;
    const locales = known_locales.filter(locale => new Intl.Locale(locale).language === language);
    if (language === 'en') {
        locales.push('en-GB');
    }
    const with_dates = locales.filter(locale => day_first === null || is_day_first(locale) === day_first);
    const locale = with_dates.find(candidate => locale_hour_cycle(candidate) === hour_cycle);
    return { locale: locale || with_dates[0] || locales[0], hour_cycle };
}

this.compactor = class extends ExtensionCommon.ExtensionAPI {
    onShutdown() {
        // a compaction or emptying already handed to Thunderbird finishes on its own, nothing new is started
        shut_down = true;
        stop_requested = true;
        update_listeners.clear();
        if (update_timer) {
            clearTimeout(update_timer);
            update_timer = null;
        }
    }

    getAPI(context) {
        return {
            compactor: {
                async get_state() {
                    return snapshot();
                },

                async scan() {
                    if (shut_down || BUSY_PHASES.has(phase)) {
                        return snapshot();
                    }
                    run_result = null;
                    progress = null;
                    emptying = null;
                    await do_scan(true);
                    return snapshot();
                },

                async start(options) {
                    if (shut_down || BUSY_PHASES.has(phase)) {
                        return snapshot();
                    }
                    // a recent scan is reused; an older one is rebuilt, as folders may have changed since
                    if (!scan_result || scan_error || Date.now() - scan_result.scanned_at > SCAN_REUSE_MS) {
                        await do_scan(false);
                    }
                    if (shut_down || scan_error || !scan_result) {
                        emit_update();
                        return snapshot();
                    }
                    const kinds = EMPTY_KINDS.filter(kind =>
                        options && options['empty_' + kind] && scan_result.empty_targets[kind].length
                    );
                    stop_requested = false;
                    run_result = null;
                    progress = {
                        total: scan_result.folder_count,
                        done: 0,
                        recovered_bytes: 0,
                        emptied_bytes: 0,
                        current: [],
                        failed: [],
                        failed_count: 0,
                        empty_failed_count: 0,
                        rescan_failed: false,
                        savings: [],
                        trigger: options && options.trigger === 'automatic' ? 'automatic' : 'manual',
                        started_at: Date.now(),
                    };
                    emptying = kinds.length
                        ? {
                              kinds,
                              total: kinds.reduce((total, kind) => total + scan_result.empty_targets[kind].length, 0),
                              done: 0,
                              emptied_messages: 0,
                              current: [],
                              active: true,
                          }
                        : null;
                    for (const account_entry of scan_result.accounts) {
                        account_entry.saved_bytes = 0;
                    }
                    phase = emptying ? 'emptying' : 'running';
                    emit_update();
                    run().catch(error => {
                        console.error('compact everything: run failed', error);
                        if (emptying) {
                            emptying.active = false;
                        }
                        phase = 'done';
                        stop_requested = false;
                        emit_update();
                    });
                    return snapshot();
                },

                // a click while a check is going joins that check
                async check_for_updates() {
                    if (!update_check) {
                        const attempt = { given_up: false, install: null };
                        let timer = null;
                        const time_limit = new Promise(resolve => {
                            timer = setTimeout(() => {
                                give_up_update_attempt(attempt);
                                resolve({ status: 'error', reason: 'the update check did not finish' });
                            }, UPDATE_CHECK_TIMEOUT_MS);
                        });
                        const check = find_and_install_update(context.extension.id, attempt)
                            .catch(error => ({ status: 'error', reason: error_text(error) }));
                        update_check = Promise.race([check, time_limit]).finally(() => {
                            clearTimeout(timer);
                            update_check = null;
                        });
                    }
                    return update_check;
                },

                async get_date_format() {
                    return thunderbird_date_format();
                },

                async stop() {
                    if (phase === 'running' || phase === 'emptying') {
                        stop_requested = true;
                        phase = 'stopping';
                        emit_update();
                    }
                    return snapshot();
                },

                on_update: new ExtensionCommon.EventManager({
                    context,
                    name: 'compactor.on_update',
                    register: fire => {
                        update_listeners.add(fire);
                        return () => {
                            update_listeners.delete(fire);
                        };
                    },
                }).api(),
            },
        };
    }
};
