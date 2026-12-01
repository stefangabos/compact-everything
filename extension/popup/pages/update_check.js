// the check for updates on the settings page

import { BUSY_PHASES } from '../../shared/runs.js';
import { element, guarded } from '../dom.js';
import { current_state } from '../state.js';

let update_check_busy = false;

// the link shows the status of a check in its own place; status text is greyed out, does not react to clicks, is left
// out of the tab order and is marked disabled for screen readers, which read each change out through aria-live
function set_update_link(text, is_status) {
    const link = element('check_updates_link');
    link.textContent = text;
    link.title = is_status ? text : '';
    link.classList.toggle('status', is_status);
    if (is_status) {
        link.setAttribute('aria-disabled', 'true');
        link.setAttribute('tabindex', '-1');
    } else {
        link.removeAttribute('aria-disabled');
        link.removeAttribute('tabindex');
    }
}

function wait(milliseconds) {
    return new Promise(resolve => setTimeout(resolve, milliseconds));
}

// the check goes through the background page, which reloads the add-on once a found update is installed; the popup
// closes with it and opens again on the release notes. every result shows for a moment before the link is back, also
// an update that waits for the current run to end
element('check_updates_link').addEventListener('click', guarded(async () => {
    if (update_check_busy) {
        return;
    }
    update_check_busy = true;
    set_update_link('checking for updates...', true);
    let result;
    try {
        result = await messenger.runtime.sendMessage({ type: 'check_for_updates' });
    } catch (error) {
        result = { status: 'error', reason: error.message || String(error) };
    }
    if (result.status === 'updating') {
        const state = current_state();
        const busy = state && BUSY_PHASES.has(state.phase);
        set_update_link('updating to ' + result.version + (busy ? ' after the current run' : '...'), true);
    } else {
        set_update_link(result.status === 'latest' ? 'you have the latest version' : result.reason, true);
    }
    await wait(result.status === 'latest' ? 2000 : 4000);
    set_update_link('check for updates', false);
    update_check_busy = false;
}));
