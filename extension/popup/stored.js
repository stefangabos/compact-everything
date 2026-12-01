// what the popup has read from storage, and the settings it stores

import { log_error } from '../shared/log.js';
import { with_defaults } from '../shared/settings.js';

let last_result = null;
let settings = with_defaults();

// settings are stored only over ones that could be read
let settings_read = false;

export function current_settings() {
    return settings;
}

export function are_settings_read() {
    return settings_read;
}

export function current_last_result() {
    return last_result;
}

// what is stored under the keys, or null when it cannot be read
export async function read_storage(keys) {
    try {
        return await messenger.storage.local.get(keys);
    } catch (error) {
        log_error(error);
        return null;
    }
}

// reads what the popup starts with, or leaves the defaults when it cannot be read; resolves with all of it
export async function load_stored() {
    const found = await read_storage(['last_result', 'update_notice', 'settings', 'open_notes_after_update']);
    const stored = found || {};
    settings_read = Boolean(found);
    last_result = stored.last_result || null;
    settings = with_defaults(stored.settings);
    return stored;
}

export async function reload_last_result() {
    const stored = await read_storage('last_result');
    if (stored) {
        last_result = stored.last_result || null;
    }
}

// changes settings on the page; they are kept with store_settings
export function change_settings(changes) {
    settings = { ...settings, ...changes };
}

// stores the settings, together with anything else that has to change with them
export async function store_settings(others = {}) {
    if (!settings_read) {
        throw new Error('the stored settings could not be read, so they are left as they are');
    }
    await messenger.storage.local.set({ settings, ...others });
}
