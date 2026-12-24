// Installs the freshly built program on a Windows test machine and uses it for real.
// Run by .github/workflows/release.yml after `npm run build`. Not for your own PC: it installs and uninstalls.
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import { chromium } from 'playwright-core';

const version = JSON.parse(fs.readFileSync('package.json')).version;
const bundle = 'src-tauri/target/release/bundle/nsis';
const setup = path.resolve(bundle, fs.readdirSync(bundle).find(f => f.endsWith('-setup.exe')));
const installDir = path.join(process.env.LOCALAPPDATA, 'Task Reminder');
const RUN = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const PORT = 9222;

// Ending early must never count as passing.
let finished = false;
process.on('exit', code => { if (!finished && !code) { console.log('FAILED: the test stopped before its end'); process.exitCode = 1; } });

const sleep = ms => new Promise(r => setTimeout(r, ms));
const step = s => console.log('ok -', s);
const ps = script => execFileSync('powershell', ['-NoProfile', '-Command', script + '\nexit 0'], { encoding: 'utf8' }).trim();
const regValue = (key, name) => { const r = spawnSync('reg', ['query', key, '/v', name], { encoding: 'utf8' }); return r.status === 0 ? r.stdout : ''; };
const alive = child => child.exitCode === null && child.signalCode === null;

const TOASTS = `[void][Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime]
  $h = [Windows.UI.Notifications.ToastNotificationManager]::History`;
const clearToasts = () => ps(`${TOASTS}; $h.Clear('com.taskreminder.desktop')`);
const toasts = () => ps(`${TOASTS}; @($h.GetHistory('com.taskreminder.desktop')).Count`);

async function until(what, test, ms = 30000) {
  const end = Date.now() + ms;
  for (;;) {
    try { const v = await test(); if (v) return v; } catch (e) { /* not yet */ }
    if (Date.now() > end) throw new Error('timed out waiting for ' + what);
    await sleep(300);
  }
}

// Every TCP connection of the program and of the web engine processes it started.
const seen = new Set();
let looked = 0;
function lookAtNetwork() {
  const out = ps(`$all = Get-CimInstance Win32_Process
    $ids = @($all | Where-Object { $_.Name -eq 'Task-Reminder.exe' } | ForEach-Object ProcessId)
    do { $more = @($all | Where-Object { $ids -contains $_.ParentProcessId -and $ids -notcontains $_.ProcessId } | ForEach-Object ProcessId); $ids += $more } while ($more.Count)
    Get-NetTCPConnection -ErrorAction SilentlyContinue | Where-Object { $ids -contains $_.OwningProcess } | ForEach-Object { "$($_.RemoteAddress) $($_.RemotePort) $($_.State)" }`);
  const lines = out.split(/\r?\n/).filter(Boolean);
  looked += lines.length;
  for (const line of lines) if (!['127.0.0.1', '::1', '0.0.0.0', '::'].includes(line.split(' ')[0])) seen.add(line);
}

// what was going on, for the log, when the program does not come up
function diagnose(child, output) {
  console.log('program still running:', alive(child), 'exit code:', child.exitCode, child.signalCode);
  console.log('program output:', output.join('') || '(none)');
  console.log(ps("Get-CimInstance Win32_Process | Where-Object { $_.Name -in 'Task-Reminder.exe','msedgewebview2.exe' } | ForEach-Object { \"$($_.ProcessId) <- $($_.ParentProcessId) $($_.CommandLine)\" }"));
  console.log(ps(`Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object LocalPort -eq ${PORT} | Out-String`));
  console.log(ps("Get-WinEvent -FilterHashtable @{LogName='Application'; StartTime=(Get-Date).AddMinutes(-5); Level=1,2} -ErrorAction SilentlyContinue | Select-Object -First 5 | Format-List ProviderName, Message | Out-String"));
  for (const dir of [installDir, path.join(process.env.LOCALAPPDATA, 'com.taskreminder.desktop')]) console.log(dir, fs.existsSync(dir) ? fs.readdirSync(dir).join(', ') : '(missing)');
}

async function start(exe) {
  const child = spawn(exe, [], { stdio: ['ignore', 'pipe', 'pipe'] });
  const output = [];
  for (const stream of [child.stdout, child.stderr]) stream.on('data', d => output.push(String(d)));
  try { await until('the web engine', async () => (await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok, 60000); }
  catch (e) { diagnose(child, output); throw e; }
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
  const page = await until('the window', () => browser.contexts()[0].pages().find(p => p.url().includes('tauri.localhost')));
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.waitForSelector('#chips button', { timeout: 30000 });
  return { child, browser, page, errors };
}
async function stop({ child, browser }) {
  await browser.close().catch(() => {});
  spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f']);
  await until('the program to close', () => !ps("Get-Process Task-Reminder, msedgewebview2 -ErrorAction SilentlyContinue | Where-Object { $_.Name -eq 'Task-Reminder' }"));
  await sleep(1500);
}
async function picture(page, name) {
  fs.mkdirSync('shots', { recursive: true });
  await page.screenshot({ type: 'jpeg', quality: 45, path: `shots/${name}.jpg` });
}
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const size = file => `${(fs.statSync(file).size / 1048576).toFixed(2)} MB`;

// The test drives the window through the web engine's debugging port. Since WebView2 150 an elevated program (as on
// this test machine) only takes that switch from the machine-wide policy, so it is set here, on the throwaway machine only.
const POLICY = 'HKLM\\Software\\Policies\\Microsoft\\Edge\\WebView2\\AdditionalBrowserArguments';
assert.strictEqual(spawnSync('reg', ['add', POLICY, '/v', 'Task-Reminder.exe', '/t', 'REG_SZ', '/d', `--remote-debugging-port=${PORT}`, '/f']).status, 0);

/* ───────── install ───────── */
console.log('installer', size(setup));
assert.strictEqual(spawnSync(setup, ['/S']).status, 0, 'installer failed');
const exe = path.join(installDir, 'Task-Reminder.exe');
assert(fs.existsSync(exe), 'no program in ' + installDir);
console.log('program', size(exe), '— installed files:', fs.readdirSync(installDir).join(', '));
step('installs for the current user');

/* ───────── a data file from 1.0, as the user would copy it over ───────── */
const dataFile = path.join(installDir, 'Task-Reminder-data.json');
const settingsFile = path.join(installDir, 'Task-Reminder-settings.json');
fs.writeFileSync(dataFile, '\uFEFF' + JSON.stringify({ v: 2, savedAt: 1, dayColors: {}, holidayEdits: {}, notes: [],
  tasks: [{ id: 'old1', title: 'Task from version 1.0', details: '', created: 1, due: null, done: false, doneAt: null, ack: [], notified: {}, snoozeUntil: 0, lastNag: 0, color: null, tags: [] }],
  settings: { defaultTime: '09:15:00', lang: 'en' } }));

let app = await start(exe);
let { page } = app;
await page.waitForSelector('text=Task from version 1.0');
await until('the settings file', () => read(settingsFile).settings.defaultTime === '09:15:00' && !read(dataFile).settings);
step('keeps the 1.0 data and moves its settings into their own file');
for (let i = 0; i < 5; i++) { await sleep(2000); lookAtNetwork(); }

await page.click('#btnSettings');
await page.check('#sLogin');
await until('the start-up entry', () => regValue(RUN, 'Task Reminder').includes('--hidden'));
await page.uncheck('#sLogin');
await until('the start-up entry to go', () => !regValue(RUN, 'Task Reminder'));
step('"start with Windows" adds and removes its entry');
clearToasts();
await page.click('#btnTestNotif');
await sleep(3000);
console.log('pop-ups Windows has on record (installed):', toasts());
await page.check('#sFit'); await sleep(500); await page.uncheck('#sFit');
await picture(page, 'settings');
await page.click('#settingsForm .primary');

/* ───────── a reminder must fire while the window is closed to the tray ───────── */
const soon = new Date(Date.now() + 12000), two = n => String(n).padStart(2, '0');
await page.fill('#title', 'Fires while hidden');
await page.click('#chips button:has-text("Pick date")');
await page.fill('#dueDate', `${two(soon.getDate())}/${two(soon.getMonth() + 1)}/${soon.getFullYear()}`);
await page.fill('#dueTime', `${two(soon.getHours())}:${two(soon.getMinutes())}:${two(soon.getSeconds())}`);
await page.click('#addForm button[type=submit]');
await until('the new task in the data file', () => read(dataFile).tasks.length === 2);
await picture(page, 'tasks');
assert.strictEqual(ps(`(Get-Process -Id ${app.child.pid}).CloseMainWindow()`), 'True');
await sleep(2000);
assert(alive(app.child), 'closing the window must leave it in the tray');
await until('the reminder', () => { const t = read(dataFile).tasks.find(x => x.title === 'Fires while hidden'); return t.notified['0']; }, 60000);
step('stays in the tray when closed and still reminds');

const second = spawn(exe, [], { stdio: 'ignore' });
await until('the second start to hand over', () => !alive(second));
assert(alive(app.child));
step('only one copy runs');

lookAtNetwork();
assert(looked > 0, 'the network check saw nothing at all, not even the test connection');
assert.deepStrictEqual([...seen], [], 'the program talked to another computer without being asked');
step('no connection to any other computer');

console.log('.. months view');
await page.click('#tabCal'); await page.click('#viewMonths'); await picture(page, 'months');
console.log('.. update button');
await page.click('#btnSettings');
await page.click('#btnUpdate');
await page.waitForFunction(() => !document.querySelector('#btnUpdate').disabled, null, { timeout: 60000 });
console.log('update check says:', await page.textContent('#updateStatus'));
assert.deepStrictEqual(app.errors, []);
console.log('.. closing the program');
await stop(app);

/* ───────── installing again and uninstalling leave the two files alone ───────── */
const before = [fs.readFileSync(dataFile, 'utf8'), fs.readFileSync(settingsFile, 'utf8')];
const same = () => { assert.strictEqual(fs.readFileSync(dataFile, 'utf8'), before[0]); assert.strictEqual(fs.readFileSync(settingsFile, 'utf8'), before[1]); };
console.log('.. installing again');
assert.strictEqual(spawnSync(setup, ['/S']).status, 0);
same(); step('installing over it keeps both files');

/* ───────── uninstall, then the .exe alone in another folder (no installer, no Start menu entry) ───────── */
const portable = fs.mkdtempSync(path.join(os.tmpdir(), 'tr portable مجلد-'));
const lone = path.join(portable, 'Task-Reminder.exe');
fs.copyFileSync(exe, lone);
assert.strictEqual(spawnSync(path.join(installDir, 'uninstall.exe'), ['/S']).status, 0);
await until('the program to be removed', () => !fs.existsSync(exe), 60000);
same(); step('uninstalling keeps both files');

app = await start(lone);
await until('files next to the copy', () => fs.existsSync(path.join(portable, 'Task-Reminder-data.json')) && fs.existsSync(path.join(portable, 'Task-Reminder-settings.json')));
console.log('next to a copied .exe:', fs.readdirSync(portable).join(', '));
clearToasts();
await app.page.click('#btnSettings');
await app.page.click('#btnTestNotif');
await sleep(3000);
console.log('pop-ups Windows has on record (copied .exe):', toasts());
assert.deepStrictEqual(app.errors, []);
await stop(app);
step('a copied .exe keeps its files beside itself');
console.log(`all good, version ${version}`);
finished = true;
process.exit(0);
