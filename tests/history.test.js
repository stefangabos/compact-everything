import './environment.js';
import assert from 'node:assert/strict';
import test from 'node:test';

// what is stored, and how many of the next writes fail
let stored = {};
let failing_writes = 0;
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

const { remember_result } = await import('../extension/background/history.js');

const day = 24 * 60 * 60 * 1000;
const done = (finished_at, recovered_bytes = 1) => ({
    phase: 'done',
    result: {
        finished_at,
        started_at: finished_at - 1000,
        trigger: 'automatic',
        recovered_bytes,
        emptied_bytes: 0,
        emptied_kinds: [],
        emptied_messages: 0,
        folder_count: 2,
        failed_count: 0,
        stopped: false,
    },
});
const finishes = () => stored.history.map(entry => entry.finished_at);

test('a run is kept once, as the last result and in the history', async () => {
    stored = {};
    const now = Date.now();
    await remember_result(done(now, 5));
    await remember_result(done(now, 5));
    assert.deepEqual(finishes(), [now]);
    assert.equal(stored.history[0].trigger, 'automatic');
    assert.equal(stored.last_result.recovered_bytes, 5);
});

test('a run that is going, or has no result, is not kept', async () => {
    stored = {};
    await remember_result({ phase: 'running', result: null });
    await remember_result({ phase: 'done', result: null });
    assert.deepEqual(stored, {});
});

test('the history keeps twelve calendar months, the current one included', async t => {
    for (const [now, oldest] of [
        [new Date(2026, 11, 31, 23), new Date(2026, 0, 1)],
        [new Date(2026, 0, 1), new Date(2025, 1, 1)],
    ]) {
        t.mock.timers.enable({ apis: ['Date'], now });
        stored = { history: [{ finished_at: oldest.getTime() - 1 }, { finished_at: oldest.getTime() }] };
        await remember_result(done(now.getTime()));
        assert.deepEqual(finishes(), [oldest.getTime(), now.getTime()]);
        t.mock.timers.reset();
    }
});

test('a history that does not exist yet starts with the last result', async () => {
    const now = Date.now();
    stored = { last_result: { finished_at: now - day, recovered_bytes: 7 } };
    await remember_result(done(now + 2));
    assert.deepEqual(finishes(), [now - day, now + 2]);
    assert.equal(stored.history[0].trigger, 'manual');
});

test('a result that can never be stored is tried for an hour', async t => {
    t.mock.method(console, 'error', () => {});
    t.mock.timers.enable({ apis: ['setTimeout'] });
    stored = {};
    failing_writes = 1000;
    await remember_result(done(Date.now() + 10));
    for (let minutes = 0; minutes < 100; minutes++) {
        t.mock.timers.tick(60 * 1000);
        await new Promise(resolve => setImmediate(resolve));
    }
    assert.equal(1000 - failing_writes, 61);
    failing_writes = 0;
});

test('a result that cannot be stored is tried again, also after a later one', async t => {
    t.mock.method(console, 'error', () => {});
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const now = Date.now();
    stored = {};
    failing_writes = 1;
    await remember_result(done(now + 3, 3));
    assert.deepEqual(stored, {});
    await remember_result(done(now + 4, 4));
    assert.deepEqual(finishes(), [now + 4]);
    t.mock.timers.tick(60 * 1000);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(finishes(), [now + 4, now + 3]);
    assert.equal(stored.last_result.recovered_bytes, 4);
});
