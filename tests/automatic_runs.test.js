import './environment.js';
import assert from 'node:assert/strict';
import test, { mock } from 'node:test';

const minute = 60 * 1000;
const noon = new Date(2026, 11, 1, 12).getTime();
const at = (day, hour) => new Date(2026, 11, day, hour).getTime();

let stored = {
    settings: { schedule: { frequency: 'daily', time: '03:00', empty_trash: true } },
    schedule_state: { since: at(1, 1), anchor: null },
};
let failing_writes = 0;
let answer = { busy: false };
let state = { busy: false };
const starts = [];
const ignored = { addListener() {} };
messenger.runtime = { ...messenger.runtime, onUpdateAvailable: ignored, onMessage: ignored, onInstalled: ignored };
messenger.storage = {
    local: {
        get: async () => structuredClone(stored),
        set: async values => {
            if (failing_writes > 0) {
                failing_writes--;
                throw new Error('the disk is full');
            }
            stored = { ...stored, ...structuredClone(values) };
        },
    },
};
messenger.compactor = {
    get_state: async () => state,
    start: async options => {
        starts.push({ minutes: (Date.now() - noon) / minute, options });
        return answer;
    },
};
const network = { onLine: true };
Object.defineProperty(globalThis, 'navigator', { value: network });

mock.timers.enable({ apis: ['Date', 'setInterval'], now: noon });
await import('../extension/background/schedule.js');

async function let_pass(minutes) {
    for (let passed = 0; passed < minutes; passed++) {
        mock.timers.tick(minute);
        await new Promise(resolve => setImmediate(resolve));
    }
}
const taken = () => starts.splice(0).map(start => start.minutes);

test('a run that was missed starts three minutes after Thunderbird', async () => {
    await let_pass(2);
    assert.deepEqual(taken(), []);
    await let_pass(1);
    assert.deepEqual(starts[0].options, { empty_trash: true, empty_junk: false, trigger: 'automatic' });
    assert.deepEqual(taken(), [3]);
});

test('a run that does not start is tried again after twice as long each time, up to four hours', async () => {
    await let_pass(705);
    assert.deepEqual(taken(), [18, 48, 108, 228, 468, 708]);
});

test('the next slot does not wait for the one before it, and is run once', async () => {
    answer = { busy: true, progress: { trigger: 'automatic' } };
    await let_pass(252);
    assert.deepEqual(taken(), [900]);
    assert.deepEqual(stored.schedule_state, { since: at(1, 1), anchor: at(2, 3) });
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
    assert.equal(stored.schedule_state.anchor, at(3, 3));
});

test('a run that gives way to a manual one is not stored as run', async () => {
    answer = { busy: true, progress: { trigger: 'manual' } };
    await let_pass(24 * 60);
    assert.ok(taken().length > 0);
    assert.equal(stored.schedule_state.anchor, at(3, 3));
    answer = { busy: true, progress: { trigger: 'automatic' } };
    await let_pass(1);
    assert.equal(taken().length, 1);
    assert.equal(stored.schedule_state.anchor, at(4, 3));
});

test('a run that was missed while the computer slept starts three minutes after it wakes up', async () => {
    mock.timers.setTime(at(5, 9));
    await let_pass(3);
    assert.deepEqual(taken(), []);
    await let_pass(1);
    assert.equal(taken().length, 1);
    assert.equal(stored.schedule_state.anchor, at(5, 3));
});

test('a run whose slot cannot be stored is not started again', async t => {
    t.mock.method(console, 'error', () => {});
    failing_writes = 1;
    await let_pass(24 * 60);
    assert.equal(taken().length, 1);
    assert.equal(console.error.mock.callCount(), 1);
    assert.equal(stored.schedule_state.anchor, at(6, 3));
});

test('a schedule that is off runs nothing and stores nothing', async () => {
    stored = { settings: { schedule: { frequency: 'off' } } };
    await let_pass(2 * 24 * 60);
    assert.deepEqual(taken(), []);
    assert.deepEqual(stored, { settings: { schedule: { frequency: 'off' } } });
});
