import { create_local_storage, settle } from './environment.js';
import assert from 'node:assert/strict';
import test from 'node:test';

// what is stored, and how many of the next writes fail
const local = create_local_storage();
messenger.storage = { local };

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
const finishes = () => local.stored.history.map(entry => entry.finished_at);

test('a run is kept once, as the last result and in the history', async () => {
    local.stored = {};
    const now = Date.now();
    await remember_result(done(now, 5));
    await remember_result(done(now, 5));
    assert.deepEqual(finishes(), [now]);
    assert.equal(local.stored.history[0].trigger, 'automatic');
    assert.equal(local.stored.last_result.recovered_bytes, 5);
});

test('a run that is going, or has no result, is not kept', async () => {
    local.stored = {};
    await remember_result({ phase: 'running', result: null });
    await remember_result({ phase: 'done', result: null });
    assert.deepEqual(local.stored, {});
});

test('the history keeps twelve calendar months, the current one included', async t => {
    for (const [now, oldest] of [
        [new Date(2026, 11, 31, 23), new Date(2026, 0, 1)],
        [new Date(2026, 0, 1), new Date(2025, 1, 1)],
    ]) {
        t.mock.timers.enable({ apis: ['Date'], now });
        local.stored = { history: [{ finished_at: oldest.getTime() - 1 }, { finished_at: oldest.getTime() }] };
        await remember_result(done(now.getTime()));
        assert.deepEqual(finishes(), [oldest.getTime(), now.getTime()]);
        t.mock.timers.reset();
    }
});

test('a history that does not exist yet starts with the last result', async () => {
    const now = Date.now();
    local.stored = { last_result: { finished_at: now - day, recovered_bytes: 7 } };
    await remember_result(done(now + 2));
    assert.deepEqual(finishes(), [now - day, now + 2]);
    assert.equal(local.stored.history[0].trigger, 'manual');
});

test('results that come at the same time are both kept', async () => {
    local.stored = {};
    const now = Date.now();
    await Promise.all([remember_result(done(now + 20)), remember_result(done(now + 21))]);
    assert.deepEqual(finishes(), [now + 20, now + 21]);
});

test('a result that can never be stored is tried for an hour', async t => {
    t.mock.method(console, 'error', () => {});
    t.mock.timers.enable({ apis: ['setTimeout'] });
    local.stored = {};
    local.failing_writes = 1000;
    await remember_result(done(Date.now() + 10));
    for (let minutes = 0; minutes < 100; minutes++) {
        t.mock.timers.tick(60 * 1000);
        await settle();
    }
    assert.equal(1000 - local.failing_writes, 61);
    local.failing_writes = 0;
});

test('a result that cannot be stored is tried again, also after a later one', async t => {
    t.mock.method(console, 'error', () => {});
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const now = Date.now();
    local.stored = {};
    local.failing_writes = 1;
    await remember_result(done(now + 3, 3));
    assert.deepEqual(local.stored, {});
    await remember_result(done(now + 4, 4));
    assert.deepEqual(finishes(), [now + 4]);
    t.mock.timers.tick(60 * 1000);
    await settle();
    assert.deepEqual(finishes(), [now + 4, now + 3]);
    assert.equal(local.stored.last_result.recovered_bytes, 4);
});
