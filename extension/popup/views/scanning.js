// the view of a scan whose numbers are not shown yet, or that failed

import { element, guarded } from '../dom.js';
import { scan, show_state_again } from '../state.js';

// set while "try again" waits for its scan
let retrying = false;

export function render_scanning(state) {
    const failed = state.phase !== 'scanning' && Boolean(state.error);
    element('scanning_label').textContent = failed ? 'could not read your accounts' : 'looking at your accounts';
    element('scanning_label').classList.toggle('error', failed);
    element('scanning_bar').hidden = failed;
    // after "try again", the reason shows once the button has the focus back, so screen readers read it after the button
    const shows_reason = failed && !retrying;
    element('scan_error').hidden = !shows_reason;
    // the same text set again would be read out again by screen readers
    const reason = shows_reason ? state.error : '';
    if (element('scan_error_reason').textContent !== reason) {
        element('scan_error_reason').textContent = reason;
    }
    element('retry_button').hidden = !failed;
}

// the button is hidden during the scan and loses the focus, and gets it back when the scan has failed again
element('retry_button').addEventListener('click', guarded(async () => {
    retrying = true;
    try {
        await scan();
    } finally {
        retrying = false;
        if (document.activeElement === document.body) {
            element('retry_button').focus();
        }
        show_state_again();
    }
}));
