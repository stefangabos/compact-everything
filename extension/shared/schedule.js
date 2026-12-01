// the slots of a schedule, the moments its automatic runs are due

// whether a schedule has a slot on a day: every day, the ticked days of the week, or one day of the month, where "last"
// is the month's last day
function runs_on(schedule, date) {
    if (schedule.frequency === 'daily') {
        return true;
    }
    if (schedule.frequency === 'weekly') {
        return schedule.weekdays.includes(date.getDay());
    }
    if (schedule.frequency === 'monthly') {
        const last_day = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
        return date.getDate() === (schedule.month_day === 'last' ? last_day : Number(schedule.month_day));
    }
    return false;
}

// whether two schedules run at the same times
export function has_same_slots(first, second) {
    const timing = ({ frequency, time, weekdays, month_day }) => [frequency, time, weekdays, month_day].join('|');
    return timing(first) === timing(second);
}

// the slot of a schedule on a day, at the chosen time; built from local date parts, so a change to or from summer time
// keeps the clock time
function slot_on(schedule, year, month, day) {
    const [hours, minutes] = schedule.time.split(':').map(Number);
    return new Date(year, month, day, hours, minutes).getTime();
}

// the nearest slot at or before a moment (direction -1) or after it (direction 1), looking up to a year away
function slot_near(schedule, moment, direction) {
    const year = new Date(moment).getFullYear();
    const month = new Date(moment).getMonth();
    const day = new Date(moment).getDate();
    for (let offset = 0; offset <= 366; offset++) {
        const date = new Date(year, month, day + offset * direction);
        if (!runs_on(schedule, date)) {
            continue;
        }
        const slot = slot_on(schedule, date.getFullYear(), date.getMonth(), date.getDate());
        if (direction < 0 ? slot <= moment : slot > moment) {
            return slot;
        }
    }
    return null;
}

// the slot an automatic run is due for: the latest one up to the current time, from the moment the schedule was set
// (the state's since) and not run already (the state's anchor), so any number of missed slots leads to a single run
export function latest_due_slot(schedule, state, now) {
    if (schedule.frequency === 'off' || !state || !state.since) {
        return null;
    }
    const slot = slot_near(schedule, now, -1);
    if (slot === null || slot < state.since || (typeof state.anchor === 'number' && slot <= state.anchor)) {
        return null;
    }
    return slot;
}

// when the next automatic run happens: the slot that is due already, or the first one still ahead
export function next_run(schedule, state, now) {
    if (schedule.frequency === 'off' || !state || !state.since) {
        return null;
    }
    const due = latest_due_slot(schedule, state, now);
    return due !== null ? due : slot_near(schedule, now, 1);
}
