// the views of the popup, of which one shows at a time

import { element } from './dom.js';

const VIEWS = {
    scanning: element('view_scanning'),
    ready: element('view_ready'),
    running: element('view_running'),
    done: element('view_done'),
    release_notes: element('view_release_notes'),
    settings: element('view_settings'),
    history: element('view_history'),
};

export function show_view(name) {
    for (const [key, view] of Object.entries(VIEWS)) {
        view.hidden = key !== name;
    }
}

// a button that is disabled or hidden loses the focus, so where it was is kept
let last_focused = null;

document.addEventListener('focusin', event => {
    last_focused = event.target;
});

// the focus goes along to the view that takes the place of the one it was in, and to the view itself, not a button of
// it, which the next press of a key would set off
export function show_state_view(name) {
    const shown = Object.values(VIEWS).find(view => !view.hidden);
    const focused = document.activeElement && document.activeElement !== document.body
        ? document.activeElement
        : last_focused;
    show_view(name);
    if (shown && shown !== VIEWS[name] && shown.contains(focused)) {
        VIEWS[name].focus({ preventScroll: true });
    }
}
