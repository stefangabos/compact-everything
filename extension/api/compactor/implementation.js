/* global ChromeUtils, Ci, Cr, IOUtils, Services */
'use strict';

// scans the accounts, empties trash and spam folders and compacts all folders. Ci, Cr, IOUtils and Services come from
// the sandbox Thunderbird loads the scripts of APIs into, where a name at the top level of one is not used in another
var { ExtensionCommon } = ChromeUtils.importESModule('resource://gre/modules/ExtensionCommon.sys.mjs');
var { MailServices } = ChromeUtils.importESModule('resource:///modules/MailServices.sys.mjs');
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

// folder roles that can be emptied before compacting, named after the folder flags Thunderbird gives them; the rest of
// the add-on has the same list in shared/runs.js, as the scripts of APIs and modules cannot import one another
const EMPTY_KINDS = ['trash', 'junk'];

// mail error codes for a folder index that is out of date, as when it is being rebuilt, and for one that is missing;
// they are not among the Cr constants
const SUMMARY_OUT_OF_DATE_ERROR = 0x80550005;
const SUMMARY_MISSING_ERROR = 0x80550006;

// phases during which no new scan or run is started, and an update of the add-on waits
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

// the message count of the server Thunderbird had for each IMAP trash when it was last emptied, by its URI
const counts_when_emptied = new Map();

// mail stores are rewritten one at a time, as each rewrite needs temporary free space about the size of the folder
let store_rewrite_queue = Promise.resolve();

// what is read from Thunderbird, or the default when reading it throws
function read_or(default_value, read) {
    try {
        return read();
    } catch (error) {
        return default_value;
    }
}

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
    return read_or(null, () => folder.filePath);
}

function summary_file(folder) {
    return read_or(null, () => folder.summaryFile);
}

// bytes a folder takes on disk: the mbox file (the messages of a local folder, or the offline store of an IMAP
// folder) and the total with the .msf index
async function folder_disk_size(folder) {
    const [store, summary] = await Promise.all([file_size(store_file(folder)), file_size(summary_file(folder))]);
    return { store, total: store + summary };
}

function read_expunged_bytes(folder) {
    return read_or(0, () => Math.max(0, folder.expungedBytes));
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
    return read_or(false, () => Boolean(folder.QueryInterface(Ci.nsIMsgLocalMailFolder)));
}

// bytes compaction can give back on disk. IMAP folders not set for offline use keep no messages locally, yet
// Thunderbird keeps adding deleted bytes to their counter and never resets it, so they count as zero. the counter
// of any other folder is capped at the size of the store file it refers to
function recoverable_bytes(folder, store_size) {
    if (!read_or(false, () => keeps_messages_on_disk(folder))) {
        return 0;
    }
    return Math.min(read_expunged_bytes(folder), store_size);
}

// mirrors the rules Thunderbird uses for its own compact command
function is_compactable(folder) {
    return read_or(false, () => {
        if (folder.isServer || folder.flags & Ci.nsMsgFolderFlags.Virtual) {
            return false;
        }
        if (is_imap_folder(folder)) {
            return !(folder.flags & Ci.nsMsgFolderFlags.ImapNoselect);
        }
        return folder.canCompact;
    });
}

// a local folder without deleted bytes has nothing to compact; Thunderbird skips it the same way
function has_nothing_to_compact(folder) {
    return read_or(false, () => !is_imap_folder(folder) && read_expunged_bytes(folder) === 0);
}

// compacting rewrites a local folder or the offline store of an IMAP folder when there are deleted bytes; IMAP
// folders without offline use are only expunged on the server
function rewrites_store(folder) {
    return read_or(false, () => keeps_messages_on_disk(folder) && read_expunged_bytes(folder) > 0);
}

function with_store_rewrite_slot(task) {
    const run = store_rewrite_queue.then(task);
    store_rewrite_queue = run.catch(() => {});
    return run;
}

function label_of(folder) {
    return read_or(folder.URI, () => folder.prettyPath || folder.prettyName || folder.name);
}

// messages in a folder and all the folders below it
function message_count(folder) {
    return read_or(0, () => Math.max(0, folder.getTotalMessages(true)));
}

// messages in a folder itself
function own_message_count(folder) {
    return read_or(0, () => Math.max(0, folder.getTotalMessages(false)));
}

// the folders an emptying takes messages from: the folder itself first, then every folder below it
function folder_tree_uris(folder) {
    return [folder, ...read_or([], () => folder.descendants)].map(member => member.URI);
}

// the folders emptied for each kind: the trash that Thunderbird's own "empty trash" uses, which is the first folder
// flagged as trash, and every folder flagged as spam. virtual folders only show messages kept elsewhere
function empty_candidates(root_folder) {
    const is_real = folder => folder && !(folder.flags & Ci.nsMsgFolderFlags.Virtual);
    return read_or({ trash: [], junk: [] }, () => ({
        trash: [root_folder.getFolderWithFlags(Ci.nsMsgFolderFlags.Trash)].filter(is_real),
        junk: [...root_folder.getFoldersWithFlags(Ci.nsMsgFolderFlags.Junk)].filter(is_real),
    }));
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

function sum(list, amount) {
    return list.reduce((total, item) => total + amount(item), 0);
}

function yield_to_event_loop() {
    return new Promise(resolve => setTimeout(resolve, 0));
}

function status_text(status, timeout_ms) {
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
    if (status === 'kept') {
        return 'the server did not delete all messages';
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

// the servers of all accounts whose folders can be compacted
function account_servers() {
    return MailServices.accounts.accounts
        .map(account => read_or(null, () => account.incomingServer))
        .filter(server => server && !SKIPPED_SERVER_TYPES.has(server.type));
}

// the folders of a server that can be compacted, each with the entry it has in the scan; other work gets its turn while
// a long list is walked
async function compactable_folders(server) {
    const found = [];
    const descendants = read_or([], () => server.rootFolder.descendants);
    for (const [index, folder] of descendants.entries()) {
        if (index % 200 === 199) {
            await yield_to_event_loop();
        }
        if (is_compactable(folder)) {
            const entry = { uri: folder.URI, label: label_of(folder), size_bytes: 0, recoverable_bytes: 0 };
            found.push({ folder, entry });
        }
    }
    return found;
}

// a trash or spam folder that can be emptied, as the scan lists it
function empty_target_entry(server, folder) {
    return {
        uri: folder.URI,
        label: label_of(folder),
        account_key: server.key,
        account_name: server.prettyName,
        message_count: message_count(folder),
        tree_uris: folder_tree_uris(folder),
        on_server: !is_local_mail_folder(folder),
    };
}

// reads the sizes of folders into their entries, a batch at a time, and resolves with all of them by folder
async function measure_folders(found) {
    const sizes = new Map();
    for (let index = 0; index < found.length; index += STAT_BATCH_SIZE) {
        await Promise.all(found.slice(index, index + STAT_BATCH_SIZE).map(async ({ folder, entry }) => {
            const size = await folder_disk_size(folder);
            entry.size_bytes = size.total;
            entry.recoverable_bytes = recoverable_bytes(folder, size.store);
            sizes.set(entry.uri, { store: size.store, total: size.total, recoverable: entry.recoverable_bytes });
        }));
    }
    return sizes;
}

// the folders and messages that emptying one kind covers, and the bytes it adds to the estimate
function emptying_totals(targets, sizes) {
    return {
        folder_count: targets.length,
        message_count: sum(targets, target => target.message_count),
        bytes: sum(targets, target => emptying_estimate(target, sizes)),
    };
}

// walks every account, collects the folders that can be compacted and the ones that can be emptied, and adds them up
async function scan_accounts() {
    const accounts = [];
    const found_by_account = [];
    const empty_targets = { trash: [], junk: [] };
    const seen_targets = new Set();
    for (const server of account_servers()) {
        const account_entry = { key: server.key, name: server.prettyName, folders: [], saved_bytes: 0 };
        const account_found = await compactable_folders(server);
        if (account_found.length) {
            account_entry.folders = account_found.map(({ entry }) => entry);
            accounts.push(account_entry);
            found_by_account.push(account_found);
        }
        // accounts that share the folders of another account, like POP accounts using Local Folders, list them once
        const candidates = empty_candidates(read_or(null, () => server.rootFolder));
        for (const kind of EMPTY_KINDS) {
            for (const folder of candidates[kind]) {
                if (!seen_targets.has(folder.URI)) {
                    seen_targets.add(folder.URI);
                    empty_targets[kind].push(empty_target_entry(server, folder));
                }
            }
        }
    }
    const found = found_by_account.flat();
    const sizes = await measure_folders(found);
    const entries = found.map(({ entry }) => entry);
    return {
        accounts,
        sizes,
        empty_targets,
        empty: Object.fromEntries(EMPTY_KINDS.map(kind => [kind, emptying_totals(empty_targets[kind], sizes)])),
        account_count: accounts.length,
        folder_count: entries.length,
        size_bytes: sum(entries, entry => entry.size_bytes),
        recoverable_bytes: sum(entries, entry => entry.recoverable_bytes),
        scanned_at: Date.now(),
    };
}

// the status of an error Thunderbird threw
function error_status(error) {
    return typeof error.result === 'number' ? error.result : Cr.NS_ERROR_FAILURE;
}

// starts an operation that reports back later, and resolves with what it finishes with first: the result, the status of
// an error it throws, or 'timeout' at the time limit. what is passed to on_finish is called then too
function wait_for(time_limit_ms, start) {
    return new Promise(resolve => {
        const clean_ups = [];
        let finished = false;
        const finish = result => {
            if (finished) {
                return;
            }
            finished = true;
            clearTimeout(timer);
            clean_ups.forEach(clean_up => clean_up());
            resolve(result);
        };
        const timer = setTimeout(() => finish('timeout'), time_limit_ms);
        try {
            start(finish, clean_up => clean_ups.push(clean_up));
        } catch (error) {
            finish(error_status(error));
        }
    });
}

// a listener for an operation that reports its end as a url
function url_listener(on_stop) {
    return {
        QueryInterface: ChromeUtils.generateQI(['nsIUrlListener']),
        OnStartRunningUrl() {},
        OnStopRunningUrl(url, status) {
            on_stop(status);
        },
    };
}

// listens to what happens in folders, until on_finish
function listen_to_folders(events, handlers, on_finish) {
    const listener = { QueryInterface: ChromeUtils.generateQI(['nsIFolderListener']), ...handlers };
    MailServices.mailSession.AddFolderListener(listener, events);
    on_finish(() => MailServices.mailSession.RemoveFolderListener(listener));
}

// compacts a folder and resolves with the status Thunderbird reports
function compact_folder(folder) {
    return wait_for(FOLDER_TIMEOUT_MS, finish => {
        // no message window: no status bar text and no modal alerts, failures arrive through the listener
        folder.compact(url_listener(finish), null);
    });
}

// runs an emptying operation and resolves with the status Thunderbird reports: at once for a local folder, or when the
// operation returns false as there was nothing to do; through the url listener for IMAP; through any listener for the
// rest. Exchange reports a refused delete only as a folder event; events do not tell of success, as deletes made by
// hand send the same ones
function run_emptying_operation(folder, operation) {
    const reports_through_url = read_or(false, () => is_imap_folder(folder));
    return wait_for(EMPTY_TIMEOUT_MS, (finish, on_finish) => {
        if (!reports_through_url) {
            listen_to_folders(Ci.nsIFolderListener.event, {
                onFolderEvent(event_folder, event) {
                    if (event_folder.URI === folder.URI && event === 'DeleteOrMoveMsgFailed') {
                        finish('delete_failed');
                    }
                },
            }, on_finish);
        }
        const started = operation({
            ...url_listener(finish),
            QueryInterface: ChromeUtils.generateQI(['nsIUrlListener', 'nsIMsgCopyServiceListener']),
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
        });
        if (!started || is_local_mail_folder(folder)) {
            finish(Cr.NS_OK);
        }
    });
}

// one attempt at opening the index of a local folder: resolves with NS_OK when it is valid, with the status of the
// rebuild Thunderbird starts when it is missing or out of date, or with 'busy' when a rebuild is already going
function open_local_index(local_folder) {
    return wait_for(EMPTY_TIMEOUT_MS, finish => {
        try {
            // the second parameter is a message window in older versions, newer ones take only the listener
            local_folder.getDatabaseWithReparse(url_listener(finish), null);
            finish(Cr.NS_OK);
        } catch (error) {
            // the rebuild that has started reports to the listener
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
            throw error;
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
    return wait_for(SYNC_TIMEOUT_MS, (finish, on_finish) => {
        let idle_timer = null;
        const restart_idle_timer = () => {
            clearTimeout(idle_timer);
            idle_timer = setTimeout(finish, SYNC_IDLE_TIMEOUT_MS);
        };
        on_finish(() => clearTimeout(idle_timer));
        restart_idle_timer();
        listen_to_folders(Ci.nsIFolderListener.added, {
            // the "added" notifications cover new folders too
            onFolderAdded() {},
            onMessageAdded(parent) {
                if (parent && parent.URI === folder.URI) {
                    restart_idle_timer();
                }
            },
        }, on_finish);
        // the first parameter is a message window in older versions and a boolean in newer ones, null fits both
        if (is_imap_folder(folder)) {
            folder.QueryInterface(Ci.nsIMsgImapMailFolder).updateFolderWithListener(null, url_listener(finish));
        } else {
            folder.getNewMessages(null, url_listener(finish));
        }
    });
}

// the messages on the server of an IMAP folder itself, as far as Thunderbird knows
function server_message_count(folder) {
    return read_or(-1, () => folder.QueryInterface(Ci.nsIMsgImapMailFolder).serverTotal);
}

function listed_uids(folder) {
    return read_or([], () => [...folder.messages].map(message => message.messageKey));
}

// the number of messages an IMAP trash itself holds on the server, from a status request that fetches none of them. the
// count Thunderbird has is not lowered by an emptying, so when it is still the same the messages are listed
async function imap_own_message_count(folder) {
    await wait_for(SYNC_IDLE_TIMEOUT_MS, finish => {
        // the second parameter is a message window in older versions, newer ones take only the listener
        folder.QueryInterface(Ci.nsIMsgImapMailFolder).updateStatus(url_listener(finish), null);
    });
    const count = server_message_count(folder);
    if (count === counts_when_emptied.get(folder.URI) && await sync_server_folder(folder) === Cr.NS_OK) {
        return listed_uids(folder).length;
    }
    return count >= 0 ? count : own_message_count(folder);
}

// what emptying a folder has come to; only an emptying that succeeds has emptied messages
function emptying_outcome(status, count) {
    return { status, message_count: status === Cr.NS_OK ? count : 0 };
}

// empties a trash with the routine of its account and resolves with the status
function run_empty_trash(folder) {
    return run_emptying_operation(folder, listener => {
        folder.emptyTrash(listener);
        return true;
    });
}

// empties a trash of an account that is not on IMAP
async function empty_trash(folder) {
    if (!is_local_mail_folder(folder)) {
        await sync_server_folder(folder);
    }
    const count = message_count(folder);
    return emptying_outcome(await run_empty_trash(folder), count);
}

// the messages an IMAP trash still lists after it was emptied, of the ones before the given UID; none when the list
// cannot be fetched. the counters of a folder that was emptied are not reliable, its list is
async function kept_message_count(folder, first_new_uid) {
    const status = await sync_server_folder(folder);
    counts_when_emptied.set(folder.URI, server_message_count(folder));
    return status === Cr.NS_OK ? listed_uids(folder).filter(uid => uid < first_new_uid).length : 0;
}

// empties an IMAP trash, which is emptied on the server as a whole, so only its count is asked for first. Thunderbird
// reports success even when the server refuses to delete the messages, so what it keeps is looked for
async function empty_imap_trash(folder) {
    const own_count = await imap_own_message_count(folder);
    const first_new_uid = read_or(0, () => folder.QueryInterface(Ci.nsIMsgImapMailFolder).serverNextUID);
    const count = message_count(folder) - own_message_count(folder) + own_count;
    const status = await run_empty_trash(folder);
    if (status !== Cr.NS_OK || own_count === 0) {
        return emptying_outcome(status, count);
    }
    const kept = await kept_message_count(folder, first_new_uid);
    return { status: kept ? 'kept' : Cr.NS_OK, message_count: Math.max(0, count - kept) };
}

// empties a spam folder by deleting its subfolders and then all its messages, without moving them to the trash
async function empty_junk(folder) {
    if (!is_local_mail_folder(folder)) {
        await sync_server_folder(folder);
    }
    const count = message_count(folder);
    let deleted_messages = false;
    const status = await run_emptying_operation(folder, listener => {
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
    // IMAP only marks the deleted messages, an expunge on the server takes them away, so they are gone even when the
    // run stops before compacting or the account is skipped then
    if (status === Cr.NS_OK && deleted_messages && is_imap_folder(folder)) {
        return emptying_outcome(await compact_folder(folder), count);
    }
    return emptying_outcome(status, count);
}

// empties one folder the way Thunderbird's own commands do; the messages of a folder on a server are brought up to date
// first, as are the ones of a local folder without an index
async function empty_target(kind, target) {
    const folder = MailServices.folderLookup.getFolderForURL(target.uri);
    if (!folder) {
        return emptying_outcome('missing', 0);
    }
    if (is_local_mail_folder(folder)) {
        const index_status = await reindex_local_folder(folder);
        if (index_status !== Cr.NS_OK) {
            return emptying_outcome(index_status, 0);
        }
    } else if (Services.io.offline) {
        return emptying_outcome('offline', 0);
    }
    if (kind === 'junk') {
        return empty_junk(folder);
    }
    return is_imap_folder(folder) ? empty_imap_trash(folder) : empty_trash(folder);
}

function is_stopping() {
    return stop_requested || shut_down;
}

function record_failure(account_name, folder_label, reason) {
    progress.failed_count++;
    if (progress.failed.length < MAX_LISTED_FAILURES) {
        progress.failed.push({ account_name, folder_label, reason });
    }
}

// gains are listed once per folder, adding up what emptying and compacting each recovered from it
function add_saving(account_name, folder_label, saved_bytes) {
    const existing = progress.savings.find(saving =>
        saving.account_name === account_name && saving.folder_label === folder_label
    );
    if (existing) {
        existing.saved_bytes += saved_bytes;
    } else {
        progress.savings.push({ account_name, folder_label, saved_bytes });
    }
}

// empties the chosen trash and spam folders one after the other and resolves with the ones that were emptied, also in
// part
async function run_emptying() {
    const work = emptying.kinds.flatMap(kind => scan_result.empty_targets[kind].map(target => ({ kind, target })));
    const emptied_targets = [];
    for (const { kind, target } of work) {
        if (is_stopping()) {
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
        emptying.emptied_messages += outcome.message_count;
        if (outcome.status === Cr.NS_OK || outcome.status === 'kept') {
            emptied_targets.push(target);
        }
        if (outcome.status !== Cr.NS_OK) {
            progress.empty_failed_count++;
            record_failure(
                target.account_name,
                target.label,
                'not emptied: ' + status_text(outcome.status, EMPTY_TIMEOUT_MS)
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
        if (is_stopping()) {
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
        record_failure(account_entry.name, folder_entry.label, status_text(outcome.status, FOLDER_TIMEOUT_MS));
    } else if (outcome.saved_bytes > 0) {
        add_saving(account_entry.name, folder_entry.label, outcome.saved_bytes);
    }
    schedule_update();
}

async function process_account(account_entry) {
    let consecutive_failures = 0;
    for (let index = 0; index < account_entry.folders.length; index++) {
        if (is_stopping()) {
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

// the largest first
function by_saved_bytes(first, second) {
    return second.saved_bytes - first.saved_bytes;
}

function finish_run() {
    const accounts = scan_result.accounts
        .map(account_entry => ({ name: account_entry.name, saved_bytes: account_entry.saved_bytes }))
        .filter(account_entry => account_entry.saved_bytes > 0)
        .sort(by_saved_bytes);

    const top_folders = progress.savings
        .slice()
        .sort(by_saved_bytes)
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
        // a stop only counts when it left folders out
        stopped: stop_requested && progress.done < progress.total,
    };
    phase = 'done';
    stop_requested = false;
    emit_update();
}

async function run_compaction() {
    const queue = scan_result.accounts.slice();
    const worker = async () => {
        while (queue.length && !is_stopping()) {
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

// the state, as schema.json describes it
function snapshot() {
    return {
        phase,
        busy: BUSY_PHASES.has(phase),
        error: scan_error,
        scan: scan_result
            ? {
                  account_count: scan_result.account_count,
                  parallel_accounts: Math.min(MAX_PARALLEL_ACCOUNTS, scan_result.account_count),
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

// a failed scan keeps the previous result and reports the error; "ready" is only announced when asked for, so a
// scan made right before a run goes straight from "scanning" to "running"
async function run_scan(announce_ready) {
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

// scans for the popup, unless a scan or run is going
async function rescan() {
    if (shut_down || BUSY_PHASES.has(phase)) {
        return;
    }
    run_result = null;
    progress = null;
    emptying = null;
    await run_scan(true);
}

function new_progress(trigger) {
    return {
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
        trigger,
        started_at: Date.now(),
    };
}

function new_emptying(kinds) {
    return {
        kinds,
        total: sum(kinds, kind => scan_result.empty_targets[kind].length),
        done: 0,
        emptied_messages: 0,
        current: [],
        active: true,
    };
}

// a run that failed as a whole ends without a result
function abandon_run(error) {
    console.error('compact everything: run failed', error);
    if (emptying) {
        emptying.active = false;
    }
    phase = 'done';
    stop_requested = false;
    emit_update();
}

// starts a run, unless a scan or run is going, and returns the state right after
async function start_run(options) {
    if (shut_down || BUSY_PHASES.has(phase)) {
        return snapshot();
    }
    // a recent scan is reused; an older one is rebuilt, as folders may have changed since
    if (!scan_result || scan_error || Date.now() - scan_result.scanned_at > SCAN_REUSE_MS) {
        await run_scan(false);
    }
    if (shut_down || scan_error || !scan_result) {
        emit_update();
        return snapshot();
    }
    const kinds = EMPTY_KINDS.filter(kind => options['empty_' + kind] && scan_result.empty_targets[kind].length);
    stop_requested = false;
    run_result = null;
    progress = new_progress(options.trigger === 'automatic' ? 'automatic' : 'manual');
    emptying = kinds.length ? new_emptying(kinds) : null;
    for (const account_entry of scan_result.accounts) {
        account_entry.saved_bytes = 0;
    }
    phase = emptying ? 'emptying' : 'running';
    emit_update();
    // the run begins in a task of its own, so its end is never reported before its start has been answered
    yield_to_event_loop().then(run).catch(abandon_run);
    return snapshot();
}

// lets the folders that are being worked on finish
function stop_run() {
    if (phase === 'running' || phase === 'emptying') {
        stop_requested = true;
        phase = 'stopping';
        emit_update();
    }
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
                    await rescan();
                    return snapshot();
                },

                async start(options) {
                    return start_run(options || {});
                },

                async stop() {
                    stop_run();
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
