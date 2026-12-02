// the view before a run: what it can recover, what it empties and the button that starts it

import { EMPTY_KINDS, empty_kinds_text } from '../../shared/runs.js';
import { format_date } from '../dates.js';
import { element, guarded } from '../dom.js';
import { format_bytes, format_count } from '../format.js';
import { show_state, show_state_again } from '../state.js';
import { change_settings, current_last_result, current_settings, store_settings } from '../stored.js';

// set from the click on the start button until the run has started or has failed to
let starting = false;

let start_lost_focus = false;

// a disabled button loses the focus, and gets it back once it is enabled, unless the focus has gone elsewhere
function set_start_disabled(disabled) {
    const start_button = element('start_button');
    if (disabled) {
        start_lost_focus = start_lost_focus || document.activeElement === start_button;
        start_button.disabled = true;
        return;
    }
    start_button.disabled = false;
    if (start_lost_focus && document.activeElement === document.body) {
        start_button.focus();
    }
    start_lost_focus = false;
}

// what can be emptied, and the estimate with what is chosen of it; the options stay available at 0 messages, as the
// count of a folder Thunderbird has not indexed yet can be behind
function render_options(scan, chosen) {
    // what both kinds count is recovered once
    let estimate = scan.recoverable_bytes - (chosen.length > 1 ? scan.overlap_bytes : 0);
    for (const kind of EMPTY_KINDS) {
        const { message_count, bytes } = scan.emptiable[kind];
        const checkbox = element('empty_' + kind + '_option');
        checkbox.checked = chosen.includes(kind);
        // a run is started with what is chosen at the click
        checkbox.disabled = starting;
        element('empty_' + kind + '_count').textContent = format_count(message_count, 'message');
        if (chosen.includes(kind)) {
            estimate += bytes;
        }
    }
    element('ready_estimate').textContent = format_bytes(estimate);
}

function render_start_button(scan, chosen, refreshing) {
    element('start_button').textContent = chosen.length
        ? 'empty ' + empty_kinds_text(chosen) + ', then compact'
        : 'compact all folders';
    set_start_disabled(refreshing || starting || (scan.folder_count === 0 && chosen.length === 0));
}

// a scan that failed leaves the numbers of the one before it
function render_error(error) {
    const text = error ? 'could not read your accounts, the numbers may be out of date: ' + error : '';
    element('ready_error').hidden = !error;
    // the same text set again would be read out again by screen readers
    if (element('ready_error').textContent !== text) {
        element('ready_error').textContent = text;
    }
}

function last_run_text({ finished_at, recovered_bytes, emptied_messages, stopped }) {
    const parts = ['last run ' + format_date(finished_at) + ' - ' + format_bytes(recovered_bytes) + ' recovered'];
    if (emptied_messages) {
        parts.push(format_count(emptied_messages, 'message') + ' emptied');
    }
    return parts.join(', ') + (stopped ? ' (stopped early)' : '');
}

function render_last_run() {
    const last_result = current_last_result();
    element('last_run').hidden = !last_result;
    if (last_result) {
        element('last_run').textContent = last_run_text(last_result);
    }
}

export function render_ready({ phase, scan, error }) {
    const settings = current_settings();
    const chosen = EMPTY_KINDS.filter(kind => settings['empty_' + kind]);
    const refreshing = phase === 'scanning';
    element('view_ready').classList.toggle('refreshing', refreshing);
    render_options(scan, chosen);
    render_start_button(scan, chosen, refreshing);
    render_error(refreshing ? null : error);
    render_last_run();
}

element('start_button').addEventListener('click', guarded(async () => {
    const { empty_trash, empty_junk } = current_settings();
    starting = true;
    show_state_again();
    try {
        show_state(await messenger.compactor.start({ empty_trash, empty_junk }));
    } finally {
        starting = false;
        show_state_again();
    }
}));

// the choice of what to empty is kept with the other settings, so it is the same the next time the popup opens
for (const kind of EMPTY_KINDS) {
    element('empty_' + kind + '_option').addEventListener('change', guarded(async event => {
        change_settings({ ['empty_' + kind]: event.target.checked });
        show_state_again();
        await store_settings();
    }));
}
