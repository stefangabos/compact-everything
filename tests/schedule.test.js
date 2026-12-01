import './environment.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { latest_due_slot, next_run } from '../extension/shared/schedule.js';

// December 2026 starts on a Tuesday
const at = (day, hour, minute = 0, month = 12) => new Date(2026, month - 1, day, hour, minute).getTime();
const daily = { frequency: 'daily', time: '03:00', weekdays: [1], month_day: 1 };
const weekly = { ...daily, frequency: 'weekly', weekdays: [1, 4] };
const monthly = { ...daily, frequency: 'monthly', month_day: 15 };
const since = (moment, anchor = null) => ({ since: moment, anchor });

test('a schedule that is off has no runs', () => {
    const off = { ...daily, frequency: 'off' };
    assert.equal(latest_due_slot(off, since(at(1, 0)), at(9, 12)), null);
    assert.equal(next_run(off, since(at(1, 0)), at(9, 12)), null);
});

test('a schedule that was never set has no runs', () => {
    for (const state of [null, undefined, {}, since(0)]) {
        assert.equal(latest_due_slot(daily, state, at(9, 12)), null);
        assert.equal(next_run(daily, state, at(9, 12)), null);
    }
});

test('a daily run is due from its minute on', () => {
    assert.equal(latest_due_slot(daily, since(at(8, 12)), at(9, 2, 59)), null);
    assert.equal(latest_due_slot(daily, since(at(8, 12)), at(9, 3)), at(9, 3));
    assert.equal(latest_due_slot(daily, since(at(8, 12)), at(9, 23)), at(9, 3));
});

test('a slot before the schedule was set is not due', () => {
    assert.equal(latest_due_slot(daily, since(at(9, 3, 1)), at(9, 12)), null);
    assert.equal(next_run(daily, since(at(9, 3, 1)), at(9, 12)), at(10, 3));
});

test('a slot at the moment the schedule was set is due', () => {
    assert.equal(latest_due_slot(daily, since(at(9, 3)), at(9, 12)), at(9, 3));
});

test('at the moment of a slot that was run, the next one is ahead', () => {
    assert.equal(next_run(daily, since(at(1, 0), at(9, 3)), at(9, 3)), at(10, 3));
});

test('a slot that was run is not due again', () => {
    assert.equal(latest_due_slot(daily, since(at(1, 0), at(9, 3)), at(9, 12)), null);
    assert.equal(next_run(daily, since(at(1, 0), at(9, 3)), at(9, 12)), at(10, 3));
});

test('any number of missed slots leads to a single run', () => {
    assert.equal(latest_due_slot(daily, since(at(1, 0), at(2, 3)), at(9, 12)), at(9, 3));
});

test('a due slot is the next run', () => {
    assert.equal(next_run(daily, since(at(8, 12)), at(9, 12)), at(9, 3));
});

test('a weekly run is due on its days only', () => {
    assert.equal(next_run(weekly, since(at(1, 12)), at(1, 12)), at(3, 3));
    assert.equal(next_run(weekly, since(at(3, 12)), at(3, 12)), at(7, 3));
    assert.equal(latest_due_slot(weekly, since(at(1, 12)), at(9, 12)), at(7, 3));
});

test('a run on Sundays is due at the end of the week', () => {
    assert.equal(next_run({ ...weekly, weekdays: [0] }, since(at(1, 12)), at(1, 12)), at(6, 3));
});

test('a monthly run is due on its day of the month', () => {
    assert.equal(next_run(monthly, since(at(1, 12)), at(1, 12)), at(15, 3));
    assert.equal(next_run(monthly, since(at(16, 12)), at(16, 12)), new Date(2027, 0, 15, 3).getTime());
});

test('the last day of the month depends on the month', () => {
    const last = { ...monthly, month_day: 'last' };
    assert.equal(next_run(last, since(at(1, 12, 0, 2)), at(1, 12, 0, 2)), at(28, 3, 0, 2));
    assert.equal(next_run(last, since(at(1, 12, 0, 4)), at(1, 12, 0, 4)), at(30, 3, 0, 4));
    const leap_year = new Date(2028, 1, 1).getTime();
    assert.equal(next_run(last, since(leap_year), leap_year), new Date(2028, 1, 29, 3).getTime());
});

test('summer time keeps the clock time', () => {
    const noon = { ...daily, time: '12:30' };
    for (const [day, month] of [[28, 3], [29, 3], [30, 3], [24, 10], [25, 10], [26, 10]]) {
        const slot = next_run(noon, since(at(day, 1, 0, month)), at(day, 1, 0, month));
        assert.equal(new Date(slot).getHours() + ':' + new Date(slot).getMinutes(), '12:30');
        assert.equal(new Date(slot).getDate(), day);
    }
});

test('a monthly schedule has a run every month', () => {
    for (const month_day of [1, 15, 28, 'last']) {
        for (let month = 1; month <= 12; month++) {
            const now = at(28, 12, 0, month);
            const slot = next_run({ ...monthly, month_day }, since(now), now);
            assert.ok(slot > now && slot - now < 32 * 24 * 60 * 60 * 1000, month_day + ' in month ' + month);
        }
    }
});
