// the periods of the history, and the days or months in them

import { date_part } from './dates.js';

// the periods the history can show: a bar per day for the shorter ones, a bar per calendar month for the longer
export const HISTORY_RANGES = {
    '7d': { unit: 'day', count: 7, gap: 6, radius: 3 },
    '14d': { unit: 'day', count: 14, gap: 4, radius: 3 },
    '30d': { unit: 'day', count: 30, gap: 2, radius: 2 },
    '6m': { unit: 'month', count: 6, gap: 6, radius: 3 },
    '12m': { unit: 'month', count: 12, gap: 4, radius: 3 },
};

// one entry per day or calendar month of the period, oldest first, with what its runs recovered
export function history_buckets(history, range, now) {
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

export function bucket_name(bucket, range) {
    return range.unit === 'day'
        ? date_part(bucket.start, { weekday: 'short', month: 'short', day: 'numeric' })
        : date_part(bucket.start, { month: 'long', year: 'numeric' });
}

// the labels under the bars: the short name of the day of the week for 7 days, the day of the month for 14 days, today
// and every fifth day of the month for 30 days, and the short name of the month for the months. for 30 days, the two
// days before today have no label, as it would run into the one of today
export function bucket_label(bucket, range, index) {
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
