# Task Reminder

Tasks with deadlines, notes, tags and a calendar, in English and Arabic. For Windows 10 and 11, and for Android 8 or newer.

It works offline. The only time it goes online is when you press **Check for updates**.

## Install on Windows

1. Open the [latest release](https://github.com/SuperPotato-code/Task-Reminder/releases/latest).
2. Download one installer and run it:
   - `Task-Reminder-Setup-….exe`, the normal one.
   - `Task-Reminder-Setup-Offline-….exe`, for a PC without internet. It is much bigger because it carries Microsoft's
     WebView2, which the app needs. Windows 11 and nearly all Windows 10 PCs already have it; if yours does, it is not installed again.
3. If Windows says it "protected your PC", click **More info → Run anyway**. The program is not code-signed.

Don't want to install? Download `Task-Reminder.exe` instead, put it in a folder of its own and open it.

## Install on Android

1. On the phone, open the [latest release](https://github.com/SuperPotato-code/Task-Reminder/releases/latest) and download `Task-Reminder.apk`.
2. Open the downloaded file. Android asks you to allow your browser to install apps: allow it, then press **Install**.
   If Play Protect warns that it does not know the app, choose to install it anyway. The app does not come from the Play Store.
3. Open Task Reminder and allow notifications, or reminders cannot reach you.

On a phone everything is kept inside the app, so **uninstalling it deletes your tasks**: export first.
Moving to a newer version on a phone needs that uninstall: see [Updates](#updates).
To bring tasks over from a PC, use **Export everything** on the PC and **Import a file…** on the phone. The two do not sync.

Some phones stop apps in the background to save battery. If reminders arrive late, let Task Reminder run in the
background in the phone's battery settings.

## Profiles

Up to five, from the picture button at the top. Each has its own tasks, notes, calendar marks, picture and theme.
On Windows the app's icon takes the colours of the theme: in the taskbar, the title bar and the tray, and on its pinned, desktop and Start menu shortcuts (a shortcut you gave an icon of your own is left alone).
A profile can have a PIN, which keeps it from being opened in the app. **The PIN does not encrypt anything**: the data file can still be read.

## Your files (Windows)

Three things, side by side:

| File | What is in it |
| --- | --- |
| `Task-Reminder.exe` | the program |
| `Task-Reminder-data.json` | every profile: tasks, their updates, notes, day colours and your holidays |
| `Task-Reminder-settings.json` | every setting, including your reminder sound |

Copy them together to carry on somewhere else. A `Task-Reminder-backups` folder next to them holds safety copies.
The installed program lives in `%LOCALAPPDATA%\Task Reminder` (paste that into the File Explorer address bar).
Windows keeps the display engine's own cache separately; nothing of yours is in it.

If the folder cannot be written to, the two files go to `%APPDATA%\Task Reminder` and the app tells you.

## Moving from 1.0

1. In 1.0, turn off **Start with Windows**, then right-click its tray icon and choose **Quit**.
2. Start the new version and open **Settings → Import a file…**
3. Pick `Task-Reminder-data.json` from the folder where you kept 1.0.

Two things don't carry over: tick **Start with Windows** again in Settings if you used it, and if you had chosen
your own MP3 as the reminder sound, choose it again. Keep the 1.0 folder until you are happy.

## Updates

**Settings → Check for updates**. Nothing is checked or downloaded until you press it, and you never get a prompt.
On Windows, your data and settings files are not touched.

On Android the app only tells you that there is a newer version. Each release is signed with a new key, so Android
cannot install it over the old one:

1. **Export everything**. With more than one profile, do it in each of them.
2. Download the new `Task-Reminder.apk` from the [latest release](https://github.com/SuperPotato-code/Task-Reminder/releases/latest).
3. Uninstall Task Reminder, then install the new file.
4. **Import a file…**. Make your other profiles again first, and import into each.

To build the Windows program on your own PC: install [Node.js](https://nodejs.org) and [Rust](https://rustup.rs), then `npm ci` and `npm run build`.
The Android app is built with `android/build.sh`, which needs the Android SDK.

| Folder | Contents |
| --- | --- |
| `src` | the screens (one HTML file) and the small bridge to the shell |
| `src-tauri` | the shell, written with [Tauri](https://tauri.app): window, tray, files, notifications, updates |
| `android` | the Android app around the same screens: storage, files, reminders, updates |
| `tests` | the Windows and Android tests that run on GitHub before anything is published |
| `scripts` | writes the text of a release from the patch notes |
