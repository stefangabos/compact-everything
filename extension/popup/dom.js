// the elements of the page and the errors of its handlers

export const element = id => document.getElementById(id);

export function log_error(error) {
    console.error('compact everything:', error);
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
