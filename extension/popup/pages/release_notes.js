// the page of the release notes, and the pill that offers them after an update

import { compare_versions, HOMEPAGE_URL } from '../../shared/add_on.js';
import { log_error } from '../../shared/log.js';
import { element, guarded } from '../dom.js';
import { open_only_page, open_page, request_page } from '../pages.js';

const releases_url = HOMEPAGE_URL + '/releases';

let update_notice = null;

// reads CHANGELOG.md, which build.sh packs into the add-on, into a list of { version, date, items }; any other
// "## " heading ends the current version, and nested bullets become items of their own
async function load_changelog() {
    const response = await fetch(messenger.runtime.getURL('CHANGELOG.md'));
    if (!response.ok) {
        throw new Error('CHANGELOG.md is not in the package');
    }
    const versions = [];
    let current = null;
    for (const line of (await response.text()).split(/\r?\n/)) {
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

// markdown links and code spans in changelog lines are shown as plain text
function plain_text(markdown) {
    return markdown.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/`([^`]+)`/g, '$1');
}

function releases_link(text) {
    const link = document.createElement('a');
    link.href = releases_url;
    link.className = 'text_link';
    link.textContent = text;
    link.addEventListener('click', event => {
        event.preventDefault();
        messenger.windows.openDefaultBrowser(releases_url).catch(log_error);
    });
    return link;
}

function render_update_link() {
    const link = element('updated_link');
    link.hidden = !update_notice;
    if (update_notice) {
        link.textContent = 'updated to ' + update_notice.to;
        link.title = link.textContent;
    }
}

export function offer_update_notes(notice) {
    update_notice = notice;
    render_update_link();
}

// replaces the content with release notes: the versions in the given range, or only the installed version when
// there is no range; returns whether they were shown
async function show_release_notes(range) {
    const is_latest = request_page();
    const content = document.createDocumentFragment();
    try {
        const all_versions = await load_changelog();
        const installed_version = messenger.runtime.getManifest().version;
        const versions = range
            ? all_versions.filter(entry =>
                  compare_versions(entry.version, range.from) > 0 &&
                  compare_versions(entry.version, range.to) <= 0
              )
            : all_versions.filter(entry => entry.version === installed_version).slice(0, 1);
        for (const entry of versions) {
            const block = document.createElement('div');
            const heading = document.createElement('h3');
            heading.textContent = 'version ' + entry.version;
            const date = document.createElement('p');
            date.className = 'muted small';
            date.textContent = entry.date;
            const list = document.createElement('ul');
            for (const item of entry.items) {
                const list_item = document.createElement('li');
                list_item.textContent = plain_text(item);
                list.append(list_item);
            }
            block.append(heading, date, list);
            content.append(block);
        }
        if (!versions.length) {
            throw new Error('no notes for these versions');
        }
    } catch (error) {
        const message = document.createElement('p');
        message.className = 'small';
        message.textContent = range ? 'updated from ' + range.from + ' to ' + range.to + '. ' : '';
        message.append(releases_link('see the release notes on GitHub'));
        content.append(message);
    }
    if (!is_latest()) {
        return false;
    }
    content.append(releases_link('all release notes'));
    element('changelog_content').replaceChildren(content);
    // the notes after an update take the place of the page that is open, as they are not part of it
    if (range) {
        open_only_page('changelog');
    } else {
        open_page('changelog');
    }
    element('back_button').focus({ preventScroll: true });
    return true;
}

// after an update: the notes of every version since the one installed before, offered until they were shown
export async function show_update_notes() {
    if (!update_notice) {
        return;
    }
    const notice = update_notice;
    offer_update_notes(null);
    if (await show_release_notes(notice)) {
        await messenger.storage.local.remove('update_notice');
    } else {
        offer_update_notes(notice);
    }
}

element('updated_link').addEventListener('click', guarded(show_update_notes));

element('release_notes_link').addEventListener('click', guarded(() => show_release_notes(null)));
