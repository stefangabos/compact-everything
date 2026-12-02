// the view of a scan whose numbers are not shown yet, or that failed

import { element, guarded } from '../dom.js';
import { scan } from '../state.js';

export function render_scanning(state) {
    const failed = state.phase !== 'scanning' && Boolean(state.error);
    element('scanning_label').textContent = failed ? 'could not read your accounts' : 'looking at your accounts';
    element('scanning_label').classList.toggle('error', failed);
    element('scanning_bar').hidden = failed;
    element('scan_error').hidden = !failed;
    // the same text set again would be read out again by screen readers
    const reason = failed ? state.error : '';
    if (element('scan_error_reason').textContent !== reason) {
        element('scan_error_reason').textContent = reason;
    }
    element('retry_button').hidden = !failed;
}

// the button is hidden during the scan and loses the focus, and gets it back when the scan has failed again
element('retry_button').addEventListener('click', guarded(async () => {
    await scan();
    if (document.activeElement === document.body) {
        element('retry_button').focus();
    }
}));
