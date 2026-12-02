import './environment.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { compare_versions, HOMEPAGE_URL } from '../extension/shared/add_on.js';
import { EMPTY_KINDS, empty_kinds_text, percent_done, running_part } from '../extension/shared/runs.js';
import { with_defaults } from '../extension/shared/settings.js';
import { on_stored_change } from '../extension/shared/storage.js';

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

test('a run is emptying while its emptying is active, then compacting until it ends', () => {
    const emptying = active => ({ active, done: 1, total: 2 });
    const progress = { done: 3, total: 4 };
    const part = (phase, active) =>
        running_part({ phase, emptying: active === null ? null : emptying(active), progress });
    assert.deepEqual(part('emptying', true), { is_emptying: true, work: emptying(true) });
    assert.deepEqual(part('stopping', true), { is_emptying: true, work: emptying(true) });
    assert.deepEqual(part('running', false), { is_emptying: false, work: progress });
    assert.deepEqual(part('stopping', null), { is_emptying: false, work: progress });
    assert.equal(part('done', false), null);
    assert.equal(part('ready', null), null);
    assert.equal(running_part({ phase: 'scanning', emptying: null, progress: null }), null);
});

test('a change in storage is told when it is of one of the keys, in the local storage', () => {
    const listeners = [];
    messenger.storage = { onChanged: { addListener: listener => listeners.push(listener) } };
    let told = 0;
    on_stored_change(['history', 'schedule_state'], () => told++);
    listeners[0]({ schedule_state: {} }, 'local');
    listeners[0]({ history: {}, settings: {} }, 'local');
    listeners[0]({ settings: {} }, 'local');
    listeners[0]({ history: {} }, 'sync');
    assert.equal(told, 2);
    delete messenger.storage;
});

test('settings that are missing get their defaults', () => {
    const defaults = with_defaults();
    assert.deepEqual(defaults, {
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
    });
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
    const settings = with_defaults({});
    settings.schedule.time = '23:59';
    settings.schedule.weekdays.push(5);
    assert.equal(with_defaults({}).schedule.time, '03:00');
    assert.deepEqual(with_defaults({}).schedule.weekdays, [1]);
});
