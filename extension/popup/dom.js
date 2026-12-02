// the elements of the page, the ones added to it, the errors of handlers, read-out texts and links out

import { log_error } from '../shared/log.js';

export function element(id) {
    return document.getElementById(id);
}

// a new element with a class, which can be empty, and the elements and texts it holds
export function create(tag, class_name, ...content) {
    const created = document.createElement(tag);
    if (class_name) {
        created.className = class_name;
    }
    created.append(...content);
    return created;
}

// wraps an async event handler so a failure is logged and never becomes an unhandled rejection
export function guarded(handler) {
    return async (...parameters) => {
        try {
            await handler(...parameters);
        } catch (error) {
            log_error(error);
        }
    };
}

// sets the text of an element that screen readers read out, only when it changed, as the same text set again would be
// read out again
export function set_read_out_text(id, text) {
    if (element(id).textContent !== text) {
        element(id).textContent = text;
    }
}

// makes a link open its page in the default browser, outside Thunderbird
export function open_in_browser(link, url) {
    link.href = url;
    link.addEventListener('click', guarded(async event => {
        event.preventDefault();
        await messenger.windows.openDefaultBrowser(url);
    }));
}
