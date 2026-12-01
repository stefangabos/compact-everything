// sizes, counts and durations as text

export function format_bytes(bytes) {
    const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
    const negative = bytes < 0;
    let value = Math.abs(bytes || 0);
    let index = 0;
    while (value >= 1024 && index < units.length - 1) {
        value /= 1024;
        index++;
    }
    const digits = index === 0 ? 0 : value < 10 ? 2 : value < 100 ? 1 : 0;
    return (negative ? '-' : '') + value.toFixed(digits) + ' ' + units[index];
}

export function format_count(count, singular, plural) {
    return count.toLocaleString() + ' ' + (count === 1 ? singular : plural);
}

export function format_duration(milliseconds) {
    const seconds = Math.max(1, Math.round(milliseconds / 1000));
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const rest = seconds % 60;
    if (hours) {
        return hours + 'h ' + minutes + 'm';
    }
    if (minutes) {
        return minutes + 'm ' + rest + 's';
    }
    return rest + 's';
}
