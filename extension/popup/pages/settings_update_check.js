// the check for updates on the settings page

import { wait } from '../../shared/wait.js';
import { element, guarded } from '../dom.js';
import { current_state } from '../state.js';

// how long the result of a check shows: that there is no update, or anything else, which takes longer to read
const LATEST_SHOWN_MS = 2 * 1000;
const OTHER_SHOWN_MS = 4 * 1000;

let update_check_running = false;

// the button shows the status of a check in its own place; status text is greyed out, does not react to clicks, is left
// out of the tab order and is marked disabled for screen readers, which read each change out through aria-live
function show_check_status(text, is_status) {
    const button = element('check_updates_button');
    button.textContent = text;
    button.title = is_status ? text : '';
    button.classList.toggle('status', is_status);
    if (is_status) {
        button.setAttribute('aria-disabled', 'true');
        button.setAttribute('tabindex', '-1');
    } else {
        button.removeAttribute('aria-disabled');
        button.removeAttribute('tabindex');
    }
}

// the answer of the background page, or an error when there is none
async function check_for_updates() {
    try {
        const result = await messenger.runtime.sendMessage({ type: 'check_for_updates' });
        return result || { status: 'error', reason: 'the check did not answer' };
    } catch (error) {
        return { status: 'error', reason: error.message || String(error) };
    }
}

function check_text(result) {
    if (result.status === 'updating') {
        const state = current_state();
        return 'updating to ' + result.version + (state && state.busy ? ' after the current run' : '...');
    }
    return result.status === 'latest' ? 'you have the latest version' : result.reason;
}

// the check goes through the background page, which reloads the add-on once a found update is installed; the popup
// closes with it and opens again on the release notes. every result shows for a moment before the button is back, also
// an update that waits for the current run to end
element('check_updates_button').addEventListener('click', guarded(async () => {
    if (update_check_running) {
        return;
    }
    update_check_running = true;
    show_check_status('checking for updates...', true);
    try {
        const result = await check_for_updates();
        show_check_status(check_text(result), true);
        await wait(result.status === 'latest' ? LATEST_SHOWN_MS : OTHER_SHOWN_MS);
    } finally {
        show_check_status('check for updates', false);
        update_check_running = false;
    }
}));
