'use strict';

/* global shared */

const busy_phases = shared.busy_phases;

// an update asked for in the popup opens the release notes only when it is installed within this long, so an update
// that waits behind a long run does not open the popup at some random later moment
const NOTES_AFTER_UPDATE_MS = 60 * 1000;

// the schedule is checked this often; a check only compares dates and starts a run when one is due
const SCHEDULE_CHECK_MS = 60 * 1000;

// no automatic run starts this soon after Thunderbird starts or the computer wakes up, so the accounts can connect
// first; a run missed meanwhile happens right after
const SCHEDULE_START_DELAY_MS = 3 * 60 * 1000;

// a gap this much longer than the check interval between two checks means the computer was asleep in between
const SCHEDULE_WAKE_GAP_MS = 3 * SCHEDULE_CHECK_MS;

// a due slot whose run did not start is tried again after this long, then after twice as long each time, up to the
// longest wait
const SCHEDULE_RETRY_FIRST_MS = 15 * 60 * 1000;
const SCHEDULE_RETRY_LONGEST_MS = 4 * 60 * 60 * 1000;

let schedule_quiet_until = Date.now() + SCHEDULE_START_DELAY_MS;
let last_schedule_tick_at = Date.now();
let schedule_retry = { slot: null, at: 0, wait: 0 };
let last_started_slot = null;

let last_saved_finish = null;
let last_badge_text = null;
let last_title = null;
let update_waiting = false;
let update_check_running = false;
let update_asked_at = null;
let reloading = false;
let schedule_check_running = false;

function log_error(error) {
    console.error('compact everything:', error);
}

// toolbar badge shows the percentage while a run is going, first of the emptying and then of the compacting, so
// progress stays visible with the popup closed; the button is only touched when the text actually changes
function update_badge(state) {
    const emptying = busy_phases.has(state.phase) && state.emptying && state.emptying.active ? state.emptying : null;
    const running = !emptying && (state.phase === 'running' || state.phase === 'stopping') && state.progress;
    let badge_text = '';
    let title = shared.label;
    if (emptying) {
        badge_text = shared.percent_done(emptying) + '%';
        title = 'emptying ' + shared.empty_kinds_text(emptying.kinds) + ': ' + emptying.done + ' of ' + emptying.total;
    } else if (running) {
        badge_text = shared.percent_done(state.progress) + '%';
        title = 'compacting folders: ' + state.progress.done + ' of ' + state.progress.total;
    }
    if (badge_text !== last_badge_text) {
        last_badge_text = badge_text;
        messenger.browserAction.setBadgeText({ text: badge_text }).catch(log_error);
    }
    if (title !== last_title) {
        last_title = title;
        messenger.browserAction.setTitle({ title }).catch(log_error);
    }
}

// the result of the last finished run is kept in storage so it survives a restart of Thunderbird, and added to the
// history, which drops runs older than the months it keeps; a history that does not exist yet starts with the last
// result stored before it
async function remember_result(state) {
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

// an update asked for in the popup opens the release notes once the add-on is back; that is stored right before the
// reload, as nothing else survives it
async function reload_for_update() {
    try {
        if (update_asked_at !== null && Date.now() - update_asked_at < NOTES_AFTER_UPDATE_MS) {
            await messenger.storage.local.set({ open_notes_after_update: true });
        }
    } finally {
        messenger.runtime.reload();
    }
}

// a downloaded update of the add-on is installed only while nothing is running, so it never cuts a run short, and not
// before an update check from the popup has reported back; Thunderbird holds the update back for as long as this
// listener exists and the add-on has not reloaded
function install_update_when_idle(state) {
    if (update_waiting && !update_check_running && !reloading && !busy_phases.has(state.phase)) {
        reloading = true;
        reload_for_update().catch(log_error);
    }
}

messenger.runtime.onUpdateAvailable.addListener(() => {
    update_waiting = true;
    messenger.compactor.get_state().then(install_update_when_idle).catch(log_error);
});

// the popup checks for updates through here, so an update found by that check is known to have been asked for
async function check_for_updates() {
    update_check_running = true;
    try {
        const result = await messenger.compactor.check_for_updates();
        if (result.status === 'updating') {
            update_asked_at = Date.now();
        }
        return result;
    } finally {
        update_check_running = false;
        messenger.compactor.get_state().then(install_update_when_idle).catch(log_error);
    }
}

messenger.runtime.onMessage.addListener(message => {
    if (message && message.type === 'check_for_updates') {
        return check_for_updates();
    }
    return false;
});

// the toolbar button can take a moment to come back after the reload, so opening the popup is tried a few times; when
// it does not open, the popup shows the notes the next time it is opened
async function open_popup_for_notes() {
    for (let attempt = 0; attempt < 5; attempt++) {
        if (await messenger.browserAction.openPopup().catch(() => false)) {
            return;
        }
        await new Promise(resolve => setTimeout(resolve, 500));
    }
}

// after an update the popup shows an "updated to" link until the release notes have been opened once; when several
// updates happen before that, the notice keeps the oldest version so the notes cover all of them
messenger.runtime.onInstalled.addListener(({ reason, previousVersion }) => {
    const current_version = messenger.runtime.getManifest().version;
    if (reason !== 'update' || !previousVersion || shared.compare_versions(current_version, previousVersion) <= 0) {
        return;
    }
    messenger.storage.local.get(['update_notice', 'open_notes_after_update'])
        .then(async stored => {
            const from = stored.update_notice ? stored.update_notice.from : previousVersion;
            await messenger.storage.local.set({ update_notice: { from, to: current_version } });
            if (stored.open_notes_after_update) {
                await open_popup_for_notes();
            }
        })
        .catch(log_error);
});

// the label is set explicitly: without one, the button shows its title, which changes to the progress during a run;
// an empty label leaves only the icon, with the title still shown as the tooltip
async function apply_settings() {
    const stored = await messenger.storage.local.get('settings');
    const settings = { ...shared.default_settings, ...stored.settings };
    await messenger.browserAction.setLabel({ label: settings.show_label ? shared.label : '' });
}

messenger.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.settings) {
        apply_settings().catch(log_error);
    }
});

apply_settings().catch(log_error);

messenger.browserAction.setBadgeBackgroundColor({ color: '#2a6ad9' }).catch(log_error);

messenger.compactor.on_update.addListener(state => {
    update_badge(state);
    remember_result(state).catch(log_error);
    install_update_when_idle(state);
});

// stores a slot that was run as the anchor. a schedule changed in the popup while the run was starting keeps its new
// start, without this anchor
async function store_anchor(slot, since) {
    const current = (await messenger.storage.local.get('schedule_state')).schedule_state;
    if (current && current.since === since) {
        await messenger.storage.local.set({ schedule_state: { ...current, anchor: slot } });
    }
}

// starts the automatic run of a due slot, with the schedule's own choices of what to empty; once the run has started,
// the slot is stored as the anchor, so it is never run twice. a run that did not start, as when reading the accounts
// failed, leaves the slot due, and while a run is going or an update waits to be installed the next check tries again
async function check_schedule() {
    if (schedule_check_running || reloading || update_waiting) {
        return;
    }
    // nothing starts while the accounts may still be connecting, or while Thunderbird has no network
    if (Date.now() < schedule_quiet_until || !navigator.onLine) {
        return;
    }
    schedule_check_running = true;
    try {
        const stored = await messenger.storage.local.get(['settings', 'schedule_state']);
        const settings = { ...shared.default_settings, ...stored.settings };
        const schedule = { ...shared.default_settings.schedule, ...settings.schedule };
        if (schedule.frequency === 'off') {
            return;
        }
        let state = stored.schedule_state;
        if (!state || !state.since) {
            state = { since: Date.now(), anchor: null };
            await messenger.storage.local.set({ schedule_state: state });
        }
        const slot = shared.latest_due_slot(schedule, state, Date.now());
        if (slot === null || (slot === schedule_retry.slot && Date.now() < schedule_retry.at)) {
            return;
        }
        // a slot that was run and is still due has no stored anchor, as when the disk was full
        if (slot === last_started_slot) {
            await store_anchor(slot, state.since);
            return;
        }
        const run_state = await messenger.compactor.get_state();
        if (busy_phases.has(run_state.phase)) {
            return;
        }
        const started = await messenger.compactor.start({
            empty_trash: schedule.empty_trash,
            empty_junk: schedule.empty_junk,
            trigger: 'automatic',
        });
        // a run that did not start, while nothing else is running either, waits longer before each new try; a
        // manual run that began meanwhile only delays the slot until it ends
        if (!busy_phases.has(started.phase)) {
            const wait = slot === schedule_retry.slot
                ? Math.min(schedule_retry.wait * 2, SCHEDULE_RETRY_LONGEST_MS)
                : SCHEDULE_RETRY_FIRST_MS;
            schedule_retry = { slot, at: Date.now() + wait, wait };
        } else {
            schedule_retry = { slot: null, at: 0, wait: 0 };
        }
        if (started.progress && started.progress.trigger === 'automatic' && busy_phases.has(started.phase)) {
            last_started_slot = slot;
            await store_anchor(slot, state.since);
        }
    } finally {
        schedule_check_running = false;
    }
}

// timers do not run while the computer sleeps, so the first check after waking up comes long after the one before
// it, and starts the same delay as a start of Thunderbird
setInterval(() => {
    const now = Date.now();
    if (now - last_schedule_tick_at > SCHEDULE_WAKE_GAP_MS) {
        schedule_quiet_until = now + SCHEDULE_START_DELAY_MS;
    }
    last_schedule_tick_at = now;
    check_schedule().catch(log_error);
}, SCHEDULE_CHECK_MS);
