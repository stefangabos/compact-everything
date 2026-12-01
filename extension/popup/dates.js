// dates and times, shown the way Thunderbird shows them

import { log_error } from '../shared/log.js';

// dates show the way Thunderbird shows them, or the way the page knows when that cannot be found out
let date_format = { locale: [], hour_cycle: undefined };

export async function load_date_format() {
    try {
        const found = await messenger.compactor.get_date_format();
        const hour_cycle = found.hour_cycle || undefined;
        // throws for a format that dates cannot be shown in
        new Date().toLocaleString(found.locale, { hour: 'numeric', hourCycle: hour_cycle });
        date_format = { locale: found.locale, hour_cycle };
    } catch (error) {
        log_error(error);
    }
}

function has_day_periods(hour_cycle) {
    return hour_cycle === 'h11' || hour_cycle === 'h12';
}

// the time field follows the language of Thunderbird, and gives way to dropdowns where hours are shown in another way
export function needs_time_dropdowns() {
    const field_hour_cycle = new Intl.DateTimeFormat([], { hour: 'numeric' }).resolvedOptions().hourCycle;
    return Boolean(date_format.hour_cycle) &&
        has_day_periods(date_format.hour_cycle) !== has_day_periods(field_hour_cycle);
}

// the marks around a text that keep its direction apart from the one of the text it is put in
const isolate_start = '\u2068';
const isolate_end = '\u2069';

// the year shows only outside the current one
export function format_date(timestamp, parts = {}) {
    const date = new Date(timestamp);
    const text = date.toLocaleString(date_format.locale, {
        ...parts,
        year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        hourCycle: date_format.hour_cycle,
    });
    return isolate_start + text + isolate_end;
}

// a part of a date, such as its month or its day of the week
export function date_part(date, parts) {
    return date.toLocaleString(date_format.locale, parts);
}

// localized day names, from a week that starts on a Monday (January 1, 2024)
export function week_day_name(day, style) {
    return date_part(new Date(2024, 0, day === 0 ? 7 : day), { weekday: style });
}

// an hour of the day as Thunderbird shows it: two digits, or the hour with am or pm in the order of the language
export function hour_name(hour) {
    if (!has_day_periods(date_format.hour_cycle)) {
        return String(hour).padStart(2, '0');
    }
    return new Intl.DateTimeFormat(date_format.locale, { hour: 'numeric', hourCycle: date_format.hour_cycle })
        .formatToParts(new Date(2024, 0, 1, hour))
        .filter(part => part.type === 'hour' || part.type === 'dayPeriod')
        .map(part => part.value)
        .join(' ');
}
