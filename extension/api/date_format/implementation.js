/* global ChromeUtils, Services */
'use strict';

// finds out how Thunderbird shows dates. the scripts of all APIs share one scope: imports use var, which can be
// declared again, and any other name at the top level is in one script only
var { ExtensionCommon } = ChromeUtils.importESModule('resource://gre/modules/ExtensionCommon.sys.mjs');

// whether a locale writes the day before the month
function is_day_first(locale) {
    const format = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' });
    const parts = format.formatToParts().map(part => part.type);
    return parts.indexOf('day') < parts.indexOf('month');
}

function locale_hour_cycle(locale) {
    return new Intl.DateTimeFormat(locale, { hour: 'numeric' }).resolvedOptions().hourCycle;
}

// the locale and the hour cycle of the dates Thunderbird shows, by the regional settings of the system or by its own
// language. the locale is the first one in the language of those dates that writes the day, the month and the hours the
// same way, or at least the day and the month, which any locale does when the order of the date is not known; English
// has one more to choose from
function thunderbird_date_format() {
    const time_options = new Services.intl.DateTimeFormat(undefined, { timeStyle: 'short' }).resolvedOptions();
    const date_options = new Services.intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).resolvedOptions();
    const hour_cycle = time_options.hourCycle;
    const day_first = date_options.pattern
        ? date_options.pattern.search(/d/) < date_options.pattern.search(/[ML]/)
        : null;
    const known_locales = [...Services.locale.regionalPrefsLocales, Services.locale.appLocaleAsBCP47];
    const language = new Intl.Locale(known_locales[0]).language;
    const locales = known_locales.filter(locale => new Intl.Locale(locale).language === language);
    if (language === 'en') {
        locales.push('en-GB');
    }
    const in_date_order = locales.filter(locale => day_first === null || is_day_first(locale) === day_first);
    const locale = in_date_order.find(candidate => locale_hour_cycle(candidate) === hour_cycle);
    return { locale: locale || in_date_order[0] || locales[0], hour_cycle };
}

this.date_format = class extends ExtensionCommon.ExtensionAPI {
    getAPI() {
        return {
            date_format: {
                async get() {
                    return thunderbird_date_format();
                },
            },
        };
    }
};
