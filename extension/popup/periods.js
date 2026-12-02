// the periods of the history, and the days or months in them

import { date_part } from './dates.js';

// the periods the history can show: a bar per day for the shorter ones, a bar per calendar month for the longer; the
// pixels between bars and the radius of their corners, what the labels under them are, and whether bars are narrower
// than their labels
export const HISTORY_PERIODS = {
    '7d': { unit: 'day', count: 7, gap: 6, radius: 3, labels: 'weekday', narrow: false },
    '14d': { unit: 'day', count: 14, gap: 4, radius: 3, labels: 'day', narrow: false },
    '30d': { unit: 'day', count: 30, gap: 2, radius: 2, labels: 'fifth_day', narrow: true },
    '6m': { unit: 'month', count: 6, gap: 6, radius: 3, labels: 'month', narrow: false },
    '12m': { unit: 'month', count: 12, gap: 4, radius: 3, labels: 'month', narrow: false },
};

// the labels under the bars, by their kind
const LABELS = {
    month: bucket => date_part(bucket.start, { month: 'short' }),
    weekday: bucket => date_part(bucket.start, { weekday: 'short' }),
    day: bucket => String(bucket.start.getDate()),
    // today and every fifth day of the month, except the two days before today, whose label would run into the one of
    // today
    fifth_day: (bucket, period, index) => {
        const day = bucket.start.getDate();
        return bucket.current || (day % 5 === 0 && index < period.count - 3) ? String(day) : '';
    },
};

// what runs recovered together; a run of an older version without an amount recovered nothing
export function recovered_total(runs) {
    return runs.reduce((total, entry) => total + (entry.recovered_bytes || 0), 0);
}

// one entry per day or calendar month of the period, oldest first, with what its runs recovered
export function history_buckets(history, period, now) {
    const today = new Date(now);
    const buckets = [];
    for (let steps_back = period.count - 1; steps_back >= 0; steps_back--) {
        const start = period.unit === 'day'
            ? new Date(today.getFullYear(), today.getMonth(), today.getDate() - steps_back)
            : new Date(today.getFullYear(), today.getMonth() - steps_back, 1);
        const end = period.unit === 'day'
            ? new Date(today.getFullYear(), today.getMonth(), today.getDate() - steps_back + 1)
            : new Date(today.getFullYear(), today.getMonth() - steps_back + 1, 1);
        const runs = history.filter(entry =>
            entry.finished_at >= start.getTime() && entry.finished_at < end.getTime()
        );
        buckets.push({
            start,
            current: steps_back === 0,
            run_count: runs.length,
            recovered_bytes: recovered_total(runs),
        });
    }
    return buckets;
}

export function bucket_name(bucket, period) {
    return period.unit === 'day'
        ? date_part(bucket.start, { weekday: 'short', month: 'short', day: 'numeric' })
        : date_part(bucket.start, { month: 'long', year: 'numeric' });
}

export function bucket_label(bucket, period, index) {
    return LABELS[period.labels](bucket, period, index);
}
