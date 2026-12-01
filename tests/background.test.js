import './environment.js';
import assert from 'node:assert/strict';
import test from 'node:test';

// what is stored and shown, and how often the add-on was reloaded
let stored = {};
const titles = [];
let reloads = 0;
let on_update = null;
let on_update_available = null;
const ignored = { addListener() {} };
messenger.runtime = {
    ...messenger.runtime,
    reload: () => reloads++,
    onUpdateAvailable: {
        addListener: listener => {
            on_update_available = listener;
        },
    },
    onMessage: ignored,
    onInstalled: ignored,
};
messenger.storage = {
    local: {
        get: async () => structuredClone(stored),
        set: async values => {
            stored = { ...stored, ...structuredClone(values) };
        },
    },
    onChanged: ignored,
};
messenger.browserAction = {
    setBadgeText: async () => {},
    setTitle: async ({ title }) => titles.push(title),
    setLabel: async () => {},
    setBadgeBackgroundColor: async () => {},
};
messenger.compactor = {
    get_state: async () => ({ busy: true }),
    on_update: {
        addListener: listener => {
            on_update = listener;
        },
    },
};
globalThis.setInterval = () => {};

await import('../extension/background/background.js');
const settle = () => new Promise(resolve => setImmediate(resolve));

test('a run shows on the toolbar button, and when it has ended it is kept and an update installed', async () => {
    on_update_available();
    await settle();
    on_update({ phase: 'running', busy: true, emptying: null, progress: { done: 1, total: 2 }, result: null });
    await settle();
    assert.equal(titles.at(-1), 'compacting folders: 1 of 2');
    assert.equal(reloads, 0);
    const result = { finished_at: Date.now(), started_at: Date.now(), trigger: 'manual', recovered_bytes: 7 };
    on_update({ phase: 'done', busy: false, emptying: null, progress: { done: 2, total: 2 }, result });
    await settle();
    assert.equal(titles.at(-1), 'compact everything');
    assert.equal(stored.last_result.recovered_bytes, 7);
    assert.equal(stored.history.length, 1);
    assert.equal(reloads, 1);
});
