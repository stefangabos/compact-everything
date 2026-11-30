'use strict';

/* global shared */

const element = id => document.getElementById(id);

const views = {
    scanning: element('view_scanning'),
    ready: element('view_ready'),
    running: element('view_running'),
    done: element('view_done'),
    changelog: element('view_changelog'),
    settings: element('view_settings'),
    history: element('view_history'),
};

// the background page compacts the folders of up to this many accounts at once
const max_parallel_accounts = 3;

// a folder that is worked on for longer than this shows for how long
const slow_folder_ms = 20 * 1000;

const releases_url = shared.homepage_url + '/releases';

let last_result = null;
let last_state = null;
// the view the latest state calls for, which settings, history or release notes may be covering
let state_view = null;
let update_notice = null;
let settings = { ...shared.default_settings };
// settings are stored only over ones that could be read
let settings_known = false;
// settings and release notes open on top of the normal content; "back" closes the topmost one
const overlay_stack = [];
// each request for a page gets a number, so a slow one that finishes after a newer one or after "back" is dropped and
// the page on screen is always the one asked for last
let page_request = 0;

function log_error(error) {
    console.error('compact everything:', error);
}

// wraps an async event handler so a failure is logged and never becomes an unhandled rejection
function guarded(handler) {
    return async (...parameters) => {
        try {
            await handler(...parameters);
        } catch (error) {
            log_error(error);
        }
    };
}

// what is stored under the keys, or null when it cannot be read
async function read_storage(keys) {
    try {
        return await messenger.storage.local.get(keys);
    } catch (error) {
        log_error(error);
        return null;
    }
}

// stores the settings, together with anything else that has to change with them
async function store_settings(others = {}) {
    if (!settings_known) {
        throw new Error('the stored settings could not be read, so they are left as they are');
    }
    await messenger.storage.local.set({ settings, ...others });
}

function format_bytes(bytes) {
    const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
    const negative = bytes < 0;
    let value = Math.abs(bytes || 0);
    let index = 0;
    while (value >= 1024 && index < units.length - 1) {
        value /= 1024;
        index++;
    }
    const digits = index === 0 ? 0 : value < 10 ? 2 : value < 100 ? 1 : 0;
    return (negative ? '-' : '') + value.toFixed(digits) + ' ' + units[index];
}

function format_count(count, singular, plural) {
    return count.toLocaleString() + ' ' + (count === 1 ? singular : plural);
}

function format_duration(milliseconds) {
    const seconds = Math.max(1, Math.round(milliseconds / 1000));
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const rest = seconds % 60;
    if (hours) {
        return hours + 'h ' + minutes + 'm';
    }
    if (minutes) {
        return minutes + 'm ' + rest + 's';
    }
    return rest + 's';
}

// dates show the way Thunderbird shows them, or the way the page knows when that cannot be found out
let date_format = { locale: [], hour_cycle: undefined };

async function load_date_format() {
    try {
        const found = await messenger.compactor.get_date_format();
        const hour_cycle = found.hour_cycle || undefined;
        // throws for a format that dates cannot be shown in
        new Date().toLocaleString(found.locale, { hour: 'numeric', hourCycle: hour_cycle });
        date_format = { locale: found.locale, hour_cycle };
    } catch (error) {
        log_error(error);
    }
}

function has_day_periods(hour_cycle) {
    return hour_cycle === 'h11' || hour_cycle === 'h12';
}

// the time field follows the language of Thunderbird, and gives way to dropdowns where hours are shown in another way
function needs_time_dropdowns() {
    const field_hour_cycle = new Intl.DateTimeFormat([], { hour: 'numeric' }).resolvedOptions().hourCycle;
    return Boolean(date_format.hour_cycle) &&
        has_day_periods(date_format.hour_cycle) !== has_day_periods(field_hour_cycle);
}

// the marks around a text that keep its direction apart from the one of the text it is put in
const isolate_start = '\u2068';
const isolate_end = '\u2069';

// the year shows only outside the current one
function format_date(timestamp, parts = {}) {
    const date = new Date(timestamp);
    const text = date.toLocaleString(date_format.locale, {
        ...parts,
        year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        hourCycle: date_format.hour_cycle,
    });
    return isolate_start + text + isolate_end;
}

function show_view(name) {
    for (const [key, view] of Object.entries(views)) {
        view.hidden = key !== name;
    }
    // the header button of the open page is marked; release notes opened from the settings count as part of them
    for (const page of ['history', 'settings']) {
        element(page + '_button').setAttribute('aria-pressed', String(overlay_stack.includes(page)));
    }
}

// a button that is disabled or hidden loses the focus, so where it was is kept
let last_focused = null;

document.addEventListener('focusin', event => {
    last_focused = event.target;
});

// the focus goes along to the view that takes the place of the one it was in, and not to a button in it, which the next
// press of a key would set off
function show_state_view() {
    const shown = Object.values(views).find(view => !view.hidden);
    const focused = document.activeElement && document.activeElement !== document.body
        ? document.activeElement
        : last_focused;
    show_view(state_view);
    if (shown && shown !== views[state_view] && shown.contains(focused)) {
        views[state_view].focus({ preventScroll: true });
    }
}

// the account and the folder of a row, the account set apart from a folder path that has slashes of its own
function folder_name_parts(entry) {
    return [['account', entry.account_name], ['separator', ' / '], ['folder', entry.folder_label]].map(
        ([class_name, text]) => {
            const part = document.createElement('span');
            part.className = class_name;
            part.textContent = text;
            return part;
        }
    );
}

// fills a list with rows of a name and, for those that have one, a value, in a badge whose fill can show the row's
// share of the largest value; a row of a folder shows its account and its folder as the name, a row with a note shows
// it muted after the name, and a row with a detail shows it on a smaller line under the name
function fill_list(list, rows, with_share) {
    list.replaceChildren();
    const largest = rows.reduce((maximum, row) => Math.max(maximum, row.amount || 0), 0);
    for (const row of rows) {
        const item = document.createElement('li');
        const name = document.createElement('span');
        name.className = 'name';
        name.append(...(row.folder ? folder_name_parts(row.folder) : [row.name]));
        if (row.note) {
            const note = document.createElement('span');
            note.className = 'muted';
            note.textContent = row.note;
            name.append(note);
        }
        if (row.detail) {
            const detail = document.createElement('span');
            detail.className = 'detail';
            detail.textContent = row.detail;
            name.append(detail);
        }
        item.append(name);
        list.append(item);
        if (!row.value) {
            continue;
        }
        const value = document.createElement('span');
        value.className = 'value';
        const badge = document.createElement('span');
        badge.className = 'badge';
        badge.textContent = row.value;
        if (with_share) {
            badge.classList.add('share');
            if (row.amount > 0) {
                badge.style.setProperty('--share', 'max(8px, ' + Math.round((row.amount / largest) * 100) + '%)');
            }
        }
        value.append(badge);
        item.append(value);
    }
}

const scroll_thumb_min_height = 28;

// how far the list in a scroll box and its thumb can move
function scroll_room(scroll_box) {
    const list_room = scroll_box.scrollHeight - scroll_box.clientHeight;
    const thumb_height = Math.max(
        scroll_thumb_min_height,
        (scroll_box.clientHeight * scroll_box.clientHeight) / Math.max(1, scroll_box.scrollHeight)
    );
    return { list_room, thumb_height, thumb_room: scroll_box.clientHeight - thumb_height };
}

// marks the ends of a list in a scroll box that have more to scroll to, and puts the thumb where the list is
function update_scroll_box(scroll_box) {
    const { list_room, thumb_height, thumb_room } = scroll_room(scroll_box);
    scroll_box.classList.toggle('more_above', scroll_box.scrollTop > 0);
    scroll_box.classList.toggle('more_below', scroll_box.scrollTop < list_room - 1);
    const thumb = scroll_box.nextElementSibling;
    thumb.hidden = list_room <= 1;
    thumb.style.height = thumb_height + 'px';
    thumb.style.translate = '0 ' + (scroll_box.scrollTop / Math.max(1, list_room)) * thumb_room + 'px';
}

function show_from_top(scroll_box) {
    scroll_box.scrollTop = 0;
    update_scroll_box(scroll_box);
}

for (const id of ['history_runs_scroll', 'done_failed_scroll']) {
    const scroll_box = element(id);
    const thumb = scroll_box.nextElementSibling;
    let hide_timer = null;
    let drag = null;
    // the thumb shows for a moment after the list moved, and while it is dragged
    const show_thumb = () => {
        thumb.classList.add('active');
        clearTimeout(hide_timer);
        hide_timer = setTimeout(() => thumb.classList.toggle('active', Boolean(drag)), 900);
    };
    scroll_box.addEventListener('scroll', () => {
        update_scroll_box(scroll_box);
        show_thumb();
    });
    thumb.addEventListener('pointerdown', event => {
        event.preventDefault();
        thumb.setPointerCapture(event.pointerId);
        drag = { from: event.clientY, list_from: scroll_box.scrollTop };
        show_thumb();
    });
    thumb.addEventListener('pointermove', event => {
        if (drag) {
            const { list_room, thumb_room } = scroll_room(scroll_box);
            scroll_box.scrollTop = drag.list_from + ((event.clientY - drag.from) * list_room) / Math.max(1, thumb_room);
        }
    });
    for (const type of ['pointerup', 'pointercancel']) {
        thumb.addEventListener(type, () => {
            drag = null;
            show_thumb();
        });
    }
    // the thumb is next to the list, so the wheel over it is passed on
    thumb.addEventListener('wheel', event => {
        event.preventDefault();
        scroll_box.scrollTop += event.deltaY * (event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1);
    });
}

// the list has no size until it is opened
element('done_failed_block').addEventListener('toggle', () => show_from_top(element('done_failed_scroll')));

// the list has no size until its view is shown either; the one of another result starts from the top
function show_failed_list(result) {
    const scroll_box = element('done_failed_scroll');
    const result_id = String(result.finished_at);
    if (scroll_box.dataset.result_id === result_id) {
        update_scroll_box(scroll_box);
    } else {
        scroll_box.dataset.result_id = result_id;
        show_from_top(scroll_box);
    }
}

function render_summary(state) {
    const scan = state.scan;
    if (!scan) {
        element('summary').textContent = ' ';
        return;
    }
    // after a run the size on disk is the scanned size minus what compacting recovered; the scan made after emptying
    // already leaves out what emptying freed
    const recovered = state.phase === 'done' && state.result
        ? state.result.recovered_bytes - (state.result.emptied_bytes || 0)
        : 0;
    element('summary').textContent =
        format_count(scan.account_count, 'account', 'accounts') + ', ' +
        format_count(scan.folder_count, 'folder', 'folders') + ', ' +
        format_bytes(scan.size_bytes - recovered) + ' on disk';
}

function render_scanning(state) {
    const failed = state.phase !== 'scanning' && Boolean(state.error);
    element('scanning_label').textContent = failed ? 'could not read your accounts' : 'looking at your accounts';
    element('scanning_label').classList.toggle('error', failed);
    element('scanning_bar').hidden = failed;
    element('scan_error').hidden = !failed;
    element('scan_error').textContent = failed ? state.error : '';
    element('retry_button').hidden = !failed;
}

function chosen_empty_kinds() {
    return shared.empty_kinds.filter(kind => settings['empty_' + kind]);
}

// set from the click on the start button until the run has started or has failed to
let starting = false;

let start_lost_focus = false;

// a disabled button loses the focus, and gets it back once it is enabled, unless the focus has gone elsewhere
function set_start_disabled(disabled) {
    const start_button = element('start_button');
    if (disabled) {
        start_lost_focus = start_lost_focus || document.activeElement === start_button;
        start_button.disabled = true;
        return;
    }
    start_button.disabled = false;
    if (start_lost_focus && document.activeElement === document.body) {
        start_button.focus();
    }
    start_lost_focus = false;
}

// the options stay available at 0 messages, as the count of a folder Thunderbird has not indexed yet can be behind
function render_ready(state) {
    const scan = state.scan;
    const chosen = chosen_empty_kinds();
    let estimate = scan ? scan.recoverable_bytes : 0;
    for (const kind of shared.empty_kinds) {
        const empty = scan ? scan.empty[kind] : { message_count: 0, bytes: 0 };
        const checkbox = element('empty_' + kind + '_option');
        checkbox.checked = chosen.includes(kind);
        // a run is started with what is chosen at the click
        checkbox.disabled = starting;
        element('empty_' + kind + '_count').textContent = format_count(empty.message_count, 'message', 'messages');
        if (chosen.includes(kind)) {
            estimate += empty.bytes;
        }
    }
    element('ready_estimate').textContent = format_bytes(estimate);

    const start_button = element('start_button');
    start_button.textContent = chosen.length
        ? 'empty ' + shared.empty_kinds_text(chosen) + ', then compact'
        : 'compact all folders';
    const refreshing = state.phase === 'scanning';
    views.ready.classList.toggle('refreshing', refreshing);
    set_start_disabled(refreshing || starting || !scan || (scan.folder_count === 0 && chosen.length === 0));

    // a scan that failed leaves the numbers of the one before it
    const failed = !refreshing && Boolean(state.error);
    const error_text = failed ? 'could not read your accounts, the numbers may be out of date: ' + state.error : '';
    element('ready_error').hidden = !failed;
    // the same text set again would be read out again by screen readers
    if (element('ready_error').textContent !== error_text) {
        element('ready_error').textContent = error_text;
    }

    const last_run = element('last_run');
    if (last_result) {
        last_run.hidden = false;
        last_run.textContent =
            'last run ' + format_date(last_result.finished_at) + ' - ' +
            format_bytes(last_result.recovered_bytes) + ' recovered' +
            (last_result.emptied_messages
                ? ', ' + format_count(last_result.emptied_messages, 'message', 'messages') + ' emptied'
                : '') +
            (last_result.stopped ? ' (stopped early)' : '');
    } else {
        last_run.hidden = true;
    }
}

// the list keeps the room of the most rows the run can have, so the stop button under it stays in place
function render_current(entries, state) {
    const current = element('running_current');
    const rows = state.scan ? Math.min(max_parallel_accounts, state.scan.account_count) : 1;
    current.style.setProperty('--rows', String(Math.max(1, rows)));
    current.replaceChildren();
    for (const entry of entries) {
        const item = document.createElement('li');
        const name = document.createElement('span');
        name.className = 'name';
        name.append(...folder_name_parts(entry));
        const elapsed = document.createElement('span');
        elapsed.className = 'elapsed muted';
        item.append(name, elapsed);
        item.title = name.textContent;
        item.dataset.started_at = entry.started_at || '';
        item.classList.toggle('on_server', Boolean(entry.on_server));
        current.append(item);
    }
    render_elapsed();
}

// the time on the rows of slow folders, and a hint while one of them waits for its server, which answers only once it
// has emptied the folder
function render_elapsed() {
    let waiting = false;
    for (const item of element('running_current').children) {
        const elapsed = Date.now() - Number(item.dataset.started_at);
        const slow = Boolean(item.dataset.started_at) && elapsed >= slow_folder_ms;
        item.querySelector('.elapsed').textContent = slow ? format_duration(elapsed) : '';
        waiting = waiting || (slow && item.classList.contains('on_server'));
    }
    element('running_hint').textContent = waiting
        ? 'waiting for the server, which can take a few minutes; safe to close this popup'
        : 'safe to close this popup, the work goes on and the toolbar button shows the progress';
}

setInterval(() => {
    if (!views.running.hidden) {
        render_elapsed();
    }
}, 1000);

function render_stop_button(state) {
    const stop_button = element('stop_button');
    stop_button.disabled = state.phase === 'stopping';
    stop_button.textContent = state.phase === 'stopping' ? 'stopping after the current folders...' : 'stop';
}

function render_emptying(state) {
    const emptying = state.emptying;
    const percent = shared.percent_done(emptying);
    element('running_label').textContent = 'emptied so far';
    element('running_recovered').textContent = format_count(emptying.emptied_messages, 'message', 'messages');
    element('running_count').textContent =
        'emptying ' + shared.empty_kinds_text(emptying.kinds) + ': ' +
        emptying.done.toLocaleString() + ' of ' + format_count(emptying.total, 'folder', 'folders');
    render_progress(percent);
    render_current(emptying.current, state);
    render_stop_button(state);
}

function render_running(state) {
    const progress = state.progress;
    const percent = shared.percent_done(progress);
    element('running_label').textContent = 'recovered so far';
    element('running_recovered').textContent = format_bytes(progress.recovered_bytes);
    element('running_count').textContent =
        progress.done.toLocaleString() + ' of ' + format_count(progress.total, 'folder', 'folders');
    render_progress(percent);
    render_current(progress.current, state);
    render_stop_button(state);
}

function render_done(state) {
    const result = state.result;
    element('done_label').textContent = result.stopped ? 'recovered before stopping' : 'recovered';
    element('done_recovered').textContent = format_bytes(result.recovered_bytes);

    const emptied_kinds = result.emptied_kinds || [];
    element('done_detail').textContent =
        (emptied_kinds.length
            ? 'emptied ' + format_count(result.emptied_messages, 'message', 'messages') + ' from ' +
              shared.empty_kinds_text(emptied_kinds) + '\n'
            : '') +
        format_count(result.folder_count, 'folder', 'folders') + ' processed in ' +
        format_duration(result.finished_at - result.started_at) + ', ' +
        (result.shrunk_count === 0
            ? 'nothing was left to compact'
            : result.shrunk_count.toLocaleString() + ' got smaller');

    element('done_accounts_block').hidden = result.accounts.length === 0;
    fill_list(
        element('done_accounts'),
        result.accounts.map(account => ({
            name: account.name,
            value: format_bytes(account.saved_bytes),
            amount: account.saved_bytes,
        })),
        true
    );

    element('done_folders_block').hidden = result.top_folders.length === 0;
    fill_list(
        element('done_folders'),
        result.top_folders.map(folder => ({
            folder,
            value: format_bytes(folder.saved_bytes),
            amount: folder.saved_bytes,
        })),
        true
    );

    // the result lists a limited number of failures; the rest are only counted
    const failed_count = result.failed_count || 0;
    const failed_rows = result.failed.map(folder => ({
        folder,
        detail: folder.reason,
    }));
    if (failed_count > result.failed.length) {
        failed_rows.push({ name: '...and ' + (failed_count - result.failed.length).toLocaleString() + ' more' });
    }
    // folders that could not be emptied, and a scan after emptying that failed, are listed with the others and counted
    // apart in the summary
    const empty_failed_count = result.empty_failed_count || 0;
    const compact_failed_count = failed_count - empty_failed_count - (result.rescan_failed ? 1 : 0);
    const failure_parts = [];
    if (result.rescan_failed) {
        failure_parts.push('the folders could not be read after emptying');
    }
    if (compact_failed_count > 0) {
        failure_parts.push(format_count(compact_failed_count, 'folder', 'folders') + ' could not be compacted');
    }
    if (empty_failed_count > 0) {
        failure_parts.push(format_count(empty_failed_count, 'folder', 'folders') + ' could not be emptied');
    }
    element('done_failed_block').hidden = failed_count === 0;
    element('done_failed_summary').textContent = failure_parts.join(', ');
    fill_list(element('done_failed'), failed_rows, false);
}

// the ready view stays during a rescan, with the numbers it has until the new ones are in; any other scan has no
// numbers worth showing yet
function view_for(state) {
    if (state.phase === 'emptying' || state.phase === 'running' || state.phase === 'stopping') {
        return 'running';
    }
    if (state.phase === 'done' && state.result) {
        return 'done';
    }
    return state.scan && (state.phase !== 'scanning' || state_view === 'ready') ? 'ready' : 'scanning';
}

// tells screen readers that the run on screen has ended, and with what
function announce_end(state, previous_view) {
    if (state_view === 'running') {
        element('run_status').textContent = '';
    } else if (state_view === 'done' && previous_view === 'running') {
        element('run_status').textContent =
            (state.result.stopped ? 'stopped, ' : 'done, ') + format_bytes(state.result.recovered_bytes) + ' recovered';
    }
}

// the share of the work that is done, on the bar and for screen readers
function render_progress(percent) {
    element('running_bar').style.width = percent + '%';
    element('running_percent').textContent = percent + '%';
    element('running_progress').setAttribute('aria-valuenow', String(percent));
    element('running_progress').setAttribute('aria-valuetext', percent + '%, ' + element('running_count').textContent);
}

function render(state) {
    last_state = state;
    const previous_view = state_view;
    state_view = view_for(state);
    render_summary(state);
    announce_end(state, previous_view);
    // settings and release notes stay on screen while runs report progress, until "back" is pressed
    if (overlay_stack.length) {
        return;
    }
    if (state_view === 'running') {
        if (state.emptying && state.emptying.active) {
            render_emptying(state);
        } else {
            render_running(state);
        }
    } else if (state_view === 'done') {
        render_done(state);
    } else if (state_view === 'ready') {
        render_ready(state);
    } else {
        render_scanning(state);
    }
    show_state_view();
    if (state_view === 'done') {
        show_failed_list(state.result);
    }
}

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

function open_overlay(name) {
    if (overlay_stack[overlay_stack.length - 1] !== name) {
        overlay_stack.push(name);
    }
    show_view(name);
}

// the control that opens each page, which gets the focus back when the page closes
const page_openers = { settings: 'settings_button', history: 'history_button', changelog: 'release_notes_link' };

function close_overlay() {
    page_request++;
    // the last open page stays until there is something to go back to
    if (overlay_stack.length === 1 && !last_state) {
        return;
    }
    const closed = overlay_stack.pop();
    if (overlay_stack.length) {
        show_view(overlay_stack[overlay_stack.length - 1]);
    } else {
        render(last_state);
    }
    // release notes opened from the update pill have no opener to go back to, the pill is gone by then
    const opener = element(page_openers[closed]);
    (opener.offsetParent ? opener : element('settings_button')).focus();
}

// replaces the content with release notes: the versions in the given range, or only the installed version when
// there is no range; returns whether they were shown
async function show_changelog(range) {
    const request = ++page_request;
    const content = document.createDocumentFragment();
    try {
        const all_versions = await load_changelog();
        const installed_version = messenger.runtime.getManifest().version;
        const versions = range
            ? all_versions.filter(entry =>
                  shared.compare_versions(entry.version, range.from) > 0 &&
                  shared.compare_versions(entry.version, range.to) <= 0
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
    if (request !== page_request) {
        return false;
    }
    content.append(releases_link('all release notes'));
    element('changelog_content').replaceChildren(content);
    // the notes after an update take the place of the page that is open, as they are not part of it
    if (range) {
        overlay_stack.length = 0;
    }
    open_overlay('changelog');
    element('back_button').focus({ preventScroll: true });
    return true;
}

// after an update: the notes of every version since the one installed before, offered until they were shown
async function show_update_notes() {
    if (!update_notice) {
        return;
    }
    const notice = update_notice;
    update_notice = null;
    render_update_link();
    if (await show_changelog(notice)) {
        await messenger.storage.local.remove('update_notice');
    } else {
        update_notice = notice;
        render_update_link();
    }
}

// localized day names, from a week that starts on a Monday (January 1, 2024)
function week_day_name(day, style) {
    return new Date(2024, 0, day === 0 ? 7 : day).toLocaleString(date_format.locale, { weekday: style });
}

// the checkboxes of the days of the week and the days of the month are built once: days 1 to 28, as later days do not
// exist in every month, and the month's last day
function build_schedule_choices() {
    const panel = element('schedule_weekdays_panel');
    for (const day of shared.week_days) {
        const label = document.createElement('label');
        label.className = 'setting_row';
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.value = String(day);
        checkbox.addEventListener('change', guarded(save_schedule));
        label.append(checkbox, document.createElement('span'));
        panel.append(label);
    }
    const month_day = element('schedule_month_day');
    for (let day = 1; day <= 28; day++) {
        month_day.append(new Option(String(day), String(day)));
    }
    month_day.append(new Option('last', 'last'));
    for (const [id, count] of [['schedule_hour', 24], ['schedule_minute', 60]]) {
        for (let number = 0; number < count; number++) {
            const text = String(number).padStart(2, '0');
            element(id).append(new Option(text, text));
        }
        element(id).addEventListener('change', guarded(async () => {
            element('schedule_time').value = element('schedule_hour').value + ':' + element('schedule_minute').value;
            await save_schedule();
        }));
    }
}

// an hour of the day as Thunderbird shows it: two digits, or the hour with am or pm in the order of the language
function hour_name(hour) {
    if (!has_day_periods(date_format.hour_cycle)) {
        return String(hour).padStart(2, '0');
    }
    return new Intl.DateTimeFormat(date_format.locale, { hour: 'numeric', hourCycle: date_format.hour_cycle })
        .formatToParts(new Date(2024, 0, 1, hour))
        .filter(part => part.type === 'hour' || part.type === 'dayPeriod')
        .map(part => part.value)
        .join(' ');
}

// the days of the week and the hours get their names once it is known how Thunderbird shows dates
function name_schedule_choices() {
    for (const box of schedule_weekday_boxes()) {
        box.nextElementSibling.textContent = week_day_name(Number(box.value), 'long');
    }
    for (const option of element('schedule_hour').options) {
        option.textContent = hour_name(Number(option.value));
    }
}

function schedule_weekday_boxes() {
    return [...element('schedule_weekdays_panel').querySelectorAll('input')];
}

// the field of the days of the week stays short so the whole schedule fits on one row: one or two days by name, the
// usual groups by name, any other choice as a count; the full list is in its tooltip and in the list it opens
function weekdays_summary(weekdays) {
    const chosen = new Set(weekdays);
    if (chosen.size === 7) {
        return 'every day';
    }
    if (chosen.size === 5 && [1, 2, 3, 4, 5].every(day => chosen.has(day))) {
        return 'weekdays';
    }
    if (chosen.size === 2 && chosen.has(0) && chosen.has(6)) {
        return 'weekends';
    }
    if (chosen.size > 2) {
        return format_count(chosen.size, 'day', 'days');
    }
    return shared.week_days.filter(day => chosen.has(day)).map(day => week_day_name(day, 'short')).join(', ');
}

// the schedule controls show the stored schedule: nothing but the frequency while runs are off, the days of the week
// for weekly runs and the day of the month for monthly ones
function render_schedule_controls() {
    const schedule = { ...shared.default_settings.schedule, ...settings.schedule };
    const off = schedule.frequency === 'off';
    element('schedule_frequency').value = schedule.frequency;
    element('schedule_time').value = schedule.time;
    const dropdowns = needs_time_dropdowns();
    element('schedule_time').hidden = dropdowns;
    element('schedule_time_dropdowns').hidden = !dropdowns;
    element('schedule_time_label').htmlFor = dropdowns ? 'schedule_hour' : 'schedule_time';
    [element('schedule_hour').value, element('schedule_minute').value] = schedule.time.split(':');
    element('schedule_weekdays_part').hidden = schedule.frequency !== 'weekly';
    element('schedule_month_day_part').hidden = schedule.frequency !== 'monthly';
    for (const id of ['schedule_time_part', 'schedule_empty_trash_row', 'schedule_empty_junk_row', 'schedule_hint']) {
        element(id).hidden = off;
    }
    for (const box of schedule_weekday_boxes()) {
        box.checked = schedule.weekdays.includes(Number(box.value));
    }
    const summary = element('schedule_weekdays_summary');
    summary.textContent = weekdays_summary(schedule.weekdays);
    summary.setAttribute('aria-label', 'days of the week: ' + summary.textContent);
    summary.title = shared.week_days
        .filter(day => schedule.weekdays.includes(day))
        .map(day => week_day_name(day, 'long'))
        .join(', ');
    element('schedule_month_day').value = String(schedule.month_day);
    element('schedule_empty_trash').checked = schedule.empty_trash;
    element('schedule_empty_junk').checked = schedule.empty_junk;
}

// the next automatic run comes from the same schedule maths the background page uses, the last one from the history;
// the line stays hidden while runs are off
async function render_schedule_status() {
    const schedule = { ...shared.default_settings.schedule, ...settings.schedule };
    if (schedule.frequency === 'off') {
        element('schedule_status').hidden = true;
        return;
    }
    const stored = await messenger.storage.local.get(['schedule_state', 'history']);
    const now = Date.now();
    const parts = [];
    const state = stored.schedule_state && stored.schedule_state.since
        ? stored.schedule_state
        : { since: now, anchor: null };
    // automatic runs wait while Thunderbird works offline, and a due run then says so, without a time
    const next_run = shared.next_scheduled_run(schedule, state, now);
    if (next_run > now) {
        parts.push('next run: ' + format_date(next_run, { weekday: 'short' }));
    } else {
        parts.push(navigator.onLine ? 'next run: within a few minutes' : 'next run: once Thunderbird is online again');
    }
    const automatic_runs = (Array.isArray(stored.history) ? stored.history : [])
        .filter(entry => entry.trigger === 'automatic')
        .sort((first, second) => second.finished_at - first.finished_at);
    if (automatic_runs.length) {
        parts.push('last automatic run: ' + format_date(automatic_runs[0].finished_at));
    }
    element('schedule_status').hidden = false;
    element('schedule_status').textContent = parts.join('\n');
}

function open_settings() {
    page_request++;
    overlay_stack.length = 0;
    element('settings_error').hidden = settings_known;
    element('show_label_setting').checked = settings.show_label;
    render_schedule_controls();
    render_schedule_status().catch(log_error);
    element('version_value').textContent = 'version ' + messenger.runtime.getManifest().version;
    open_overlay('settings');
}

async function scan() {
    render(await messenger.compactor.scan());
}

element('start_button').addEventListener('click', guarded(async () => {
    const chosen = chosen_empty_kinds();
    let state = null;
    starting = true;
    render(last_state);
    try {
        state = await messenger.compactor.start({
            empty_trash: chosen.includes('trash'),
            empty_junk: chosen.includes('junk'),
        });
    } finally {
        starting = false;
        render(state || last_state);
    }
}));

// the choice of what to empty is kept with the other settings, so it is the same the next time the popup opens
for (const kind of shared.empty_kinds) {
    element('empty_' + kind + '_option').addEventListener('change', guarded(async event => {
        settings = { ...settings, ['empty_' + kind]: event.target.checked };
        if (last_state) {
            render(last_state);
        }
        await store_settings();
    }));
}

element('stop_button').addEventListener('click', guarded(async () => {
    render(await messenger.compactor.stop());
}));

element('retry_button').addEventListener('click', guarded(scan));

element('updated_link').addEventListener('click', guarded(show_update_notes));

// shows the normal content again, once the state is known
function close_pages() {
    page_request++;
    if (last_state) {
        overlay_stack.length = 0;
        render(last_state);
    }
}

element('settings_button').addEventListener('click', guarded(async () => {
    await settings_loaded;
    if (overlay_stack[overlay_stack.length - 1] === 'settings') {
        close_pages();
    } else {
        open_settings();
    }
}));

// the periods the history can show: a bar per day for the shorter ones, a bar per calendar month for the longer
const history_ranges = {
    '7d': { unit: 'day', count: 7, gap: 6, radius: 3 },
    '14d': { unit: 'day', count: 14, gap: 4, radius: 3 },
    '30d': { unit: 'day', count: 30, gap: 2, radius: 2 },
    '6m': { unit: 'month', count: 6, gap: 6, radius: 3 },
    '12m': { unit: 'month', count: 12, gap: 4, radius: 3 },
};

// one entry per day or calendar month of the period, oldest first, with what its runs recovered
function history_buckets(history, range, now) {
    const today = new Date(now);
    const buckets = [];
    for (let back = range.count - 1; back >= 0; back--) {
        const start = range.unit === 'day'
            ? new Date(today.getFullYear(), today.getMonth(), today.getDate() - back)
            : new Date(today.getFullYear(), today.getMonth() - back, 1);
        const end = range.unit === 'day'
            ? new Date(today.getFullYear(), today.getMonth(), today.getDate() - back + 1)
            : new Date(today.getFullYear(), today.getMonth() - back + 1, 1);
        const runs = history.filter(entry =>
            entry.finished_at >= start.getTime() && entry.finished_at < end.getTime()
        );
        buckets.push({
            start,
            current: back === 0,
            run_count: runs.length,
            recovered_bytes: runs.reduce((total, entry) => total + (entry.recovered_bytes || 0), 0),
        });
    }
    return buckets;
}

function bucket_name(bucket, range) {
    return range.unit === 'day'
        ? bucket.start.toLocaleString(date_format.locale, { weekday: 'short', month: 'short', day: 'numeric' })
        : bucket.start.toLocaleString(date_format.locale, { month: 'long', year: 'numeric' });
}

// the labels under the bars: the short name of the day of the week for 7 days, the day of the month for 14 days,
// today and every fifth day of the month for 30 days, and the short name of the month for the months. for 30 days, the
// two days before today have no label, as it would run into the one of today
function bucket_label(bucket, range, index) {
    if (range.unit === 'month') {
        return bucket.start.toLocaleString(date_format.locale, { month: 'short' });
    }
    if (range.count <= 7) {
        return bucket.start.toLocaleString(date_format.locale, { weekday: 'short' });
    }
    const day = bucket.start.getDate();
    if (range.count <= 14 || bucket.current || (day % 5 === 0 && index < range.count - 3)) {
        return String(day);
    }
    return '';
}

function render_history_chart(buckets, range) {
    const chart = element('history_chart');
    const focused_index = [...chart.children].indexOf(document.activeElement);
    chart.replaceChildren();
    chart.style.setProperty('--columns', String(range.count));
    chart.classList.toggle('narrow', range.count > 14);
    chart.style.setProperty('--gap', range.gap + 'px');
    chart.style.setProperty('--radius', range.radius + 'px');
    const largest = buckets.reduce((maximum, bucket) => Math.max(maximum, bucket.recovered_bytes), 0);
    const edge_count = Math.max(1, Math.round(buckets.length / 6));
    buckets.forEach((bucket, index) => {
        const label_text = bucket_name(bucket, range) + ': ' +
            format_bytes(bucket.recovered_bytes) + ' in ' + format_count(bucket.run_count, 'run', 'runs');
        const column = document.createElement('div');
        column.className = 'chart_column';
        column.tabIndex = index === buckets.length - 1 ? 0 : -1;
        column.setAttribute('role', 'img');
        column.setAttribute('aria-label', label_text);
        const area = document.createElement('div');
        area.className = 'chart_bar_area';
        const bar = document.createElement('div');
        bar.className = 'chart_bar';
        if (bucket.recovered_bytes > 0 && largest > 0) {
            bar.style.height = Math.max(2, Math.round((bucket.recovered_bytes / largest) * 100)) + '%';
        } else {
            bar.classList.add('empty');
        }
        // the value of a bar shows above it while the bar is pointed at or has the focus; in the sixth of the chart
        // nearest either end it lines up with that edge, so it stays inside the popup
        const value = document.createElement('span');
        value.className = 'chart_value';
        if (index < edge_count) {
            value.classList.add('from_start');
        } else if (index >= buckets.length - edge_count) {
            value.classList.add('from_end');
        }
        const amount = document.createElement('strong');
        amount.textContent = format_bytes(bucket.recovered_bytes);
        const period = document.createElement('span');
        period.textContent = bucket_name(bucket, range);
        value.append(amount, period);
        bar.append(value);
        area.append(bar);
        const label = document.createElement('div');
        label.className = 'chart_label' + (bucket.current ? ' current' : '');
        label.textContent = bucket_label(bucket, range, index);
        if (range.unit === 'month') {
            label.dataset.letter = bucket.start.toLocaleString(date_format.locale, { month: 'narrow' });
        }
        column.append(area, label);
        chart.append(column);
    });
    // a chart drawn again keeps the focus on the same bar
    const focused_column = chart.children[focused_index];
    if (focused_column) {
        chart.lastElementChild.tabIndex = -1;
        focused_column.tabIndex = 0;
        focused_column.focus({ preventScroll: true });
    }
}

// in languages whose short month names do not fit under the bars, every month has only its letter; nothing has a size
// while the view is hidden
function fit_month_labels() {
    const chart = element('history_chart').getBoundingClientRect();
    if (!chart.width) {
        return;
    }
    const labels = [...element('history_chart').querySelectorAll('.chart_label[data-letter]')];
    const texts = labels.map(label => {
        const range = document.createRange();
        range.selectNodeContents(label);
        return range.getBoundingClientRect();
    });
    const crowded = texts.some((text, index) =>
        text.left < chart.left - 2 || text.right > chart.right + 2 ||
        (index > 0 && text.left - texts[index - 1].right < 2)
    );
    if (crowded) {
        for (const label of labels) {
            label.textContent = label.dataset.letter;
        }
    }
}

// the chart is a single stop for the Tab key, on the latest bar; the arrow keys, Home and End move between the bars
element('history_chart').addEventListener('keydown', event => {
    const columns = [...element('history_chart').querySelectorAll('.chart_column')];
    const index = columns.indexOf(document.activeElement);
    if (index < 0) {
        return;
    }
    const targets = {
        ArrowLeft: Math.max(0, index - 1),
        ArrowRight: Math.min(columns.length - 1, index + 1),
        Home: 0,
        End: columns.length - 1,
    };
    if (!(event.key in targets)) {
        return;
    }
    event.preventDefault();
    columns[index].tabIndex = -1;
    columns[targets[event.key]].tabIndex = 0;
    columns[targets[event.key]].focus();
});

// the history is read from storage every time the view is drawn, so it always shows the runs that ended last; the
// totals, the chart and the run list all cover the chosen period
async function render_history() {
    const stored = await read_storage('history');
    const now = Date.now();
    const range_key = history_ranges[settings.history_range] ? settings.history_range : '12m';
    const range = history_ranges[range_key];
    element('history_range').value = range_key;
    const buckets_now = history_buckets([], range, now);
    const period_start = buckets_now[0].start.getTime();
    const all_runs = stored && Array.isArray(stored.history) ? stored.history : [];
    const history = all_runs
        .filter(entry => entry.finished_at >= period_start)
        .sort((first, second) => second.finished_at - first.finished_at);
    element('history_chart').setAttribute(
        'aria-label',
        'space recovered in the last ' + element('history_range').selectedOptions[0].textContent
    );
    // a period without runs keeps its empty chart, with a line in it on why it is empty
    render_history_chart(history_buckets(history, range, now), range);
    fit_month_labels();
    const has_runs = history.length > 0;
    element('history_totals').hidden = !has_runs;
    element('history_empty').hidden = has_runs;
    element('history_runs_block').hidden = !has_runs;
    if (!has_runs) {
        const no_runs = all_runs.length
            ? 'no runs in the last ' + element('history_range').selectedOptions[0].textContent
            : 'no runs recorded yet';
        element('history_empty').textContent = stored ? no_runs : 'the history could not be read';
        return;
    }
    const recovered = history.reduce((total, entry) => total + (entry.recovered_bytes || 0), 0);
    element('history_recovered').textContent = format_bytes(recovered);
    element('history_label').textContent = 'recovered in ' + format_count(history.length, 'run', 'runs');

    fill_list(
        element('history_runs'),
        history.slice(0, 10).map(entry => {
            const details = [];
            if (entry.emptied_messages) {
                details.push('emptied ' + format_count(entry.emptied_messages, 'message', 'messages'));
            }
            details.push(format_count(entry.folder_count || 0, 'folder', 'folders'));
            if (entry.failed_count) {
                details.push(format_count(entry.failed_count, 'problem', 'problems'));
            }
            if (entry.stopped) {
                details.push('stopped early');
            }
            return {
                name: format_date(entry.finished_at),
                note: entry.trigger === 'automatic' ? ', automatic' : '',
                detail: details.join(', '),
                value: format_bytes(entry.recovered_bytes || 0),
                amount: entry.recovered_bytes || 0,
            };
        }),
        true
    );
    update_scroll_box(element('history_runs_scroll'));
}

// the chosen period is kept with the other settings, so the history opens on it the next time
element('history_range').addEventListener('change', guarded(async event => {
    settings = { ...settings, history_range: event.target.value };
    await render_history();
    show_from_top(element('history_runs_scroll'));
    await store_settings();
}));

async function open_history() {
    const request = ++page_request;
    await render_history();
    if (request !== page_request) {
        return;
    }
    overlay_stack.length = 0;
    open_overlay('history');
    fit_month_labels();
    show_from_top(element('history_runs_scroll'));
}

element('history_button').addEventListener('click', guarded(async () => {
    await settings_loaded;
    if (overlay_stack[overlay_stack.length - 1] === 'history') {
        close_pages();
    } else {
        await open_history();
    }
}));

// a run that ends while the history is open shows up in it straight away
messenger.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.history && overlay_stack[overlay_stack.length - 1] === 'history') {
        render_history().catch(log_error);
    }
});

// the background page watches this setting and updates the toolbar button
element('show_label_setting').addEventListener('change', guarded(async event => {
    settings = { ...settings, show_label: event.target.checked };
    await store_settings();
}));

// a change to when runs happen starts the schedule over from the moment of the change, so the first run is the next
// time that comes; changing only what to empty keeps the schedule as it is. a cleared time field keeps the stored
// time, and the last ticked day of the week cannot be unticked
async function save_schedule() {
    const previous = { ...shared.default_settings.schedule, ...settings.schedule };
    const time = /^\d{2}:\d{2}$/.test(element('schedule_time').value) ? element('schedule_time').value : previous.time;
    const weekdays = schedule_weekday_boxes().filter(box => box.checked).map(box => Number(box.value));
    const month_day = element('schedule_month_day').value;
    const schedule = {
        frequency: element('schedule_frequency').value,
        time,
        weekdays: weekdays.length ? weekdays.sort() : previous.weekdays,
        month_day: month_day === 'last' ? 'last' : Number(month_day),
        empty_trash: element('schedule_empty_trash').checked,
        empty_junk: element('schedule_empty_junk').checked,
    };
    settings = { ...settings, schedule };
    const others = {};
    const timing = value => [value.frequency, value.time, value.weekdays.join(','), value.month_day].join('|');
    if (timing(schedule) !== timing(previous)) {
        others.schedule_state = { since: Date.now(), anchor: null };
    }
    await store_settings(others);
    render_schedule_controls();
    await render_schedule_status();
}

for (const id of [
    'schedule_frequency',
    'schedule_time',
    'schedule_month_day',
    'schedule_empty_trash',
    'schedule_empty_junk',
]) {
    element(id).addEventListener('change', guarded(save_schedule));
}

// the list of days closes on a click anywhere outside it and when the focus leaves it; Escape closes the whole popup
document.addEventListener('click', event => {
    const picker = element('schedule_weekdays');
    if (picker.open && !picker.contains(event.target)) {
        picker.open = false;
    }
});

element('schedule_weekdays').addEventListener('focusout', event => {
    const picker = element('schedule_weekdays');
    if (event.relatedTarget && !picker.contains(event.relatedTarget)) {
        picker.open = false;
    }
});

element('release_notes_link').addEventListener('click', guarded(() => show_changelog(null)));

element('github_link').href = shared.homepage_url;
element('github_link').addEventListener('click', guarded(async event => {
    event.preventDefault();
    await messenger.windows.openDefaultBrowser(shared.homepage_url);
}));

let update_check_busy = false;

// the link shows the status of a check in its own place; status text is greyed out, does not react to clicks, is left
// out of the tab order and is marked disabled for screen readers, which read each change out through aria-live
function set_update_link(text, is_status) {
    const link = element('check_updates_link');
    link.textContent = text;
    link.title = is_status ? text : '';
    link.classList.toggle('status', is_status);
    if (is_status) {
        link.setAttribute('aria-disabled', 'true');
        link.setAttribute('tabindex', '-1');
    } else {
        link.removeAttribute('aria-disabled');
        link.removeAttribute('tabindex');
    }
}

function wait(milliseconds) {
    return new Promise(resolve => setTimeout(resolve, milliseconds));
}

// the check goes through the background page, which reloads the add-on once a found update is installed; the popup
// closes with it and opens again on the release notes. every result shows for a moment before the link is back, also
// an update that waits for the current run to end
element('check_updates_link').addEventListener('click', guarded(async () => {
    if (update_check_busy) {
        return;
    }
    update_check_busy = true;
    set_update_link('checking for updates...', true);
    let result;
    try {
        result = await messenger.runtime.sendMessage({ type: 'check_for_updates' });
    } catch (error) {
        result = { status: 'error', reason: error.message || String(error) };
    }
    if (result.status === 'updating') {
        const busy = last_state && shared.busy_phases.has(last_state.phase);
        set_update_link('updating to ' + result.version + (busy ? ' after the current run' : '...'), true);
    } else {
        set_update_link(result.status === 'latest' ? 'you have the latest version' : result.reason, true);
    }
    await wait(result.status === 'latest' ? 2000 : 4000);
    set_update_link('check for updates', false);
    update_check_busy = false;
}));

element('back_button').addEventListener('click', close_overlay);
element('settings_back_button').addEventListener('click', close_overlay);
element('history_back_button').addEventListener('click', close_overlay);

element('rescan_button').addEventListener('click', guarded(async () => {
    const stored = await read_storage('last_result');
    if (stored) {
        last_result = stored.last_result || null;
    }
    await scan();
}));

build_schedule_choices();

// the pages open and the state is shown only with the stored settings at hand, or the defaults when there are none
const settings_loaded = (async () => {
    const [found] = await Promise.all([
        read_storage(['last_result', 'update_notice', 'settings', 'open_notes_after_update']),
        load_date_format(),
    ]);
    const stored = found || {};
    settings_known = Boolean(found);
    last_result = stored.last_result || null;
    update_notice = stored.update_notice || null;
    settings = { ...shared.default_settings, ...stored.settings };
    name_schedule_choices();
    return stored;
})();

guarded(async () => {
    const stored = await settings_loaded;
    render_update_link();
    messenger.compactor.on_update.addListener(render);
    const state = await messenger.compactor.get_state();
    render(state);
    // after an update asked for on the settings page, the popup opens on the release notes
    if (stored.open_notes_after_update) {
        await messenger.storage.local.remove('open_notes_after_update');
        await show_update_notes();
    }
    // a fresh scan is cheap, so the numbers are rebuilt every time the popup opens while nothing is running
    if (state.phase === 'idle' || state.phase === 'ready') {
        await scan();
    }
})();
