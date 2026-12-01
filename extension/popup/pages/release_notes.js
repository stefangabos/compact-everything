// the page of the release notes, and the pill that offers them after an update

import { HOMEPAGE_URL } from '../../shared/add_on.js';
import { log_error } from '../../shared/log.js';
import { parse_changelog, plain_text, versions_to_show } from '../changelog.js';
import { create, element, guarded } from '../dom.js';
import { open_only_page, open_page, request_page } from '../pages.js';

const RELEASES_URL = HOMEPAGE_URL + '/releases';

let update_notice = null;

// the versions in CHANGELOG.md, which build.sh packs into the add-on
async function load_changelog() {
    const response = await fetch(messenger.runtime.getURL('CHANGELOG.md'));
    if (!response.ok) {
        throw new Error('CHANGELOG.md is not in the package');
    }
    return parse_changelog(await response.text());
}

function releases_link(text) {
    const link = create('a', 'text_link', text);
    link.href = RELEASES_URL;
    link.addEventListener('click', event => {
        event.preventDefault();
        messenger.windows.openDefaultBrowser(RELEASES_URL).catch(log_error);
    });
    return link;
}

// the notes of one version
function version_notes(entry) {
    return create(
        'div',
        '',
        create('h3', '', 'version ' + entry.version),
        create('p', 'muted small', entry.date),
        create('ul', '', ...entry.items.map(item => create('li', '', plain_text(item))))
    );
}

function render_update_pill() {
    const pill = element('update_pill');
    pill.hidden = !update_notice;
    if (update_notice) {
        pill.textContent = 'updated to ' + update_notice.to;
        pill.title = pill.textContent;
    }
}

export function offer_update_notes(notice) {
    update_notice = notice;
    render_update_pill();
}

// the notes to show, or where to find them when there are none
async function notes_content(range) {
    try {
        const versions = versions_to_show(await load_changelog(), range || messenger.runtime.getManifest().version);
        if (!versions.length) {
            throw new Error('no notes for these versions');
        }
        return versions.map(version_notes);
    } catch (error) {
        const updated = range ? ['updated from ' + range.from + ' to ' + range.to + '. '] : [];
        return [create('p', 'small', ...updated, releases_link('see the release notes on GitHub'))];
    }
}

// shows the notes of the versions in the given range, or of the installed version when there is no range; returns
// whether they were shown
async function show_release_notes(range) {
    const is_latest = request_page();
    const content = await notes_content(range);
    if (!is_latest()) {
        return false;
    }
    element('release_notes_content').replaceChildren(...content, releases_link('all release notes'));
    // the notes after an update take the place of the page that is open, as they are not part of it
    if (range) {
        open_only_page('release_notes');
    } else {
        open_page('release_notes');
    }
    element('release_notes_back_button').focus({ preventScroll: true });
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

element('update_pill').addEventListener('click', guarded(show_update_notes));

element('release_notes_button').addEventListener('click', guarded(() => show_release_notes(null)));
