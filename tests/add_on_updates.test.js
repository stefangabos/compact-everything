import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const script = readFileSync(new URL('../extension/api/add_on_updates/implementation.js', import.meta.url), 'utf8');
const ID = 'compact-everything@example.org';
const minute = 60 * 1000;
const settle = () => new Promise(resolve => setImmediate(resolve));

// an update of the add-on, which tells its listeners what becomes of it in the way the given install does
function create_install(version, install = listener => listener.onInstallPostponed()) {
    const listeners = new Set();
    const update = {
        version,
        state: 'available',
        error: 0,
        cancelled: false,
        installed: false,
        existingAddon: { id: ID },
        addListener: listener => listeners.add(listener),
        removeListener: listener => listeners.delete(listener),
        listener_count: () => listeners.size,
        install() {
            update.installed = true;
            for (const listener of [...listeners]) {
                install(listener, update);
            }
        },
        cancel() {
            update.cancelled = true;
        },
    };
    return update;
}

// the API with an add-on manager that answers a check in the given way, as (listener) => listener.onUpdateFinished()
function load_add_on_updates({ check, installs = [], add_on = true } = {}) {
    const calls = { checks: 0 };
    const AddonManager = {
        STATE_AVAILABLE: 'available',
        STATE_DOWNLOADING: 'downloading',
        STATE_DOWNLOADED: 'downloaded',
        STATE_POSTPONED: 'postponed',
        STATE_INSTALLING: 'installing',
        UPDATE_STATUS_NO_ERROR: 0,
        UPDATE_STATUS_TIMEOUT: -1,
        UPDATE_STATUS_DOWNLOAD_ERROR: -2,
        UPDATE_STATUS_PARSE_ERROR: -3,
        UPDATE_STATUS_UNKNOWN_FORMAT: -4,
        ERROR_NETWORK_FAILURE: -1,
        ERROR_INCORRECT_HASH: -2,
        ERROR_CORRUPT_FILE: -3,
        UPDATE_WHEN_USER_REQUESTED: 1,
        getAddonByID: async id => add_on && id === ID && {
            findUpdates(listener, reason) {
                calls.checks++;
                calls.reason = reason;
                check(listener);
            },
        },
        getAllInstalls: async () => installs,
    };
    const modules = {
        ExtensionCommon: { ExtensionAPI: class {} },
        AddonManager,
        setTimeout: (...parameters) => setTimeout(...parameters),
        clearTimeout: timer => clearTimeout(timer),
    };
    const scope = vm.createContext({ console, ChromeUtils: { importESModule: () => modules } });
    vm.runInContext(script, scope);
    const api = new scope.add_on_updates().getAPI({ extension: { id: ID } }).add_on_updates;
    // what comes from the scope of the API compares with what is made here only as data
    const check_for_update = async () => JSON.parse(JSON.stringify(await api.check()));
    return { check_for_update, calls };
}

const found = update => listener => {
    listener.onUpdateAvailable(null, update);
    listener.onUpdateFinished(null, 0);
};
const finished = status => listener => listener.onUpdateFinished(null, status);

test('a check that finds nothing says the add-on is the latest', async () => {
    const { check_for_update, calls } = load_add_on_updates({ check: finished(0) });
    assert.deepEqual(await check_for_update(), { status: 'latest' });
    assert.equal(calls.reason, 1);
});

test('an update that is found is installed, and Thunderbird takes it on', async () => {
    for (const install of [listener => listener.onInstallPostponed(), listener => listener.onInstallEnded()]) {
        const update = create_install('1.8', install);
        const { check_for_update } = load_add_on_updates({ check: found(update) });
        assert.deepEqual(await check_for_update(), { status: 'updating', version: '1.8' });
        assert.equal(update.listener_count(), 0);
    }
});

test('an update that waits to be installed already is the update', async () => {
    const waiting = { ...create_install('1.9'), state: 'postponed' };
    const other = { ...create_install('2.0'), state: 'postponed', existingAddon: { id: 'another@example.org' } };
    const { check_for_update } = load_add_on_updates({ check: finished(0), installs: [other, waiting] });
    assert.deepEqual(await check_for_update(), { status: 'updating', version: '1.9' });
});

test('an update that failed or was cancelled before is not waiting', async () => {
    const failed = { ...create_install('1.9'), state: 'failed' };
    const { check_for_update } = load_add_on_updates({ check: finished(0), installs: [failed] });
    assert.deepEqual(await check_for_update(), { status: 'latest' });
});

test('a check that fails says why', async () => {
    const reasons = [
        [-1, 'GitHub could not be reached'],
        [-2, 'GitHub could not be reached'],
        [-3, 'the update list could not be read'],
        [-4, 'the update list could not be read'],
        [-9, 'the update check failed (error -9)'],
    ];
    for (const [status, reason] of reasons) {
        const { check_for_update } = load_add_on_updates({ check: finished(status) });
        assert.deepEqual(await check_for_update(), { status: 'error', reason });
    }
    const { check_for_update } = load_add_on_updates({ add_on: false });
    assert.deepEqual(await check_for_update(), { status: 'error', reason: 'the add-on is not installed' });
});

test('an update that cannot be installed says why', async () => {
    const failing = (event, error) => (listener, update) => {
        update.error = error;
        listener[event]();
    };
    const reasons = [
        [failing('onDownloadFailed', -1), 'the update could not be downloaded'],
        [failing('onDownloadFailed', -2), 'the download has a bad checksum'],
        [failing('onInstallFailed', -3), 'the downloaded file is damaged'],
        [failing('onInstallFailed', -7), 'the update failed (error -7)'],
        [failing('onDownloadCancelled'), 'the update was cancelled'],
        [failing('onInstallCancelled'), 'the update was cancelled'],
        [() => {
            throw new Error('no space');
        }, 'no space'],
    ];
    for (const [install, reason] of reasons) {
        const update = create_install('1.8', install);
        const { check_for_update } = load_add_on_updates({ check: found(update) });
        assert.deepEqual(await check_for_update(), { status: 'error', reason });
        assert.equal(update.listener_count(), 0);
    }
});

test('a check while another one is going joins it, and the next one is a check of its own', async () => {
    let answer = null;
    const { check_for_update, calls } = load_add_on_updates({
        check: listener => {
            answer = () => listener.onUpdateFinished(null, 0);
        },
    });
    const first = check_for_update();
    const second = check_for_update();
    await settle();
    answer();
    assert.deepEqual(await Promise.all([first, second]), [{ status: 'latest' }, { status: 'latest' }]);
    assert.equal(calls.checks, 1);
    const third = check_for_update();
    await settle();
    answer();
    await third;
    assert.equal(calls.checks, 2);
});

test('a check that does not finish is given up, and installs nothing it finds later', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let answer = null;
    const update = create_install('1.8');
    const { check_for_update } = load_add_on_updates({
        check: listener => {
            answer = () => found(update)(listener);
        },
    });
    const given_up = check_for_update();
    await settle();
    t.mock.timers.tick(5 * minute);
    assert.deepEqual(await given_up, { status: 'error', reason: 'the update check did not finish' });
    answer();
    await settle();
    assert.equal(update.installed, false);
});

test('an update still downloading when the check is given up is cancelled, one being installed is not', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    for (const [state, cancelled] of [['downloading', true], ['installing', false]]) {
        const update = create_install('1.8', (listener, install) => {
            install.state = state;
        });
        const { check_for_update } = load_add_on_updates({ check: found(update) });
        const given_up = check_for_update();
        await settle();
        t.mock.timers.tick(5 * minute);
        assert.deepEqual(await given_up, { status: 'error', reason: 'the update check did not finish' });
        assert.equal(update.cancelled, cancelled, state);
    }
});
