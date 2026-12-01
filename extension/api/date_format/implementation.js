/* global ChromeUtils, Services */
'use strict';

// the way Thunderbird shows dates. the scripts of all APIs share one scope, so a name at the top level of one is not
// used in another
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

// Thunderbird shows dates by the regional settings of the system or by its own language, depending on its settings, and
// pages of add-ons only know the language. the locale is the first one, in the language of the dates, that writes dates
// and hours like Thunderbird, or at least dates; English has one more for the day before the month. the hour cycle is
// given too, for a locale that has another one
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
    const with_dates = locales.filter(locale => day_first === null || is_day_first(locale) === day_first);
    const locale = with_dates.find(candidate => locale_hour_cycle(candidate) === hour_cycle);
    return { locale: locale || with_dates[0] || locales[0], hour_cycle };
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
