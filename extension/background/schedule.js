// the automatic runs

import { log_error } from '../shared/log.js';
import { latest_due_slot, new_schedule_state } from '../shared/schedule.js';
import { with_defaults } from '../shared/settings.js';
import { is_update_near } from './updates.js';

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

// a slot whose run did not start, when it is tried again and how long was waited the last time, while there is none
const NO_RETRY = { slot: null, at: 0, wait_ms: 0 };

let quiet_until = Date.now() + SCHEDULE_START_DELAY_MS;
let last_tick_at = Date.now();
let retry = NO_RETRY;
let last_started_slot = null;
let check_running = false;

// stores a slot that was run as the anchor. a schedule changed in the popup while the run was starting keeps its new
// start, without this anchor
async function store_anchor(slot, since) {
    const current = (await messenger.storage.local.get('schedule_state')).schedule_state;
    if (current && current.since === since) {
        await messenger.storage.local.set({ schedule_state: { ...current, anchor: slot } });
    }
}

// starts the automatic run of a slot, with the schedule's own choices of what to empty; once the run has started, the
// slot is stored as the anchor, so it is never run twice. a run that did not start, as when reading the accounts
// failed, leaves the slot due
async function start_run(slot, schedule, since) {
    const started = await messenger.compactor.start({
        empty_trash: schedule.empty_trash,
        empty_junk: schedule.empty_junk,
        trigger: 'automatic',
    });
    // a run that did not start, while nothing else is running either, waits longer before each new try; a manual run
    // that began meanwhile only delays the slot until it ends
    if (!started.busy) {
        const wait_ms = slot === retry.slot
            ? Math.min(retry.wait_ms * 2, SCHEDULE_RETRY_LONGEST_MS)
            : SCHEDULE_RETRY_FIRST_MS;
        retry = { slot, at: Date.now() + wait_ms, wait_ms };
        return;
    }
    retry = NO_RETRY;
    if (started.progress && started.progress.trigger === 'automatic') {
        last_started_slot = slot;
        await store_anchor(slot, since);
    }
}

// runs the slot that is due, if there is one; while a run is going or an update waits to be installed the next check
// tries again
async function check_schedule() {
    if (check_running || is_update_near()) {
        return;
    }
    // nothing starts while the accounts may still be connecting, or while Thunderbird has no network
    if (Date.now() < quiet_until || !navigator.onLine) {
        return;
    }
    check_running = true;
    try {
        const stored = await messenger.storage.local.get(['settings', 'schedule_state']);
        const { schedule } = with_defaults(stored.settings);
        if (schedule.frequency === 'off') {
            return;
        }
        let state = stored.schedule_state;
        if (!state || !state.since) {
            state = new_schedule_state(Date.now());
            await messenger.storage.local.set({ schedule_state: state });
        }
        const slot = latest_due_slot(schedule, state, Date.now());
        if (slot === null || (slot === retry.slot && Date.now() < retry.at)) {
            return;
        }
        // a slot that was run and is still due has no stored anchor, as when the disk was full
        if (slot === last_started_slot) {
            await store_anchor(slot, state.since);
            return;
        }
        const run_state = await messenger.compactor.get_state();
        if (!run_state.busy) {
            await start_run(slot, schedule, state.since);
        }
    } finally {
        check_running = false;
    }
}

// timers do not run while the computer sleeps, so the first check after waking up comes long after the one before it,
// and starts the same delay as a start of Thunderbird
setInterval(() => {
    const now = Date.now();
    if (now - last_tick_at > SCHEDULE_WAKE_GAP_MS) {
        quiet_until = now + SCHEDULE_START_DELAY_MS;
    }
    last_tick_at = now;
    check_schedule().catch(log_error);
}, SCHEDULE_CHECK_MS);
