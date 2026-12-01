// the view of a scan that has no numbers yet, or that failed

import { element, guarded } from '../dom.js';
import { scan } from '../state.js';

export function render_scanning(state) {
    const failed = state.phase !== 'scanning' && Boolean(state.error);
    element('scanning_label').textContent = failed ? 'could not read your accounts' : 'looking at your accounts';
    element('scanning_label').classList.toggle('error', failed);
    element('scanning_bar').hidden = failed;
    element('scan_error').hidden = !failed;
    element('scan_error').textContent = failed ? state.error : '';
    element('retry_button').hidden = !failed;
}

element('retry_button').addEventListener('click', guarded(scan));
