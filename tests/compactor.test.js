import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { EMPTY_KINDS } from '../extension/shared/runs.js';
import { create_account, create_folder, folder_flags, load_compactor, wait_until_idle } from './compactor_stand_in.js';

const schema_url = new URL('../extension/api/compactor/schema.json', import.meta.url);
const [{ types }] = JSON.parse(readFileSync(schema_url, 'utf8'));
const { value_of } = load_compactor([]);
// what comes from the scope of the API compares with what is made here only as data
const data = value => JSON.parse(JSON.stringify(value));

async function run(accounts, options = {}) {
    const loaded = load_compactor(accounts);
    await loaded.api.start(options);
    return { ...loaded, state: await wait_until_idle(loaded.api) };
}

const failing = status => ({ expungedBytes: 10, compact: listener => listener.OnStopRunningUrl(null, status) });

test('the kinds that can be emptied are the same in the API and in the rest of the add-on', () => {
    assert.deepEqual(data(value_of('EMPTY_KINDS')), EMPTY_KINDS);
});

// whether a value is what a part of the schema describes, and so is all that is in it
function check_value(value, described, path) {
    const { type, enum: values, choices, items, properties } = described.$ref
        ? types.find(candidate => candidate.id === described.$ref)
        : described;
    if (choices) {
        check_value(value, choices.find(choice => (choice.type === 'null') === (value === null)), path);
    } else if (type === 'null') {
        assert.equal(value, null, path);
    } else if (type === 'array') {
        assert.ok(Array.isArray(value), path);
        value.forEach((item, index) => check_value(item, items, path + '[' + index + ']'));
    } else if (type === 'object') {
        for (const [name, part] of Object.entries(properties)) {
            if (name in value || !part.optional) {
                check_value(value[name], part, path + '.' + name);
            }
        }
        assert.deepEqual(Object.keys(value).filter(name => !(name in properties)), [], path);
    } else {
        assert.ok(type === 'integer' ? Number.isInteger(value) : typeof value === type, path + ' is ' + value);
        assert.ok(!values || values.includes(value), path + ' is ' + value);
    }
}

test('the state is what the schema describes', async () => {
    const seen = [];
    const look = () => seen.push(api.get_state());
    const trash = create_folder('a://trash', { flags: folder_flags.Trash, messages: [1], emptyTrash: look });
    const inbox = create_folder('b://inbox', { expungedBytes: 400 });
    const compact = inbox.compact;
    inbox.compact = listener => {
        look();
        compact(listener);
    };
    const { api, states } = load_compactor([
        create_account('1', 'one', [trash]),
        create_account('2', 'two', [inbox, create_folder('b://broken', failing(5))]),
    ]);
    look();
    await api.start({ empty_trash: true });
    const { result } = await wait_until_idle(api);
    const [idle, emptying, running] = await Promise.all(seen);
    assert.equal(emptying.emptying.current.length, 1);
    assert.equal(running.progress.current.length, 1);
    assert.equal(result.accounts.length, 1);
    assert.equal(result.top_folders.length, 1);
    assert.equal(result.failed.length, 1);
    for (const state of [idle, emptying, running, ...states]) {
        check_value(data(state), { $ref: 'State' }, 'state');
    }
});

test('a state that is stopping, and one with a scan that failed, are what the schema describes', async () => {
    const accounts = [create_account('1', 'one', [create_folder('a://1'), create_folder('a://2')])];
    const { api } = load_compactor(accounts);
    await api.start({});
    const stopping = await api.stop();
    await wait_until_idle(api);
    accounts.map = () => {
        throw new Error('no accounts');
    };
    const failed = await api.scan();
    assert.deepEqual([stopping.phase, failed.error], ['stopping', 'no accounts']);
    for (const state of [stopping, failed]) {
        check_value(data(state), { $ref: 'State' }, 'state');
    }
});

test('what compacting recovers is capped at the size of the store', () => {
    const recoverable_bytes = value_of('recoverable_bytes');
    assert.equal(recoverable_bytes(create_folder('a://1', { expungedBytes: 300 }), 1000), 300);
    assert.equal(recoverable_bytes(create_folder('a://1', { expungedBytes: 3000 }), 1000), 1000);
    assert.equal(recoverable_bytes(create_folder('a://1', { expungedBytes: -5 }), 1000), 0);
});

test('an IMAP folder recovers space only when its messages are on disk', () => {
    const recoverable_bytes = value_of('recoverable_bytes');
    const imap = { server: { type: 'imap' }, expungedBytes: 300 };
    assert.equal(recoverable_bytes(create_folder('a://1', { ...imap, flags: folder_flags.ImapBox }), 1000), 0);
    const offline = folder_flags.ImapBox | folder_flags.Offline;
    assert.equal(recoverable_bytes(create_folder('a://1', { ...imap, flags: offline }), 1000), 300);
});

test('emptying adds what is left of a store, and all of the folders below it', () => {
    const sizes = new Map([
        ['trash', { store: 1000, total: 1200, recoverable: 300 }],
        ['below', { store: 500, total: 600, recoverable: 100 }],
    ]);
    const estimate = (...trees) => value_of('emptying_estimate')(trees.map(tree_uris => ({ tree_uris })), sizes);
    assert.equal(estimate(['trash']), 700);
    assert.equal(estimate(['trash', 'below']), 1200);
    assert.equal(estimate(['unknown']), 0);
    assert.equal(estimate(['below'], ['trash', 'below']), 1200);
    assert.equal(estimate(['trash', 'below'], ['below']), 1200);
});

test('every status has a text', () => {
    const status_text = value_of('status_text');
    assert.equal(status_text('timeout', 600000), 'did not finish within 10 minutes');
    assert.equal(status_text('missing'), 'folder no longer exists');
    assert.equal(status_text('offline'), 'Thunderbird is offline');
    assert.equal(status_text('delete_failed'), 'the messages could not be deleted');
    assert.equal(status_text('kept'), 'the server did not delete all messages');
    assert.equal(status_text(0x80550005), 'the folder index could not be rebuilt');
    assert.equal(status_text(0x80550006), 'the folder index could not be rebuilt');
    assert.equal(status_text(0x80520010), 'not enough free disk space');
    assert.equal(status_text(0x80004001), 'not supported for this account type');
    assert.equal(status_text(0x80470002), 'error 0x80470002');
    assert.equal(status_text('some other reason'), 'some other reason');
});

test('waiting ends with what comes first, once, and cleans up', async () => {
    const wait_for = value_of('wait_for');
    let cleaned = 0;
    const count = () => cleaned++;
    const ended = start => wait_for(20, (finish, on_finish) => {
        on_finish(count);
        start(finish);
    });
    assert.equal(await ended(finish => finish(7)), 7);
    assert.equal(await ended(finish => setTimeout(finish, 1, 8)), 8);
    assert.equal(await ended(() => {}), 'timeout');
    assert.equal(await ended(() => {
        throw Object.assign(new Error('thrown'), { result: 9 });
    }), 9);
    assert.equal(await ended(() => {
        throw new Error('thrown');
    }), 1);
    assert.equal(await ended(finish => [1, 2, 3].forEach(finish)), 1);
    assert.equal(cleaned, 6);
});

test('a clean-up that throws keeps neither the result nor the other clean-ups from coming', async t => {
    t.mock.method(console, 'error', () => {});
    const wait_for = value_of('wait_for');
    const cleaned = [];
    const result = await wait_for(1000, (finish, on_finish) => {
        on_finish(() => {
            throw new Error('the listener cannot be removed');
        });
        on_finish(() => cleaned.push('second'));
        finish(7);
        on_finish(() => cleaned.push('after the end'));
    });
    assert.equal(result, 7);
    assert.deepEqual(cleaned, ['second', 'after the end']);
    assert.equal(console.error.mock.callCount(), 1);
});

test('a trash two accounts share is listed once', async () => {
    const trash = create_folder('a://trash', { flags: folder_flags.Trash, messages: [1, 2] });
    const { api } = load_compactor([create_account('1', 'one', [trash]), create_account('2', 'two', [trash])]);
    const { scan } = await api.scan();
    assert.deepEqual(data(scan.emptiable.trash), { folder_count: 1, message_count: 2, bytes: 1000 });
});

test('a spam folder in the trash is emptied with it, and counted once', async () => {
    const junk = create_folder('a://trash/junk', { flags: folder_flags.Junk, size: 5000, messages: [1, 2] });
    const trash = create_folder('a://trash', {
        flags: folder_flags.Trash,
        messages: [3],
        descendants: [junk],
        getTotalMessages: deep => trash.messages.length + (deep ? junk.messages.length : 0),
        emptyTrash() {
            Object.assign(trash, { size: 0, messages: [] });
            remove_folder(junk);
        },
    });
    const { api, remove_folder } = load_compactor([create_account('1', 'one', [trash, junk])]);
    const { scan } = await api.scan();
    assert.equal(scan.emptiable.trash.bytes, 6000);
    assert.equal(scan.emptiable.junk.bytes, 5000);
    assert.equal(scan.overlap_bytes, 5000);
    await api.start({ empty_trash: true, empty_junk: true });
    const { result } = await wait_until_idle(api);
    assert.equal(result.failed_count, 0);
    assert.equal(result.emptied_messages, 3);
    assert.equal(result.emptied_bytes, 6000);
    assert.deepEqual(Array.from(result.emptied_kinds), ['trash', 'junk']);
});

test('a spam folder that is gone for another reason is a failure', async () => {
    const trash = create_folder('a://trash', {
        flags: folder_flags.Trash,
        messages: [1],
        emptyTrash: () => remove_folder(junk),
    });
    const junk = create_folder('a://junk', { flags: folder_flags.Junk });
    const { api, remove_folder } = load_compactor([create_account('1', 'one', [trash, junk])]);
    await api.start({ empty_trash: true, empty_junk: true });
    const { result } = await wait_until_idle(api);
    assert.deepEqual(Array.from(result.failed, failure => failure.reason), ['not emptied: folder no longer exists']);
});

test('a folder that grows has recovered nothing', async () => {
    const folder = create_folder('a://1', {
        expungedBytes: 10,
        compact(listener) {
            folder.size = 5000;
            listener.OnStopRunningUrl(null, 0);
        },
    });
    const { state } = await run([create_account('1', 'one', [folder])]);
    assert.equal(state.result.recovered_bytes, 0);
    assert.equal(state.result.shrunk_count, 0);
});

test('a run is stopped only when that left folders out', async () => {
    const accounts = () => [create_account('1', 'one', [1, 2, 3].map(number => create_folder('a://' + number)))];
    assert.equal((await run(accounts())).state.result.stopped, false);
    const { api } = load_compactor(accounts());
    await api.start({});
    await api.stop();
    assert.equal((await wait_until_idle(api)).result.stopped, true);
});

test('a stop while the last folder is worked on leaves nothing out', async () => {
    const started = Promise.withResolvers();
    const folder = create_folder('a://1', {
        expungedBytes: 10,
        compact(listener) {
            started.resolve(listener);
        },
    });
    const { api } = load_compactor([create_account('1', 'one', [folder])]);
    await api.start({});
    const listener = await started.promise;
    assert.equal((await api.stop()).phase, 'stopping');
    listener.OnStopRunningUrl(null, 0);
    assert.equal((await wait_until_idle(api)).result.stopped, false);
});

test('after three failures in a row the rest of the account is skipped, and only that', async () => {
    const folders = [1, 2, 3, 4, 5].map(number => create_folder('a://' + number, failing(9)));
    const other = create_folder('b://1', { expungedBytes: 10 });
    const { state } = await run([create_account('1', 'one', folders), create_account('2', 'two', [other])]);
    const reasons = Array.from(state.result.failed, failure => failure.reason);
    const skipped = 'skipped after 3 failures in a row in this account';
    assert.deepEqual(reasons, ['error 0x9', 'error 0x9', 'error 0x9', skipped, skipped]);
    assert.equal(state.result.folder_count, 6);
    assert.equal(state.result.shrunk_count, 1);
});

test('a success in between starts the count of failures over', async () => {
    const fine = { expungedBytes: 10 };
    const folders = [failing(9), failing(9), fine, failing(9), failing(9), fine].map((changes, number) =>
        create_folder('a://' + number, changes)
    );
    const { state } = await run([create_account('1', 'one', folders)]);
    assert.equal(state.result.failed_count, 4);
    assert.equal(state.result.shrunk_count, 2);
});

test('a scan that fails keeps the one before it, and nothing is started', async () => {
    const accounts = [create_account('1', 'one', [create_folder('a://1')])];
    const { api } = load_compactor(accounts);
    await api.scan();
    accounts.map = () => {
        throw new Error('no accounts');
    };
    const state = await api.scan();
    assert.equal(state.error, 'no accounts');
    assert.equal(state.scan.folder_count, 1);
    assert.equal((await api.start({})).phase, 'ready');
});

test('nothing is started twice', async () => {
    const { api } = load_compactor([create_account('1', 'one', [create_folder('a://1')])]);
    const [first, second] = await Promise.all([api.start({}), api.start({ trigger: 'automatic' })]);
    assert.equal(first.progress.trigger, 'manual');
    assert.equal(second.busy, true);
    assert.equal((await wait_until_idle(api)).result.trigger, 'manual');
});

test('no listener to folders stays behind after a spam folder of Exchange was emptied', async () => {
    const junk = create_folder('a://junk', {
        flags: folder_flags.Junk,
        server: { type: 'ews' },
        messages: [1, 2],
        QueryInterface() {
            throw new Error('not a local folder');
        },
        getNewMessages: (nothing, listener) => listener.OnStopRunningUrl(null, 0),
        deleteMessages: (messages, nothing, storage, move, listener) => listener.onStopCopy(0),
    });
    const loaded = load_compactor([create_account('1', 'one', [junk], 'ews')]);
    let added = 0;
    const add = loaded.listeners.add.bind(loaded.listeners);
    loaded.listeners.add = listener => {
        added++;
        return add(listener);
    };
    await loaded.api.start({ empty_junk: true });
    assert.equal((await wait_until_idle(loaded.api)).result.emptied_messages, 2);
    assert.ok(added > 0);
    assert.equal(loaded.listeners.size, 0);
});
