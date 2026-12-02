// the page of the history: what the runs of a period recovered, as a chart and as a list

import { log_error } from '../../shared/log.js';
import { latest_first } from '../../shared/runs.js';
import { with_defaults } from '../../shared/settings.js';
import { on_stored_change, stored_runs } from '../../shared/storage.js';
import { date_part, format_date } from '../dates.js';
import { create, element, guarded } from '../dom.js';
import { format_bytes, format_count } from '../format.js';
import { fill_list } from '../lists.js';
import { open_only_page, request_page, top_page } from '../pages.js';
import { bucket_label, bucket_name, history_buckets, HISTORY_PERIODS, recovered_total } from '../periods.js';
import { connect_scroll_thumb, show_from_top, update_scroll_box } from '../scroll_box.js';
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
function chart_value(bucket, period, index) {
    const edge_count = Math.max(1, Math.round(period.count * EDGE_SHARE));
    const edge = index < edge_count ? ' from_start' : index >= period.count - edge_count ? ' from_end' : '';
    return create(
        'span',
        'chart_value raised' + edge,
        create('strong', '', format_bytes(bucket.recovered_bytes)),
        create('span', '', bucket_name(bucket, period))
    );
}

function chart_bar(bucket, period, index, largest) {
    const bar = create('div', 'chart_bar', chart_value(bucket, period, index));
    if (bucket.recovered_bytes > 0) {
        bar.style.height = Math.max(MIN_BAR_PERCENT, Math.round((bucket.recovered_bytes / largest) * 100)) + '%';
    } else {
        bar.classList.add('empty');
    }
    return bar;
}

// a bar and its label; of all columns, the latest one is the stop of the Tab key
function chart_column(bucket, period, index, largest) {
    const label = create('div', 'chart_label', bucket_label(bucket, period, index));
    label.classList.toggle('current', bucket.current);
    if (period.unit === 'month') {
        label.dataset.letter = date_part(bucket.start, { month: 'narrow' });
    }
    const bar_area = create('div', 'chart_bar_area', chart_bar(bucket, period, index, largest));
    const column = create('div', 'chart_column', bar_area, label);
    column.tabIndex = bucket.current ? 0 : -1;
    column.setAttribute('role', 'img');
    column.setAttribute(
        'aria-label',
        bucket_name(bucket, period) + ': ' +
        format_bytes(bucket.recovered_bytes) + ' in ' + format_count(bucket.run_count, 'run')
    );
    return column;
}

// a chart drawn again keeps the focus on the same bar
function render_history_chart(buckets, period) {
    const chart = element('history_chart');
    const focused_index = [...chart.children].indexOf(document.activeElement);
    const largest = Math.max(0, ...buckets.map(bucket => bucket.recovered_bytes));
    chart.style.setProperty('--columns', String(period.count));
    chart.classList.toggle('narrow', period.narrow);
    chart.style.setProperty('--bar_gap', period.gap + 'px');
    chart.style.setProperty('--bar_radius', period.radius + 'px');
    chart.replaceChildren(...buckets.map((bucket, index) => chart_column(bucket, period, index, largest)));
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
    const chart_box = element('history_chart').getBoundingClientRect();
    if (!chart_box.width) {
        return;
    }
    const labels = [...element('history_chart').querySelectorAll('.chart_label[data-letter]')];
    const text_boxes = labels.map(label => {
        const text_range = document.createRange();
        text_range.selectNodeContents(label);
        return text_range.getBoundingClientRect();
    });
    const crowded = text_boxes.some((box, index) =>
        box.left < chart_box.left - LABEL_GAP || box.right > chart_box.right + LABEL_GAP ||
        (index > 0 && box.left - text_boxes[index - 1].right < LABEL_GAP)
    );
    if (crowded) {
        for (const label of labels) {
            label.textContent = label.dataset.letter;
        }
    }
}

function render_totals(runs) {
    element('history_recovered').textContent = format_bytes(recovered_total(runs));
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
function no_runs_text(stored, period_name) {
    if (!stored) {
        return 'the history could not be read';
    }
    return stored_runs(stored).length ? 'no runs in the last ' + period_name : 'no runs recorded yet';
}

// the history is read from storage every time the view is drawn, so it always shows the runs that ended last; the
// totals, the chart and the run list all cover the chosen period
async function render_history() {
    const stored = await read_storage('history');
    const { history_range } = current_settings();
    const period_key = HISTORY_PERIODS[history_range] ? history_range : with_defaults().history_range;
    const period = HISTORY_PERIODS[period_key];
    element('history_range').value = period_key;
    const period_name = element('history_range').selectedOptions[0].textContent;
    const all_runs = stored ? stored_runs(stored) : [];
    const buckets = history_buckets(all_runs, period, Date.now());
    const runs = all_runs.filter(entry => entry.finished_at >= buckets[0].start.getTime()).sort(latest_first);

    // a period without runs keeps its empty chart, with a line in it on why it is empty
    element('history_chart').setAttribute('aria-label', 'space recovered in the last ' + period_name);
    render_history_chart(buckets, period);
    fit_month_labels();
    element('history_totals').hidden = runs.length === 0;
    element('history_runs_block').hidden = runs.length === 0;
    element('history_empty').hidden = runs.length > 0;
    element('history_empty').textContent = runs.length ? '' : no_runs_text(stored, period_name);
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

connect_scroll_thumb(element('history_runs_scroll'));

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
on_stored_change(['history'], () => {
    if (top_page() === 'history') {
        render_history().catch(log_error);
    }
});
