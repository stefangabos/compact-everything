// the view before a run: what it can recover, what it empties and the button that starts it

import { shared } from '../../shared.js';
import { format_date } from '../dates.js';
import { element, guarded } from '../dom.js';
import { format_bytes, format_count } from '../format.js';
import { current_state, show_state } from '../state.js';
import { change_settings, last_result, settings, store_settings } from '../stored.js';

function chosen_empty_kinds() {
    return shared.empty_kinds.filter(kind => settings['empty_' + kind]);
}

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

// the options stay available at 0 messages, as the count of a folder Thunderbird has not indexed yet can be behind
export function render_ready(state) {
    const scan = state.scan;
    const chosen = chosen_empty_kinds();
    let estimate = scan ? scan.recoverable_bytes : 0;
    for (const kind of shared.empty_kinds) {
        const empty = scan ? scan.empty[kind] : { message_count: 0, bytes: 0 };
        const checkbox = element('empty_' + kind + '_option');
        checkbox.checked = chosen.includes(kind);
        // a run is started with what is chosen at the click
        checkbox.disabled = starting;
        element('empty_' + kind + '_count').textContent = format_count(empty.message_count, 'message', 'messages');
        if (chosen.includes(kind)) {
            estimate += empty.bytes;
        }
    }
    element('ready_estimate').textContent = format_bytes(estimate);

    const start_button = element('start_button');
    start_button.textContent = chosen.length
        ? 'empty ' + shared.empty_kinds_text(chosen) + ', then compact'
        : 'compact all folders';
    const refreshing = state.phase === 'scanning';
    element('view_ready').classList.toggle('refreshing', refreshing);
    set_start_disabled(refreshing || starting || !scan || (scan.folder_count === 0 && chosen.length === 0));

    // a scan that failed leaves the numbers of the one before it
    const failed = !refreshing && Boolean(state.error);
    const error_text = failed ? 'could not read your accounts, the numbers may be out of date: ' + state.error : '';
    element('ready_error').hidden = !failed;
    // the same text set again would be read out again by screen readers
    if (element('ready_error').textContent !== error_text) {
        element('ready_error').textContent = error_text;
    }

    const last_run = element('last_run');
    if (last_result) {
        last_run.hidden = false;
        last_run.textContent =
            'last run ' + format_date(last_result.finished_at) + ' - ' +
            format_bytes(last_result.recovered_bytes) + ' recovered' +
            (last_result.emptied_messages
                ? ', ' + format_count(last_result.emptied_messages, 'message', 'messages') + ' emptied'
                : '') +
            (last_result.stopped ? ' (stopped early)' : '');
    } else {
        last_run.hidden = true;
    }
}

element('start_button').addEventListener('click', guarded(async () => {
    const chosen = chosen_empty_kinds();
    let state = null;
    starting = true;
    show_state(current_state());
    try {
        state = await messenger.compactor.start({
            empty_trash: chosen.includes('trash'),
            empty_junk: chosen.includes('junk'),
        });
    } finally {
        starting = false;
        show_state(state || current_state());
    }
}));

// the choice of what to empty is kept with the other settings, so it is the same the next time the popup opens
for (const kind of shared.empty_kinds) {
    element('empty_' + kind + '_option').addEventListener('change', guarded(async event => {
        change_settings({ ['empty_' + kind]: event.target.checked });
        show_state(current_state());
        await store_settings();
    }));
}
