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
        const item = create('li', '', name, create('span', 'elapsed muted'));
        item.title = name.textContent;
        item.dataset.started_at = entry.started_at;
        if (entry.on_server) {
            item.dataset.on_server = 'true';
        }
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
        waiting = waiting || (slow && 'on_server' in item.dataset);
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
function render_progress(percent, count) {
    element('running_bar').style.width = percent + '%';
    element('running_percent').textContent = percent + '%';
    element('running_progress').setAttribute('aria-valuenow', String(percent));
    element('running_progress').setAttribute('aria-valuetext', percent + '%, ' + count);
}

// what the emptying has emptied so far and the compacting has recovered, and how many of their folders are done
function work_texts({ is_emptying, work }) {
    const count = work.done.toLocaleString() + ' of ' + format_count(work.total, 'folder');
    if (is_emptying) {
        const figure = format_count(work.emptied_messages, 'message');
        return { label: 'emptied so far', figure, count: 'emptying ' + empty_kinds_text(work.kinds) + ': ' + count };
    }
    return { label: 'recovered so far', figure: format_bytes(work.recovered_bytes), count };
}

export function render_running(state) {
    const part = running_part(state);
    const { label, figure, count } = work_texts(part);
    element('running_label').textContent = label;
    element('running_recovered').textContent = figure;
    element('running_count').textContent = count;
    render_progress(percent_done(part.work), count);
    render_current(part.work.current, state.scan.parallel_accounts);
    render_stop_button(state);
}

element('stop_button').addEventListener('click', guarded(async () => {
    show_state(await messenger.compactor.stop());
}));
