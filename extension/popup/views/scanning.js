// the view of a scan whose numbers are not shown yet, or that failed

import { element, guarded, set_read_out_text } from '../dom.js';
import { scan, show_state_again } from '../state.js';

// how many scans of "try again" are being waited for
let retry_count = 0;

export function render_scanning(state) {
    const failed = state.phase !== 'scanning' && Boolean(state.error);
    element('scanning_label').textContent = failed ? 'could not read your accounts' : 'looking at your accounts';
    element('scanning_label').classList.toggle('error', failed);
    element('scanning_bar').hidden = failed;
    // after "try again", the reason shows once the button has the focus back, so screen readers read it after it
    const shows_reason = failed && retry_count === 0;
    element('scan_error').hidden = !shows_reason;
    set_read_out_text('scan_error_reason', shows_reason ? state.error : '');
    element('retry_button').hidden = !failed;
}

// the button is hidden during the scan and loses the focus, and gets it back when the scan has failed again
element('retry_button').addEventListener('click', guarded(async () => {
    retry_count++;
    try {
        await scan();
    } finally {
        retry_count--;
        if (document.activeElement === document.body) {
            element('retry_button').focus();
        }
        show_state_again();
    }
}));
