import { create_local_storage, settle } from './environment.js';
import assert from 'node:assert/strict';
import test, { mock } from 'node:test';

const MINUTE = 60 * 1000;
const NOON = new Date(2026, 11, 1, 12).getTime();
const at = (day, hour) => new Date(2026, 11, day, hour).getTime();

const local = create_local_storage({
    settings: { schedule: { frequency: 'daily', time: '03:00', empty_trash: true } },
    schedule_state: { since: at(1, 1), anchor: null },
});
let answer = { busy: false };
let state = { busy: false };
const starts = [];
const ignored = { addListener() {} };
messenger.runtime = { ...messenger.runtime, onUpdateAvailable: ignored, onMessage: ignored, onInstalled: ignored };
messenger.storage = { local };
messenger.compactor = {
    get_state: async () => state,
    start: async options => {
        starts.push({ minutes: (Date.now() - NOON) / MINUTE, options });
        return answer;
    },
};
const network = { onLine: true };
Object.defineProperty(globalThis, 'navigator', { value: network });

mock.timers.enable({ apis: ['Date', 'setInterval'], now: NOON });
await import('../extension/background/schedule.js');

// the tests follow one another on one clock, from noon on December 1, each from where the one before it stopped
async function let_pass(minutes) {
    for (let passed = 0; passed < minutes; passed++) {
        mock.timers.tick(MINUTE);
        await settle();
    }
}
async function let_pass_until(moment) {
    await let_pass((moment - Date.now()) / MINUTE);
}

const taken = () => starts.splice(0).map(start => start.minutes);

test('a run that was missed starts three minutes after Thunderbird starts', async () => {
    await let_pass(2);
    assert.deepEqual(taken(), []);
    await let_pass(1);
    assert.deepEqual(starts[0].options, { empty_trash: true, empty_junk: false, trigger: 'automatic' });
    assert.deepEqual(taken(), [3]);
});

test('a run that does not start is tried again after twice as long each time, up to four hours', async () => {
    await let_pass_until(at(2, 0));
    assert.deepEqual(taken(), [18, 48, 108, 228, 468, 708]);
});

test('the next slot does not wait for the one before it, and is run once', async () => {
    answer = { busy: true, progress: { trigger: 'automatic' } };
    await let_pass_until(at(2, 3));
    assert.deepEqual(taken(), [900]);
    assert.deepEqual(local.stored.schedule_state, { since: at(1, 1), anchor: at(2, 3) });
});

test('a run waits while another one is going, or there is no network', async () => {
    state = { busy: true };
    await let_pass(24 * 60);
    assert.deepEqual(taken(), []);
    state = { busy: false };
    network.onLine = false;
    await let_pass(10);
    assert.deepEqual(taken(), []);
    network.onLine = true;
    await let_pass(1);
    assert.equal(taken().length, 1);
    assert.equal(local.stored.schedule_state.anchor, at(3, 3));
});

test('a run that gives way to a manual one is not stored as run', async () => {
    answer = { busy: true, progress: { trigger: 'manual' } };
    await let_pass(24 * 60);
    assert.ok(taken().length > 0);
    assert.equal(local.stored.schedule_state.anchor, at(3, 3));
    answer = { busy: true, progress: { trigger: 'automatic' } };
    await let_pass(1);
    assert.equal(taken().length, 1);
    assert.equal(local.stored.schedule_state.anchor, at(4, 3));
});

test('a run that was missed while the computer slept starts three minutes after it wakes up', async () => {
    mock.timers.setTime(at(5, 9));
    await let_pass(3);
    assert.deepEqual(taken(), []);
    await let_pass(1);
    assert.equal(taken().length, 1);
    assert.equal(local.stored.schedule_state.anchor, at(5, 3));
});

test('a run whose slot cannot be stored is not started again', async t => {
    t.mock.method(console, 'error', () => {});
    local.failing_writes = 1;
    await let_pass(24 * 60);
    assert.equal(taken().length, 1);
    assert.equal(console.error.mock.callCount(), 1);
    assert.equal(local.stored.schedule_state.anchor, at(6, 3));
});

test('a schedule that is off runs nothing and stores nothing', async () => {
    local.stored = { settings: { schedule: { frequency: 'off' } } };
    await let_pass(2 * 24 * 60);
    assert.deepEqual(taken(), []);
    assert.deepEqual(local.stored, { settings: { schedule: { frequency: 'off' } } });
});
