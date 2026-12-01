import './environment.js';
import assert from 'node:assert/strict';
import test from 'node:test';

// what is stored, and whether it can be written
let stored = {};
let is_full = false;
messenger.storage = {
    local: {
        get: async () => structuredClone(stored),
        set: async values => {
            if (is_full) {
                throw new Error('the disk is full');
            }
            stored = { ...stored, ...structuredClone(values) };
        },
    },
};

const { change_settings, current_settings, load_stored, on_store, store_settings } =
    await import('../extension/popup/stored.js');

const weekly = {
    frequency: 'weekly',
    time: '03:00',
    weekdays: [1],
    month_day: 1,
    empty_trash: false,
    empty_junk: false,
};
const daily = { ...weekly, frequency: 'daily' };
const schedule_state = { since: 5, anchor: 6 };

async function start_with(schedule) {
    is_full = false;
    stored = { settings: { schedule }, schedule_state };
    await load_stored();
}

test('a schedule that runs at other times starts over', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: 1000 });
    for (const change of [{ frequency: 'daily' }, { time: '04:00' }, { weekdays: [1, 2] }, { month_day: 'last' }]) {
        await start_with(weekly);
        change_settings({ schedule: { ...weekly, ...change } });
        await store_settings();
        assert.deepEqual(stored.settings.schedule, { ...weekly, ...change });
        assert.deepEqual(stored.schedule_state, { since: 1000, anchor: null });
    }
});

test('a schedule that empties something else goes on', async () => {
    await start_with(weekly);
    change_settings({ schedule: { ...weekly, empty_trash: true } });
    await store_settings();
    assert.equal(stored.settings.schedule.empty_trash, true);
    assert.deepEqual(stored.schedule_state, schedule_state);
});

test('a schedule that could not be stored starts over when it is stored with another setting', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: 1000 });
    await start_with(weekly);
    is_full = true;
    change_settings({ schedule: daily });
    await assert.rejects(store_settings());
    assert.deepEqual(stored.settings.schedule, weekly);
    is_full = false;
    t.mock.timers.tick(500);
    change_settings({ show_label: false });
    await store_settings();
    assert.deepEqual(stored.settings.schedule, daily);
    assert.deepEqual(stored.schedule_state, { since: 1500, anchor: null });
});

test('who listens learns whether the settings are stored', async () => {
    const learned = [];
    on_store(is_stored => learned.push(is_stored));
    await start_with(weekly);
    is_full = true;
    change_settings({ show_label: false });
    await assert.rejects(store_settings());
    is_full = false;
    change_settings({ show_label: true });
    await store_settings();
    assert.deepEqual(learned, [false, true]);
});

test('settings are stored only over ones that could be read', async t => {
    t.mock.method(console, 'error', () => {});
    await start_with(weekly);
    t.mock.method(messenger.storage.local, 'get', async () => {
        throw new Error('not readable');
    });
    await load_stored();
    change_settings({ empty_trash: true });
    assert.equal(current_settings().empty_trash, true);
    await assert.rejects(store_settings());
    assert.deepEqual(stored, { settings: { schedule: weekly }, schedule_state });
});
