// stands in for the APIs of Thunderbird that the tested modules use
globalThis.messenger = {
    runtime: { getManifest: () => ({ homepage_url: 'https://example.org' }) },
    date_format: { get: async () => ({ locale: 'en-GB', hour_cycle: 'h23' }) },
};

// summer time begins on March 29 and ends on October 25 in 2026
process.env.TZ = 'Europe/Bucharest';
