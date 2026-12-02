// the view the state calls for, which a page can cover

import { element } from './dom.js';
import { format_bytes, format_count } from './format.js';
import { is_page_open } from './pages.js';
import { on_state } from './state.js';
import { show_state_view } from './views.js';
import { render_done, place_failed_list } from './views/done.js';
import { render_ready } from './views/ready.js';
import { render_running } from './views/running.js';
import { render_scanning } from './views/scanning.js';

const RENDERERS = {
    scanning: render_scanning,
    ready: render_ready,
    running: render_running,
    done: render_done,
};

// what a view does once it is shown and has its size
const AFTER_SHOWN = {
    done: state => place_failed_list(state.result),
};

let state_view = null;

// the ready view stays during a rescan, with its numbers until the new ones are in; any other scan shows no numbers
function view_for(state) {
    if (state.phase === 'emptying' || state.phase === 'running' || state.phase === 'stopping') {
        return 'running';
    }
    if (state.phase === 'done' && state.result) {
        return 'done';
    }
    return state.scan && (state.phase !== 'scanning' || state_view === 'ready') ? 'ready' : 'scanning';
}

function render_summary(state) {
    const scan = state.scan;
    if (!scan) {
        // a space that keeps the height of the line, as a plain one does not
        element('summary').textContent = '\u00a0';
        return;
    }
    // after a run the size on disk is the scanned size minus what compacting recovered; the scan made after emptying
    // already leaves out what emptying recovered
    const recovered = state.phase === 'done' && state.result
        ? state.result.recovered_bytes - state.result.emptied_bytes
        : 0;
    element('summary').textContent =
        format_count(scan.account_count, 'account') + ', ' +
        format_count(scan.folder_count, 'folder') + ', ' +
        format_bytes(scan.size_bytes - recovered) + ' on disk';
}

// tells screen readers that the run on screen has ended, and with what
function announce_end(state, previous_view) {
    if (state_view === 'running') {
        element('run_status').textContent = '';
    } else if (state_view === 'done' && previous_view === 'running') {
        element('run_status').textContent =
            (state.result.stopped ? 'stopped, ' : 'done, ') + format_bytes(state.result.recovered_bytes) + ' recovered';
    }
}

function render(state) {
    const previous_view = state_view;
    state_view = view_for(state);
    render_summary(state);
    announce_end(state, previous_view);
    // pages stay on screen while runs report progress, until "back" is pressed
    if (is_page_open()) {
        return;
    }
    RENDERERS[state_view](state);
    show_state_view(state_view);
    if (AFTER_SHOWN[state_view]) {
        AFTER_SHOWN[state_view](state);
    }
}

on_state(render);
