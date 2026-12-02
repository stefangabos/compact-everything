// stands in for the APIs of Thunderbird that the tested modules use; imported before them, as they read messenger when
// they load
globalThis.messenger = {
    runtime: { getManifest: () => ({ homepage_url: 'https://example.org' }) },
    date_format: { get: async () => ({ locale: 'en-GB', hour_cycle: 'h23' }) },
};

// summer time begins on March 29 and ends on October 25 in 2026
process.env.TZ = 'Europe/Bucharest';

// a turn of the event loop, after which what waited on promises has gone on
export function settle() {
    return new Promise(resolve => setImmediate(resolve));
}

// a local storage that keeps what is stored in it, of which the given number of next writes fail
export function create_local_storage(stored = {}) {
    const local = {
        stored,
        failing_writes: 0,
        get: async () => structuredClone(local.stored),
        set: async values => {
            if (local.failing_writes > 0) {
                local.failing_writes--;
                throw new Error('the disk is full');
            }
            local.stored = { ...local.stored, ...structuredClone(values) };
        },
    };
    return local;
}
