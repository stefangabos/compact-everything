// the results of the runs that have ended, kept in storage

import { shared } from '../shared.js';

let last_saved_finish = null;

// the result of the last finished run is kept in storage so it survives a restart of Thunderbird, and added to the
// history, which drops runs older than the months it keeps; a history that does not exist yet starts with the last
// result stored before it
export async function remember_result(state) {
    if (state.phase !== 'done' || !state.result || state.result.finished_at === last_saved_finish) {
        return;
    }
    const result = state.result;
    last_saved_finish = result.finished_at;
    const stored = await messenger.storage.local.get(['history', 'last_result']);
    let history = stored.history;
    if (!Array.isArray(history)) {
        history = stored.last_result ? [{ trigger: 'manual', ...stored.last_result }] : [];
    }
    history.push({
        finished_at: result.finished_at,
        started_at: result.started_at,
        trigger: result.trigger || 'manual',
        recovered_bytes: result.recovered_bytes,
        emptied_bytes: result.emptied_bytes || 0,
        emptied_messages: result.emptied_messages || 0,
        emptied_kinds: result.emptied_kinds || [],
        folder_count: result.folder_count,
        failed_count: result.failed_count || 0,
        stopped: result.stopped,
    });
    const history_start = shared.history_start(Date.now());
    await messenger.storage.local.set({
        last_result: {
            recovered_bytes: result.recovered_bytes,
            emptied_messages: result.emptied_messages,
            folder_count: result.folder_count,
            finished_at: result.finished_at,
            stopped: result.stopped,
        },
        history: history.filter(entry => entry.finished_at >= history_start),
    });
}
