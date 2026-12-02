import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { HISTORY_PERIODS } from '../extension/popup/periods.js';
import { EMPTY_KINDS } from '../extension/shared/runs.js';

const popup = new URL('../extension/popup/', import.meta.url);
const page = readFileSync(new URL('popup.html', popup), 'utf8');
const modules = readdirSync(popup, { recursive: true })
    .filter(name => name.endsWith('.js'))
    .map(name => readFileSync(new URL(name, popup), 'utf8'))
    .join('\n');
const all_matches = (text, pattern) => Array.from(text.matchAll(pattern), match => match[1]);
const ids = all_matches(page, / id="(\w+)"/g);
const options_of = id => {
    const [, options] = page.match(new RegExp('<select id="' + id + '"[^>]*>(.*?)</select>', 's'));
    return all_matches(options, /value="(\w+)"/g);
};

test('no id is on the page twice', () => {
    assert.deepEqual(ids.filter((id, index) => ids.indexOf(id) !== index), []);
});

test('the ids the modules name are on the page', () => {
    const named = [
        ...all_matches(modules, /element\('(\w+)'\)/g),
        ...all_matches(modules, /'(schedule_\w+)'/g).filter(id => id !== 'schedule_state'),
    ];
    assert.ok(named.length > 50);
    assert.deepEqual(named.filter(id => !ids.includes(id)), []);
});

// every id put together in the modules is one of these, and the test below checks what they make
test('the ids the modules put together are the ones known here', () => {
    const put_together = new Set(all_matches(modules, /element\(((?!'\w+'\))[^)]+)\)/g));
    put_together.delete('id');
    assert.deepEqual([...put_together].sort(), [
        "'empty_' + kind + '_count'",
        "'empty_' + kind + '_option'",
        "closed + '_button'",
        "id + '_block'",
        "page + '_back_button'",
        "page + '_button'",
    ]);
});

test('the ids the modules put together are on the page', () => {
    const put_together = [
        ...EMPTY_KINDS.flatMap(kind => ['empty_' + kind + '_option', 'empty_' + kind + '_count']),
        ...['done_accounts', 'done_folders'].flatMap(id => [id, id + '_block']),
        ...['settings', 'history', 'release_notes'].flatMap(name => [name + '_button', name + '_back_button']),
    ];
    assert.deepEqual(put_together.filter(id => !ids.includes(id)), []);
});

test('labels and descriptions are of elements on the page', () => {
    const referred_to = all_matches(page, / (?:for|aria-labelledby|aria-describedby|aria-controls)="([\w ]+)"/g)
        .flatMap(list => list.split(' '));
    assert.ok(referred_to.length > 5);
    assert.deepEqual(referred_to.filter(id => !ids.includes(id)), []);
});

test('the periods that can be picked are the ones there are', () => {
    assert.deepEqual(options_of('history_range'), Object.keys(HISTORY_PERIODS));
});

test('the badge of the toolbar button has the accent color of the popup', () => {
    const toolbar_button = readFileSync(new URL('../background/toolbar_button.js', popup), 'utf8');
    const colors = readFileSync(new URL('styles/colors.css', popup), 'utf8');
    const [, badge_color] = toolbar_button.match(/const BADGE_COLOR = '(#\w+)';/);
    assert.match(colors, new RegExp('--accent: light-dark\\(' + badge_color + ','));
});

test('a schedule can be off, daily, weekly or monthly', () => {
    assert.deepEqual(options_of('schedule_frequency'), ['off', 'daily', 'weekly', 'monthly']);
});

test('the styles and the script the page loads are there', () => {
    const styles = readFileSync(new URL('popup.css', popup), 'utf8');
    const imported = all_matches(styles, /@import "styles\/(\S+)";/g);
    assert.deepEqual(imported.sort(), readdirSync(new URL('styles/', popup)).sort());
    assert.match(page, /<link rel="stylesheet" href="popup\.css">/);
    assert.match(page, /<script type="module" src="popup\.js"><\/script>/);
    assert.ok(readdirSync(popup).includes('popup.js'));
});
