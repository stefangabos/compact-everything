// the view the state calls for, which a page can cover

import { element } from './dom.js';
import { format_bytes, format_count } from './format.js';
import { is_page_open } from './pages.js';
import { on_state } from './state.js';
import { show_state_view } from './views.js';
import { render_done, show_failed_list } from './views/done.js';
import { render_ready } from './views/ready.js';
import { render_running } from './views/running.js';
import { render_scanning } from './views/scanning.js';

let state_view = null;

// the ready view stays during a rescan, with the numbers it has until the new ones are in; any other scan has no
// numbers worth showing yet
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
        element('summary').textContent = ' ';
        return;
    }
    // after a run the size on disk is the scanned size minus what compacting recovered; the scan made after emptying
    // already leaves out what emptying recovered
    const recovered = state.phase === 'done' && state.result
        ? state.result.recovered_bytes - (state.result.emptied_bytes || 0)
        : 0;
    element('summary').textContent =
        format_count(scan.account_count, 'account', 'accounts') + ', ' +
        format_count(scan.folder_count, 'folder', 'folders') + ', ' +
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
    if (state_view === 'running') {
        render_running(state);
    } else if (state_view === 'done') {
        render_done(state);
    } else if (state_view === 'ready') {
        render_ready(state);
    } else {
        render_scanning(state);
    }
    show_state_view(state_view);
    if (state_view === 'done') {
        show_failed_list(state.result);
    }
}

on_state(render);
