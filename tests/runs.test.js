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
