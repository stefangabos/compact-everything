import './environment.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { load_date_format } from '../extension/popup/dates.js';
import { bucket_label, bucket_name, history_buckets, HISTORY_PERIODS } from '../extension/popup/periods.js';

await load_date_format();

const run = (year, month, day, hour, recovered_bytes = 1) => ({
    finished_at: new Date(year, month - 1, day, hour).getTime(),
    recovered_bytes,
});
const labels = (key, now) => {
    const period = HISTORY_PERIODS[key];
    return history_buckets([], period, now).map((bucket, index) => bucket_label(bucket, period, index));
};

test('every period ends with the current day or month', () => {
    const now = new Date(2026, 11, 1, 12).getTime();
    for (const [key, period] of Object.entries(HISTORY_PERIODS)) {
        const buckets = history_buckets([], period, now);
        assert.equal(buckets.length, period.count, key);
        assert.deepEqual(buckets.filter(bucket => bucket.current), [buckets.at(-1)], key);
        assert.equal(buckets.at(-1).start.getMonth(), 11, key);
    }
});

test('a run counts on the day it ended, from midnight to midnight', () => {
    const history = [
        run(2026, 12, 1, 0),
        run(2026, 12, 1, 23, 10),
        run(2026, 11, 30, 23, 100),
        run(2026, 11, 24, 23, 1000),
    ];
    const buckets = history_buckets(history, HISTORY_PERIODS['7d'], new Date(2026, 11, 1, 12).getTime());
    assert.deepEqual(buckets.map(bucket => bucket.recovered_bytes), [0, 0, 0, 0, 0, 100, 11]);
    assert.deepEqual(buckets.map(bucket => bucket.run_count), [0, 0, 0, 0, 0, 1, 2]);
});

test('days are whole days when summer time begins and ends', () => {
    for (const [month, day] of [[3, 29], [10, 25]]) {
        const history = [run(2026, month, day, 0), run(2026, month, day, 23)];
        const now = new Date(2026, month - 1, day + 2, 12).getTime();
        const buckets = history_buckets(history, HISTORY_PERIODS['7d'], now);
        assert.deepEqual(buckets.map(bucket => bucket.run_count), [0, 0, 0, 0, 2, 0, 0]);
    }
});

test('months go back over the new year, also from the last day of a month', () => {
    const now = new Date(2026, 2, 31, 12).getTime();
    const buckets = history_buckets([run(2025, 10, 31, 23)], HISTORY_PERIODS['6m'], now);
    assert.deepEqual(buckets.map(bucket => bucket.start.getMonth()), [9, 10, 11, 0, 1, 2]);
    assert.deepEqual(buckets.map(bucket => bucket.run_count), [1, 0, 0, 0, 0, 0]);
});

test('a run without an amount counts as nothing recovered', () => {
    const history = [{ finished_at: new Date(2026, 11, 1, 3).getTime() }];
    const last = history_buckets(history, HISTORY_PERIODS['7d'], new Date(2026, 11, 1, 12).getTime()).at(-1);
    assert.deepEqual([last.run_count, last.recovered_bytes], [1, 0]);
});

test('the labels are days of the week, days of the month or months', () => {
    const now = new Date(2026, 11, 1, 12).getTime();
    assert.deepEqual(labels('7d', now), ['Wed', 'Thu', 'Fri', 'Sat', 'Sun', 'Mon', 'Tue']);
    assert.equal(labels('14d', now).join(' '), '18 19 20 21 22 23 24 25 26 27 28 29 30 1');
    // some versions of the language data write "Sept"
    assert.deepEqual(labels('6m', now).map(name => name.slice(0, 3)), ['Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']);
});

test('thirty days label today and every fifth day that does not run into it', () => {
    const shown = day => labels('30d', new Date(2026, 11, day, 12).getTime()).filter(Boolean).join(' ');
    assert.equal(shown(1), '5 10 15 20 25 1');
    assert.equal(shown(27), '30 5 10 15 20 27');
    assert.equal(shown(28), '30 5 10 15 20 25 28');
    assert.equal(shown(30), '5 10 15 20 25 30');
});

test('bars are named with the whole day or month', () => {
    const now = new Date(2026, 11, 1, 12).getTime();
    // some versions of the language data write a comma
    const name = key =>
        bucket_name(history_buckets([], HISTORY_PERIODS[key], now).at(-1), HISTORY_PERIODS[key]).replace(',', '');
    assert.equal(name('7d'), 'Tue 1 Dec');
    assert.equal(name('12m'), 'December 2026');
});
