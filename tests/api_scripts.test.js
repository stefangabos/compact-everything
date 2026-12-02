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
