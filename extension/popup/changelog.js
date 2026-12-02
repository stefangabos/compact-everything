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

// markdown code spans, links and emphasis in changelog lines are shown as plain text; what is inside a code span stays
// as it is, and only asterisks that are not next to letters or digits mark emphasis
const MARKDOWN = /`([^`]+)`|\[([^\]]+)\]\([^)]+\)|(?<![\w*])(\*{1,2})(\S|\S[^*]*?\S)\3(?![\w*])/g;

export function plain_text(markdown) {
    return markdown.replace(MARKDOWN, (whole, code, link, marks, emphasis) => code || plain_text(link || emphasis));
}
