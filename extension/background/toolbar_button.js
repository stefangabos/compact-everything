// the toolbar button: its badge and title while a run is going, and its label

import { log_error } from '../shared/log.js';
import { empty_kinds_text, percent_done, running_part } from '../shared/runs.js';
import { with_defaults } from '../shared/settings.js';

const BUTTON_LABEL = 'compact everything';

// the accent color of the popup, in its light colors
const BADGE_COLOR = '#2a6ad9';

let last_badge_text = null;
let last_title = null;

function progress_title({ is_emptying, work }) {
    const doing = is_emptying ? 'emptying ' + empty_kinds_text(work.kinds) : 'compacting folders';
    return doing + ': ' + work.done + ' of ' + work.total;
}

// the badge shows the percentage while a run is going, first of the emptying and then of the compacting, so progress
// stays visible with the popup closed; the button is only touched when the text changes
export function show_progress(state) {
    const part = running_part(state);
    const badge_text = part ? percent_done(part.work) + '%' : '';
    const title = part ? progress_title(part) : BUTTON_LABEL;
    if (badge_text !== last_badge_text) {
        last_badge_text = badge_text;
        messenger.browserAction.setBadgeText({ text: badge_text }).catch(log_error);
    }
    if (title !== last_title) {
        last_title = title;
        messenger.browserAction.setTitle({ title }).catch(log_error);
    }
}

// the label is set explicitly: without one, the button shows its title, which changes to the progress during a run; an
// empty label leaves only the icon, with the title still shown as the tooltip
async function apply_label() {
    const stored = await messenger.storage.local.get('settings');
    const settings = with_defaults(stored.settings);
    await messenger.browserAction.setLabel({ label: settings.show_label ? BUTTON_LABEL : '' });
}

messenger.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.settings) {
        apply_label().catch(log_error);
    }
});

apply_label().catch(log_error);

messenger.browserAction.setBadgeBackgroundColor({ color: BADGE_COLOR }).catch(log_error);
