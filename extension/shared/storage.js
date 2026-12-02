// what the add-on keeps in storage, and how it is read and watched:
// - settings: what can be set in the popup, see settings.js
// - schedule_state: since, when the schedule was set, and anchor, the latest slot that was run or null, both timestamps
// - history: the runs of the last twelve months, each with finished_at, started_at, trigger, recovered_bytes,
//   emptied_bytes, emptied_messages, emptied_kinds, folder_count, failed_count and stopped
// - last_result: the latest run, with recovered_bytes, emptied_messages, folder_count, finished_at and stopped
// - update_notice: from and to, the versions of an update whose release notes have not been shown
// - open_notes_after_update: true while an update that was asked for is being installed

// the runs in what was read of the storage, which has none before the first run
export function stored_runs(stored) {
    return Array.isArray(stored.history) ? stored.history : [];
}

export function latest_first(first, second) {
    return second.finished_at - first.finished_at;
}

// calls a listener when any of the given keys changes in storage
export function on_stored_change(keys, listener) {
    messenger.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && keys.some(key => key in changes)) {
            listener();
        }
    });
}
