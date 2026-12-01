// the page of the history: what the runs of a period recovered, as a chart and as a list

import { log_error } from '../../shared/log.js';
import { date_part, format_date } from '../dates.js';
import { element, guarded } from '../dom.js';
import { format_bytes, format_count } from '../format.js';
import { fill_list } from '../lists.js';
import { open_only_page, request_page, top_page } from '../pages.js';
import { add_scroll_thumb, show_from_top, update_scroll_box } from '../scroll_box.js';
import { change_settings, read_storage, settings, store_settings } from '../stored.js';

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
        ? date_part(bucket.start, { weekday: 'short', month: 'short', day: 'numeric' })
        : date_part(bucket.start, { month: 'long', year: 'numeric' });
}

// the labels under the bars: the short name of the day of the week for 7 days, the day of the month for 14 days,
// today and every fifth day of the month for 30 days, and the short name of the month for the months. for 30 days, the
// two days before today have no label, as it would run into the one of today
function bucket_label(bucket, range, index) {
    if (range.unit === 'month') {
        return date_part(bucket.start, { month: 'short' });
    }
    if (range.count <= 7) {
        return date_part(bucket.start, { weekday: 'short' });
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
            label.dataset.letter = date_part(bucket.start, { month: 'narrow' });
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

export async function open_history() {
    const is_latest = request_page();
    await render_history();
    if (!is_latest()) {
        return;
    }
    open_only_page('history');
    fit_month_labels();
    show_from_top(element('history_runs_scroll'));
}

add_scroll_thumb(element('history_runs_scroll'));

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

// the chosen period is kept with the other settings, so the history opens on it the next time
element('history_range').addEventListener('change', guarded(async event => {
    change_settings({ history_range: event.target.value });
    await render_history();
    show_from_top(element('history_runs_scroll'));
    await store_settings();
}));

// a run that ends while the history is open shows up in it straight away
messenger.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.history && top_page() === 'history') {
        render_history().catch(log_error);
    }
});
