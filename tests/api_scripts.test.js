import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const api = new URL('../extension/api/', import.meta.url);
const script = name => readFileSync(new URL(name + '/implementation.js', api), 'utf8');

// Thunderbird loads the scripts of all APIs into one scope, where a name declared twice with const or let is an error
// and a function declared twice replaces the first one
test('no name is at the top level of two API scripts', () => {
    const owners = new Map();
    const declarations = /^(?:async )?(?:function|const|let|class) (?:(\w+)|\{ ([^}]+) \})/gm;
    for (const name of readdirSync(api)) {
        const names = Array.from(script(name).matchAll(declarations), ([, one, several]) =>
            one ? [one] : several.split(',').map(part => part.split(':').at(-1).trim())
        );
        for (const declared of names.flat()) {
            assert.ok(!owners.has(declared), declared + ' is in ' + owners.get(declared) + ' and in ' + name);
            owners.set(declared, name);
        }
    }
});

// the locale and the hour cycle picked for what Thunderbird is set to
function picked(regional_locales, app_locale, pattern, hour_cycle) {
    class DateTimeFormat {
        resolvedOptions() {
            return { pattern, hourCycle: hour_cycle };
        }
    }
    const context = vm.createContext({
        ChromeUtils: { importESModule: () => ({ ExtensionCommon: { ExtensionAPI: class {} } }) },
        Services: {
            intl: { DateTimeFormat },
            locale: { regionalPrefsLocales: regional_locales, appLocaleAsBCP47: app_locale },
        },
        Intl,
    });
    vm.runInContext(script('date_format') + '; this.picked = thunderbird_date_format();', context);
    return context.picked.locale + ' ' + context.picked.hour_cycle;
}

test('dates keep the language of the regional settings', () => {
    assert.equal(picked(['de-DE'], 'en-US', 'd. MMM y', 'h12'), 'de-DE h12');
    assert.equal(picked(['de-DE'], 'en-US', 'MMM d, y', 'h23'), 'de-DE h23');
    assert.equal(picked(['ja-JP'], 'en-US', 'd MMM y', 'h12'), 'ja-JP h12');
});

test('dates keep the order of the day and the month', () => {
    assert.equal(picked(['en-US', 'en-RO'], 'en-US', 'd MMM y', 'h12'), 'en-RO h12');
    assert.equal(picked(['en-US', 'en-RO'], 'en-US', 'd MMM y', 'h23'), 'en-RO h23');
    assert.equal(picked(['en-US'], 'en-US', 'MMM d, y', 'h23'), 'en-US h23');
    assert.equal(picked(['en-US'], 'en-US', 'd MMM y', 'h12'), 'en-GB h12');
});

test('dates have a locale when nothing else is known', () => {
    assert.equal(picked(['de-DE'], 'en-US', undefined, undefined), 'de-DE undefined');
});
