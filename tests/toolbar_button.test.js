import './environment.js';
import assert from 'node:assert/strict';
import test from 'node:test';

// what the toolbar button is set to, one call after the other
let calls = [];
const record = name => async details => {
    calls.push([name, Object.values(details)[0]]);
};
messenger.browserAction = {
    setBadgeText: record('badge'),
    setTitle: record('title'),
    setLabel: record('label'),
    setBadgeBackgroundColor: record('color'),
};
let stored = {};
let on_changed = null;
messenger.storage = {
    local: { get: async () => stored },
    onChanged: {
        addListener: listener => {
            on_changed = listener;
        },
    },
};
const settle = () => new Promise(resolve => setImmediate(resolve));
const taken = () => calls.splice(0);

const { show_progress } = await import('../extension/background/toolbar_button.js');
await settle();

const idle = { phase: 'ready', busy: false, emptying: null, progress: null };
const progress = (done, total) => ({ phase: 'running', busy: true, emptying: null, progress: { done, total } });
const emptying = (phase, active) => ({
    phase,
    busy: true,
    emptying: { active, kinds: ['trash', 'junk'], done: 1, total: 3 },
    progress: { done: 0, total: 8 },
});

test('the label is the name of the add-on, unless it is turned off', async () => {
    assert.deepEqual(taken().filter(([name]) => name === 'label'), [['label', 'compact everything']]);
    stored = { settings: { show_label: false } };
    on_changed({ settings: {} }, 'local');
    await settle();
    assert.deepEqual(taken(), [['label', '']]);
    on_changed({ history: {} }, 'local');
    on_changed({ settings: {} }, 'sync');
    await settle();
    assert.deepEqual(taken(), []);
});

test('the badge shows how far a run is, until it ends', () => {
    show_progress(idle);
    assert.deepEqual(taken(), [['badge', ''], ['title', 'compact everything']]);
    show_progress(emptying('emptying', true));
    assert.deepEqual(taken(), [['badge', '33%'], ['title', 'emptying trash and spam: 1 of 3']]);
    show_progress(emptying('running', false));
    assert.deepEqual(taken(), [['badge', '0%'], ['title', 'compacting folders: 0 of 8']]);
    show_progress({ ...progress(4, 8), phase: 'stopping' });
    assert.deepEqual(taken(), [['badge', '50%'], ['title', 'compacting folders: 4 of 8']]);
    show_progress({ ...progress(8, 8), phase: 'done', busy: false });
    assert.deepEqual(taken(), [['badge', ''], ['title', 'compact everything']]);
});

test('the button is left alone while what it shows stays the same', () => {
    show_progress(progress(100, 1000));
    taken();
    show_progress(progress(100, 1000));
    assert.deepEqual(taken(), []);
    show_progress(progress(101, 1000));
    assert.deepEqual(taken(), [['title', 'compacting folders: 101 of 1000']]);
});
