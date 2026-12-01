// lists of rows with a name and a value

// the account and the folder of a row, the account set apart from a folder path that has slashes of its own
export function folder_name_parts(entry) {
    return [['account', entry.account_name], ['separator', ' / '], ['folder', entry.folder_label]].map(
        ([class_name, text]) => {
            const part = document.createElement('span');
            part.className = class_name;
            part.textContent = text;
            return part;
        }
    );
}

// fills a list with rows of a name and, for those that have one, a value, in a badge whose fill can show the row's
// share of the largest value; a row of a folder shows its account and its folder as the name, a row with a note shows
// it muted after the name, and a row with a detail shows it on a smaller line under the name
export function fill_list(list, rows, with_share) {
    list.replaceChildren();
    const largest = rows.reduce((maximum, row) => Math.max(maximum, row.amount || 0), 0);
    for (const row of rows) {
        const item = document.createElement('li');
        const name = document.createElement('span');
        name.className = 'name';
        name.append(...(row.folder ? folder_name_parts(row.folder) : [row.name]));
        if (row.note) {
            const note = document.createElement('span');
            note.className = 'muted';
            note.textContent = row.note;
            name.append(note);
        }
        if (row.detail) {
            const detail = document.createElement('span');
            detail.className = 'detail';
            detail.textContent = row.detail;
            name.append(detail);
        }
        item.append(name);
        list.append(item);
        if (!row.value) {
            continue;
        }
        const value = document.createElement('span');
        value.className = 'value';
        const badge = document.createElement('span');
        badge.className = 'badge';
        badge.textContent = row.value;
        if (with_share) {
            badge.classList.add('share');
            if (row.amount > 0) {
                badge.style.setProperty('--share', 'max(8px, ' + Math.round((row.amount / largest) * 100) + '%)');
            }
        }
        value.append(badge);
        item.append(value);
    }
}
