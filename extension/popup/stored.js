// what the popup has read from storage, and the settings it stores

import { log_error } from '../shared/log.js';
import { has_same_slots, new_schedule_state } from '../shared/schedule.js';
import { with_defaults } from '../shared/settings.js';

let last_result = null;

// the settings with the changes made to them, and as they are in storage
let settings = with_defaults();
let settings_in_storage = settings;

// settings are stored only over ones that could be read
let settings_read = false;

const store_listeners = [];

// calls a listener after every try to store the settings, with whether they are stored
export function on_store(listener) {
    store_listeners.push(listener);
}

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
    settings_in_storage = settings;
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

// whether the schedule runs at other times than the one in storage
export function is_schedule_moved() {
    return !has_same_slots(settings.schedule, settings_in_storage.schedule);
}

// stores the settings. a change to when runs happen starts the schedule over from the moment it is stored, so the first
// run is the next time that comes; changing only what to empty keeps the schedule as it is
export async function store_settings() {
    if (!settings_read) {
        throw new Error('the stored settings could not be read, so they are left as they are');
    }
    const values = { settings };
    if (is_schedule_moved()) {
        values.schedule_state = new_schedule_state(Date.now());
    }
    try {
        await messenger.storage.local.set(values);
        settings_in_storage = values.settings;
    } finally {
        for (const listener of store_listeners) {
            listener(settings_in_storage === values.settings);
        }
    }
}
