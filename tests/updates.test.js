import './environment.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { compare_versions } from '../extension/shared/add_on.js';

const read = path => JSON.parse(readFileSync(new URL('../' + path, import.meta.url), 'utf8'));
const settle = () => new Promise(resolve => setImmediate(resolve));
let count = 0;

// the module as it is after a start of Thunderbird, with what it calls
async function load_updates(stored = {}, installed_version = '1.7') {
    const listeners = {};
    const listen = name => ({
        addListener: listener => {
            listeners[name] = listener;
        },
    });
    const loaded = { listeners, stored, state: { busy: false }, reloads: 0, popups: 0, check: null };
    messenger.runtime = {
        getManifest: () => ({ version: installed_version, homepage_url: 'https://example.org' }),
        reload: () => loaded.reloads++,
        onUpdateAvailable: listen('available'),
        onMessage: listen('message'),
        onInstalled: listen('installed'),
    };
    messenger.storage = {
        local: {
            get: async () => structuredClone(stored),
            set: async values => Object.assign(stored, structuredClone(values)),
        },
    };
    messenger.compactor = { get_state: async () => loaded.state };
    messenger.add_on_updates = { check: () => loaded.check };
    messenger.browserAction = { openPopup: async () => ++loaded.popups > 0 };
    return { ...await import('../extension/background/updates.js?' + ++count), loaded };
}

test('an update is installed only while no scan or run is going', async () => {
    const { install_update_when_idle, is_update_near, loaded } = await load_updates();
    install_update_when_idle({ busy: false });
    assert.equal(is_update_near(), false);
    loaded.state = { busy: true };
    loaded.listeners.available();
    await settle();
    assert.equal(is_update_near(), true);
    assert.equal(loaded.reloads, 0);
    install_update_when_idle({ busy: false });
    await settle();
    install_update_when_idle({ busy: false });
    await settle();
    assert.equal(loaded.reloads, 1);
    assert.deepEqual(loaded.stored, {});
});

test('an update that arrives while nothing is going is installed at once', async () => {
    const { loaded } = await load_updates();
    loaded.listeners.available();
    await settle();
    assert.equal(loaded.reloads, 1);
});

test('an update that was asked for is installed after the check, and opens the release notes', async () => {
    const { loaded } = await load_updates();
    const check = Promise.withResolvers();
    loaded.check = check.promise;
    const answer = loaded.listeners.message({ type: 'check_for_updates' });
    loaded.listeners.available();
    await settle();
    assert.equal(loaded.reloads, 0);
    check.resolve({ status: 'updating', version: '1.8' });
    assert.deepEqual(await answer, { status: 'updating', version: '1.8' });
    await settle();
    assert.equal(loaded.reloads, 1);
    assert.deepEqual(loaded.stored, { open_notes_after_update: true });
});

test('an update that waits for longer than a minute opens nothing', async t => {
    t.mock.timers.enable({ apis: ['Date'] });
    const { install_update_when_idle, loaded } = await load_updates();
    loaded.check = Promise.resolve({ status: 'updating', version: '1.8' });
    loaded.state = { busy: true };
    await loaded.listeners.message({ type: 'check_for_updates' });
    loaded.listeners.available();
    await settle();
    t.mock.timers.tick(60 * 1000);
    install_update_when_idle({ busy: false });
    await settle();
    assert.equal(loaded.reloads, 1);
    assert.deepEqual(loaded.stored, {});
});

test('the release notes are offered from the version whose notes were seen last', async () => {
    const first = await load_updates();
    first.loaded.listeners.installed({ reason: 'update', previousVersion: '1.6' });
    await settle();
    assert.deepEqual(first.loaded.stored, { update_notice: { from: '1.6', to: '1.7' } });
    const second = await load_updates({ ...first.loaded.stored, open_notes_after_update: true }, '1.8');
    second.loaded.listeners.installed({ reason: 'update', previousVersion: '1.7' });
    await settle();
    assert.deepEqual(second.loaded.stored.update_notice, { from: '1.6', to: '1.8' });
    assert.deepEqual([first.loaded.popups, second.loaded.popups], [0, 1]);
});

test('an installation, or an older version, offers no release notes', async () => {
    const { loaded } = await load_updates();
    loaded.listeners.installed({ reason: 'install' });
    loaded.listeners.installed({ reason: 'update', previousVersion: '1.7' });
    loaded.listeners.installed({ reason: 'update', previousVersion: '1.8' });
    await settle();
    assert.deepEqual(loaded.stored, {});
});

test('the list of updates goes up to the version of the add-on at most', () => {
    const manifest = read('extension/manifest.json');
    const { id, strict_min_version, update_url } = manifest.browser_specific_settings.gecko;
    const { updates } = read(update_url.split('/').at(-1)).addons[id];
    updates.forEach((update, index) => {
        assert.ok(index === 0 || compare_versions(update.version, updates[index - 1].version) > 0, update.version);
        assert.ok(update.update_link.endsWith('/' + update.version + '/compact-everything.xpi'), update.version);
        assert.match(update.update_hash, /^sha256:[0-9a-f]{64}$/);
    });
    assert.ok(compare_versions(updates.at(-1).version, manifest.version) <= 0);
    assert.equal(updates.at(-1).applications.gecko.strict_min_version, strict_min_version);
});
