// starts the popup: loads what is stored, connects the header and shows the state

import { load_date_format } from './dates.js';
import { element, guarded } from './dom.js';
import { close_pages, HEADER_PAGES, top_page } from './pages.js';
import { open_history } from './pages/history.js';
import { offer_update_notes, show_update_notes } from './pages/release_notes.js';
import { open_settings } from './pages/settings.js';
import { scan, show_state } from './state.js';
import { load_stored } from './stored.js';
import './state_view.js';

// the pages open and the state is shown only with the stored settings at hand, or the defaults when there are none
const loading = Promise.all([load_stored(), load_date_format()]);

const PAGE_OPENERS = { settings: open_settings, history: open_history };

// a header button opens its page, or closes it when it is open
for (const page of HEADER_PAGES) {
    element(page + '_button').addEventListener('click', guarded(async () => {
        await loading;
        if (top_page() === page) {
            close_pages();
        } else {
            await PAGE_OPENERS[page]();
        }
    }));
}

// after an update asked for on the settings page, the popup opens on the release notes
const open_on_notes = guarded(async () => {
    await messenger.storage.local.remove('open_notes_after_update');
    await show_update_notes();
});

guarded(async () => {
    const [stored] = await loading;
    offer_update_notes(stored.update_notice || null);
    messenger.compactor.on_update.addListener(show_state);
    const state = await messenger.compactor.get_state();
    show_state(state);
    if (stored.open_notes_after_update) {
        await open_on_notes();
    }
    // the numbers are read again every time the popup opens, unless a run is going or its result shows
    if (state.phase === 'idle' || state.phase === 'ready') {
        await scan();
    }
})();
