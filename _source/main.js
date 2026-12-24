'use strict';
// Task Reminder — desktop shell.
// Gives the web app its own small window, a system-tray icon, hide-to-tray, native Windows notifications,
// "start with Windows", and keeps ALL your data in one real file next to the program:
//
//   Task-Reminder.exe
//   Task-Reminder-data.json        <- your tasks, notes and settings (the file that matters)
//   Task-Reminder-backups/         <- previous version + one copy per day (last 3 weeks)
//   Task-Reminder-app-files/       <- the app's own small files: preferences, and the window's cache
//                                     (this is also where a custom reminder sound is kept)
//
// If the program's folder can't be written to (read-only, Program Files, ...), the same files go to
// %APPDATA%\Task Reminder instead and you are told once.
const { app, BrowserWindow, Tray, Menu, Notification, nativeImage, ipcMain, session, nativeTheme, dialog, shell, screen } = require('electron');
const path = require('path');
const fs = require('fs');


/* ───────── where everything lives (decided before anything else, the single-instance lock depends on it) ───────── */
const DATA_NAME = 'Task-Reminder-data.json';
function canWrite(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.write-test-${process.pid}`);
    fs.writeFileSync(probe, 'x'); fs.unlinkSync(probe);
    return true;
  } catch (e) { return false; }
}
function chooseHome() {
  // electron-builder's single-file ("portable") exe unpacks itself to a temp folder and tells us where it really sits.
  const wanted = process.env.PORTABLE_EXECUTABLE_DIR
    || (app.isPackaged ? path.dirname(process.execPath) : path.join(__dirname, 'dev-data'));     // dev run: keep test data inside the project
  if (canWrite(wanted)) return { dir: wanted, fallback: false, wanted };
  return { dir: path.join(app.getPath('appData'), 'Task Reminder'), fallback: true, wanted };
}
const home = chooseHome();
const dataFile = path.join(home.dir, DATA_NAME);
const backupsDir = path.join(home.dir, 'Task-Reminder-backups');
const prevFile = path.join(backupsDir, 'previous.json');
const filesDir = path.join(home.dir, 'Task-Reminder-app-files');
const prefsFile = path.join(filesDir, 'preferences.json');
try { fs.mkdirSync(filesDir, { recursive: true }); } catch (e) { /* surfaces later as "cannot save" */ }
app.setPath('userData', path.join(filesDir, 'browser'));          // the window's own cache lives with the data too

/* ───────── language of the tray menu, tooltip and system messages (the window itself is the web page) ───────── */
const AR_TXT = {
  open: 'فتح مذكّر المهام', login: 'التشغيل مع ويندوز', keep: 'البقاء في منطقة الأيقونات عند الإغلاق', quit: 'خروج', name: 'مذكّر المهام',
  failTitle: '⚠ تعذّر الحفظ في مذكّر المهام',
  fail: (f, c) => `تعذّرت الكتابة في الملف ${f}${c ? ' (' + c + ')' : ''}. تأكد أن المجلد ليس للقراءة فقط وليس ممتلئًا.`,
  fbTitle: 'لا يتم حفظ بياناتك بجانب البرنامج',
  fb: (w, d) => `لا يمكن الكتابة في المجلد ${w} (للقراءة فقط؟)، لذلك يحفظ مذكّر المهام بياناته هنا بدلًا من ذلك:\n\n${d}\n\nانقل Task-Reminder.exe إلى مجلد عادي مثل المستندات أو سطح المكتب إن أردت أن يكون ملف البيانات بجانبه.`,
  attn: n => (n === 1 ? 'مهمة واحدة تحتاج' : n === 2 ? 'مهمتان تحتاجان' : n <= 10 ? `${n} مهام تحتاج` : `${n} مهمة تحتاج`) + ' إلى انتباه',
};
const EN_TXT = {
  open: 'Open Task Reminder', login: 'Start with Windows', keep: 'Keep running in the tray when closed', quit: 'Quit', name: 'Task Reminder',
  failTitle: '⚠ Task Reminder could not save',
  fail: (f, c) => `Could not write ${f}${c ? ' (' + c + ')' : ''}. Check that the folder is not read-only or full.`,
  fbTitle: 'Your data is not being saved next to the program',
  fb: (w, d) => `The folder ${w} cannot be written to (read-only?), so Task Reminder is saving here instead:\n\n${d}\n\nMove Task-Reminder.exe to a normal folder such as Documents or the Desktop if you want the data file beside it.`,
  attn: n => `${n} need${n === 1 ? 's' : ''} attention`,
};
let lang = 'en';                                // follows Settings → Language in the app, which is saved in the data file
const T = () => (lang === 'ar' ? AR_TXT : EN_TXT);

/* ───────── Windows only shows pop-up notifications for programs that have a Start-menu entry carrying an "AppUserModelID".
   A portable exe has none, so the sound and tray icon worked but no pop-up ever appeared. We give it one: the same id as the
   program, plus a small "Task Reminder" shortcut in the current user's Start menu (rewritten if the exe is moved). ───────── */
const AUMID = 'com.taskreminder.desktop';
try { app.setAppUserModelId(AUMID); } catch (e) { /* ignore */ }
function registerStartMenuEntry() {
  if (process.platform !== 'win32' || !app.isPackaged) return;
  try {
    const exe = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;          // the real exe, not the temporary unpacked copy
    const lnk = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Task Reminder.lnk');
    let cur = null; try { cur = shell.readShortcutLink(lnk); } catch (e) { /* not there yet */ }
    if (cur && String(cur.target).toLowerCase() === exe.toLowerCase() && cur.appUserModelId === AUMID) return;      // already right
    shell.writeShortcutLink(lnk, 'create', { target: exe, cwd: path.dirname(exe), description: 'Task Reminder', icon: exe, iconIndex: 0, appUserModelId: AUMID });
  } catch (e) { /* the app still works; only the pop-up notification can be affected */ }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();                                   // already running: the first copy will show its window
} else {
  start();
}

function start() {
  let win = null, tray = null, quitting = false, attention = 0, lastSnapshot = 0, lastFailNote = 0, loadNote = '';
  const startHidden = process.argv.includes('--hidden');
  const live = new Set();                       // keeps notifications alive until clicked/closed
  const pad = n => String(n).padStart(2, '0');
  const stamp = () => { const d = new Date(); return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`; };

  /* ───────── data file ───────── */
  const isValid = txt => { try { const s = JSON.parse(txt); return !!s && Array.isArray(s.tasks); } catch (e) { return false; } };
  const readValid = f => { try { const t = fs.readFileSync(f, 'utf8'); return isValid(t) ? t : null; } catch (e) { return null; } };
  const dailyFiles = () => { try { return fs.readdirSync(backupsDir).filter(n => /^tasks-\d{4}-\d{2}-\d{2}\.json$/.test(n)).sort().reverse(); } catch (e) { return []; } };

  function readState() {
    const ok = readValid(dataFile);
    if (ok) return ok;
    if (!fs.existsSync(dataFile)) return null;  // no file = first run, or you deleted it to start fresh: start empty
    // The file is there but damaged. Never overwrite it blindly: set it aside, then fall back to the newest good safety copy.
    try { fs.renameSync(dataFile, path.join(home.dir, `Task-Reminder-data.damaged-${stamp()}.json`)); } catch (e) {}
    for (const f of [prevFile, ...dailyFiles().map(n => path.join(backupsDir, n))]) {
      const t = readValid(f);
      if (t) {
        loadNote = 'restored-from-safety-copy';
        try { fs.writeFileSync(dataFile, t); } catch (e) {}   // put it back right away, so quitting before the next change can't lose it
        return t;
      }
    }
    return null;
  }
  function snapshot(json) {                     // one file per day (latest state of that day), keep 3 weeks
    const now = Date.now(), d = new Date(now);
    const f = path.join(backupsDir, `tasks-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.json`);
    if (now - lastSnapshot < 10 * 60 * 1000 && fs.existsSync(f)) return;
    fs.mkdirSync(backupsDir, { recursive: true });
    fs.writeFileSync(f, json);
    lastSnapshot = now;
    const files = dailyFiles().reverse();
    while (files.length > 21) fs.unlinkSync(path.join(backupsDir, files.shift()));
  }
  function writeState(json) {
    if (typeof json !== 'string' || json.length > 20e6 || !isValid(json)) return false;
    try {
      const tmp = dataFile + '.tmp';
      fs.writeFileSync(tmp, json);              // write the new copy fully first…
      const old = readValid(dataFile);
      if (old && old !== json) { try { fs.mkdirSync(backupsDir, { recursive: true }); fs.writeFileSync(prevFile, old); } catch (e) {} }   // …keep the version before it…
      try { fs.renameSync(tmp, dataFile); }     // …then swap it in, so a crash can never leave a half-written file
      catch (e) { fs.copyFileSync(tmp, dataFile); try { fs.unlinkSync(tmp); } catch (e2) {} }   // (some antivirus tools briefly lock the target: plain copy instead)
      try { snapshot(json); } catch (e) {}
      return true;
    } catch (e) {
      const now = Date.now();                   // tell the user, but at most every 10 minutes
      if (now - lastFailNote > 10 * 60 * 1000) {
        lastFailNote = now;
        notify(T().failTitle, T().fail(dataFile, e && e.code));
      }
      return false;
    }
  }

  /* ───────── preferences ───────── */
  const prefs = { closeToTray: true, openAtLogin: false };
  try { Object.assign(prefs, JSON.parse(fs.readFileSync(prefsFile, 'utf8'))); } catch (e) {}
  const savePrefs = () => { try { fs.mkdirSync(filesDir, { recursive: true }); fs.writeFileSync(prefsFile, JSON.stringify(prefs)); } catch (e) {} };
  const applyLogin = () => {
    if (!app.isPackaged) return;                // don't register the dev copy of Electron to start with Windows
    // For the single-file exe, process.execPath is its temporary unpacked copy: Windows must start the real file instead.
    const exe = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
    try { app.setLoginItemSettings({ openAtLogin: !!prefs.openAtLogin, path: exe, args: ['--hidden'] }); } catch (e) {}
  };

  /* ───────── window ───────── */
  const img = name => nativeImage.createFromPath(path.join(__dirname, name));

  function showWindow() {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show(); win.focus();
  }

  function windowSize() {                       // roomy by default (the calendar needs it), but never bigger than the screen
    let wa = { width: 1280, height: 800 };
    try { wa = screen.getPrimaryDisplay().workAreaSize; } catch (e) { /* keep the default */ }
    const saved = Array.isArray(prefs.size) && prefs.size[0] >= 380 && prefs.size[1] >= 480 ? prefs.size : null;      // the size you last dragged it to
    const w = saved ? saved[0] : 1100, h = saved ? saved[1] : 900;
    return { width: Math.max(380, Math.min(w, wa.width - 40)), height: Math.max(480, Math.min(h, wa.height - 40)) };
  }
  function createWindow() {
    const size = windowSize();
    win = new BrowserWindow({
      width: size.width, height: size.height, minWidth: 380, minHeight: 480,
      show: false, autoHideMenuBar: true, title: 'Task Reminder', icon: img('icon.png'),
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#111317' : '#f4f5f7',
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true, nodeIntegration: false, sandbox: true,
        backgroundThrottling: false,            // keep reminder timers running while the window is hidden
        spellcheck: false,
      },
    });
    win.removeMenu();
    win.loadFile(path.join(__dirname, 'index.html'));
    win.once('ready-to-show', () => { if (!startHidden) win.show(); });

    win.on('close', e => { if (!quitting && prefs.closeToTray) { e.preventDefault(); win.hide(); } });
    win.on('minimize', () => { if (prefs.closeToTray) win.hide(); });
    let sizeTimer = null;
    win.on('resize', () => {                       // remember the size you chose (not while maximized / minimized)
      clearTimeout(sizeTimer);
      sizeTimer = setTimeout(() => {
        try { if (win.isMaximized() || win.isMinimized() || win.isFullScreen()) return; const [w, h] = win.getSize(); if (w >= 380 && h >= 480) { prefs.size = [w, h]; savePrefs(); } } catch (e) { /* ignore */ }
      }, 600);
    });
    win.on('session-end', () => { quitting = true; });   // Windows shutdown / sign-out must not be blocked

    // The window only ever shows our own page.
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', e => e.preventDefault());
    win.webContents.on('context-menu', (e, params) => {
      if (params.isEditable || params.selectionText)
        Menu.buildFromTemplate([{ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { type: 'separator' }, { role: 'selectAll' }]).popup();
    });
  }

  /* ───────── tray ───────── */
  function trayMenu() {
    return Menu.buildFromTemplate([
      { label: T().open, click: showWindow },
      { type: 'separator' },
      { label: T().login, type: 'checkbox', checked: !!prefs.openAtLogin,
        click: item => { prefs.openAtLogin = item.checked; savePrefs(); applyLogin(); } },
      { label: T().keep, type: 'checkbox', checked: !!prefs.closeToTray,
        click: item => { prefs.closeToTray = item.checked; savePrefs(); } },
      { type: 'separator' },
      { label: T().quit, click: () => { quitting = true; app.quit(); } },
    ]);
  }
  function setAttention(n) {
    attention = Math.max(0, Number(n) || 0);
    if (!tray) return;
    tray.setImage(img(attention ? 'tray-alert.png' : 'tray.png'));
    tray.setToolTip(attention ? `${T().name} — ${T().attn(attention)}` : T().name);
  }
  function createTray() {
    tray = new Tray(img('tray.png'));
    tray.setToolTip(T().name);
    tray.setContextMenu(trayMenu());
    tray.on('click', () => { if (win && win.isVisible() && win.isFocused()) win.hide(); else showWindow(); });
  }

  function balloon(title, body) {                 // older style pop-up from the tray icon: the fallback if a normal notification can't be shown
    try { if (tray && tray.displayBalloon) tray.displayBalloon({ title, content: body, iconType: 'info' }); } catch (e) { /* ignore */ }
  }
  function notify(title, body) {
    try {
      if (Notification.isSupported()) {
        const n = new Notification({ title, body, icon: img('icon.png') });
        live.add(n);
        n.on('click', showWindow);
        n.on('close', () => live.delete(n));
        n.on('failed', () => { live.delete(n); balloon(title, body); });          // Windows reports a notification it could not show
        n.show();
      } else balloon(title, body);
    } catch (e) { balloon(title, body); /* a failed notification must never break the app */ }
  }

  /* ───────── messages from the page (see preload.js) ───────── */
  ipcMain.on('state:load', e => { e.returnValue = readState(); });
  ipcMain.on('state:note', e => { e.returnValue = loadNote; });
  ipcMain.on('state:save', (e, json) => { e.returnValue = writeState(json); });   // the page is told whether it really reached the disk
  ipcMain.on('state:path', e => { e.returnValue = dataFile; });
  ipcMain.handle('prefs:get', () => ({ ...prefs }));
  ipcMain.handle('prefs:set', (e, p) => {
    if (p && typeof p === 'object') {
      if (typeof p.closeToTray === 'boolean') prefs.closeToTray = p.closeToTray;
      if (typeof p.openAtLogin === 'boolean') prefs.openAtLogin = p.openAtLogin;
      savePrefs(); applyLogin(); if (tray) tray.setContextMenu(trayMenu());
    }
    return { ...prefs };
  });
  ipcMain.on('attention', (e, n) => setAttention(n));
  ipcMain.on('notify', (e, title, body) => notify(String(title).slice(0, 200), String(body).slice(0, 400)));
  ipcMain.on('window:show', showWindow);
  ipcMain.on('lang:set', (e, l) => {            // the page tells us when Settings → Language changes
    lang = l === 'ar' ? 'ar' : 'en';
    if (tray) { tray.setContextMenu(trayMenu()); setAttention(attention); }
  });

  /* ───────── app lifecycle ───────── */
  app.on('second-instance', showWindow);
  app.on('before-quit', () => { quitting = true; });
  app.on('window-all-closed', () => { if (quitting || !prefs.closeToTray) app.quit(); });

  app.whenReady().then(() => {
    session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => cb(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    try { const t = readValid(dataFile); if (t && JSON.parse(t).settings && JSON.parse(t).settings.lang === 'ar') lang = 'ar'; } catch (e) {}
    registerStartMenuEntry();
    createWindow();
    createTray();
    applyLogin();
    if (home.fallback) {
      dialog.showMessageBox({
        type: 'warning', title: T().name, message: T().fbTitle,
        detail: T().fb(home.wanted, home.dir),
      }).catch(() => {});
    }
  });
}
