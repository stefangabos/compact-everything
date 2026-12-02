// the view of a run that has ended: what it recovered, and the folders it could not do

import { empty_kinds_text } from '../../shared/runs.js';
import { element, guarded } from '../dom.js';
import { format_bytes, format_count, format_duration } from '../format.js';
import { fill_list } from '../lists.js';
import { connect_scroll_thumb, show_from_top, update_scroll_box } from '../scroll_box.js';
import { scan } from '../state.js';
import { reload_last_result } from '../stored.js';

// what a run did: what it emptied, on a line of its own, then the folders, how long it took and what got smaller
function run_detail(result) {
    const lines = [];
    if (result.emptied_kinds.length) {
        const emptied = format_count(result.emptied_messages, 'message');
        lines.push('emptied ' + emptied + ' from ' + empty_kinds_text(result.emptied_kinds));
    }
    const shrunk = result.shrunk_count === 0
        ? 'nothing was left to compact'
        : result.shrunk_count.toLocaleString() + ' got smaller';
    const duration = format_duration(result.finished_at - result.started_at);
    lines.push(format_count(result.folder_count, 'folder') + ' processed in ' + duration + ', ' + shrunk);
    return lines.join('\n');
}

function render_total(result) {
    element('done_label').textContent = result.stopped ? 'recovered before stopping' : 'recovered';
    element('done_recovered').textContent = format_bytes(result.recovered_bytes);
    element('done_detail').textContent = run_detail(result);
}

// a list of gains, whose rows are made by the given function, with a name or a folder
function render_gains(id, gains, to_row) {
    element(id + '_block').hidden = gains.length === 0;
    fill_list(element(id), gains.map(gain => ({
        ...to_row(gain),
        value: format_bytes(gain.recovered_bytes),
        amount: gain.recovered_bytes,
    })));
}

// folders that could not be emptied, and a scan after emptying that failed, are listed with the others and counted
// apart in the summary
function failure_summary({ failed_count, empty_failed_count, rescan_failed }) {
    const compact_failed_count = failed_count - empty_failed_count - (rescan_failed ? 1 : 0);
    const parts = [];
    if (rescan_failed) {
        parts.push('the folders could not be read after emptying');
    }
    if (compact_failed_count > 0) {
        parts.push(format_count(compact_failed_count, 'folder') + ' could not be compacted');
    }
    if (empty_failed_count > 0) {
        parts.push(format_count(empty_failed_count, 'folder') + ' could not be emptied');
    }
    return parts.join(', ');
}

// the result lists a limited number of failures; the rest are only counted
function render_failures(result) {
    const rows = result.failed.map(folder => ({ folder, detail: folder.reason }));
    const unlisted = result.failed_count - rows.length;
    if (unlisted > 0) {
        rows.push({ name: '...and ' + unlisted.toLocaleString() + ' more' });
    }
    element('done_failed_block').hidden = result.failed_count === 0;
    element('done_failed_summary').textContent = failure_summary(result);
    fill_list(element('done_failed'), rows);
}

export function render_done({ result }) {
    render_total(result);
    render_gains('done_accounts', result.accounts, account => ({ name: account.name }));
    render_gains('done_folders', result.top_folders, folder => ({ folder }));
    render_failures(result);
}

// the list has no size until its view is shown; the one of another result starts from the top
export function place_failed_list(result) {
    const scroll_box = element('done_failed_scroll');
    const result_id = String(result.finished_at);
    if (scroll_box.dataset.result_id === result_id) {
        update_scroll_box(scroll_box);
    } else {
        scroll_box.dataset.result_id = result_id;
        show_from_top(scroll_box);
    }
}

connect_scroll_thumb(element('done_failed_scroll'));

// a list of failed folders that opens starts from the top, as it has no size while it is closed
element('done_failed_block').addEventListener('toggle', () => show_from_top(element('done_failed_scroll')));

element('rescan_button').addEventListener('click', guarded(async () => {
    await reload_last_result();
    await scan();
}));
