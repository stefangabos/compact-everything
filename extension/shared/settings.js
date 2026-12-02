// the settings, and what they are until they are changed

const DEFAULT_SETTINGS = {
    show_label: true,
    history_range: '12m',
    empty_trash: false,
    empty_junk: false,
    schedule: {
        frequency: 'off',
        time: '03:00',
        weekdays: [1],
        month_day: 1,
        empty_trash: false,
        empty_junk: false,
    },
};

// settings as they are stored, which can be missing or come from a version that had fewer, with the rest added
export function with_defaults(stored_settings) {
    const defaults = structuredClone(DEFAULT_SETTINGS);
    const settings = { ...defaults, ...stored_settings };
    return { ...settings, schedule: { ...defaults.schedule, ...settings.schedule } };
}
