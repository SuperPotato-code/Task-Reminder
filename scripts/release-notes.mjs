// Prints the text of the GitHub release for the version in package.json, from src/whats-new.js.
import fs from 'node:fs';
import vm from 'node:vm';

const box = { window: {} };
vm.runInNewContext(fs.readFileSync('src/whats-new.js', 'utf8'), box);
const { version } = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const notes = box.window.WHATS_NEW[version];
if (!notes) {
  console.error(`src/whats-new.js has nothing about version ${version}`);
  process.exit(1);
}
const list = lines => lines.map(line => `- ${line}`);
console.log([
  "## What's new", ...list(notes.en), '',
  '## ما الجديد', ...list(notes.ar), '',
  '## Which file do I download?',
  `- **Task-Reminder-Setup-${version}.exe** is the normal installer.`,
  `- **Task-Reminder-Setup-Offline-${version}.exe** is for a PC without internet. It is much bigger, because it carries the Microsoft component (WebView2) the app needs, and installs it only if the PC does not have it.`,
  '- **Task-Reminder.apk** is the app for Android phones (Android 8 or newer). Open this page on the phone and download it.',
  '- Already have the app on a PC? Use Settings → Check for updates. You need none of these files.',
  '- Already have it on a phone? A newer version cannot be installed over it: choose Export everything, uninstall, install the new APK, then Import a file. With more than one profile, export and import each one.',
].join('\n'));
