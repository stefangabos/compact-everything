import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

// the rules every file of the add-on and of its tests keeps

const ROOT = new URL('../', import.meta.url);
const FILES = [
    ...readdirSync(new URL('extension', ROOT), { recursive: true }).map(path => 'extension/' + path),
    ...readdirSync(new URL('tests', ROOT)).map(path => 'tests/' + path),
].filter(path => /\.(js|css|html|json)$/.test(path));
const text_of = path => readFileSync(new URL(path, ROOT), 'utf8');

// the names comments may write with a capital, besides words in capitals alone
const PROPER_NOUNS = new Set([
    'Thunderbird', 'Exchange', 'JavaScript', 'English', 'ChromeUtils', 'Services', 'IOUtils', 'Ci', 'Cr', 'Local',
    'Folders', 'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'Sept', 'October',
    'November', 'December', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday', 'Tab',
    'Escape', 'Home', 'End', 'APIs', 'UIDs',
]);

function comments_of(path, text) {
    if (path.endsWith('.js')) {
        const without_strings = text.replace(/'(?:[^'\\\n]|\\.)*'/g, "''");
        return [...without_strings.matchAll(/\/\/(.*)$|\/\*([\s\S]*?)\*\//gm)].map(([, line, block]) => line || block);
    }
    if (path.endsWith('.css')) {
        return [...text.matchAll(/\/\*([\s\S]*?)\*\//g)].map(([, block]) => block);
    }
    if (path.endsWith('.html')) {
        return [...text.matchAll(/<!--([\s\S]*?)-->/g)].map(([, block]) => block);
    }
    return [];
}

test('every file is plain keyboard text', () => {
    for (const path of FILES) {
        const lines = text_of(path).split('\n');
        lines.forEach((line, index) => assert.doesNotMatch(line, /[^\x20-\x7e]/, path + ':' + (index + 1)));
    }
});

test('lines of code and styles are 120 characters at most, but for images written into them', () => {
    for (const path of FILES.filter(file => /\.(js|css)$/.test(file))) {
        text_of(path).split('\n').forEach((line, index) => {
            assert.ok(line.length <= 120 || line.includes('url("data:'), path + ':' + (index + 1));
        });
    }
});

test('strings of the add-on are in single quotes', () => {
    for (const path of FILES.filter(file => file.startsWith('extension/') && file.endsWith('.js'))) {
        text_of(path).split('\n').forEach((line, index) => {
            const code = line.replace(/'(?:[^'\\]|\\.)*'/g, "''").replace(/\/\/.*$/, '');
            assert.ok(!code.includes('"'), path + ':' + (index + 1));
        });
    }
});

test('comments are lowercase, but for names and words in capitals', () => {
    for (const path of FILES) {
        for (const comment of comments_of(path, text_of(path))) {
            const capitalized = comment.match(/\b[A-Z][a-z][A-Za-z]*\b/g) || [];
            assert.deepEqual(capitalized.filter(word => !PROPER_NOUNS.has(word)), [], path + ': ' + comment.trim());
        }
    }
});

test('comments say what the code does, not how it changed', () => {
    for (const path of FILES) {
        for (const comment of comments_of(path, text_of(path))) {
            assert.doesNotMatch(comment, /\b(now|no longer|instead of|used to)\b/, path + ': ' + comment.trim());
        }
    }
});
