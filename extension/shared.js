'use strict';

// values and helpers used by both the background page and the popup
const shared = {
    default_settings: { show_label: true, empty_trash: false, empty_junk: false },

    label: 'compact everything',

    // phases of a scan or run, during which an update of the add-on waits
    busy_phases: new Set(['running', 'stopping', 'scanning', 'emptying']),

    // folder roles that can be emptied before compacting, in the order they are shown, and how each is named
    empty_kinds: ['trash', 'junk'],
    empty_kind_names: { trash: 'trash', junk: 'spam' },

    // "trash", "spam" or "trash and spam"
    empty_kinds_text(kinds) {
        return kinds.map(kind => shared.empty_kind_names[kind]).join(' and ');
    },

    homepage_url: messenger.runtime.getManifest().homepage_url,

    // compares dotted version numbers part by part; a part like "3b1" compares by its number
    compare_versions(first, second) {
        const first_parts = String(first).split('.').map(part => parseInt(part, 10) || 0);
        const second_parts = String(second).split('.').map(part => parseInt(part, 10) || 0);
        for (let index = 0; index < Math.max(first_parts.length, second_parts.length); index++) {
            const difference = (first_parts[index] || 0) - (second_parts[index] || 0);
            if (difference) {
                return difference;
            }
        }
        return 0;
    },

    // the history keeps the runs of the last 12 calendar months, the current one included
    history_months: 12,

    // start of the oldest month the history keeps, as a timestamp
    history_start(now) {
        const date = new Date(now);
        return new Date(date.getFullYear(), date.getMonth() - (shared.history_months - 1), 1).getTime();
    },

    percent_done(progress) {
        return progress.total ? Math.floor((progress.done * 100) / progress.total) : 0;
    },
};
