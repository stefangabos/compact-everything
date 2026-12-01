// what the popup keeps in storage: the settings and the result of the last run

import { shared } from '../shared.js';
import { log_error } from './dom.js';

export let last_result = null;
export let settings = { ...shared.default_settings };
// settings are stored only over ones that could be read
export let settings_known = false;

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
    settings_known = Boolean(found);
    last_result = stored.last_result || null;
    settings = { ...shared.default_settings, ...stored.settings };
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
    if (!settings_known) {
        throw new Error('the stored settings could not be read, so they are left as they are');
    }
    await messenger.storage.local.set({ settings, ...others });
}
