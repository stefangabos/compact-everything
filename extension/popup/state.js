// the latest state the background reported, and who shows it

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

export async function scan() {
    show_state(await messenger.compactor.scan());
}
