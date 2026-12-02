// the runs: what they can empty, how far they are and in which order they ended

// folder roles that can be emptied before compacting, as in the compactor API, in the order they are shown, and how
// each is named
export const EMPTY_KINDS = ['trash', 'junk'];
const EMPTY_KIND_NAMES = { trash: 'trash', junk: 'spam' };

// "trash", "spam" or "trash and spam"
export function empty_kinds_text(kinds) {
    return kinds.map(kind => EMPTY_KIND_NAMES[kind]).join(' and ');
}

// the part of a run that is going: its emptying while that is active, then its compacting; null while no run is going
export function running_part(state) {
    if (state.emptying && state.emptying.active) {
        return { is_emptying: true, work: state.emptying };
    }
    if ((state.phase === 'running' || state.phase === 'stopping') && state.progress) {
        return { is_emptying: false, work: state.progress };
    }
    return null;
}

export function percent_done(progress) {
    return progress.total ? Math.floor((progress.done * 100) / progress.total) : 0;
}

// the run that ended last first
export function latest_first(first, second) {
    return second.finished_at - first.finished_at;
}
