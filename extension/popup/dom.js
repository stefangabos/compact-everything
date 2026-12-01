// the elements of the page, the ones added to it and the errors of handlers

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
