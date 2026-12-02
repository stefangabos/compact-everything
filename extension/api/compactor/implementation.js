/* global ChromeUtils, Ci, Cr, IOUtils, Services */
'use strict';

// scans the accounts, empties trash and spam folders and compacts all folders. the scripts of all APIs share one scope:
// imports use var, which can be declared again, and any other name at the top level is in one script only. Ci, Cr,
// IOUtils and Services are there already
var { ExtensionCommon } = ChromeUtils.importESModule('resource://gre/modules/ExtensionCommon.sys.mjs');
var { MailServices } = ChromeUtils.importESModule('resource:///modules/MailServices.sys.mjs');
var { setTimeout, clearTimeout } = ChromeUtils.importESModule('resource://gre/modules/Timer.sys.mjs');

/* fixed values */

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

// a server that has not told the message count of an IMAP trash after this long is not waited for
const STATUS_TIMEOUT_MS = 30 * 1000;

// a folder index that is being rebuilt is looked at again this often
const BUSY_INDEX_RETRY_MS = 1000;

// minimum delay between two update events sent to the popup and the background page
const UPDATE_THROTTLE_MS = 150;

// a run reuses a scan that is younger than this and has no run after it, and walks all accounts again otherwise
const SCAN_REUSE_MS = 60 * 1000;

// after this many failures in a row the rest of the account is skipped, as its server usually cannot be reached
const MAX_CONSECUTIVE_FAILURES = 3;

// failures listed in the result; the total is always counted
const MAX_LISTED_FAILURES = 100;

// the largest gains by folder that are listed in the result
const MAX_LISTED_GAINS = 10;

// how many file sizes are read at the same time during a scan
const SIZE_BATCH_LENGTH = 64;

// how many folders are walked before other work gets its turn
const WALK_LENGTH = 200;

// server types whose folders cannot be compacted
const SKIPPED_SERVER_TYPES = new Set(['nntp']);

// folder roles that can be emptied before compacting, named after the folder flags Thunderbird gives them; the rest of
// the add-on has the same list in shared/runs.js, as the scripts of APIs and modules cannot import one another
const EMPTY_KINDS = ['trash', 'junk'];

// mail error codes for a folder index that is out of date, as when it is being rebuilt, and for one that is missing;
// they are not among the Cr constants
const SUMMARY_OUT_OF_DATE_ERROR = 0x80550005;
const SUMMARY_MISSING_ERROR = 0x80550006;

// what the statuses that are not a reason of their own say
const STATUS_TEXTS = new Map([
    ['missing', 'folder no longer exists'],
    ['offline', 'Thunderbird is offline'],
    ['delete_failed', 'the messages could not be deleted'],
    ['kept', 'the server did not delete all messages'],
    [SUMMARY_OUT_OF_DATE_ERROR, 'the folder index could not be rebuilt'],
    [SUMMARY_MISSING_ERROR, 'the folder index could not be rebuilt'],
    [Cr.NS_ERROR_FILE_NO_DEVICE_SPACE, 'not enough free disk space'],
    [Cr.NS_ERROR_NOT_IMPLEMENTED, 'not supported for this account type'],
]);

// in place of a message window: no status bar text and no modal alerts, as failures arrive through the listeners. the
// calls that took a window in older versions of Thunderbird take a boolean or nothing in its place in newer ones
const NO_WINDOW = null;

// phases during which no new scan or run is started, and an update of the add-on waits
const BUSY_PHASES = new Set(['scanning', 'emptying', 'running', 'stopping']);

/* the state of scans and runs */

// where scans and runs are, as snapshot reports them
let phase = 'idle';
let scan_result = null;
let scan_error = null;
let emptying = null;
let progress = null;
let run_result = null;

// a stop ends the current run, a shutdown of the add-on keeps anything from starting
let stop_requested = false;
let shut_down = false;

// who is told of every change, and the timer of the next time they are told
const update_listeners = new Set();
let update_timer = null;

// by URI, the message count Thunderbird knew of the server of an IMAP trash after it was last emptied
const counts_when_emptied = new Map();

// mail stores are rewritten one at a time, as each rewrite needs temporary free space about the size of the folder
let store_rewrite_queue = Promise.resolve();

/* helpers */

// logs what failed, with the name of the add-on in front
function log_failure(what, error) {
    console.error('compact everything: ' + what, error);
}

// what is read from Thunderbird, or the default when reading it throws
function read_or(default_value, read) {
    try {
        return read();
    } catch (error) {
        return default_value;
    }
}

function error_text(error) {
    return String(error && error.message ? error.message : error);
}

function sum(list, amount) {
    return list.reduce((total, item) => total + amount(item), 0);
}

function wait(milliseconds) {
    return new Promise(resolve => setTimeout(resolve, milliseconds));
}

// what a status says: a code of Thunderbird, a word for what it has no code for, or the reason itself
function status_text(status, timeout_ms) {
    if (status === 'timeout') {
        return 'did not finish within ' + Math.round(timeout_ms / (60 * 1000)) + ' minutes';
    }
    if (STATUS_TEXTS.has(status)) {
        return STATUS_TEXTS.get(status);
    }
    if (typeof status === 'number') {
        return 'error 0x' + (status >>> 0).toString(16);
    }
    return String(status);
}

// the status of an error Thunderbird threw
function error_status(error) {
    return typeof error.result === 'number' ? error.result : Cr.NS_ERROR_FAILURE;
}

/* reading folders */

// size of a regular file, read off the main thread; a missing or unreadable file counts as zero bytes
async function file_size(file) {
    if (!file) {
        return 0;
    }
    try {
        const file_status = await IOUtils.stat(file.path);
        return file_status.type === 'regular' ? file_status.size : 0;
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

// bytes a folder takes on disk: the mbox file (the messages of a local folder, or the offline store of an IMAP folder)
// and the total with the .msf index
async function folder_disk_size(folder) {
    const [store, summary] = await Promise.all([file_size(store_file(folder)), file_size(summary_file(folder))]);
    return { store, total: store + summary };
}

function expunged_bytes(folder) {
    return read_or(0, () => Math.max(0, folder.expungedBytes));
}

function is_imap_folder(folder) {
    return Boolean(folder.flags & Ci.nsMsgFolderFlags.ImapBox) || folder.server.type === 'imap';
}

function is_set_for_offline_use(folder) {
    return Boolean(folder.flags & Ci.nsMsgFolderFlags.Offline);
}

// local folders keep their messages on disk, IMAP folders only when they are set for offline use
function keeps_messages_on_disk(folder) {
    return !is_imap_folder(folder) || is_set_for_offline_use(folder);
}

// whether a folder is a local, POP or RSS one, which finishes emptying before the call returns, without a listener
function is_local_mail_folder(folder) {
    return read_or(false, () => Boolean(folder.QueryInterface(Ci.nsIMsgLocalMailFolder)));
}

// bytes compaction can give back on disk. IMAP folders not set for offline use keep no messages locally, yet
// Thunderbird keeps adding deleted bytes to their counter and never resets it, so they count as zero. the counter of
// any other folder is capped at the size of the store file it refers to
function recoverable_bytes(folder, store_size) {
    if (!read_or(false, () => keeps_messages_on_disk(folder))) {
        return 0;
    }
    return Math.min(expunged_bytes(folder), store_size);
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
    return read_or(false, () => !is_imap_folder(folder) && expunged_bytes(folder) === 0);
}

// compacting rewrites a local folder or the offline store of an IMAP folder when there are deleted bytes; IMAP folders
// without offline use are only expunged on the server
function rewrites_store(folder) {
    return read_or(false, () => keeps_messages_on_disk(folder) && expunged_bytes(folder) > 0);
}

function folder_label(folder) {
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
function emptying_candidates(root_folder) {
    const is_real = folder => folder && !(folder.flags & Ci.nsMsgFolderFlags.Virtual);
    return read_or({ trash: [], junk: [] }, () => ({
        trash: [root_folder.getFolderWithFlags(Ci.nsMsgFolderFlags.Trash)].filter(is_real),
        junk: [...root_folder.getFoldersWithFlags(Ci.nsMsgFolderFlags.Junk)].filter(is_real),
    }));
}

// bytes an emptying adds to the estimate on top of compacting: what is left in the store of each folder itself, and all
// of every folder below it, which is deleted together with its index. a folder that is below another one counts once
function emptying_estimate(targets, sizes) {
    const bytes_by_uri = new Map();
    for (const { tree_uris } of targets) {
        for (const [index, uri] of tree_uris.entries()) {
            const size = sizes.get(uri);
            if (size) {
                const bytes = Math.max(0, (index === 0 ? size.store : size.total) - size.recoverable);
                bytes_by_uri.set(uri, Math.max(bytes, bytes_by_uri.get(uri) || 0));
            }
        }
    }
    return sum([...bytes_by_uri.values()], bytes => bytes);
}

/* scanning */

// the servers of all accounts whose folders can be compacted
function account_servers() {
    return MailServices.accounts.accounts
        .map(account => read_or(null, () => account.incomingServer))
        .filter(server => server && !SKIPPED_SERVER_TYPES.has(server.type));
}

// what tells a folder apart and how it is shown, for everything that is recorded of it
function folder_identity(server, folder) {
    return {
        uri: folder.URI,
        folder_label: folder_label(folder),
        account_key: server.key,
        account_name: server.prettyName,
    };
}

// the folders of a server that can be compacted, each with the entry it has in the scan; other work gets its turn while
// a long list is walked
async function compactable_folders(server) {
    const found = [];
    const descendants = read_or([], () => server.rootFolder.descendants);
    for (const [index, folder] of descendants.entries()) {
        if (index % WALK_LENGTH === WALK_LENGTH - 1) {
            await wait(0);
        }
        if (is_compactable(folder)) {
            const entry = { ...folder_identity(server, folder), size_bytes: 0, recoverable_bytes: 0 };
            found.push({ folder, entry });
        }
    }
    return found;
}

// a trash or spam folder that can be emptied, as the scan lists it
function emptying_target(server, folder) {
    return {
        ...folder_identity(server, folder),
        message_count: message_count(folder),
        tree_uris: folder_tree_uris(folder),
        on_server: !is_local_mail_folder(folder),
    };
}

// reads the sizes of folders into their entries, a batch at a time, and resolves with all of them by folder
async function measure_folders(found) {
    const sizes = new Map();
    for (let index = 0; index < found.length; index += SIZE_BATCH_LENGTH) {
        await Promise.all(found.slice(index, index + SIZE_BATCH_LENGTH).map(async ({ folder, entry }) => {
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
        bytes: emptying_estimate(targets, sizes),
    };
}

// walks every account, collects the folders that can be compacted and the ones that can be emptied, and adds them up
async function scan_accounts() {
    const found_by_account = [];
    const emptying_targets = { trash: [], junk: [] };
    const seen_targets = new Set();
    for (const server of account_servers()) {
        const account_folders = await compactable_folders(server);
        if (account_folders.length) {
            found_by_account.push(account_folders);
        }
        // accounts that share the folders of another account, like POP accounts using Local Folders, list them once
        const candidates = emptying_candidates(read_or(null, () => server.rootFolder));
        for (const kind of EMPTY_KINDS) {
            for (const folder of candidates[kind]) {
                if (!seen_targets.has(folder.URI)) {
                    seen_targets.add(folder.URI);
                    emptying_targets[kind].push(emptying_target(server, folder));
                }
            }
        }
    }
    const found = found_by_account.flat();
    const sizes = await measure_folders(found);
    const entries = found.map(({ entry }) => entry);
    const totals_of = kind => emptying_totals(emptying_targets[kind], sizes);
    const emptiable = Object.fromEntries(EMPTY_KINDS.map(kind => [kind, totals_of(kind)]));
    const emptying_bytes = emptying_estimate(EMPTY_KINDS.flatMap(kind => emptying_targets[kind]), sizes);
    return {
        entries_by_account: found_by_account.map(account_folders => account_folders.map(({ entry }) => entry)),
        sizes,
        emptying_targets,
        emptiable,
        overlap_bytes: sum(Object.values(emptiable), ({ bytes }) => bytes) - emptying_bytes,
        account_count: found_by_account.length,
        folder_count: entries.length,
        size_bytes: sum(entries, entry => entry.size_bytes),
        recoverable_bytes: sum(entries, entry => entry.recoverable_bytes),
        reusable_until: Date.now() + SCAN_REUSE_MS,
    };
}

/* waiting for what Thunderbird reports */

// a clean-up that throws is logged, so it keeps no other clean-up from running
function clean_up_safely(clean_up) {
    try {
        clean_up();
    } catch (error) {
        log_failure('a clean-up failed', error);
    }
}

// starts an operation that reports back later, and resolves with what it finishes with first: the result, the status of
// an error it throws, or 'timeout' at the time limit. the clean-ups the operation hands to on_finish run then, or at
// once when it has finished already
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
            resolve(result);
            clean_ups.forEach(clean_up_safely);
        };
        const on_finish = clean_up => {
            if (finished) {
                clean_up_safely(clean_up);
            } else {
                clean_ups.push(clean_up);
            }
        };
        const timer = setTimeout(() => finish('timeout'), time_limit_ms);
        try {
            start(finish, on_finish);
        } catch (error) {
            finish(error_status(error));
        }
    });
}

// a listener for an operation that reports its end through a url listener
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
        folder.compact(url_listener(finish), NO_WINDOW);
    });
}

// runs an emptying operation, which returns whether there was anything to empty, and resolves with the status
// Thunderbird reports: at once for a local folder, through the url listener for IMAP, and through any listener for the
// rest. Exchange reports a refused delete only as a folder event, which tells nothing of success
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
function open_local_index(local_folder, time_limit_ms) {
    return wait_for(time_limit_ms, finish => {
        try {
            local_folder.getDatabaseWithReparse(url_listener(finish), NO_WINDOW);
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
// Thunderbird; until then they cannot be listed, and a trash without them counts as empty. a rebuild already going is
// waited for
async function reindex_local_folder(folder) {
    const local_folder = folder.QueryInterface(Ci.nsIMsgLocalMailFolder);
    const given_up_at = Date.now() + EMPTY_TIMEOUT_MS;
    for (;;) {
        const status = await open_local_index(local_folder, given_up_at - Date.now());
        if (status !== 'busy') {
            return status;
        }
        if (Date.now() >= given_up_at) {
            return 'timeout';
        }
        await wait(BUSY_INDEX_RETRY_MS);
    }
}

// a folder on a server can hold messages Thunderbird has not fetched yet, which an emptying that works from the local
// message list leaves behind; the list is brought up to date first. Exchange reports only syncs that succeed, so a sync
// where no message arrives for a while resolves with 'idle', and the emptying goes on with the messages known
function sync_server_folder(folder) {
    return wait_for(SYNC_TIMEOUT_MS, (finish, on_finish) => {
        let idle_timer = null;
        const restart_idle_timer = () => {
            clearTimeout(idle_timer);
            idle_timer = setTimeout(() => finish('idle'), SYNC_IDLE_TIMEOUT_MS);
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
        if (is_imap_folder(folder)) {
            folder.QueryInterface(Ci.nsIMsgImapMailFolder).updateFolderWithListener(NO_WINDOW, url_listener(finish));
        } else {
            folder.getNewMessages(NO_WINDOW, url_listener(finish));
        }
    });
}

/* emptying */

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
    await wait_for(STATUS_TIMEOUT_MS, finish => {
        folder.QueryInterface(Ci.nsIMsgImapMailFolder).updateStatus(url_listener(finish), NO_WINDOW);
    });
    const count = server_message_count(folder);
    if (count === counts_when_emptied.get(folder.URI) && await sync_server_folder(folder) === Cr.NS_OK) {
        return listed_uids(folder).length;
    }
    return count >= 0 ? count : own_message_count(folder);
}

// the messages of a folder and the folders below it, once the list of a folder on a server is up to date
async function synced_message_count(folder) {
    if (!is_local_mail_folder(folder)) {
        await sync_server_folder(folder);
    }
    return message_count(folder);
}

// the messages on the server of the folders below an IMAP trash, which are deleted with it
async function imap_below_message_count(folder) {
    let count = 0;
    for (const below of read_or([], () => folder.descendants)) {
        count += await imap_own_message_count(below);
    }
    return count;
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
    const count = await synced_message_count(folder);
    return emptying_outcome(await run_empty_trash(folder), count);
}

// the messages an IMAP trash still lists after it was emptied, of the ones before the given UID; none when the list
// cannot be fetched. the counters of a folder that was emptied are not reliable, its list is
async function kept_message_count(folder, first_new_uid) {
    const status = await sync_server_folder(folder);
    return status === Cr.NS_OK ? listed_uids(folder).filter(uid => uid < first_new_uid).length : 0;
}

// empties an IMAP trash, which is emptied on the server as a whole, so only its count is asked for first. Thunderbird
// reports success even when the server refuses to delete the messages, so what it keeps is looked for
async function empty_imap_trash(folder) {
    const own_count = await imap_own_message_count(folder);
    const first_new_uid = read_or(0, () => folder.QueryInterface(Ci.nsIMsgImapMailFolder).serverNextUID);
    const count = own_count + await imap_below_message_count(folder);
    const status = await run_empty_trash(folder);
    if (status !== Cr.NS_OK || own_count === 0) {
        return emptying_outcome(status, count);
    }
    const kept = await kept_message_count(folder, first_new_uid);
    counts_when_emptied.set(folder.URI, server_message_count(folder));
    return { status: kept ? 'kept' : Cr.NS_OK, message_count: Math.max(0, count - kept) };
}

// empties a spam folder by deleting its subfolders and then all its messages, without moving them to the trash
async function empty_junk(folder) {
    const count = await synced_message_count(folder);
    let deleted_messages = false;
    const status = await run_emptying_operation(folder, listener => {
        for (const subfolder of folder.subFolders) {
            folder.propagateDelete(subfolder, true);
        }
        const messages = [...folder.messages];
        if (!messages.length) {
            return false;
        }
        folder.deleteMessages(messages, NO_WINDOW, true, false, listener, false);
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

// empties a folder the way Thunderbird's own commands do, unless it is gone, on a server while Thunderbird is offline,
// or without an index that can be rebuilt
async function empty_folder(kind, target) {
    const folder = MailServices.folderLookup.getFolderForURL(target.uri);
    if (!folder) {
        return emptying_outcome('missing', 0);
    }
    if (is_local_mail_folder(folder)) {
        const index_status = await reindex_local_folder(folder);
        if (index_status !== Cr.NS_OK) {
            return emptying_outcome(index_status, 0);
        }
        // the folders below have their messages read too, so they are counted; one that cannot be read is not
        for (const below of read_or([], () => folder.descendants)) {
            await reindex_local_folder(below);
        }
    } else if (Services.io.offline) {
        return emptying_outcome('offline', 0);
    }
    if (kind === 'junk') {
        return empty_junk(folder);
    }
    return is_imap_folder(folder) ? empty_imap_trash(folder) : empty_trash(folder);
}

/* runs: emptying, compacting and the result */

function is_stopping() {
    return stop_requested || shut_down;
}

// how a folder is shown: its account and its path in it
function shown_as(folder) {
    return { account_name: folder.account_name, folder_label: folder.folder_label };
}

// failures are counted, and listed up to a limit
function record_failure(folder, reason) {
    progress.failed_count++;
    if (progress.failed.length < MAX_LISTED_FAILURES) {
        progress.failed.push({ ...shown_as(folder), reason });
    }
}

// the gain of a folder adds up what emptying and compacting each recovered from it
function add_gain(folder, recovered_bytes) {
    const gain = progress.gains.get(folder.uri) ||
        { account_key: folder.account_key, ...shown_as(folder), recovered_bytes: 0 };
    gain.recovered_bytes += recovered_bytes;
    progress.gains.set(folder.uri, gain);
}

function recovered_so_far() {
    return sum([...progress.gains.values()], gain => gain.recovered_bytes);
}

// what each account gained
function gains_by_account() {
    const accounts = new Map();
    for (const { account_key, account_name, recovered_bytes } of progress.gains.values()) {
        const account = accounts.get(account_key) || { name: account_name, recovered_bytes: 0 };
        account.recovered_bytes += recovered_bytes;
        accounts.set(account_key, account);
    }
    return [...accounts.values()];
}

// lists a folder as being worked on for as long as a task runs
async function while_current(list, folder, task) {
    const current = { ...shown_as(folder), started_at: Date.now(), on_server: folder.on_server };
    list.push(current);
    schedule_update();
    try {
        return await task();
    } finally {
        list.splice(list.indexOf(current), 1);
    }
}

// empties the chosen trash and spam folders one after the other and resolves with the ones that were emptied, also in
// part
async function run_emptying() {
    const work = emptying.kinds.flatMap(kind => scan_result.emptying_targets[kind].map(target => ({ kind, target })));
    const emptied_targets = [];
    for (const { kind, target } of work) {
        if (is_stopping()) {
            break;
        }
        const outcome = await while_current(emptying.current, target, () => empty_folder(kind, target))
            .catch(error => ({ status: error_text(error), message_count: 0 }));
        emptying.done++;
        emptying.emptied_messages += outcome.message_count;
        // a folder below one that was emptied is gone with it, and counts as emptied
        const is_gone_with_another = outcome.status === 'missing' &&
            emptied_targets.some(({ tree_uris }) => tree_uris.includes(target.uri));
        const is_emptied = outcome.status === Cr.NS_OK || is_gone_with_another;
        if (is_emptied || outcome.message_count > 0) {
            emptying.emptied_kinds.add(kind);
        }
        if (outcome.status === Cr.NS_OK || outcome.status === 'kept') {
            emptied_targets.push(target);
        }
        if (!is_emptied) {
            emptying.failed_count++;
            record_failure(target, 'not emptied: ' + status_text(outcome.status, EMPTY_TIMEOUT_MS));
        }
        schedule_update();
    }
    return emptied_targets;
}

// what emptying recovered: the size of each emptied folder tree before and after, a folder in two trees counted once
function record_emptying_gains(before, after, emptied_targets) {
    const total = (sizes, uri) => sizes.has(uri) ? sizes.get(uri).total : 0;
    const counted = new Set();
    for (const target of emptied_targets) {
        const uris = target.tree_uris.filter(uri => !counted.has(uri));
        uris.forEach(uri => counted.add(uri));
        const recovered_bytes = sum(uris, uri => total(before.sizes, uri) - total(after.sizes, uri));
        if (recovered_bytes > 0) {
            emptying.recovered_bytes += recovered_bytes;
            add_gain(target, recovered_bytes);
        }
    }
}

// compacts a folder and resolves with { status, recovered_bytes }
async function compact_and_measure(folder) {
    const before = await folder_disk_size(folder);
    const status = await compact_folder(folder);
    // after a timeout the compaction may still be running, so the size is not measured
    if (status === 'timeout') {
        return { status, recovered_bytes: 0 };
    }
    const after = await folder_disk_size(folder);
    return { status, recovered_bytes: before.total - after.total };
}

// runs a task once the store rewrites before it have ended
function with_store_rewrite_slot(task) {
    const turn = store_rewrite_queue.then(task);
    store_rewrite_queue = turn.catch(() => {});
    return turn;
}

// compacts the folder of an entry, or resolves with { skipped: true } when the run was stopped before it started
async function compact_entry(entry) {
    const folder = MailServices.folderLookup.getFolderForURL(entry.uri);
    if (!folder) {
        return { status: 'missing', recovered_bytes: 0 };
    }
    if (has_nothing_to_compact(folder)) {
        return { status: Cr.NS_OK, recovered_bytes: 0 };
    }
    const task = async () => is_stopping()
        ? { skipped: true }
        : while_current(progress.current, entry, () => compact_and_measure(folder));
    return rewrites_store(folder) ? with_store_rewrite_slot(task) : task();
}

function record_outcome(entry, outcome) {
    progress.done++;
    // only shrinkage counts as recovered: a folder with nothing to compact can still grow by a few bytes while it is
    // processed, as Thunderbird writes bookkeeping to its .msf index or new mail arrives
    if (outcome.recovered_bytes > 0) {
        add_gain(entry, outcome.recovered_bytes);
    }
    if (outcome.status !== Cr.NS_OK) {
        record_failure(entry, status_text(outcome.status, FOLDER_TIMEOUT_MS));
    }
    schedule_update();
}

// compacts the folders of an account one after the other
async function process_account(entries) {
    let consecutive_failures = 0;
    for (let index = 0; index < entries.length; index++) {
        if (is_stopping()) {
            return;
        }
        const entry = entries[index];
        const outcome = await compact_entry(entry)
            .catch(error => ({ status: error_text(error), recovered_bytes: 0 }));
        if (outcome.skipped) {
            return;
        }
        record_outcome(entry, outcome);
        consecutive_failures = outcome.status === Cr.NS_OK ? 0 : consecutive_failures + 1;

        // a timeout, or several failures in a row, usually means the server cannot be reached
        if (outcome.status === 'timeout' || consecutive_failures >= MAX_CONSECUTIVE_FAILURES) {
            const reason = outcome.status === 'timeout'
                ? 'skipped after a folder of this account timed out'
                : 'skipped after ' + consecutive_failures + ' failures in a row in this account';
            for (const skipped_entry of entries.slice(index + 1)) {
                record_outcome(skipped_entry, { status: reason, recovered_bytes: 0 });
            }
            return;
        }
    }
}

// the largest first
function by_recovered_bytes(first, second) {
    return second.recovered_bytes - first.recovered_bytes;
}

// ends a run with its result, or none when it failed as a whole; the sizes of its scan are out of date then
function end_run(result) {
    run_result = result;
    scan_result.reusable_until = 0;
    phase = 'done';
    stop_requested = false;
    emit_update();
}

// what a run has come to, as its result
function result_of_run() {
    const gains = [...progress.gains.values()].sort(by_recovered_bytes);
    // a run without emptying has emptied nothing
    const emptied = emptying || new_emptying([]);
    return {
        recovered_bytes: recovered_so_far(),
        emptied_bytes: emptied.recovered_bytes,
        emptied_kinds: [...emptied.emptied_kinds],
        emptied_messages: emptied.emptied_messages,
        folder_count: progress.done,
        shrunk_count: gains.length,
        accounts: gains_by_account().sort(by_recovered_bytes),
        top_folders: gains.slice(0, MAX_LISTED_GAINS)
            .map(gain => ({ ...shown_as(gain), recovered_bytes: gain.recovered_bytes })),
        failed: progress.failed.slice(),
        failed_count: progress.failed_count,
        empty_failed_count: emptied.failed_count,
        rescan_failed: emptied.rescan_failed,
        trigger: progress.trigger,
        started_at: progress.started_at,
        finished_at: Date.now(),
        // a stop only counts when it left folders out
        stopped: stop_requested && progress.done < progress.total,
    };
}

// compacts the folders of several accounts at the same time
async function run_compaction() {
    const queue = scan_result.entries_by_account.slice();
    const worker = async () => {
        while (queue.length && !is_stopping()) {
            await process_account(queue.shift());
        }
    };
    await Promise.all(Array.from({ length: Math.min(MAX_PARALLEL_ACCOUNTS, queue.length) }, worker));
}

// scans again, to measure what the emptying recovered and to compact the folders there are then; when that fails, they
// are not known, and the failure is listed
async function rescan_after_emptying(emptied_targets) {
    const before = scan_result;
    try {
        scan_result = await scan_accounts();
        record_emptying_gains(before, scan_result, emptied_targets);
        progress.total = scan_result.folder_count;
    } catch (error) {
        emptying.rescan_failed = true;
        log_failure('scan after emptying failed', error);
        record_failure(
            { account_name: 'all accounts', folder_label: 'all folders' },
            'could not be read after emptying: ' + error_text(error)
        );
    }
}

// empties the chosen folders and scans again, and resolves with whether the compacting follows: a stop, or a scan that
// fails, leaves it out
async function empty_and_rescan() {
    const emptied_targets = await run_emptying();
    if (shut_down) {
        return false;
    }
    await rescan_after_emptying(emptied_targets);
    emptying.active = false;
    if (stop_requested || emptying.rescan_failed) {
        return false;
    }
    phase = 'running';
    emit_update();
    return true;
}

// empties the chosen folders, compacts them all and ends with the result; a shutdown during the emptying ends the run
// without one
async function run() {
    const compacts = !emptying || await empty_and_rescan();
    if (compacts) {
        await run_compaction();
    }
    if (compacts || !shut_down) {
        end_run(result_of_run());
    }
}

/* the state for the popup and the background page */

// the state, as schema.json describes it
function snapshot() {
    return {
        phase,
        busy: BUSY_PHASES.has(phase),
        error: scan_error,
        scan: scan_result && {
            account_count: scan_result.account_count,
            parallel_accounts: Math.min(MAX_PARALLEL_ACCOUNTS, scan_result.account_count),
            folder_count: scan_result.folder_count,
            size_bytes: scan_result.size_bytes,
            recoverable_bytes: scan_result.recoverable_bytes,
            emptiable: scan_result.emptiable,
            overlap_bytes: scan_result.overlap_bytes,
        },
        emptying: emptying && {
            kinds: emptying.kinds.slice(),
            total: emptying.total,
            done: emptying.done,
            emptied_messages: emptying.emptied_messages,
            current: emptying.current.slice(),
            active: emptying.active,
        },
        progress: progress && {
            total: progress.total,
            done: progress.done,
            recovered_bytes: recovered_so_far(),
            current: progress.current.slice(),
            trigger: progress.trigger,
        },
        result: run_result,
    };
}

function cancel_update() {
    clearTimeout(update_timer);
    update_timer = null;
}

function emit_update() {
    cancel_update();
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

/* starting and stopping */

// a failed scan keeps the previous result and reports the error; "ready" is only announced when asked for, so a scan
// made right before a run goes straight from "scanning" to "running"
async function run_scan(announce_ready) {
    phase = 'scanning';
    emit_update();
    try {
        scan_result = await scan_accounts();
        scan_error = null;
    } catch (error) {
        scan_error = error_text(error);
        log_failure('scan failed', error);
    }
    phase = 'ready';
    if (announce_ready) {
        emit_update();
    }
}

// scans for the popup, unless a scan or run is going
async function start_scan() {
    if (shut_down || BUSY_PHASES.has(phase)) {
        return;
    }
    run_result = null;
    progress = null;
    emptying = null;
    await run_scan(true);
}

// the parts of the state a run begins with
function new_progress(trigger) {
    return {
        total: scan_result.folder_count,
        done: 0,
        current: [],
        failed: [],
        failed_count: 0,
        gains: new Map(),
        trigger,
        started_at: Date.now(),
    };
}

function new_emptying(kinds) {
    return {
        kinds,
        emptied_kinds: new Set(),
        total: sum(kinds, kind => scan_result.emptying_targets[kind].length),
        done: 0,
        emptied_messages: 0,
        recovered_bytes: 0,
        failed_count: 0,
        rescan_failed: false,
        current: [],
        active: true,
    };
}

// a run that failed as a whole ends without a result
function abandon_run(error) {
    log_failure('run failed', error);
    if (emptying) {
        emptying.active = false;
    }
    end_run(null);
}

// starts a run, unless a scan or run is going, and returns the state right after
async function start_run(options) {
    if (shut_down || BUSY_PHASES.has(phase)) {
        return snapshot();
    }
    if (!scan_result || scan_error || Date.now() > scan_result.reusable_until) {
        await run_scan(false);
    }
    if (shut_down || scan_error) {
        emit_update();
        return snapshot();
    }
    const kinds = EMPTY_KINDS.filter(kind => options['empty_' + kind] && scan_result.emptying_targets[kind].length);
    stop_requested = false;
    run_result = null;
    progress = new_progress(options.trigger === 'automatic' ? 'automatic' : 'manual');
    emptying = kinds.length ? new_emptying(kinds) : null;
    phase = emptying ? 'emptying' : 'running';
    emit_update();
    // the run begins in a task of its own, so its end is never reported before its start has been answered
    wait(0).then(run).catch(abandon_run);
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

/* the API */

this.compactor = class extends ExtensionCommon.ExtensionAPI {
    onShutdown() {
        // a compaction or emptying already handed to Thunderbird finishes on its own, nothing new is started
        shut_down = true;
        stop_requested = true;
        update_listeners.clear();
        cancel_update();
    }

    getAPI(context) {
        return {
            compactor: {
                async get_state() {
                    return snapshot();
                },

                async scan() {
                    await start_scan();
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
