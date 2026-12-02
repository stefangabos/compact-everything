import './environment.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parse_changelog, plain_text, versions_to_show } from '../extension/popup/changelog.js';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const example = [
    'a line before any version',
    '## version 1.10 (TBA)',
    '',
    '- first',
    '  goes on',
    '  - nested',
    '* star',
    '## notes',
    '- not a version',
    '## version 1.9 (May 1, 2026)',
    '- older',
    '## version 1.2 (May 1, 2025)',
    '- oldest',
].join('\n');

test('a changelog is read into its versions', () => {
    assert.deepEqual(parse_changelog(example), [
        { version: '1.10', date: 'TBA', items: ['first goes on', 'nested', 'star'] },
        { version: '1.9', date: 'May 1, 2026', items: ['older'] },
        { version: '1.2', date: 'May 1, 2025', items: ['oldest'] },
    ]);
});

test('line breaks of any system are the same', () => {
    assert.deepEqual(parse_changelog(example.replaceAll('\n', '\r\n')), parse_changelog(example));
});

test('an update leaves out the version it is from', () => {
    const shown = wanted => versions_to_show(parse_changelog(example), wanted).map(entry => entry.version);
    assert.deepEqual(shown({ from: '1.2', to: '1.9' }), ['1.9']);
    assert.deepEqual(shown({ from: '1.2', to: '1.10' }), ['1.10', '1.9']);
    assert.deepEqual(shown({ from: '1.10', to: '1.10' }), []);
    assert.deepEqual(shown('1.9'), ['1.9']);
    assert.deepEqual(shown('3.0'), []);
});

test('a version that is in the changelog twice shows once', () => {
    const versions = [{ version: '1.9', items: ['first'] }, { version: '1.9', items: ['second'] }];
    assert.deepEqual(versions_to_show(versions, '1.9'), [versions[0]]);
});

test('links, emphasis and code show as plain text', () => {
    assert.equal(plain_text('see [the page](https://example.org) and `code`'), 'see the page and code');
    assert.equal(plain_text('the *role* of a **whole folder**, [*b*](c)'), 'the role of a whole folder, b');
    assert.equal(plain_text('2 * 3 * 4, and 5*'), '2 * 3 * 4, and 5*');
    assert.equal(plain_text('2*3*4, a_b*c*d and `*not* emphasis`'), '2*3*4, a_b*c*d and *not* emphasis');
    assert.equal(plain_text('x*y* and *y*z'), 'x*y* and *y*z');
});

test('every version in the changelog of the add-on has notes, and its own version is there', () => {
    const versions = parse_changelog(read('CHANGELOG.md'));
    const { version } = JSON.parse(read('extension/manifest.json'));
    assert.equal(versions_to_show(versions, version).length, 1);
    for (const entry of versions) {
        assert.ok(entry.items.length, entry.version + ' has no notes');
    }
});
