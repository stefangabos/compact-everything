// the add-on itself: its home and its versions

export const HOMEPAGE_URL = messenger.runtime.getManifest().homepage_url;

// the version that is installed
export function installed_version() {
    return messenger.runtime.getManifest().version;
}

// compares dotted version numbers part by part; a part like "3b1" compares by its number
export function compare_versions(first, second) {
    const first_parts = String(first).split('.').map(part => parseInt(part, 10) || 0);
    const second_parts = String(second).split('.').map(part => parseInt(part, 10) || 0);
    for (let index = 0; index < Math.max(first_parts.length, second_parts.length); index++) {
        const difference = (first_parts[index] || 0) - (second_parts[index] || 0);
        if (difference) {
            return difference;
        }
    }
    return 0;
}
