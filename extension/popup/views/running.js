// the view of a run, while folders are emptied and while they are compacted

import { empty_kinds_text, percent_done, running_part } from '../../shared/runs.js';
import { create, element, guarded } from '../dom.js';
import { format_bytes, format_count, format_duration } from '../format.js';
import { folder_name_parts } from '../lists.js';
import { show_state } from '../state.js';

// a folder that is worked on for longer than this shows for how long
const SLOW_FOLDER_MS = 20 * 1000;

// how often the time on the rows of slow folders goes on
const ELAPSED_TICK_MS = 1000;

// the list keeps the room of the most rows the run can have, so the stop button under it stays in place
function render_current(entries, parallel_accounts) {
    const current = element('running_current');
    current.style.setProperty('--rows', String(Math.max(1, parallel_accounts)));
    current.replaceChildren(...entries.map(entry => {
        const name = create('span', 'name', ...folder_name_parts(entry));
        const item = create('li', entry.on_server ? 'on_server' : '', name, create('span', 'elapsed muted'));
        item.title = name.textContent;
        item.dataset.started_at = entry.started_at;
        return item;
    }));
    render_elapsed();
}

// the time on the rows of slow folders, and a hint while one of them waits for its server, which answers only once it
// has emptied the folder
function render_elapsed() {
    let waiting = false;
    for (const item of element('running_current').children) {
        const elapsed = Date.now() - Number(item.dataset.started_at);
        const slow = elapsed >= SLOW_FOLDER_MS;
        item.querySelector('.elapsed').textContent = slow ? format_duration(elapsed) : '';
        waiting = waiting || (slow && item.classList.contains('on_server'));
    }
    element('running_hint').textContent = waiting
        ? 'waiting for the server, which can take a few minutes; safe to close this popup'
        : 'safe to close this popup, the work goes on and the toolbar button shows the progress';
}

setInterval(() => {
    if (!element('view_running').hidden) {
        render_elapsed();
    }
}, ELAPSED_TICK_MS);

function render_stop_button(state) {
    const stop_button = element('stop_button');
    stop_button.disabled = state.phase === 'stopping';
    stop_button.textContent = state.phase === 'stopping' ? 'stopping after the current folders...' : 'stop';
}

// the share of the work that is done, on the bar and for screen readers
function render_progress(percent) {
    element('running_bar').style.width = percent + '%';
    element('running_percent').textContent = percent + '%';
    element('running_progress').setAttribute('aria-valuenow', String(percent));
    element('running_progress').setAttribute('aria-valuetext', percent + '%, ' + element('running_count').textContent);
}

function count_of(work) {
    return work.done.toLocaleString() + ' of ' + format_count(work.total, 'folder');
}

function render_emptying(emptying) {
    element('running_label').textContent = 'emptied so far';
    element('running_recovered').textContent = format_count(emptying.emptied_messages, 'message');
    element('running_count').textContent = 'emptying ' + empty_kinds_text(emptying.kinds) + ': ' + count_of(emptying);
}

function render_compacting(progress) {
    element('running_label').textContent = 'recovered so far';
    element('running_recovered').textContent = format_bytes(progress.recovered_bytes);
    element('running_count').textContent = count_of(progress);
}

export function render_running(state) {
    const { is_emptying, work } = running_part(state);
    if (is_emptying) {
        render_emptying(work);
    } else {
        render_compacting(work);
    }
    render_progress(percent_done(work));
    render_current(work.current, state.scan.parallel_accounts);
    render_stop_button(state);
}

element('stop_button').addEventListener('click', guarded(async () => {
    show_state(await messenger.compactor.stop());
}));
