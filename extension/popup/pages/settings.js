// the page of the settings

import { HOMEPAGE_URL } from '../../shared/add_on.js';
import { log_error } from '../../shared/log.js';
import { element, guarded } from '../dom.js';
import { open_only_page, request_page, top_page } from '../pages.js';
import { change_settings, settings, settings_known, store_settings } from '../stored.js';
import { render_schedule_controls, render_schedule_status } from './schedule.js';

export function open_settings() {
    request_page();
    element('settings_error').hidden = settings_known;
    element('show_label_setting').checked = settings.show_label;
    render_schedule_controls();
    render_schedule_status().catch(log_error);
    element('version_value').textContent = 'version ' + messenger.runtime.getManifest().version;
    open_only_page('settings');
}

// the background page watches this setting and updates the toolbar button
element('show_label_setting').addEventListener('change', guarded(async event => {
    change_settings({ show_label: event.target.checked });
    await store_settings();
}));

// an automatic run while the settings are open changes what the next and the last one are
messenger.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes.history || changes.schedule_state) && top_page() === 'settings') {
        render_schedule_status().catch(log_error);
    }
});

element('github_link').href = HOMEPAGE_URL;
element('github_link').addEventListener('click', guarded(async event => {
    event.preventDefault();
    await messenger.windows.openDefaultBrowser(HOMEPAGE_URL);
}));
