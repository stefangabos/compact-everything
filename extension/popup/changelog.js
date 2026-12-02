// the text of a changelog

import { compare_versions } from '../shared/add_on.js';

// the versions in a changelog, as a list of { version, date, items }; any other "## " heading ends the current version,
// and nested bullets become items of their own
export function parse_changelog(text) {
    const versions = [];
    let current = null;
    for (const line of text.split(/\r?\n/)) {
        if (line.startsWith('## ')) {
            const heading = line.match(/^## version (\S+) \((.+)\)\s*$/);
            current = heading ? { version: heading[1], date: heading[2], items: [] } : null;
            if (current) {
                versions.push(current);
            }
            continue;
        }
        if (!current) {
            continue;
        }
        const bullet = line.match(/^\s*[-*] (.*)$/);
        if (bullet) {
            current.items.push(bullet[1]);
        } else if (line.trim() && current.items.length) {
            current.items[current.items.length - 1] += ' ' + line.trim();
        }
    }
    return versions;
}

// the versions of an update, after the one it is from and up to the one it is to, or only the given version
export function versions_to_show(all_versions, wanted) {
    if (typeof wanted === 'string') {
        return all_versions.filter(entry => entry.version === wanted).slice(0, 1);
    }
    return all_versions.filter(entry =>
        compare_versions(entry.version, wanted.from) > 0 && compare_versions(entry.version, wanted.to) <= 0
    );
}

// markdown links, emphasis and code spans in changelog lines are shown as plain text
export function plain_text(markdown) {
    return markdown
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/(\*{1,2})(\S|\S[^*]*\S)\1/g, '$2')
        .replace(/`([^`]+)`/g, '$1');
}
