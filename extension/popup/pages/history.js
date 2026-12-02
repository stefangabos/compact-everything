// the page of the history: what the runs of a period recovered, as a chart and as a list

import { log_error } from '../../shared/log.js';
import { latest_first, stored_runs } from '../../shared/stored.js';
import { date_part, format_date } from '../dates.js';
import { create, element, guarded } from '../dom.js';
import { format_bytes, format_count } from '../format.js';
import { fill_list } from '../lists.js';
import { open_only_page, request_page, top_page } from '../pages.js';
import { bucket_label, bucket_name, history_buckets, HISTORY_RANGES } from '../periods.js';
import { add_scroll_thumb, show_from_top, update_scroll_box } from '../scroll_box.js';
import { change_settings, current_settings, read_storage, store_settings } from '../stored.js';

// the latest runs that are listed
const LISTED_RUNS = 10;

// the share of the chart nearest either end where the value of a bar lines up with that edge
const EDGE_SHARE = 1 / 6;

// a bar of a period with something recovered is never lower than this share of the chart
const MIN_BAR_PERCENT = 2;

// labels of months nearer to each other, or past the edge of the chart, than this many pixels are crowded
const LABEL_GAP = 2;

// the value of a bar shows above it while the bar is pointed at or has the focus; near either end it lines up with that
// edge, so it stays inside the popup
function chart_value(bucket, range, index) {
    const edge_count = Math.max(1, Math.round(range.count * EDGE_SHARE));
    const edge = index < edge_count ? ' from_start' : index >= range.count - edge_count ? ' from_end' : '';
    return create(
        'span',
        'chart_value raised' + edge,
        create('strong', '', format_bytes(bucket.recovered_bytes)),
        create('span', '', bucket_name(bucket, range))
    );
}

function chart_bar(bucket, range, index, largest) {
    const bar = create('div', 'chart_bar', chart_value(bucket, range, index));
    if (bucket.recovered_bytes > 0) {
        bar.style.height = Math.max(MIN_BAR_PERCENT, Math.round((bucket.recovered_bytes / largest) * 100)) + '%';
    } else {
        bar.classList.add('empty');
    }
    return bar;
}

// a bar and its label; of all columns, the latest one is the stop of the Tab key
function chart_column(bucket, range, index, largest) {
    const label = create('div', 'chart_label', bucket_label(bucket, range, index));
    label.classList.toggle('current', bucket.current);
    if (range.unit === 'month') {
        label.dataset.letter = date_part(bucket.start, { month: 'narrow' });
    }
    const bar_area = create('div', 'chart_bar_area', chart_bar(bucket, range, index, largest));
    const column = create('div', 'chart_column', bar_area, label);
    column.tabIndex = bucket.current ? 0 : -1;
    column.setAttribute('role', 'img');
    column.setAttribute(
        'aria-label',
        bucket_name(bucket, range) + ': ' +
        format_bytes(bucket.recovered_bytes) + ' in ' + format_count(bucket.run_count, 'run')
    );
    return column;
}

// a chart drawn again keeps the focus on the same bar
function render_history_chart(buckets, range) {
    const chart = element('history_chart');
    const focused_index = [...chart.children].indexOf(document.activeElement);
    const largest = Math.max(0, ...buckets.map(bucket => bucket.recovered_bytes));
    chart.style.setProperty('--columns', String(range.count));
    chart.classList.toggle('narrow', range.narrow);
    chart.style.setProperty('--gap', range.gap + 'px');
    chart.style.setProperty('--radius', range.radius + 'px');
    chart.replaceChildren(...buckets.map((bucket, index) => chart_column(bucket, range, index, largest)));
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
        text.left < chart.left - LABEL_GAP || text.right > chart.right + LABEL_GAP ||
        (index > 0 && text.left - texts[index - 1].right < LABEL_GAP)
    );
    if (crowded) {
        for (const label of labels) {
            label.textContent = label.dataset.letter;
        }
    }
}

function render_totals(runs) {
    const recovered = runs.reduce((total, entry) => total + (entry.recovered_bytes || 0), 0);
    element('history_recovered').textContent = format_bytes(recovered);
    element('history_label').textContent = 'recovered in ' + format_count(runs.length, 'run');
}

// a run as a row of the list; runs of older versions can have less to show
function run_row(entry) {
    const details = [];
    if (entry.emptied_messages) {
        details.push('emptied ' + format_count(entry.emptied_messages, 'message'));
    }
    details.push(format_count(entry.folder_count || 0, 'folder'));
    if (entry.failed_count) {
        details.push(format_count(entry.failed_count, 'problem'));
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
}

// why a period has no runs to show
function no_runs_text(stored, period) {
    if (!stored) {
        return 'the history could not be read';
    }
    return stored_runs(stored).length ? 'no runs in the last ' + period : 'no runs recorded yet';
}

// the history is read from storage every time the view is drawn, so it always shows the runs that ended last; the
// totals, the chart and the run list all cover the chosen period
async function render_history() {
    const stored = await read_storage('history');
    const { history_range } = current_settings();
    const range_key = HISTORY_RANGES[history_range] ? history_range : '12m';
    const range = HISTORY_RANGES[range_key];
    element('history_range').value = range_key;
    const period = element('history_range').selectedOptions[0].textContent;
    const all_runs = stored ? stored_runs(stored) : [];
    const buckets = history_buckets(all_runs, range, Date.now());
    const runs = all_runs.filter(entry => entry.finished_at >= buckets[0].start.getTime()).sort(latest_first);

    // a period without runs keeps its empty chart, with a line in it on why it is empty
    element('history_chart').setAttribute('aria-label', 'space recovered in the last ' + period);
    render_history_chart(buckets, range);
    fit_month_labels();
    element('history_totals').hidden = runs.length === 0;
    element('history_runs_block').hidden = runs.length === 0;
    element('history_empty').hidden = runs.length > 0;
    element('history_empty').textContent = runs.length ? '' : no_runs_text(stored, period);
    render_totals(runs);
    fill_list(element('history_runs'), runs.slice(0, LISTED_RUNS).map(run_row));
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
