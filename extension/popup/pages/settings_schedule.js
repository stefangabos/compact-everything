// the schedule of automatic runs on the settings page

import { log_error } from '../../shared/log.js';
import { latest_first } from '../../shared/runs.js';
import { new_schedule_state, next_run } from '../../shared/schedule.js';
import { on_stored_change, stored_runs } from '../../shared/storage.js';
import { format_date, hour_name, needs_time_dropdowns, weekday_name } from '../dates.js';
import { create, element, guarded } from '../dom.js';
import { top_page } from '../pages.js';
import { change_settings, current_settings, is_schedule_moved, read_storage, store_settings } from '../stored.js';
import { WEEKDAYS, weekdays_summary } from '../weekdays.js';

// the days of the month that are in every month
const MONTH_DAYS = 28;

// the checkboxes of the days of the week, which get their names later
function build_weekday_boxes() {
    const panel = element('schedule_weekdays_panel');
    for (const day of WEEKDAYS) {
        const checkbox = create('input');
        checkbox.type = 'checkbox';
        checkbox.value = String(day);
        checkbox.addEventListener('change', guarded(save_schedule));
        panel.append(create('label', 'setting_row', checkbox, create('span')));
    }
}

// the days that are in every month, and the month's last day
function build_month_days() {
    const month_day = element('schedule_month_day');
    for (let day = 1; day <= MONTH_DAYS; day++) {
        month_day.append(new Option(String(day), String(day)));
    }
    month_day.append(new Option('last', 'last'));
}

// the hours and minutes of the dropdowns that can take the place of the time field
function build_time_dropdowns() {
    for (const [id, count] of [['schedule_hour', 24], ['schedule_minute', 60]]) {
        for (let number = 0; number < count; number++) {
            const text = String(number).padStart(2, '0');
            element(id).append(new Option(text, text));
        }
        element(id).addEventListener('change', guarded(async () => {
            element('schedule_time').value = element('schedule_hour').value + ':' + element('schedule_minute').value;
            await save_schedule();
        }));
    }
}

// the names of the days of the week and the hours, which depend on how Thunderbird shows dates
function name_schedule_choices() {
    for (const box of schedule_weekday_boxes()) {
        box.nextElementSibling.textContent = weekday_name(Number(box.value), 'long');
    }
    for (const option of element('schedule_hour').options) {
        option.textContent = hour_name(Number(option.value));
    }
}

function schedule_weekday_boxes() {
    return [...element('schedule_weekdays_panel').querySelectorAll('input')];
}

// the schedule controls show the stored schedule: nothing but the frequency while runs are off, the days of the week
// for weekly runs and the day of the month for monthly ones
function render_schedule_controls() {
    const { schedule } = current_settings();
    const off = schedule.frequency === 'off';
    element('schedule_frequency').value = schedule.frequency;
    element('schedule_time').value = schedule.time;
    const uses_dropdowns = needs_time_dropdowns();
    element('schedule_time').hidden = uses_dropdowns;
    element('schedule_time_dropdowns').hidden = !uses_dropdowns;
    element('schedule_time_label').htmlFor = uses_dropdowns ? 'schedule_hour' : 'schedule_time';
    [element('schedule_hour').value, element('schedule_minute').value] = schedule.time.split(':');
    element('schedule_weekdays_part').hidden = schedule.frequency !== 'weekly';
    element('schedule_month_day_part').hidden = schedule.frequency !== 'monthly';
    for (const id of ['schedule_time_part', 'schedule_empty_trash_row', 'schedule_empty_junk_row', 'schedule_hint']) {
        element(id).hidden = off;
    }
    for (const box of schedule_weekday_boxes()) {
        box.checked = schedule.weekdays.includes(Number(box.value));
    }
    const summary = element('schedule_weekdays_summary');
    summary.textContent = weekdays_summary(schedule.weekdays);
    summary.setAttribute('aria-label', 'days of the week: ' + summary.textContent);
    summary.title = WEEKDAYS
        .filter(day => schedule.weekdays.includes(day))
        .map(day => weekday_name(day, 'long'))
        .join(', ');
    element('schedule_month_day').value = String(schedule.month_day);
    element('schedule_empty_trash').checked = schedule.empty_trash;
    element('schedule_empty_junk').checked = schedule.empty_junk;
}

// automatic runs wait while Thunderbird works offline, and a due run then says so, without a time
function next_run_text(schedule, state) {
    const now = Date.now();
    const run_at = next_run(schedule, state && state.since ? state : new_schedule_state(now), now);
    // a schedule without a day to run on, which the page does not let come about, has no next run
    if (run_at === null) {
        return 'next run: none';
    }
    if (run_at > now) {
        return 'next run: ' + format_date(run_at, { weekday: 'short' });
    }
    return navigator.onLine ? 'next run: within a few minutes' : 'next run: once Thunderbird is online again';
}

// the next automatic run comes from the same schedule math the background page uses, the last one from the history; the
// line stays hidden while runs are off
async function render_schedule_status() {
    const { schedule } = current_settings();
    if (schedule.frequency === 'off') {
        element('schedule_status').hidden = true;
        return;
    }
    const stored = await read_storage(['schedule_state', 'history']);
    if (!stored) {
        return;
    }
    const parts = [];
    // a schedule that could not be saved has no next run, as automatic runs follow the saved one
    if (!is_schedule_moved()) {
        parts.push(next_run_text(schedule, stored.schedule_state));
    }
    const automatic_runs = stored_runs(stored).filter(entry => entry.trigger === 'automatic').sort(latest_first);
    if (automatic_runs.length) {
        parts.push('last automatic run: ' + format_date(automatic_runs[0].finished_at));
    }
    element('schedule_status').hidden = parts.length === 0;
    element('schedule_status').textContent = parts.join('\n');
}

// a cleared time field keeps the time there was, and the last ticked day of the week cannot be unticked
async function save_schedule() {
    const previous = current_settings().schedule;
    const time = /^\d{2}:\d{2}$/.test(element('schedule_time').value) ? element('schedule_time').value : previous.time;
    const weekdays = schedule_weekday_boxes().filter(box => box.checked).map(box => Number(box.value));
    const month_day = element('schedule_month_day').value;
    const schedule = {
        frequency: element('schedule_frequency').value,
        time,
        weekdays: weekdays.length ? weekdays.sort() : previous.weekdays,
        month_day: month_day === 'last' ? 'last' : Number(month_day),
        empty_trash: element('schedule_empty_trash').checked,
        empty_junk: element('schedule_empty_junk').checked,
    };
    change_settings({ schedule });
    render_schedule_controls();
    try {
        await store_settings();
    } finally {
        await render_schedule_status();
    }
}

// shows the schedule as it is stored, with its next and its last run
export function show_schedule() {
    name_schedule_choices();
    render_schedule_controls();
    render_schedule_status().catch(log_error);
}

build_weekday_boxes();
build_month_days();
build_time_dropdowns();

for (const id of [
    'schedule_frequency',
    'schedule_time',
    'schedule_month_day',
    'schedule_empty_trash',
    'schedule_empty_junk',
]) {
    element(id).addEventListener('change', guarded(save_schedule));
}

// an automatic run while the settings are open changes what the next and the last one are
on_stored_change(['history', 'schedule_state'], () => {
    if (top_page() === 'settings') {
        render_schedule_status().catch(log_error);
    }
});

// the list of days closes on a click anywhere outside it and when the focus leaves it; Escape closes the whole popup
document.addEventListener('click', event => {
    const picker = element('schedule_weekdays');
    if (picker.open && !picker.contains(event.target)) {
        picker.open = false;
    }
});

element('schedule_weekdays').addEventListener('focusout', event => {
    const picker = element('schedule_weekdays');
    if (event.relatedTarget && !picker.contains(event.relatedTarget)) {
        picker.open = false;
    }
});
