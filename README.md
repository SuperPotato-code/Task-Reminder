# Task Reminder

Tasks with deadlines, notes, tags and a Kuwait holiday calendar, in English and Arabic. For Windows 10 and 11.

It works offline. The only time it goes online is when you press **Check for updates**.

## Install

1. Open the [latest release](https://github.com/SuperPotato-code/Task-Reminder/releases/latest).
2. Download `Task-Reminder-Setup-….exe` and run it.
3. If Windows says it "protected your PC", click **More info → Run anyway**. The program is not code-signed.

Don't want to install? Download `Task-Reminder.exe` instead, put it in a folder of its own and open it.

## Your files

Three things, side by side:

| File | What is in it |
| --- | --- |
| `Task-Reminder.exe` | the program |
| `Task-Reminder-data.json` | tasks, their updates, notes, day colours and your holidays |
| `Task-Reminder-settings.json` | every setting, including your reminder sound |

Copy them together to carry on somewhere else. A `Task-Reminder-backups` folder next to them holds safety copies.
The installed program lives in `%LOCALAPPDATA%\Task Reminder` (paste that into the File Explorer address bar).
Windows keeps the display engine's own cache separately; nothing of yours is in it.

If the folder cannot be written to, the two files go to `%APPDATA%\Task Reminder` and the app tells you.

## Moving from 1.0

1. In 1.0, turn off **Start with Windows**, then right-click its tray icon and choose **Quit**.
2. Start 2.0 and open **Settings → Import a file…**
3. Pick `Task-Reminder-data.json` from the folder where you kept 1.0.

Two things don't carry over: tick **Start automatically** again in Settings if you used it, and if you had chosen
your own MP3 as the reminder sound, choose it again. Keep the 1.0 folder until you are happy.

## Updates

**Settings → Check for updates**. Nothing is checked or downloaded until you press it, and you never get a prompt.
Your data and settings files are not touched.

## For releasing a new version

1. Raise `version` in `package.json` and merge the change into `main`.
2. On GitHub: **Actions → Release → Run workflow**.

To build on your own PC: install [Node.js](https://nodejs.org) and [Rust](https://rustup.rs), then `npm ci` and `npm run build`.

| Folder | Contents |
| --- | --- |
| `src` | the screens (one HTML file) and the small bridge to the shell |
| `src-tauri` | the shell, written with [Tauri](https://tauri.app): window, tray, files, notifications, updates |
| `tests` | the Windows test that runs on GitHub before anything is published |
