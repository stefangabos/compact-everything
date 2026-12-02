// the results of the runs that have ended, kept in storage

import { log_error } from '../shared/log.js';

// the history keeps the runs of the last 12 calendar months, the current one included
const HISTORY_MONTHS = 12;

// a result that cannot be stored, as when the disk is full, is tried again this often, up to this many times
const RETRY_MS = 60 * 1000;
const RETRY_COUNT = 60;

let last_remembered_at = null;

// results are stored one after the other, as each reads the history, adds to it and writes it back
let storing = Promise.resolve();

// the start of the oldest month the history keeps
function history_start() {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth() - (HISTORY_MONTHS - 1), 1).getTime();
}

// the result of a run is kept as the last one, so it survives a restart of Thunderbird, and added to the history, which
// drops runs older than the months it keeps; a history that does not exist yet starts with the last result before it
async function store_result(result) {
    const stored = await messenger.storage.local.get(['history', 'last_result']);
    let history = stored.history;
    if (!Array.isArray(history)) {
        history = stored.last_result ? [{ trigger: 'manual', ...stored.last_result }] : [];
    }
    history.push({
        finished_at: result.finished_at,
        started_at: result.started_at,
        trigger: result.trigger,
        recovered_bytes: result.recovered_bytes,
        emptied_bytes: result.emptied_bytes,
        emptied_messages: result.emptied_messages,
        emptied_kinds: result.emptied_kinds,
        folder_count: result.folder_count,
        failed_count: result.failed_count,
        stopped: result.stopped,
    });
    const oldest = history_start();
    const values = { history: history.filter(entry => entry.finished_at >= oldest) };
    // a result that was tried again can come after the one of a later run
    if (!stored.last_result || stored.last_result.finished_at < result.finished_at) {
        values.last_result = {
            recovered_bytes: result.recovered_bytes,
            emptied_messages: result.emptied_messages,
            folder_count: result.folder_count,
            finished_at: result.finished_at,
            stopped: result.stopped,
        };
    }
    await messenger.storage.local.set(values);
}

async function store_or_retry(result, retries_left) {
    const stored = storing.then(() => store_result(result));
    storing = stored.catch(() => {});
    try {
        await stored;
    } catch (error) {
        log_error(error);
        if (retries_left > 0) {
            setTimeout(store_or_retry, RETRY_MS, result, retries_left - 1);
        }
    }
}

// keeps the result of a run that has ended, once
export async function remember_result(state) {
    if (state.phase === 'done' && state.result && state.result.finished_at !== last_remembered_at) {
        last_remembered_at = state.result.finished_at;
        await store_or_retry(state.result, RETRY_COUNT);
    }
}
