// the pages that open on top of the view the state calls for: settings, history and release notes

import { element } from './dom.js';
import { current_state, show_state_again } from './state.js';
import { show_view } from './views.js';

// the open pages; "back" closes the topmost one
const open_pages = [];

// each page has a button that opens it and one that goes back; the pages of the header have their buttons there
export const HEADER_PAGES = ['settings', 'history'];
const PAGES = [...HEADER_PAGES, 'release_notes'];

// each request for a page gets a number, so a slow one that finishes after a newer one or after "back" is dropped and
// the page on screen is always the one asked for last
let latest_request = 0;

// starts a request for a page and returns whether it is still the latest one, to be asked when the page is ready
export function request_page() {
    const request = ++latest_request;
    return () => request === latest_request;
}

// a page that opens or closes right away makes the requests before it come too late
export function drop_page_requests() {
    latest_request++;
}

export function is_page_open() {
    return open_pages.length > 0;
}

export function top_page() {
    return open_pages[open_pages.length - 1];
}

// the header button of the open page is marked; release notes opened from the settings count as part of them
function mark_header_buttons() {
    for (const page of HEADER_PAGES) {
        element(page + '_button').setAttribute('aria-pressed', String(open_pages.includes(page)));
    }
}

// opens a page on top of the ones that are open
export function open_page(name) {
    if (top_page() !== name) {
        open_pages.push(name);
    }
    show_view(name);
    mark_header_buttons();
}

// opens a page in place of the ones that are open
export function open_only_page(name) {
    open_pages.length = 0;
    open_page(name);
}

// goes back to the page or the view under the topmost page
function go_back() {
    drop_page_requests();
    // the last open page stays until there is something to go back to
    if (open_pages.length === 1 && !current_state()) {
        return;
    }
    const closed = open_pages.pop();
    mark_header_buttons();
    if (is_page_open()) {
        show_view(top_page());
    } else {
        show_state_again();
    }
    // the button that opened the page gets the focus back; release notes opened from the update pill have none, as the
    // pill is gone by then
    const opener = element(closed + '_button');
    (opener.offsetParent ? opener : element('settings_button')).focus();
}

// shows the normal content again, once the state is known
export function close_pages() {
    drop_page_requests();
    if (current_state()) {
        open_pages.length = 0;
        mark_header_buttons();
        show_state_again();
    }
}

for (const page of PAGES) {
    element(page + '_back_button').addEventListener('click', go_back);
}
