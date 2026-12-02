## version 1.7 (December 2, 2026)

- fixed trash of IMAP accounts being reported as emptied when the server refuses to delete the messages
- fixed a spam folder inside the trash being reported as not emptied, and counted twice in the estimate
- fixed what emptying recovered being wrong for a run right after another one
- fixed "emptied 0 messages" being shown when nothing could be emptied
- the settings page says when changes could not be saved
- "try again" keeps the focus when reading the accounts fails again, and screen readers read out why
- fixed the header of the popup jumping on its first opening
- fixed the popup staying on "looking at your accounts" after an update in rare cases
- fixed automatic runs starting right away after a schedule that could not be saved at first was saved later
- fixed messages of a folder inside the trash of local folders not being counted when that folder was never opened
- fixed rare cases in which a run could stay busy, "check for updates" could stay on "checking for updates...", a run could be missing from the history, or emptying spam on IMAP could wait 30 minutes where it said 10

## version 1.6 (November 30, 2026)

- while running, a folder that takes long shows for how long, with a hint when it is waiting for the server
- dates and times are shown the way Thunderbird shows them
- various performance improvements
- various UI fixes

## version 1.5 (November 29, 2026)

- added a "check for updates" link to the settings page
- added a history of runs and the space recovered
- added option for setting up automatic runs
- fixed a 10 minute wait when emptying the spam folder of an Exchange account fails
- fixed spam messages on IMAP accounts staying on the server, marked as deleted, when a run stopped right after emptying
- fixed local trash and spam folders whose index was missing or out of date being skipped or failing to empty
- fixed spam on IMAP and Exchange accounts that Thunderbird had not fetched yet being left on the server

## version 1.4 (November 29, 2026)

- the add-on can now also empty the trash and the spam folders of every account before compacting; these folders are found by the *role* Thunderbird gives them, not by their name, and are emptied with Thunderbird's own routines, subfolders included

## version 1.3 (November 27, 2026)

- an update of the add-on that arrives during a run waits until the run is over
- disabling or updating the add-on right after starting a run no longer leaves the run going unseen
- local mail stores are rewritten one at a time, so compacting needs less free disk space at once
- an account is skipped after 3 failures in a row, for example when its server cannot be reached
- folder sizes are read without blocking Thunderbird, local folders with nothing to compact are skipped, and a recent scan is reused when a run starts
- a scan that fails shows the error and a "try again" button
- the list of folders that could not be compacted shows at most 50, plus a count of the rest
- updates are checked against a checksum of the release file

## version 1.2 (November 27, 2026)

- fixed negative numbers for the recovered space when running again with nothing left to compact
- after an update, an "updated to X.X" link next to the title shows what changed since the previous version
- added a settings page behind the gear icon, with an option to show only the icon on the toolbar button
- the toolbar button uses the colored icon

## version 1.1 (November 26, 2026)

- the add-on now updates itself from the GitHub repository, as it cannot be listed on addons.thunderbird.net for now
- new icon, an envelope being compacted
- removed the maximum supported Thunderbird version, which only addons.thunderbird.net required

## version 1.0 (November 24, 2026)

- initial release
