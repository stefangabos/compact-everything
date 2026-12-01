// the days of the week

import { week_day_name } from './dates.js';
import { format_count } from './format.js';

// in the order they are shown, as JavaScript numbers them (0 is Sunday)
export const WEEK_DAYS = [1, 2, 3, 4, 5, 6, 0];

// the chosen days in a text short enough for a schedule to stay on one row: one or two by name, the usual groups by
// name, any other choice as a count
export function weekdays_summary(weekdays) {
    const chosen = new Set(weekdays);
    if (chosen.size === 7) {
        return 'every day';
    }
    if (chosen.size === 5 && [1, 2, 3, 4, 5].every(day => chosen.has(day))) {
        return 'weekdays';
    }
    if (chosen.size === 2 && chosen.has(0) && chosen.has(6)) {
        return 'weekends';
    }
    if (chosen.size > 2) {
        return format_count(chosen.size, 'day', 'days');
    }
    return WEEK_DAYS.filter(day => chosen.has(day)).map(day => week_day_name(day, 'short')).join(', ');
}
