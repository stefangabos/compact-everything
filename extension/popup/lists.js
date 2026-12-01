// lists of rows with a name and a value

import { create } from './dom.js';

// the account and the folder of a row, the account set apart from a folder path that has slashes of its own
export function folder_name_parts(entry) {
    return [
        create('span', 'account', entry.account_name),
        create('span', 'separator', ' / '),
        create('span', 'folder', entry.folder_label),
    ];
}

// a row of a folder shows its account and its folder as the name, a row with a note shows it muted after the name, and
// a row with a detail shows it on a smaller line under the name
function row_name(row) {
    const name = create('span', 'name', ...(row.folder ? folder_name_parts(row.folder) : [row.name]));
    if (row.note) {
        name.append(create('span', 'muted', row.note));
    }
    if (row.detail) {
        name.append(create('span', 'detail', row.detail));
    }
    return name;
}

// the value of a row, in a badge whose fill can show the row's share of the largest amount
function row_value(row, largest, with_share) {
    const badge = create('span', with_share ? 'badge share' : 'badge', row.value);
    if (with_share && row.amount > 0) {
        badge.style.setProperty('--share', 'max(8px, ' + Math.round((row.amount / largest) * 100) + '%)');
    }
    return create('span', 'value', badge);
}

// fills a list with rows of a name and, for those that have one, a value
export function fill_list(list, rows, with_share) {
    const largest = Math.max(0, ...rows.map(row => row.amount || 0));
    list.replaceChildren(...rows.map(row => {
        const item = create('li', '', row_name(row));
        if (row.value) {
            item.append(row_value(row, largest, with_share));
        }
        return item;
    }));
}
