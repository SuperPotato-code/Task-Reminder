// Installs the Android app on a simulated phone and uses it for real.
// Run by .github/workflows/release.yml once the phone is running. It expects, in out/:
//   Task-Reminder.apk   the file that gets released   ·   test.apk   a test build of this version
//   newer.apk   a test build calling itself 99.0.0, signed with another key, as a later release is
// It reaches into the app's screens the way the browser developer tools do (only possible in test builds),
// and into Android with adb: taps on system dialogs, the list of notifications, restarting the phone.
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import assert from 'node:assert';

const version = JSON.parse(fs.readFileSync('package.json')).version;
const APP = 'com.taskreminder.app';
const PAGE = 'https://app.taskreminder.local/index.html';

// Ending early must never count as passing.
let finished = false;
process.on('exit', code => { if (!finished && !code) { console.log('FAILED: the test stopped before its end'); process.exitCode = 1; } });

const sleep = ms => new Promise(r => setTimeout(r, ms));
const step = s => console.log('ok -', s);
const adb = (...args) => execFileSync('adb', args, { encoding: 'utf8', maxBuffer: 64e6, timeout: 120000 });
const sh = cmd => adb('shell', cmd).replace(/\r/g, '');
const tryTo = fn => { try { return fn(); } catch (e) { return ''; } };

async function until(what, test, ms = 30000) {
  const end = Date.now() + ms;
  for (;;) {
    try { const v = await test(); if (v) return v; } catch (e) { /* not yet */ }
    if (Date.now() > end) throw new Error('timed out waiting for ' + what);
    await sleep(500);
  }
}

/* ── the screen, as Android sees it (for system dialogs) ── */
function nodes() {
  if (!tryTo(() => sh('rm -f /sdcard/ui.xml; uiautomator dump /sdcard/ui.xml'))) return [];
  const xml = tryTo(() => sh('cat /sdcard/ui.xml'));
  return [...xml.matchAll(/<node [^>]*>/g)].map(m => {
    const a = n => (m[0].match(new RegExp(` ${n}="([^"]*)"`)) || [])[1] || '';
    const [x1, y1, x2, y2] = (a('bounds').match(/\d+/g) || [0, 0, 0, 0]).map(Number);
    return { text: a('text'), desc: a('content-desc'), id: a('resource-id'), pkg: a('package'), x: Math.round((x1 + x2) / 2), y: Math.round((y1 + y2) / 2) };
  });
}
async function tap(what, test, ms = 30000) {
  const n = await until(what, () => nodes().find(test), ms);
  sh(`input tap ${n.x} ${n.y}`);
  return n;
}
const words = () => nodes().map(n => n.text).filter(Boolean).join(' | ');
/* A file in the phone's file screen. Its list slides in and re-orders while it fills, and a tap during that can land
   on another file, so wait until the file has been in the same place twice running. */
async function tapFile(what, test) {
  let before = '';
  const n = await until(what, async () => {
    const found = nodes().find(test), at = found ? `${found.x},${found.y}` : '';
    const still = at !== '' && at === before;
    before = at;
    if (at && !still) await sleep(1500);
    return still && found;
  }, 90000);
  sh(`input tap ${n.x} ${n.y}`);
}

/* Export through the phone's own save screen. The file is listed, still empty, before the app has written it: going
   on at that moment (opening the browser, uninstalling) leaves it empty, so wait for the app's "Exported". */
async function exportEverything(app) {
  sh('rm -f /sdcard/Download/task-reminder-everything-*');
  await app.run(`document.getElementById('toastMsg').textContent = ''`);
  await app.click('#btnExportAll');
  await tap('the Save button', n => n.text.toUpperCase() === 'SAVE', 40000);
  await until('the app to say it has saved', async () => (await app.text('#toastMsg')) === 'Exported', 30000);
  const name = await until('the saved file', () => sh('ls /sdcard/Download/').split('\n').find(f => f.startsWith('task-reminder-everything-')), 30000);
  assert.strictEqual(JSON.parse(sh(`cat /sdcard/Download/${name}`)).data.tasks.length, data().tasks.length, 'the backup holds the tasks');
  return name;
}

/* ── pictures for the log ── */
fs.mkdirSync('shots', { recursive: true });
function picture(name) {
  const png = execFileSync('adb', ['exec-out', 'screencap', '-p'], { maxBuffer: 64e6 });
  fs.writeFileSync(`shots/${name}.png`, png);
  tryTo(() => execFileSync('convert', [`shots/${name}.png`, '-resize', '420x', '-quality', '72', `shots/${name}.jpg`]));
}

/* ── the app's screens ── */
const problems = [];
let screens = null;
async function connect() {
  const pid = await until('the app process', () => sh(`pidof ${APP}`).trim());
  adb('forward', 'tcp:9333', `localabstract:webview_devtools_remote_${pid}`);
  const target = await until('the screens', async () => (await (await fetch('http://127.0.0.1:9333/json')).json()).find(t => t.url === PAGE), 60000);
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('cannot attach to the screens')); });
  const waiting = new Map();
  let last = 0;
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id) { const w = waiting.get(m.id); waiting.delete(m.id); w && w(m); return; }
    if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') problems.push(m.params.args.map(a => a.value || a.description).join(' '));
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') problems.push(m.params.entry.text);
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++last;
    const timer = setTimeout(() => reject(new Error(`no answer from the screens to ${method}`)), 30000);
    waiting.set(id, m => { clearTimeout(timer); m.error ? reject(new Error(m.error.message)) : resolve(m.result); });
    ws.send(JSON.stringify({ id, method, params }));
  });
  await send('Runtime.enable');
  await send('Log.enable');
  const run = async expression => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  const q = JSON.stringify;
  screens = {
    run,
    close: () => ws.close(),
    click: sel => run(`document.querySelector(${q(sel)}).click()`),
    clickText: (sel, text) => run(`[...document.querySelectorAll(${q(sel)})].find(e => e.textContent.trim() === ${q(text)}).click()`),
    fill: (sel, value) => run(`{ const e = document.querySelector(${q(sel)}); e.value = ${q(value)};
      e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); }`),
    text: sel => run(`document.querySelector(${q(sel)}).textContent`),
    shown: sel => run(`(() => { const e = document.querySelector(${q(sel)}); return !!e && e.getClientRects().length > 0; })()`),
  };
  await until('the screens to be ready', () => run(`!!document.querySelector('#chips button')`));
  return screens;
}
async function open(extra = '') {
  screens?.close();
  sh(`am start -W -n ${APP}/.MainActivity ${extra}`);
  return connect();
}
/** adds a task due `seconds` from now (by the phone's clock) and returns its deadline */
async function addTask(title, seconds) {
  return screens.run(`(async () => {
    const d = new Date(Date.now() + ${seconds} * 1000); d.setMilliseconds(0);
    const two = n => String(n).padStart(2, '0');
    const set = (id, v) => { const e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); };
    set('title', ${JSON.stringify(title)});
    [...document.querySelectorAll('#chips button')].at(-1).click();
    set('dueDate', two(d.getDate()) + '/' + two(d.getMonth() + 1) + '/' + d.getFullYear());
    set('dueTime', two(d.getHours()) + ':' + two(d.getMinutes()) + ':' + two(d.getSeconds()));
    document.querySelector('#addForm .primary').click();
    await new Promise(r => setTimeout(r, 400));
    return d.getTime();
  })()`);
}

/* ── files, notifications, alarms ── */
const file = name => JSON.parse(sh(`run-as ${APP} cat files/${name}`));
const data = () => file('Task-Reminder-data.json');
const records = () => sh('dumpsys notification --noredact').split(/^\s*NotificationRecord\(/m).slice(1).filter(r => r.split('\n')[0].includes(`pkg=${APP} `));
// the notifications of ours that are on the phone now, one key each
const posted = () => [...new Set(records().map(r => (r.split('\n')[0].match(/key=(\S+?):/) || [])[1]).filter(k => k && !k.includes('ranker_group')))];
const titles = () => records().map(r => (r.match(/android\.title=\S+ \((.*)\)\s*$/m) || [])[1]);
const alarmSet = () => sh('dumpsys alarm').includes(`${APP}/.AlarmReceiver`);
const phoneNow = () => Number(sh('date +%s').trim()) * 1000;
async function leave() {                                        // go to the home screen and end the app's process
  screens?.close(); screens = null;
  sh('input keyevent KEYCODE_HOME');
  await until('the app to be closed', () => { tryTo(() => sh(`am kill ${APP}`)); return !tryTo(() => sh(`pidof ${APP}`)).trim(); }, 30000);
}

/* ════════ the test ════════ */
// what was on the phone, for the log, when something fails
function diagnose() {
  const attempt = (label, fn) => { try { console.log(`── ${label}\n${fn()}`); } catch (e) { console.log(`── ${label}: ${e.message}`); } };
  attempt('on screen', words);
  attempt('notifications', () => records().map(r => r.split('\n').slice(0, 60).join('\n')).join('\n') || '(none of ours)');
  attempt('alarms', () => sh('dumpsys alarm').split('\n').filter(l => l.includes(APP)).join('\n') || '(none of ours)');
  attempt('app problems', () => problems.join('\n') || '(none)');
  attempt('phone log', () => adb('logcat', '-d', '-t', '3000').split('\n').filter(l => /taskreminder|AndroidRuntime|chromium|PackageInstaller/i.test(l)).slice(-80).join('\n'));
  attempt('picture', () => { picture('99-failed'); return 'taken'; });
}

try {
sh('settings put global window_animation_scale 0; settings put global transition_animation_scale 0; settings put global animator_duration_scale 0');
sh('input keyevent KEYCODE_WAKEUP; wm dismiss-keyguard');
tryTo(() => adb('uninstall', APP));
adb('install', 'out/test.apk');

/* first start */
sh(`am start -W -n ${APP}/.MainActivity`);
await tap('the question about notifications', n => /permission_allow_button$/.test(n.id), 60000);
let app = await connect();
assert.strictEqual(await app.run(`document.documentElement.classList.contains('phone')`), true);
assert.strictEqual(await app.run(`window.isSecureContext && !!crypto.subtle`), true);
assert.strictEqual(await app.run(`fetch('https://example.com').then(() => 'reached', () => 'blocked')`), 'blocked');
assert.strictEqual(await app.run(`fetch('http://10.0.2.2:8123/latest').then(() => 'reached', () => 'blocked')`), 'blocked');
problems.length = 0;                                             // those two refusals are meant to be logged
assert.strictEqual(await app.run(`(async () => { const a = new Audio('sounds/bell.mp3'); a.volume = 0.1; await a.play(); const ok = a.duration > 0; a.pause(); return ok; })()`), true);
await until('both files', () => data().tasks && file('Task-Reminder-settings.json').settings.dnd);
step('installs, asks about notifications once, writes both files, and the screens cannot reach the internet');

/* a task, the two new choices, and the screen fits */
await app.fill('#title', 'Plain task');
await app.clickText('#chips button', 'In 2 days');
await app.click('#addForm .primary');
await until('the task', () => data().tasks.length === 1);
const midnight = t => new Date(t).setHours(0, 0, 0, 0);
assert.strictEqual(Math.round((midnight(data().tasks[0].due) - midnight(phoneNow())) / 86400000), 2);
await app.clickText('#chips button', 'In 4 days');
assert.strictEqual(await app.run(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`), true);
await sleep(800); picture('01-tasks');
assert(alarmSet(), 'an alarm for the two-day task');
step('a task two days ahead, with its alarm set');

/* the reminder arrives with the app closed */
const before = posted().length;
const due = await addTask('Call the office', 75);
assert(posted().length === before, 'nothing before it is due');
await leave();
assert(alarmSet(), 'the alarm stays when the app is closed');
await until('the reminder', () => titles().includes('⏰ Call the office'), 150000);
assert(phoneNow() - due < 45000 && phoneNow() >= due - 2000, `rang ${(phoneNow() - due) / 1000} s from the deadline`);
assert.strictEqual(posted().length, before + 1, 'one notification, not two');
const channel = sh('dumpsys notification').split('\n').find(l => l.includes("mId='reminders-chime'")) || '';
assert(channel.includes(`android.resource://${APP}/raw/chime`), 'the chime is the notification sound: ' + channel);
sh('cmd statusbar expand-notifications'); await sleep(1500); picture('02-notification'); sh('cmd statusbar collapse');
step('closed app: the reminder rings on time, once, with the app’s own chime');

/* opening the app again does not ring again */
app = await open();
await sleep(3000);
assert.strictEqual(posted().length, before + 1);
assert((await app.text('#lists')).includes('Call the office'));
step('opening the app afterwards shows it and stays quiet');

/* two at once: one notification */
const had = posted().length;
await addTask('First of two', 70);
await addTask('Second of two', 85);
await leave();
await until('the joint reminder', () => titles().includes('⏰ 2 tasks need attention'), 150000);
await sleep(20000);
assert.strictEqual(posted().length, had + 1, 'two tasks within a minute: one notification');
step('two tasks due together arrive as one notification');

/* a restarted phone still reminds */
app = await open();
await addTask('After the restart', 240);
await leave();
adb('reboot');
await sleep(5000);
adb('wait-for-device');
await until('the phone to start again', () => sh('getprop sys.boot_completed').trim() === '1', 300000);
await until('the alarm to be set again', alarmSet, 180000);
sh('input keyevent KEYCODE_WAKEUP; wm dismiss-keyguard');
await until('the reminder after the restart', () => titles().includes('⏰ After the restart'), 360000);
step('after a restart of the phone the reminder still comes, without opening the app');

/* settings, themes, back button */
app = await open();
await app.click('#btnSettings');
await until('settings', () => app.shown('#btnNotifSettings'));
assert.strictEqual(await app.shown('#sLogin'), false);
assert((await app.text('#phoneNotif')).includes('allowed'));
await app.run(`document.querySelector('.theme-opt[data-id="black"]').click()`);
await sleep(800); picture('03-settings-black');
sh('input keyevent KEYCODE_BACK');
await until('back to close Settings', async () => !await app.shown('#btnNotifSettings'));
await app.click('#tabCal'); await sleep(800); picture('04-calendar-black');
sh('input keyevent KEYCODE_BACK');
await until('back to go to Tasks', () => app.run(`document.getElementById('tabTasks').getAttribute('aria-selected') === 'true'`));
step('phone settings shown, theme changes, the back button closes things first');

/* export through Android's file screen, delete, import it back */
await app.click('#btnSettings');
const exported = await exportEverything(app);
const kept = data().tasks.length;
await app.click('#sClose');
await app.click('#lists button[aria-label="Delete"]');
await until('a task to be deleted', () => data().tasks.length === kept - 1);
await app.click('#btnSettings');
await app.click('#btnImport');
await tapFile('the exported file', n => n.text.startsWith('task-reminder-everything-'));
await until('the question before replacing', () => app.shown('#askYes'));
await app.click('#askYes');
await until('the imported tasks', () => data().tasks.length === kept);
await app.click('#sClose');
step(`export and import through the phone’s own file screens (${exported})`);

/* your own sound file */
adb('push', 'src/sounds/koto.mp3', '/sdcard/Download/my-sound.mp3');
await app.click('#btnSettings');
await app.click('#btnPickSound');
await tapFile('the sound file', n => n.text.startsWith('my-sound'));
await until('the file to be taken', async () => (await app.text('#soundName')).includes('my-sound'));
await app.fill('#sSoundMode', 'custom');
const channels = () => sh('dumpsys notification').split('\n').filter(l => l.includes("mId='reminders-"));
await until('a channel with that sound', () => channels().some(l => l.includes("mId='reminders-custom-") && l.includes('content://media/') && !l.includes('mDeleted=true')), 30000);
await app.click('#btnTestNotif');
await until('the test notification', () => titles().includes('Task Reminder'));
assert(records().some(r => /mSound= content:\/\/media\//.test(r)), 'it rings with your own file');
await app.fill('#sSoundMode', 'chime');
await app.click('#sClose');
step('your own audio file becomes the notification sound');

/* a PIN, and Arabic */
await app.click('#btnSettings');
await app.click('#sPinBtn');
await app.fill('#pinNew', '2468'); await app.fill('#pinNew2', '2468');
await app.click('#pinForm .primary');
await until('the PIN', () => data().profiles[0].pin);
await app.fill('#sLang', 'ar');
await app.click('#sClose');
sh('input keyevent KEYCODE_HOME'); await sleep(2000);
app = await open();
await until('the PIN question', () => app.shown('#lockPin'));
await sleep(500); picture('05-locked');
await app.fill('#lockPin', '2468'); await app.click('#lockForm .primary');
await until('the app again', async () => !await app.shown('#lockPin'));
await app.clickText('#chips button', 'بعد يومين');
await sleep(800); picture('06-arabic');
await app.click('#btnSettings');
await app.click('#sPinBtn'); await app.fill('#pinOld', '2468'); await app.click('#pinRemove');
await until('the PIN to be gone', () => !data().profiles[0].pin);
await app.fill('#sLang', 'en');
await app.click('#sClose');
step('PIN asks again after leaving the app; Arabic');

/* a newer version, announced by a stand-in for GitHub on this machine: the app gives the steps and installs nothing */
const server = http.createServer((req, res) => {
  console.log('update server asked for', req.url);
  if (req.url === '/latest') return res.end(JSON.stringify({ tag_name: 'v99.0.0', body: "## What's new\n- A newer test version\n",
    assets: [{ name: 'Task-Reminder.apk' }] }));
  res.writeHead(404); res.end();
}).listen(8123);
const installed = () => (sh(`dumpsys package ${APP}`).match(/versionName=(\S+)/) || [])[1];
assert.strictEqual(installed(), version);
assert(!sh(`dumpsys package ${APP}`).includes('REQUEST_INSTALL_PACKAGES'), 'the app does not ask to install anything');
await leave();
app = await open('--es updateApi http://10.0.2.2:8123/latest');
await app.click('#btnSettings');
await app.click('#btnUpdate');
await until('the newer version to be offered', async () => (await app.text('#updateStatus')).includes('99.0.0'));
assert.strictEqual(await app.shown('#updateSteps'), true);
await app.run(`document.getElementById('btnUpdate').scrollIntoView({ block: 'end' })`);
await sleep(800); picture('07-new-version');
step('a newer version is announced, with the steps to move to it');

/* step 1: export */
const tasksBefore = data().tasks.map(t => t.id).sort();
const backup = await exportEverything(app);

/* step 2: the download page opens in the browser */
adb('logcat', '-c');
await app.click('#btnUpdate');
await until('the browser to be asked for the download page', () => /act=android\.intent\.action\.VIEW dat=https:\/\/github\.com/.test(adb('logcat', '-d')));
assert.strictEqual(installed(), version);
server.close();

/* steps 3 to 5: it cannot go over the old app; uninstall, install, import */
screens?.close(); screens = null;
assert.throws(() => adb('install', '-r', 'out/newer.apk'), /UPDATE_INCOMPATIBLE/);
adb('uninstall', APP);
adb('install', 'out/newer.apk');
sh(`am start -W -n ${APP}/.MainActivity`);
await tap('the question about notifications', n => /permission_allow_button$/.test(n.id), 60000);
app = await connect();
await until('an empty new app', () => data().tasks.length === 0);
await app.click('#btnSettings');
await app.click('#btnImport');
await tapFile('the backup', n => n.text === backup);
let said = '';
await until('the question before replacing', async () => { said = (await app.text('#toastMsg')) || said; return app.shown('#askYes'); })
  .catch(e => { throw new Error(`${e.message}; the app had said: "${said}"`); });
await app.click('#askYes');
await until('the tasks to be back', () => data().tasks.length === tasksBefore.length);
assert.deepStrictEqual(data().tasks.map(t => t.id).sort(), tasksBefore);
const moved = file('Task-Reminder-settings.json').settings;
assert.strictEqual(moved.theme, 'black');
assert(moved.customSound && moved.customSound.name.startsWith('my-sound'), 'your own sound file came along');
await until('the alarms to be set', alarmSet);
step('uninstall, install and import brings tasks, settings, own sound and alarms back');

/* the very file that gets released: it installs, starts and gets as far as asking about notifications */
screens?.close(); screens = null;
adb('uninstall', APP);
adb('install', 'out/Task-Reminder.apk');
sh(`am start -W -n ${APP}/.MainActivity`);
await tap('the released app to ask about notifications', n => /permission_allow_button$/.test(n.id), 60000);
assert.strictEqual(installed(), version);
await sleep(3000); picture('08-released-app');
assert(sh(`pidof ${APP}`).trim(), 'still running');
step('the released file installs and starts');

assert.deepStrictEqual(problems, []);
} catch (e) {
  console.log(e);
  diagnose();
  process.exit(1);
}
finished = true;
console.log('ALL ANDROID TESTS PASSED');
process.exit(0);
