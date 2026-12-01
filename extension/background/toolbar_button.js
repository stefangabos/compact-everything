// the toolbar button: its badge and title while a run is going, and its label

import { shared } from '../shared.js';
import { log_error } from './log.js';

let last_badge_text = null;
let last_title = null;

// the badge shows the percentage while a run is going, first of the emptying and then of the compacting, so
// progress stays visible with the popup closed; the button is only touched when the text actually changes
export function update_badge(state) {
    const busy = shared.busy_phases.has(state.phase);
    const emptying = busy && state.emptying && state.emptying.active ? state.emptying : null;
    const running = !emptying && (state.phase === 'running' || state.phase === 'stopping') && state.progress;
    let badge_text = '';
    let title = shared.label;
    if (emptying) {
        badge_text = shared.percent_done(emptying) + '%';
        title = 'emptying ' + shared.empty_kinds_text(emptying.kinds) + ': ' + emptying.done + ' of ' + emptying.total;
    } else if (running) {
        badge_text = shared.percent_done(state.progress) + '%';
        title = 'compacting folders: ' + state.progress.done + ' of ' + state.progress.total;
    }
    if (badge_text !== last_badge_text) {
        last_badge_text = badge_text;
        messenger.browserAction.setBadgeText({ text: badge_text }).catch(log_error);
    }
    if (title !== last_title) {
        last_title = title;
        messenger.browserAction.setTitle({ title }).catch(log_error);
    }
}

// the label is set explicitly: without one, the button shows its title, which changes to the progress during a run;
// an empty label leaves only the icon, with the title still shown as the tooltip
async function apply_label() {
    const stored = await messenger.storage.local.get('settings');
    const settings = { ...shared.default_settings, ...stored.settings };
    await messenger.browserAction.setLabel({ label: settings.show_label ? shared.label : '' });
}

messenger.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.settings) {
        apply_label().catch(log_error);
    }
});

apply_label().catch(log_error);

messenger.browserAction.setBadgeBackgroundColor({ color: '#2a6ad9' }).catch(log_error);
