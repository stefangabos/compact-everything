import './messenger.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { date_part, format_date, hour_name, load_date_format, week_day_name } from '../extension/popup/dates.js';
import { format_bytes, format_count, format_duration } from '../extension/popup/format.js';

const show_dates_as = async (locale, hour_cycle) => {
    messenger.date_format.get = async () => ({ locale, hour_cycle });
    await load_date_format();
};
// the marks that keep the direction of a date to itself are not part of its text, and commas and spaces differ between
// versions of the language data
const date_text = timestamp => format_date(timestamp).replace(/[\u2068\u2069,]/g, '').replace(/\s/g, ' ');

test('sizes have three digits at most, and whole bytes', () => {
    assert.equal(format_bytes(0), '0 bytes');
    assert.equal(format_bytes(1023), '1023 bytes');
    assert.equal(format_bytes(1024), '1.00 KB');
    assert.equal(format_bytes(12.34 * 1024), '12.3 KB');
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
});

test('the days of the week are numbered as in JavaScript', async () => {
    await show_dates_as('en-GB', 'h23');
    assert.deepEqual([1, 6, 0].map(day => week_day_name(day, 'long')), ['Monday', 'Saturday', 'Sunday']);
});
