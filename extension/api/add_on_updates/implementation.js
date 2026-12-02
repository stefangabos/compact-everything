/* global ChromeUtils */
'use strict';

// checks for an update of the add-on and installs it. the scripts of all APIs share one scope: imports use var, which
// can be declared again, and any other name at the top level is in one script only
var { ExtensionCommon } = ChromeUtils.importESModule('resource://gre/modules/ExtensionCommon.sys.mjs');
var { AddonManager } = ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs');
var { setTimeout, clearTimeout } = ChromeUtils.importESModule('resource://gre/modules/Timer.sys.mjs');

// a check for updates that has not answered after this long is given up, so it neither holds an update back in the
// background page nor keeps later clicks waiting on it
const UPDATE_CHECK_TIMEOUT_MS = 5 * 60 * 1000;

// states of an add-on update that is on its way: downloading, downloaded, waiting to be installed, or installing
const WAITING_INSTALL_STATES = new Set([
    AddonManager.STATE_DOWNLOADING,
    AddonManager.STATE_DOWNLOADED,
    AddonManager.STATE_POSTPONED,
    AddonManager.STATE_INSTALLING,
]);

// states in which an update has not been handed to Thunderbird for installing yet
const CANCELLABLE_INSTALL_STATES = new Set([
    AddonManager.STATE_AVAILABLE,
    AddonManager.STATE_DOWNLOADING,
    AddonManager.STATE_DOWNLOADED,
]);

// what an update check that was given up says
const GIVEN_UP_TEXT = 'the update check did not finish';

let update_check = null;

// as error_text of the compactor API, a name that is taken
function thrown_text(error) {
    return String(error && error.message ? error.message : error);
}

function update_error(reason) {
    return { status: 'error', reason };
}

function update_check_error_text(status) {
    if (status === AddonManager.UPDATE_STATUS_TIMEOUT || status === AddonManager.UPDATE_STATUS_DOWNLOAD_ERROR) {
        return 'GitHub could not be reached';
    }
    if (status === AddonManager.UPDATE_STATUS_PARSE_ERROR || status === AddonManager.UPDATE_STATUS_UNKNOWN_FORMAT) {
        return 'the update list could not be read';
    }
    return 'the update check failed (error ' + status + ')';
}

// the texts are short enough to fit on the single line the popup shows them on
function install_error_text(error) {
    if (error === AddonManager.ERROR_NETWORK_FAILURE) {
        return 'the update could not be downloaded';
    }
    if (error === AddonManager.ERROR_INCORRECT_HASH) {
        return 'the download has a bad checksum';
    }
    if (error === AddonManager.ERROR_CORRUPT_FILE) {
        return 'the downloaded file is damaged';
    }
    return 'the update failed (error ' + error + ')';
}

// installs an update and resolves once Thunderbird has taken it on: postponed, as the background page holds updates
// back until no run is going, or already installed. the install is kept on the attempt so it can be cancelled
function install_update(install, attempt) {
    attempt.install = install;
    return new Promise(resolve => {
        const finish = result => {
            install.removeListener(listener);
            resolve(result);
        };
        const listener = {
            onDownloadFailed: () => finish(update_error(install_error_text(install.error))),
            onDownloadCancelled: () => finish(update_error('the update was cancelled')),
            onInstallFailed: () => finish(update_error(install_error_text(install.error))),
            onInstallCancelled: () => finish(update_error('the update was cancelled')),
            onInstallPostponed: () => finish({ status: 'updating', version: install.version }),
            onInstallEnded: () => finish({ status: 'updating', version: install.version }),
        };
        install.addListener(listener);
        try {
            // failures arrive through the listener, the promise some versions return is not needed
            Promise.resolve(install.install()).catch(() => {});
        } catch (error) {
            finish(update_error(thrown_text(error)));
        }
    });
}

// checks an add-on for an update the way Thunderbird's add-ons manager does when asked to, and resolves with the status
// of the check and the install of the update it found, if any
function check_for_install(add_on) {
    return new Promise(resolve => {
        let found_install = null;
        add_on.findUpdates(
            {
                onUpdateAvailable(updated_add_on, install) {
                    found_install = install;
                },
                onUpdateFinished(updated_add_on, status) {
                    resolve({ status, found_install });
                },
            },
            AddonManager.UPDATE_WHEN_USER_REQUESTED
        );
    });
}

// an update of the add-on that is being downloaded or waits to be installed, as when a run holds it back
async function waiting_install(add_on_id) {
    const installs = await AddonManager.getAllInstalls();
    return installs.find(install =>
        install.existingAddon && install.existingAddon.id === add_on_id && WAITING_INSTALL_STATES.has(install.state)
    );
}

// checks this add-on for an update and installs an update that is found; resolves with the status latest, updating with
// the version, or error with the reason. an attempt given up before the update is found does not install it
async function find_and_install_update(add_on_id, attempt) {
    const add_on = await AddonManager.getAddonByID(add_on_id);
    if (!add_on) {
        return update_error('the add-on is not installed');
    }
    const check = await check_for_install(add_on);
    if (check.status !== AddonManager.UPDATE_STATUS_NO_ERROR) {
        return update_error(update_check_error_text(check.status));
    }
    // Thunderbird reports no update when the newest version is already being downloaded or waits to be installed
    if (!check.found_install) {
        const waiting = await waiting_install(add_on_id);
        return waiting ? { status: 'updating', version: waiting.version } : { status: 'latest' };
    }
    if (attempt.given_up) {
        return update_error(GIVEN_UP_TEXT);
    }
    return install_update(check.found_install, attempt);
}

// an update check past its time limit does not install anything later: an update still downloading is cancelled, as
// installing it would reload the add-on and close the popup without warning
function give_up_update_attempt(attempt) {
    attempt.given_up = true;
    const install = attempt.install;
    if (!install || !CANCELLABLE_INSTALL_STATES.has(install.state)) {
        return;
    }
    try {
        install.cancel();
    } catch (error) {
        console.error('compact everything: could not cancel the update', error);
    }
}

// a check while another one is going joins that one
function check_for_update(add_on_id) {
    if (!update_check) {
        const attempt = { given_up: false, install: null };
        let timer = null;
        const time_limit = new Promise(resolve => {
            timer = setTimeout(() => {
                give_up_update_attempt(attempt);
                resolve(update_error(GIVEN_UP_TEXT));
            }, UPDATE_CHECK_TIMEOUT_MS);
        });
        const check = find_and_install_update(add_on_id, attempt)
            .catch(error => update_error(thrown_text(error)));
        update_check = Promise.race([check, time_limit]).finally(() => {
            clearTimeout(timer);
            update_check = null;
        });
    }
    return update_check;
}

this.add_on_updates = class extends ExtensionCommon.ExtensionAPI {
    getAPI(context) {
        return {
            add_on_updates: {
                async check() {
                    return check_for_update(context.extension.id);
                },
            },
        };
    }
};
