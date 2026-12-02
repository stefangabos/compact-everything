// the page of the settings

import { HOMEPAGE_URL } from '../../shared/add_on.js';
import { element, guarded } from '../dom.js';
import { drop_page_requests, open_only_page } from '../pages.js';
import { are_settings_read, change_settings, current_settings, on_store, store_settings } from '../stored.js';
import { show_schedule } from './settings_schedule.js';
import './settings_update_check.js';

export function open_settings() {
    drop_page_requests();
    element('settings_error').hidden = are_settings_read();
    element('show_label_setting').checked = current_settings().show_label;
    show_schedule();
    element('version_value').textContent = 'version ' + messenger.runtime.getManifest().version;
    open_only_page('settings');
}

on_store(is_stored => {
    element('settings_unsaved').hidden = is_stored;
});

// the background page watches this setting and updates the toolbar button
element('show_label_setting').addEventListener('change', guarded(async event => {
    change_settings({ show_label: event.target.checked });
    await store_settings();
}));

element('github_link').href = HOMEPAGE_URL;
element('github_link').addEventListener('click', guarded(async event => {
    event.preventDefault();
    await messenger.windows.openDefaultBrowser(HOMEPAGE_URL);
}));
