// the background page: keeps the toolbar button, the history and the updates in step with the runs

import { log_error } from '../shared/log.js';
import { remember_result } from './history.js';
import { show_progress } from './toolbar_button.js';
import { install_update_when_idle } from './updates.js';
import './schedule.js';

messenger.compactor.on_update.addListener(state => {
    show_progress(state);
    remember_result(state).catch(log_error);
    install_update_when_idle(state);
});
