import assert from 'node:assert/strict';
import test from 'node:test';
import { create_account, create_folder, load_compactor, wait_until_idle } from './compactor.js';

// the popup shows whatever comes last, and stayed on the running view when that was the answer to the start
test('the start of a run is answered before its end is reported, also when there is nothing to do', async () => {
    for (const count of [0, 1, 2, 3, 8]) {
        const folders = Array.from({ length: count }, (nothing, index) => create_folder('a://' + index));
        const { api, states } = load_compactor(count ? [create_account('1', 'one', folders)] : []);
        await api.scan();
        const order = [];
        const add_phase = states.push.bind(states);
        states.push = state => order.push(state.phase) && add_phase(state);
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
    const inbox = account => create_folder(account + '://inbox', { expungedBytes: 400, size: 1000 });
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
        flags: 8,
        size: 1000,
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
        flags: 8,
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
        flags: 8,
        messages: [1],
        emptyTrash() {
            throw new Error('no');
        },
    });
    const junk = create_folder('a://junk', {
        flags: 16,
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
