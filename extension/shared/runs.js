// the runs: what they can empty, how far they are and how long their history goes back

// phases of a scan or run, during which an update of the add-on waits
export const BUSY_PHASES = new Set(['running', 'stopping', 'scanning', 'emptying']);

// folder roles that can be emptied before compacting, in the order they are shown, and how each is named
export const EMPTY_KINDS = ['trash', 'junk'];
const EMPTY_KIND_NAMES = { trash: 'trash', junk: 'spam' };

// the history keeps the runs of the last 12 calendar months, the current one included
const HISTORY_MONTHS = 12;

// "trash", "spam" or "trash and spam"
export function empty_kinds_text(kinds) {
    return kinds.map(kind => EMPTY_KIND_NAMES[kind]).join(' and ');
}

export function percent_done(progress) {
    return progress.total ? Math.floor((progress.done * 100) / progress.total) : 0;
}

// start of the oldest month the history keeps, as a timestamp
export function history_start(now) {
    const date = new Date(now);
    return new Date(date.getFullYear(), date.getMonth() - (HISTORY_MONTHS - 1), 1).getTime();
}
