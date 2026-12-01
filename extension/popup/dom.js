// the elements of the page and the errors of its handlers

import { log_error } from '../shared/log.js';

export const element = id => document.getElementById(id);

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
