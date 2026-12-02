// the latest state of the compactor API, and who shows it

let state = null;
const listeners = [];

export function current_state() {
    return state;
}

export function on_state(listener) {
    listeners.push(listener);
}

export function show_state(latest) {
    state = latest;
    for (const listener of listeners) {
        listener(state);
    }
}

// draws the latest state again, after something drawn with it has changed
export function show_state_again() {
    show_state(state);
}

export async function scan() {
    show_state(await messenger.compactor.scan());
}
