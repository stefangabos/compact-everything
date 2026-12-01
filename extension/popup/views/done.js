// the view of a run that has ended: what it recovered, and the folders it could not do

import { empty_kinds_text } from '../../shared/runs.js';
import { element, guarded } from '../dom.js';
import { format_bytes, format_count, format_duration } from '../format.js';
import { fill_list } from '../lists.js';
import { add_scroll_thumb, show_from_top, update_scroll_box } from '../scroll_box.js';
import { scan } from '../state.js';
import { reload_last_result } from '../stored.js';

export function render_done(state) {
    const result = state.result;
    element('done_label').textContent = result.stopped ? 'recovered before stopping' : 'recovered';
    element('done_recovered').textContent = format_bytes(result.recovered_bytes);

    const emptied_kinds = result.emptied_kinds || [];
    element('done_detail').textContent =
        (emptied_kinds.length
            ? 'emptied ' + format_count(result.emptied_messages, 'message', 'messages') + ' from ' +
              empty_kinds_text(emptied_kinds) + '\n'
            : '') +
        format_count(result.folder_count, 'folder', 'folders') + ' processed in ' +
        format_duration(result.finished_at - result.started_at) + ', ' +
        (result.shrunk_count === 0
            ? 'nothing was left to compact'
            : result.shrunk_count.toLocaleString() + ' got smaller');

    element('done_accounts_block').hidden = result.accounts.length === 0;
    fill_list(
        element('done_accounts'),
        result.accounts.map(account => ({
            name: account.name,
            value: format_bytes(account.recovered_bytes),
            amount: account.recovered_bytes,
        })),
        true
    );

    element('done_folders_block').hidden = result.top_folders.length === 0;
    fill_list(
        element('done_folders'),
        result.top_folders.map(folder => ({
            folder,
            value: format_bytes(folder.recovered_bytes),
            amount: folder.recovered_bytes,
        })),
        true
    );

    // the result lists a limited number of failures; the rest are only counted
    const failed_count = result.failed_count || 0;
    const failed_rows = result.failed.map(folder => ({
        folder,
        detail: folder.reason,
    }));
    if (failed_count > result.failed.length) {
        failed_rows.push({ name: '...and ' + (failed_count - result.failed.length).toLocaleString() + ' more' });
    }
    // folders that could not be emptied, and a scan after emptying that failed, are listed with the others and counted
    // apart in the summary
    const empty_failed_count = result.empty_failed_count || 0;
    const compact_failed_count = failed_count - empty_failed_count - (result.rescan_failed ? 1 : 0);
    const failure_parts = [];
    if (result.rescan_failed) {
        failure_parts.push('the folders could not be read after emptying');
    }
    if (compact_failed_count > 0) {
        failure_parts.push(format_count(compact_failed_count, 'folder', 'folders') + ' could not be compacted');
    }
    if (empty_failed_count > 0) {
        failure_parts.push(format_count(empty_failed_count, 'folder', 'folders') + ' could not be emptied');
    }
    element('done_failed_block').hidden = failed_count === 0;
    element('done_failed_summary').textContent = failure_parts.join(', ');
    fill_list(element('done_failed'), failed_rows, false);
}

// the list has no size until its view is shown; the one of another result starts from the top
export function show_failed_list(result) {
    const scroll_box = element('done_failed_scroll');
    const result_id = String(result.finished_at);
    if (scroll_box.dataset.result_id === result_id) {
        update_scroll_box(scroll_box);
    } else {
        scroll_box.dataset.result_id = result_id;
        show_from_top(scroll_box);
    }
}

add_scroll_thumb(element('done_failed_scroll'));

// the list has no size until it is opened either
element('done_failed_block').addEventListener('toggle', () => show_from_top(element('done_failed_scroll')));

element('rescan_button').addEventListener('click', guarded(async () => {
    await reload_last_result();
    await scan();
}));
