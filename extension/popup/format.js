// sizes, counts and durations as text

const UNITS = ['bytes', 'KB', 'MB', 'GB', 'TB'];

export function format_bytes(bytes) {
    const negative = bytes < 0;
    let value = Math.abs(bytes || 0);
    let index = 0;
    // what is rounded up to the next unit is shown in it
    while (Math.round(value) >= 1024 && index < UNITS.length - 1) {
        value /= 1024;
        index++;
    }
    // bytes are whole, and other units have the decimals that make three digits once they are rounded
    const digits = index === 0 ? 0 : [2, 1].find(count => value.toFixed(count).length <= 4) || 0;
    return (negative ? '-' : '') + value.toFixed(digits) + ' ' + UNITS[index];
}

// a count and the thing counted, which takes an s for any count but one
export function format_count(count, noun) {
    return count.toLocaleString() + ' ' + noun + (count === 1 ? '' : 's');
}

export function format_duration(milliseconds) {
    const seconds = Math.max(1, Math.round(milliseconds / 1000));
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const remaining_seconds = seconds % 60;
    if (hours) {
        return hours + 'h ' + minutes + 'm';
    }
    if (minutes) {
        return minutes + 'm ' + remaining_seconds + 's';
    }
    return remaining_seconds + 's';
}
