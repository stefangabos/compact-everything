import assert from 'node:assert/strict';
import test from 'node:test';
import { create_account, create_folder, folder_flags, load_compactor, wait_until_idle } from './compactor_stand_in.js';

// an IMAP trash with the messages of the given UIDs, on a server that empties it in the given way; as in Thunderbird,
// its counter is of no use after it was emptied
function create_imap_trash(uids, empty, changes = {}) {
    const on_server = [...uids];
    let counter = uids.length;
    const list = uid => ({ messageKey: uid });
    const trash = create_folder('imap://trash', {
        flags: folder_flags.ImapBox | folder_flags.Trash,
        server: { type: 'imap' },
        serverTotal: uids.length,
        serverNextUID: Math.max(0, ...uids) + 1,
        messages: uids.map(list),
        getTotalMessages: () => counter,
        QueryInterface(type) {
            if (type === 'local') {
                throw new Error('not a local folder');
            }
            return trash;
        },
        arrive: (...arrived) => on_server.push(...arrived),
        updateStatus: listener => listener.OnStopRunningUrl(null, 0),
        emptyTrash(listener) {
            empty(on_server);
            trash.messages = [];
            setTimeout(() => listener.OnStopRunningUrl(null, 0));
        },
        updateFolderWithListener(nothing, listener) {
            trash.messages = on_server.map(list);
            counter = uids.length + on_server.length;
            setTimeout(() => listener.OnStopRunningUrl(null, 0));
        },
        ...changes,
    });
    return trash;
}

const load = trash => load_compactor([create_account('1', 'one', [trash], 'imap')]).api;

async function empty(trash, api = load(trash)) {
    await api.start({ empty_trash: true });
    const { result } = await wait_until_idle(api);
    return [result.emptied_messages, Array.from(result.failed, failure => failure.reason)];
}

const refusal = ['not emptied: the server did not delete all messages'];

test('the folders below a trash count with what Thunderbird knows, the server is not asked for each', async () => {
    let asked = false;
    const below = create_folder('imap://trash/old', {
        flags: folder_flags.ImapBox,
        server: { type: 'imap' },
        messages: [1, 2],
        updateStatus: () => {
            asked = true;
        },
    });
    const trash = create_imap_trash([1, 2, 3], on_server => on_server.splice(0), {
        descendants: [below],
        getTotalMessages: deep => trash.messages.length + (deep ? below.messages.length : 0),
    });
    assert.deepEqual(await empty(trash), [5, []]);
    assert.equal(asked, false);
});

test('a trash the server empties is emptied', async () => {
    const trash = create_imap_trash([1, 2, 3], on_server => on_server.splice(0));
    assert.deepEqual(await empty(trash), [3, []]);
});

test('a trash the server does not empty is a failure', async () => {
    const trash = create_imap_trash([1, 2, 3], () => {});
    assert.deepEqual(await empty(trash), [0, refusal]);
});

test('a trash the server empties in part is a failure, with the messages that are gone counted', async () => {
    const trash = create_imap_trash([1, 2, 3], on_server => on_server.splice(0, 2));
    assert.deepEqual(await empty(trash), [2, refusal]);
});

test('a trash the server empties in part is among the emptied kinds, one it does not empty is not', async () => {
    for (const [count, kinds] of [[2, ['trash']], [0, []]]) {
        const api = load(create_imap_trash([1, 2, 3], on_server => on_server.splice(0, count)));
        await api.start({ empty_trash: true });
        assert.deepEqual(Array.from((await wait_until_idle(api)).result.emptied_kinds), kinds);
    }
});

test('messages that arrive while a trash is emptied are not kept ones', async () => {
    for (const arrived of [[4], [4, 5, 6, 7]]) {
        const trash = create_imap_trash([1, 2, 3], on_server => on_server.splice(0, 3, ...arrived));
        assert.deepEqual(await empty(trash), [3, []]);
    }
});

test('a list that cannot be fetched tells nothing', async () => {
    const trash = create_imap_trash([1, 2, 3], on_server => on_server.splice(0), {
        updateFolderWithListener(nothing, listener) {
            trash.messages = [{ messageKey: 1 }];
            listener.OnStopRunningUrl(null, 1);
        },
    });
    assert.deepEqual(await empty(trash), [3, []]);
});

test('an emptying that Thunderbird reports as failed empties nothing', async () => {
    const trash = create_imap_trash([1, 2, 3], () => {}, {
        emptyTrash: listener => listener.OnStopRunningUrl(null, 9),
    });
    assert.deepEqual(await empty(trash), [0, ['not emptied: error 0x9']]);
});

test('a trash that is empty already empties nothing, though the count of the server is not lowered', async () => {
    const trash = create_imap_trash([1, 2, 3], on_server => on_server.splice(0));
    const api = load(trash);
    assert.deepEqual(await empty(trash, api), [3, []]);
    assert.equal(trash.serverTotal, 3);
    assert.deepEqual(await empty(trash, api), [0, []]);
});

test('as many messages as were emptied before are emptied again', async () => {
    const trash = create_imap_trash([1, 2, 3], on_server => on_server.splice(0));
    const api = load(trash);
    await empty(trash, api);
    trash.arrive(4, 5, 6);
    assert.deepEqual(await empty(trash, api), [3, []]);
});
