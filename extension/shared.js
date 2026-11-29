'use strict';

// values and helpers used by both the background page and the popup
const shared = {
    default_settings: {
        show_label: true,
        history_range: '12m',
        empty_trash: false,
        empty_junk: false,
        schedule: {
            frequency: 'off',
            time: '03:00',
            weekdays: [1],
            month_day: 1,
            empty_trash: false,
            empty_junk: false,
        },
    },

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

    // days of the week in the order they are shown, as JavaScript numbers them (0 is Sunday)
    week_days: [1, 2, 3, 4, 5, 6, 0],

    // whether a schedule has a slot on a day: every day, the ticked days of the week, or one day of the month, where
    // "last" is the month's last day
    schedule_runs_on(schedule, date) {
        if (schedule.frequency === 'daily') {
            return true;
        }
        if (schedule.frequency === 'weekly') {
            return schedule.weekdays.includes(date.getDay());
        }
        if (schedule.frequency === 'monthly') {
            const last_day = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
            return date.getDate() === (schedule.month_day === 'last' ? last_day : Number(schedule.month_day));
        }
        return false;
    },

    // the slot of a schedule on a day, at the chosen time; built from local date parts, so a change to or from summer
    // time keeps the clock time
    schedule_slot_on(schedule, year, month, day) {
        const [hours, minutes] = schedule.time.split(':').map(Number);
        return new Date(year, month, day, hours, minutes).getTime();
    },

    // the nearest slot at or before a moment (direction -1) or after it (direction 1), looking up to a year away
    schedule_slot_near(schedule, moment, direction) {
        const year = new Date(moment).getFullYear();
        const month = new Date(moment).getMonth();
        const day = new Date(moment).getDate();
        for (let offset = 0; offset <= 366; offset++) {
            const date = new Date(year, month, day + offset * direction);
            if (!shared.schedule_runs_on(schedule, date)) {
                continue;
            }
            const slot = shared.schedule_slot_on(schedule, date.getFullYear(), date.getMonth(), date.getDate());
            if (direction < 0 ? slot <= moment : slot > moment) {
                return slot;
            }
        }
        return null;
    },

    // the slot an automatic run is due for: the latest one up to the current time, from the moment the schedule was
    // set (the state's since) and not run already (the state's anchor), so any number of missed slots leads to a
    // single run
    latest_due_slot(schedule, state, now) {
        if (schedule.frequency === 'off' || !state || !state.since) {
            return null;
        }
        const slot = shared.schedule_slot_near(schedule, now, -1);
        if (slot === null || slot < state.since || (typeof state.anchor === 'number' && slot <= state.anchor)) {
            return null;
        }
        return slot;
    },

    // when the next automatic run happens: the slot that is due already, or the first one still ahead
    next_scheduled_run(schedule, state, now) {
        if (schedule.frequency === 'off' || !state || !state.since) {
            return null;
        }
        const due = shared.latest_due_slot(schedule, state, now);
        return due !== null ? due : shared.schedule_slot_near(schedule, now, 1);
    },

    percent_done(progress) {
        return progress.total ? Math.floor((progress.done * 100) / progress.total) : 0;
    },
};
