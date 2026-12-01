// updates of the add-on: when they are installed, and what shows after one

import { compare_versions } from '../shared/add_on.js';
import { log_error } from '../shared/log.js';
import { wait } from '../shared/wait.js';

// an update asked for in the popup opens the release notes only when it is installed within this long, so an update
// that waits behind a long run does not open the popup at some random later moment
const NOTES_AFTER_UPDATE_MS = 60 * 1000;

// the toolbar button can take a moment to come back after a reload
const OPEN_POPUP_ATTEMPTS = 5;
const OPEN_POPUP_RETRY_MS = 500;

let update_waiting = false;
let update_check_running = false;
let update_asked_at = null;
let reloading = false;

// a run that starts would be cut short by an update that is about to be installed
export function is_update_near() {
    return reloading || update_waiting;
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
export function install_update_when_idle(state) {
    if (update_waiting && !update_check_running && !reloading && !state.busy) {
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
        const result = await messenger.add_on_updates.check();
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

// opens the popup, which shows the release notes then; when it does not open, it shows them the next time
async function open_popup_for_notes() {
    for (let attempt = 0; attempt < OPEN_POPUP_ATTEMPTS; attempt++) {
        if (await messenger.browserAction.openPopup().catch(() => false)) {
            return;
        }
        await wait(OPEN_POPUP_RETRY_MS);
    }
}

// after an update the popup shows an "updated to" pill until the release notes have been opened once; when several
// updates happen before that, the notice keeps the oldest version so the notes cover all of them
messenger.runtime.onInstalled.addListener(({ reason, previousVersion }) => {
    const current_version = messenger.runtime.getManifest().version;
    if (reason !== 'update' || !previousVersion || compare_versions(current_version, previousVersion) <= 0) {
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
