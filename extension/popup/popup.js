// starts the popup: loads what is stored, connects the header and shows the state

import { load_date_format } from './dates.js';
import { element, guarded } from './dom.js';
import { close_pages, top_page } from './pages.js';
import { open_history } from './pages/history.js';
import { offer_update_notes, show_update_notes } from './pages/release_notes.js';
import { name_schedule_choices } from './pages/schedule.js';
import { open_settings } from './pages/settings.js';
import { scan, show_state } from './state.js';
import { load_stored } from './stored.js';
import './content.js';
import './pages/update_check.js';

// the pages open and the state is shown only with the stored settings at hand, or the defaults when there are none
const settings_loaded = (async () => {
    const [stored] = await Promise.all([load_stored(), load_date_format()]);
    name_schedule_choices();
    return stored;
})();

// a header button opens its page, or closes it when it is open
for (const [page, open] of [['settings', open_settings], ['history', open_history]]) {
    element(page + '_button').addEventListener('click', guarded(async () => {
        await settings_loaded;
        if (top_page() === page) {
            close_pages();
        } else {
            await open();
        }
    }));
}

guarded(async () => {
    const stored = await settings_loaded;
    offer_update_notes(stored.update_notice || null);
    messenger.compactor.on_update.addListener(show_state);
    const state = await messenger.compactor.get_state();
    show_state(state);
    // after an update asked for on the settings page, the popup opens on the release notes
    if (stored.open_notes_after_update) {
        await messenger.storage.local.remove('open_notes_after_update');
        await show_update_notes();
    }
    // a fresh scan is cheap, so the numbers are rebuilt every time the popup opens while nothing is running
    if (state.phase === 'idle' || state.phase === 'ready') {
        await scan();
    }
})();
