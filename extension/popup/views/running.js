// the view of a run, while folders are emptied and while they are compacted

import { empty_kinds_text, percent_done } from '../../shared/runs.js';
import { element, guarded } from '../dom.js';
import { format_bytes, format_count, format_duration } from '../format.js';
import { folder_name_parts } from '../lists.js';
import { show_state } from '../state.js';

// the background page compacts the folders of up to this many accounts at once
const max_parallel_accounts = 3;

// a folder that is worked on for longer than this shows for how long
const slow_folder_ms = 20 * 1000;

// the list keeps the room of the most rows the run can have, so the stop button under it stays in place
function render_current(entries, state) {
    const current = element('running_current');
    const rows = state.scan ? Math.min(max_parallel_accounts, state.scan.account_count) : 1;
    current.style.setProperty('--rows', String(Math.max(1, rows)));
    current.replaceChildren();
    for (const entry of entries) {
        const item = document.createElement('li');
        const name = document.createElement('span');
        name.className = 'name';
        name.append(...folder_name_parts(entry));
        const elapsed = document.createElement('span');
        elapsed.className = 'elapsed muted';
        item.append(name, elapsed);
        item.title = name.textContent;
        item.dataset.started_at = entry.started_at || '';
        item.classList.toggle('on_server', Boolean(entry.on_server));
        current.append(item);
    }
    render_elapsed();
}

// the time on the rows of slow folders, and a hint while one of them waits for its server, which answers only once it
// has emptied the folder
function render_elapsed() {
    let waiting = false;
    for (const item of element('running_current').children) {
        const elapsed = Date.now() - Number(item.dataset.started_at);
        const slow = Boolean(item.dataset.started_at) && elapsed >= slow_folder_ms;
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
}, 1000);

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

function render_emptying(state) {
    const emptying = state.emptying;
    const percent = percent_done(emptying);
    element('running_label').textContent = 'emptied so far';
    element('running_recovered').textContent = format_count(emptying.emptied_messages, 'message', 'messages');
    element('running_count').textContent =
        'emptying ' + empty_kinds_text(emptying.kinds) + ': ' +
        emptying.done.toLocaleString() + ' of ' + format_count(emptying.total, 'folder', 'folders');
    render_progress(percent);
    render_current(emptying.current, state);
    render_stop_button(state);
}

function render_compacting(state) {
    const progress = state.progress;
    const percent = percent_done(progress);
    element('running_label').textContent = 'recovered so far';
    element('running_recovered').textContent = format_bytes(progress.recovered_bytes);
    element('running_count').textContent =
        progress.done.toLocaleString() + ' of ' + format_count(progress.total, 'folder', 'folders');
    render_progress(percent);
    render_current(progress.current, state);
    render_stop_button(state);
}

export function render_running(state) {
    if (state.emptying && state.emptying.active) {
        render_emptying(state);
    } else {
        render_compacting(state);
    }
}

element('stop_button').addEventListener('click', guarded(async () => {
    show_state(await messenger.compactor.stop());
}));
