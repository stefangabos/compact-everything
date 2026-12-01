// the runs: what they can empty and how far they are

// folder roles that can be emptied before compacting, as in the compactor API, in the order they are shown, and how
// each is named
export const EMPTY_KINDS = ['trash', 'junk'];
const EMPTY_KIND_NAMES = { trash: 'trash', junk: 'spam' };

// "trash", "spam" or "trash and spam"
export function empty_kinds_text(kinds) {
    return kinds.map(kind => EMPTY_KIND_NAMES[kind]).join(' and ');
}

export function percent_done(progress) {
    return progress.total ? Math.floor((progress.done * 100) / progress.total) : 0;
}
