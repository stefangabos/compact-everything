import './messenger.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { compare_versions, HOMEPAGE_URL } from '../extension/shared/add_on.js';
import { EMPTY_KINDS, empty_kinds_text, history_start, percent_done } from '../extension/shared/runs.js';
import { with_defaults } from '../extension/shared/settings.js';

test('versions compare part by part, as numbers', () => {
    assert.ok(compare_versions('1.10', '1.9') > 0);
    assert.ok(compare_versions('1.6', '1.6.1') < 0);
    assert.ok(compare_versions('2.0', '1.99') > 0);
    assert.equal(compare_versions('1.6', '1.6.0'), 0);
    assert.equal(compare_versions('1.3b1', '1.3'), 0);
    assert.ok(compare_versions('1.3b1', '1.4') < 0);
});

test('the homepage comes from the manifest', () => {
    assert.equal(HOMEPAGE_URL, 'https://example.org');
});

test('what is emptied has a name', () => {
    assert.equal(empty_kinds_text(['trash']), 'trash');
    assert.equal(empty_kinds_text(['junk']), 'spam');
    assert.equal(empty_kinds_text(EMPTY_KINDS), 'trash and spam');
});

test('a share of the work is rounded down, so only all of it is 100', () => {
    assert.equal(percent_done({ done: 0, total: 0 }), 0);
    assert.equal(percent_done({ done: 199, total: 200 }), 99);
    assert.equal(percent_done({ done: 200, total: 200 }), 100);
});

test('the history keeps twelve calendar months, the current one included', () => {
    assert.equal(history_start(new Date(2026, 11, 31, 23).getTime()), new Date(2026, 0, 1).getTime());
    assert.equal(history_start(new Date(2026, 0, 1).getTime()), new Date(2025, 1, 1).getTime());
});

test('settings that are missing get their defaults', () => {
    const defaults = with_defaults();
    assert.equal(defaults.schedule.frequency, 'off');
    assert.equal(defaults.empty_trash, false);
    assert.deepEqual(with_defaults(null), defaults);
    assert.deepEqual(with_defaults({ schedule: null }), defaults);
});

test('settings that are stored are kept', () => {
    const settings = with_defaults({ empty_trash: true, schedule: { time: '04:30' }, later: 1 });
    assert.equal(settings.empty_trash, true);
    assert.equal(settings.later, 1);
    assert.deepEqual(settings.schedule, { ...with_defaults().schedule, time: '04:30' });
});

test('the defaults do not change with the settings made from them', () => {
    with_defaults({}).schedule.time = '23:59';
    assert.equal(with_defaults({}).schedule.time, '03:00');
});
