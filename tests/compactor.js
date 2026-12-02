// the compactor API in a scope of its own, with accounts and folders that stand in for the ones of Thunderbird
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const script = readFileSync(new URL('../extension/api/compactor/implementation.js', import.meta.url), 'utf8');

export const folder_flags = { ImapBox: 1, Offline: 2, Virtual: 4, Trash: 8, Junk: 16, ImapNoselect: 32 };

// a local folder of 1,000 bytes, with a change or two
export function create_folder(uri, changes = {}) {
    const folder = {
        URI: uri,
        flags: 0,
        isServer: false,
        server: { type: 'none' },
        canCompact: true,
        expungedBytes: 0,
        prettyPath: uri.split('/').at(-1),
        filePath: { path: uri },
        summaryFile: { path: uri + '.msf' },
        descendants: [],
        subFolders: [],
        messages: [],
        size: 1000,
        getTotalMessages: () => folder.messages.length,
        QueryInterface: () => folder,
        getDatabaseWithReparse() {},
        // compacting takes away what the folder counts as deleted
        compact(listener) {
            folder.size -= folder.expungedBytes;
            folder.expungedBytes = 0;
            setTimeout(() => listener.OnStopRunningUrl(null, 0));
        },
        ...changes,
    };
    return folder;
}

export function create_account(key, name, folders, type = 'none') {
    const with_flag = flag => folders.filter(folder => folder.flags & flag);
    return {
        incomingServer: {
            key,
            type,
            prettyName: name,
            rootFolder: {
                descendants: folders,
                getFolderWithFlags: flag => with_flag(flag)[0] || null,
                getFoldersWithFlags: with_flag,
            },
        },
    };
}

// the API over the given accounts; states holds every state it reports, remove_folder takes a folder away as
// Thunderbird does, and value_of gives what its script declares
export function load_compactor(accounts) {
    const folders = new Map();
    for (const { incomingServer: server } of accounts) {
        for (const folder of server.rootFolder.descendants) {
            folders.set(folder.URI, folder);
        }
    }
    const listeners = new Set();
    let register = null;
    const modules = {
        ExtensionCommon: {
            ExtensionAPI: class {},
            EventManager: class {
                constructor(options) {
                    register = options.register;
                }
                api() {}
            },
        },
        MailServices: {
            accounts: { accounts },
            folderLookup: { getFolderForURL: uri => folders.get(uri) || null },
            mailSession: {
                AddFolderListener: listener => listeners.add(listener),
                RemoveFolderListener: listener => listeners.delete(listener),
            },
        },
        setTimeout,
        clearTimeout,
    };
    const scope = vm.createContext({
        console,
        ChromeUtils: { importESModule: () => modules, generateQI: () => null },
        Ci: {
            nsIMsgLocalMailFolder: 'local',
            nsIMsgImapMailFolder: 'imap',
            nsMsgFolderFlags: folder_flags,
            nsIFolderListener: {},
        },
        Cr: {
            NS_OK: 0,
            NS_ERROR_FAILURE: 1,
            NS_ERROR_NOT_INITIALIZED: 2,
            NS_ERROR_NULL_POINTER: 3,
            NS_ERROR_NOT_IMPLEMENTED: 0x80004001,
            NS_ERROR_FILE_NO_DEVICE_SPACE: 0x80520010,
        },
        IOUtils: {
            stat: async path => ({ type: 'regular', size: folders.has(path) ? folders.get(path).size : 0 }),
        },
        Services: { io: { offline: false } },
    });
    vm.runInContext(script, scope);
    const extension_api = new scope.compactor();
    const api = extension_api.getAPI({ extension: {} }).compactor;
    const states = [];
    register({ async: state => states.push(state) });
    const remove_folder = folder => {
        folders.delete(folder.URI);
        for (const { incomingServer: server } of accounts) {
            const { descendants } = server.rootFolder;
            descendants.splice(0, descendants.length, ...descendants.filter(other => other !== folder));
        }
    };
    return {
        api,
        states,
        listeners,
        remove_folder,
        shut_down: () => extension_api.onShutdown(),
        value_of: name => vm.runInContext(name, scope),
    };
}

// the state after a scan or run has ended
export async function wait_until_idle(api) {
    for (;;) {
        const state = await api.get_state();
        if (!state.busy) {
            return state;
        }
        await new Promise(resolve => setTimeout(resolve, 5));
    }
}
