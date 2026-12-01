import './environment.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import {
    date_part,
    format_date,
    hour_name,
    load_date_format,
    needs_time_dropdowns,
    week_day_name,
} from '../extension/popup/dates.js';
import { format_bytes, format_count, format_duration } from '../extension/popup/format.js';
import { weekdays_summary } from '../extension/popup/week_days.js';

const show_dates_as = async (locale, hour_cycle) => {
    messenger.date_format.get = async () => ({ locale, hour_cycle });
    await load_date_format();
};
// the marks that keep the direction of a date to itself are not part of its text, and commas and spaces differ between
// versions of the language data
const date_text = timestamp => format_date(timestamp).replace(/[\u2068\u2069,]/g, '').replace(/\s/g, ' ');

test('sizes have the decimals that make three digits, and bytes none', () => {
    assert.equal(format_bytes(0), '0 bytes');
    assert.equal(format_bytes(1023), '1023 bytes');
    assert.equal(format_bytes(1024), '1.00 KB');
    assert.equal(format_bytes(9.5 * 1024), '9.50 KB');
    assert.equal(format_bytes(10 * 1024), '10.0 KB');
    assert.equal(format_bytes(12.34 * 1024), '12.3 KB');
    assert.equal(format_bytes(100 * 1024), '100 KB');
    assert.equal(format_bytes(9.994 * 1024), '9.99 KB');
    assert.equal(format_bytes(9.996 * 1024), '10.0 KB');
    assert.equal(format_bytes(99.94 * 1024), '99.9 KB');
    assert.equal(format_bytes(99.96 * 1024), '100 KB');
    assert.equal(format_bytes(1023.4 * 1024), '1023 KB');
    assert.equal(format_bytes(1023.6 * 1024), '1.00 MB');
    assert.equal(format_bytes(1024 ** 4 - 1), '1.00 TB');
    assert.equal(format_bytes(123.4 * 1024 ** 2), '123 MB');
    assert.equal(format_bytes(5 * 1024 ** 5), '5120 TB');
    assert.equal(format_bytes(-2048), '-2.00 KB');
    assert.equal(format_bytes(undefined), '0 bytes');
});

test('counts have a singular', () => {
    assert.equal(format_count(1, 'folder', 'folders'), '1 folder');
    assert.equal(format_count(0, 'folder', 'folders'), '0 folders');
    assert.equal(format_count(2, 'folder', 'folders'), '2 folders');
});

test('durations have two units at most, and are never nothing', () => {
    assert.equal(format_duration(0), '1s');
    assert.equal(format_duration(59400), '59s');
    assert.equal(format_duration(59600), '1m 0s');
    assert.equal(format_duration(3599000), '59m 59s');
    assert.equal(format_duration(3600000), '1h 0m');
    assert.equal(format_duration(3661000), '1h 1m');
});

test('dates follow the locale and the hours of Thunderbird', async () => {
    const moment = new Date(2025, 11, 7, 15, 4).getTime();
    await show_dates_as('en-GB', 'h23');
    assert.equal(date_text(moment), '7 Dec 2025 15:04');
    await show_dates_as('en-US', 'h12');
    assert.equal(date_text(moment), 'Dec 7 2025 3:04 PM');
    await show_dates_as('en-US', 'h23');
    assert.equal(date_text(moment), 'Dec 7 2025 15:04');
});

test('the year shows only outside the current one', async () => {
    await show_dates_as('en-GB', 'h23');
    const year = new Date().getFullYear();
    assert.ok(!date_text(new Date(year, 5, 7, 15, 4).getTime()).includes(String(year)));
    assert.ok(date_text(new Date(year - 1, 5, 7, 15, 4).getTime()).includes(String(year - 1)));
});

test('a date has the other parts that are asked for', async () => {
    await show_dates_as('en-GB', 'h23');
    const moment = new Date(2025, 11, 7, 15, 4).getTime();
    assert.match(format_date(moment, { weekday: 'short' }), /Sun/);
    assert.doesNotMatch(format_date(moment), /Sun/);
});

test('a date keeps its direction apart from the text around it', async () => {
    await show_dates_as('he', 'h23');
    assert.match(format_date(Date.now()), /^\u2068.+\u2069$/);
});

test('a format that cannot be used leaves the one before it', async t => {
    await show_dates_as('en-GB', 'h23');
    t.mock.method(console, 'error', () => {});
    await show_dates_as('C.UTF_8', 'h23');
    assert.equal(hour_name(3), '03');
    assert.equal(date_part(new Date(2026, 11, 7), { month: 'long' }), 'December');
    assert.equal(console.error.mock.callCount(), 1);
});

test('hours have two digits, or the hour with am or pm', async () => {
    await show_dates_as('en-GB', 'h23');
    assert.deepEqual([0, 3, 12, 22].map(hour_name), ['00', '03', '12', '22']);
    await show_dates_as('en-US', 'h12');
    assert.deepEqual([0, 3, 12, 22].map(hour_name), ['12 AM', '3 AM', '12 PM', '10 PM']);
    await show_dates_as('en-US', 'h11');
    assert.deepEqual([0, 3, 12, 22].map(hour_name), ['0 AM', '3 AM', '0 PM', '10 PM']);
});

test('the time field gives way only where it would show hours in another way', async () => {
    const { hourCycle } = new Intl.DateTimeFormat([], { hour: 'numeric' }).resolvedOptions();
    const with_day_periods = ['h11', 'h12'];
    const without = ['h23', 'h24'];
    const [same, other] = with_day_periods.includes(hourCycle)
        ? [with_day_periods, without]
        : [without, with_day_periods];
    for (const hour_cycle of [...same, undefined]) {
        await show_dates_as('en-GB', hour_cycle);
        assert.equal(needs_time_dropdowns(), false, String(hour_cycle));
    }
    for (const hour_cycle of other) {
        await show_dates_as('en-GB', hour_cycle);
        assert.equal(needs_time_dropdowns(), true, hour_cycle);
    }
});

test('the days of the week are numbered as in JavaScript', async () => {
    await show_dates_as('en-GB', 'h23');
    assert.deepEqual([1, 6, 0].map(day => week_day_name(day, 'long')), ['Monday', 'Saturday', 'Sunday']);
});

test('the days of a schedule have a short text', async () => {
    await show_dates_as('en-GB', 'h23');
    assert.equal(weekdays_summary([0, 1, 2, 3, 4, 5, 6]), 'every day');
    assert.equal(weekdays_summary([1, 2, 3, 4, 5]), 'weekdays');
    assert.equal(weekdays_summary([0, 2, 3, 4, 5]), '5 days');
    assert.equal(weekdays_summary([1, 2, 3, 4, 5, 6]), '6 days');
    assert.equal(weekdays_summary([0, 6]), 'weekends');
    assert.equal(weekdays_summary([0, 1, 4]), '3 days');
    assert.equal(weekdays_summary([0, 1]), 'Mon, Sun');
    assert.equal(weekdays_summary([5]), 'Fri');
});
