import assert from 'node:assert/strict';
import test from 'node:test';
import { create_account, create_folder, folder_flags, load_compactor, wait_until_idle } from './compactor_stand_in.js';

// the popup shows whatever comes last, and stayed on the running view when that was the answer to the start
test('the start of a run is answered before its end is reported, also when there is nothing to do', async () => {
    for (const count of [0, 1, 2, 3, 8]) {
        const folders = Array.from({ length: count }, (nothing, index) => create_folder('a://' + index));
        const { api, states } = load_compactor(count ? [create_account('1', 'one', folders)] : []);
        await api.scan();
        const order = [];
        const add_phase = states.push.bind(states);
        states.push = state => {
            order.push(state.phase);
            return add_phase(state);
        };
        const answer = api.start({}).then(state => order.push('answer: ' + state.phase));
        await answer;
        // the answer goes through a few more turns on its way to the popup
        for (let turn = 0; turn < 50; turn++) {
            await null;
        }
        assert.deepEqual(order, ['running', 'answer: running'], count + ' folders');
        assert.equal((await wait_until_idle(api)).phase, 'done');
    }
});

test('folders of two accounts with the same name are two folders', async () => {
    const inbox = account => create_folder(account + '://inbox', { expungedBytes: 400 });
    const { api } = load_compactor([
        create_account('1', 'work', [inbox('a')]),
        create_account('2', 'work', [inbox('b')]),
    ]);
    await api.start({});
    const { result } = await wait_until_idle(api);
    assert.equal(result.shrunk_count, 2);
    assert.deepEqual(Array.from(result.top_folders, folder => folder.recovered_bytes), [400, 400]);
});

test('what emptying and compacting recover from a folder is one gain', async () => {
    const trash = create_folder('a://trash', {
        flags: folder_flags.Trash,
        expungedBytes: 300,
        messages: [1, 2],
        emptyTrash: () => {
            trash.size = 600;
        },
    });
    const { api } = load_compactor([create_account('1', 'one', [trash])]);
    await api.start({ empty_trash: true });
    const { result } = await wait_until_idle(api);
    assert.equal(result.shrunk_count, 1);
    assert.equal(result.top_folders[0].recovered_bytes, 700);
    assert.equal(result.emptied_bytes, 400);
    assert.equal(result.recovered_bytes, 700);
});

test('a run measures what it empties from the sizes the run before it left', async () => {
    const trash = create_folder('a://trash', {
        flags: folder_flags.Trash,
        expungedBytes: 300,
        messages: [1],
        emptyTrash: () => {
            trash.size -= 100;
        },
    });
    const { api } = load_compactor([create_account('1', 'one', [trash])]);
    await api.scan();
    await api.start({});
    assert.equal((await wait_until_idle(api)).result.recovered_bytes, 300);
    await api.start({ empty_trash: true, trigger: 'automatic' });
    assert.equal((await wait_until_idle(api)).result.emptied_bytes, 100);
});

test('a kind of which nothing could be emptied is not among the emptied ones', async () => {
    const trash = create_folder('a://trash', {
        flags: folder_flags.Trash,
        messages: [1],
        emptyTrash() {
            throw new Error('no');
        },
    });
    const junk = create_folder('a://junk', {
        flags: folder_flags.Junk,
        messages: [1, 2],
        deleteMessages: (messages, nothing, storage, move, listener) => listener.onStopCopy(0),
    });
    const emptied = async (...folders) => {
        const { api } = load_compactor([create_account('1', 'one', folders)]);
        await api.start({ empty_trash: true, empty_junk: true });
        const { result } = await wait_until_idle(api);
        return [Array.from(result.emptied_kinds), result.emptied_messages, result.failed_count];
    };
    assert.deepEqual(await emptied(trash, junk), [['junk'], 2, 1]);
    assert.deepEqual(await emptied(trash), [[], 0, 1]);
});

test('a folder that cannot be worked on is a failure, and the others go on', async () => {
    const throwing = create_folder('a://1', {
        expungedBytes: 10,
        compact() {
            throw new Error('broken');
        },
    });
    const gone = create_folder('a://2', { expungedBytes: 10 });
    const fine = create_folder('a://3', { expungedBytes: 10 });
    const { api, remove_folder } = load_compactor([create_account('1', 'one', [throwing, gone, fine])]);
    await api.scan();
    remove_folder(gone);
    await api.start({});
    const { result } = await wait_until_idle(api);
    const reasons = Array.from(result.failed, failure => failure.reason);
    assert.deepEqual(reasons, ['error 0x1', 'folder no longer exists']);
    assert.equal(result.shrunk_count, 1);
});

test('the messages of a folder below a local trash count, also when its index was never read', async () => {
    const below = create_folder('a://trash/old', { messages: [] });
    below.getDatabaseWithReparse = () => {
        below.messages = [1, 2, 3, 4];
    };
    const trash = create_folder('a://trash', {
        flags: folder_flags.Trash,
        messages: [5],
        descendants: [below],
        getTotalMessages: deep => trash.messages.length + (deep ? below.messages.length : 0),
        emptyTrash: () => {
            trash.messages = [];
            below.messages = [];
        },
    });
    const { api } = load_compactor([create_account('1', 'one', [trash, below])]);
    await api.start({ empty_trash: true });
    assert.equal((await wait_until_idle(api)).result.emptied_messages, 5);
});

test('the expunge of an IMAP spam folder keeps to the time limit of emptying, and its failure says so', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const junk = create_folder('imap://junk', {
        flags: folder_flags.Junk | folder_flags.ImapBox,
        server: { type: 'imap' },
        messages: [1, 2],
        QueryInterface() {
            return junk;
        },
        updateFolderWithListener: (nothing, listener) => listener.OnStopRunningUrl(null, 0),
        deleteMessages: (messages, nothing, storage, move, listener) => listener.OnStopRunningUrl(null, 0),
        // the expunge after deleting never answers, the compaction after it does
        compact(listener) {
            compactions++;
            if (compactions > 1) {
                listener.OnStopRunningUrl(null, 0);
            }
        },
    });
    let compactions = 0;
    const { api, value_of } = load_compactor([create_account('1', 'one', [junk], 'imap')]);
    // the state once the clock has gone on and what waited for it has settled, or the run has ended
    const state_after = async milliseconds => {
        t.mock.timers.tick(milliseconds);
        for (let turn = 0; turn < 200 && (await api.get_state()).phase !== 'done'; turn++) {
            await new Promise(resolve => setImmediate(resolve));
        }
        return api.get_state();
    };
    await api.start({ empty_junk: true });
    // the run begins on the next turn of the clock
    await state_after(0);
    assert.equal((await state_after(value_of('EMPTY_TIMEOUT_MS') - 1000)).phase, 'emptying');
    const { result } = await state_after(1000 + 10);
    const reasons = Array.from(result.failed, failure => failure.reason);
    assert.deepEqual(reasons, ['not emptied: did not finish within 10 minutes']);
});

test('a folder that cannot be looked up is a failure, both when it is emptied and when it is compacted', async () => {
    const trash = create_folder('a://trash', { flags: folder_flags.Trash, messages: [1] });
    const { api, value_of } = load_compactor([create_account('1', 'one', [trash])]);
    value_of('MailServices').folderLookup.getFolderForURL = () => {
        throw new Error('no lookup');
    };
    await api.start({ empty_trash: true });
    const { result } = await wait_until_idle(api);
    assert.deepEqual(Array.from(result.failed, failure => failure.reason), ['not emptied: no lookup', 'no lookup']);
});

test('a scan that fails after emptying ends the run, with what was emptied', async () => {
    const trash = create_folder('a://trash', {
        flags: folder_flags.Trash,
        messages: [1, 2],
        emptyTrash: () => accounts.break(),
    });
    const accounts = [create_account('1', 'one', [trash])];
    accounts.break = () => {
        accounts.map = () => {
            throw new Error('no accounts');
        };
    };
    const { api } = load_compactor(accounts);
    await api.start({ empty_trash: true });
    const { result } = await wait_until_idle(api);
    assert.equal(result.emptied_messages, 2);
    assert.equal(result.rescan_failed, true);
    assert.equal(result.folder_count, 0);
    const reasons = Array.from(result.failed, failure => failure.reason);
    assert.deepEqual(reasons, ['could not be read after emptying: no accounts']);
});

test('a shutdown starts nothing new', async () => {
    const compacted = [];
    const folders = [1, 2, 3].map(number => create_folder('a://' + number, {
        expungedBytes: 10,
        compact(listener) {
            compacted.push(number);
            shut_down();
            listener.OnStopRunningUrl(null, 0);
        },
    }));
    const { api, shut_down } = load_compactor([create_account('1', 'one', folders)]);
    await api.start({});
    await wait_until_idle(api);
    assert.deepEqual(compacted, [1]);
    assert.equal((await api.start({})).busy, false);
    assert.deepEqual(compacted, [1]);
});

test('a recent scan is reused by one run', async () => {
    const { api, states } = load_compactor([create_account('1', 'one', [create_folder('a://1')])]);
    const scans = () => states.filter(state => state.phase === 'scanning').length;
    await api.scan();
    await api.start({});
    await wait_until_idle(api);
    assert.equal(scans(), 1);
    await api.start({});
    await wait_until_idle(api);
    assert.equal(scans(), 2);
});

test('a folder that fails and gets smaller all the same has recovered something', async () => {
    const folder = create_folder('a://1', {
        expungedBytes: 10,
        compact(listener) {
            folder.size = 600;
            listener.OnStopRunningUrl(null, 9);
        },
    });
    const { api } = load_compactor([create_account('1', 'one', [folder])]);
    await api.start({});
    const { result } = await wait_until_idle(api);
    assert.equal(result.failed_count, 1);
    assert.equal(result.recovered_bytes, 400);
    assert.equal(result.accounts[0].recovered_bytes, 400);
    assert.equal(result.top_folders[0].recovered_bytes, 400);
});
