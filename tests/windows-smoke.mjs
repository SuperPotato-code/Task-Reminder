// Installs the freshly built program on a Windows test machine and uses it for real.
// Run by .github/workflows/release.yml after `npm run build`. Not for your own PC: it installs and uninstalls.
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import { chromium } from 'playwright-core';

const version = JSON.parse(fs.readFileSync('package.json')).version;
const setup = path.resolve('out', `Task-Reminder-Setup-${version}.exe`);
const offlineSetup = path.resolve('out', `Task-Reminder-Setup-Offline-${version}.exe`);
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

// Is the program's own window on screen, and if so: minimized or maximized? It is looked up by its title: the
// program also has invisible helper windows, which .NET's "MainWindowHandle" can take for the main one.
const windowState = pid => ps(`Add-Type -Name W -Namespace T -MemberDefinition '
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern System.IntPtr FindWindowEx(System.IntPtr parent, System.IntPtr after, string cls, string title);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr h, out uint pid);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(System.IntPtr h);
    [DllImport("user32.dll")] public static extern bool IsIconic(System.IntPtr h);
    [DllImport("user32.dll")] public static extern bool IsZoomed(System.IntPtr h);'
  $h = [System.IntPtr]::Zero
  do {
    $h = [T.W]::FindWindowEx([System.IntPtr]::Zero, $h, [NullString]::Value, 'Task Reminder')
    $owner = 0
    if ($h -ne [System.IntPtr]::Zero) { [void][T.W]::GetWindowThreadProcessId($h, [ref]$owner) }
  } while ($h -ne [System.IntPtr]::Zero -and $owner -ne ${pid})
  if ($h -eq [System.IntPtr]::Zero) { 'missing' } elseif (-not [T.W]::IsWindowVisible($h)) { 'none' } elseif ([T.W]::IsIconic($h)) { 'minimized' } elseif ([T.W]::IsZoomed($h)) { 'maximized' } else { 'normal' }`);

// The colour of the square in the window's icon, as Windows holds it: 1 = the taskbar's, 0 = the title bar's.
const iconColour = (pid, which) => ps(`Add-Type -AssemblyName System.Drawing
  Add-Type -Name I -Namespace T -MemberDefinition '
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern System.IntPtr FindWindowEx(System.IntPtr parent, System.IntPtr after, string cls, string title);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr h, out uint pid);
    [DllImport("user32.dll")] public static extern System.IntPtr SendMessage(System.IntPtr h, uint message, System.IntPtr w, System.IntPtr l);'
  $h = [System.IntPtr]::Zero
  do {
    $h = [T.I]::FindWindowEx([System.IntPtr]::Zero, $h, [NullString]::Value, 'Task Reminder')
    $owner = 0
    if ($h -ne [System.IntPtr]::Zero) { [void][T.I]::GetWindowThreadProcessId($h, [ref]$owner) }
  } while ($h -ne [System.IntPtr]::Zero -and $owner -ne ${pid})
  $icon = [T.I]::SendMessage($h, 0x7F, [System.IntPtr]${which}, [System.IntPtr]::Zero)
  if ($icon -eq [System.IntPtr]::Zero) { 'none' } else {
    $b = [System.Drawing.Icon]::FromHandle($icon).ToBitmap()
    $c = $b.GetPixel([int]($b.Width / 2), [int]($b.Height / 8))
    '#{0:x2}{1:x2}{2:x2}' -f $c.R, $c.G, $c.B
  }`);
const SQUARE = { system: '#2f5bea', white: '#ffffff', grey: '#c9cdd3', darkgrey: '#4a4e57', nearblack: '#1a1d23', black: '#000000',
  purple: '#7c4fd8', pink: '#f7bfd5', sky: '#9bd2f6', darkblue: '#132f61' };
async function iconsAre(pid, theme) {
  const rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
  let got;
  await until(`the ${theme} icons`, () => {
    got = [iconColour(pid, 1), iconColour(pid, 0)];
    return got.every(c => c !== 'none' && rgb(c).every((v, i) => Math.abs(v - rgb(SQUARE[theme])[i]) <= 3));
  }, 15000).catch(e => { throw new Error(`${e.message}: taskbar and title bar icons are ${got}`); });
}
// just the taskbar, to see the icons as they look there
function taskbarPicture(name) {
  try {
    ps(`Add-Type -AssemblyName System.Drawing, System.Windows.Forms
      $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
      $img = New-Object System.Drawing.Bitmap $b.Width, 48
      [System.Drawing.Graphics]::FromImage($img).CopyFromScreen(0, $b.Height - 48, 0, 0, $img.Size)
      $img.Save('${path.resolve('shots', name + '.jpg')}', [System.Drawing.Imaging.ImageFormat]::Jpeg)`);
  } catch (e) { console.log('no picture of the taskbar:', e.message.split('\n')[0]); }
}

// The colour of the square on our taskbar button as it is really drawn, read off the screen. Windows takes that
// picture from the program's shortcut, not from the window, so asking the window for its icon proves nothing here.
const taskbarColour = () => ps(`Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing
  Add-Type -Name B -Namespace T -MemberDefinition '[DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern System.IntPtr FindWindow(string cls, string title);'
  $bar = [System.Windows.Automation.AutomationElement]::FromHandle([T.B]::FindWindow('Shell_TrayWnd', [NullString]::Value))
  $all = $bar.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
  $button = $all | Where-Object { $_.Current.AutomationId -like '*com.taskreminder.desktop*' } | Select-Object -First 1
  if (-not $button) { 'no button; the taskbar has: ' + (($all | ForEach-Object { $_.Current.AutomationId } | Where-Object { $_ }) -join ', ') } else {
    $r = $button.Current.BoundingRectangle
    $img = New-Object System.Drawing.Bitmap 16, 16
    [System.Drawing.Graphics]::FromImage($img).CopyFromScreen([int]($r.X + $r.Width / 2) - 8, [int]($r.Y + $r.Height / 2) - 8, 0, 0, $img.Size)
    $count = @{}
    foreach ($x in 0..15) { foreach ($y in 0..15) { $c = $img.GetPixel($x, $y); $count['#{0:x2}{1:x2}{2:x2}' -f $c.R, $c.G, $c.B]++ } }
    ($count.GetEnumerator() | Sort-Object Value -Descending | Select-Object -First 1).Key
  }`);
async function taskbarIs(theme) {
  const rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
  let got;
  await until(`the ${theme} taskbar button`, () => {
    got = taskbarColour();
    return got.startsWith('#') && rgb(got).every((v, i) => Math.abs(v - rgb(SQUARE[theme])[i]) <= 8);
  }, 25000).catch(e => { taskbarPicture('failed'); throw new Error(`${e.message}: it shows ${got}`); });
}

/* shortcuts */
const startMenuLink = path.join(process.env.APPDATA, 'Microsoft\\Windows\\Start Menu\\Programs\\Task Reminder.lnk');
const desktopLink = () => path.join(ps("[Environment]::GetFolderPath('Desktop')"), 'Task Reminder.lnk');
const linkIcon = file => ps(`(New-Object -ComObject WScript.Shell).CreateShortcut('${file}').IconLocation`);
const linkAppId = file => ps(`(New-Object -ComObject Shell.Application).Namespace('${path.dirname(file)}').ParseName('${path.basename(file)}').ExtendedProperty('System.AppUserModel.ID')`);
const makeLink = (file, target, icon) => ps(`$s = (New-Object -ComObject WScript.Shell).CreateShortcut('${file}'); $s.TargetPath = '${target}'; $s.IconLocation = '${icon}'; $s.Save()`);
async function linksAre(theme, files) {
  const want = theme === 'system' ? /^,0$/ : new RegExp(`\\\\com\\.taskreminder\\.desktop\\\\icons\\\\${theme}\\.ico,0$`, 'i');
  for (const file of files) await until(`${path.basename(file)} to have the ${theme} icon`, () => want.test(linkIcon(file)), 15000)
    .catch(e => { throw new Error(`${e.message}: ${file} has ${linkIcon(file)}`); });
}
async function choose(page, ...themes) {
  await page.click('#btnSettings');
  for (const theme of themes) { await page.click(`.theme-opt[data-id="${theme}"]`); await sleep(300); }
  await page.click('#sClose');
}
function restartExplorer() {
  ps(`Stop-Process -Name explorer -Force; Start-Sleep 20
    if (-not (Get-Process explorer -ErrorAction SilentlyContinue)) { Start-Process explorer; Start-Sleep 15 }`);
}

async function start(exe, args = []) {
  const child = spawn(exe, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  const output = [];
  for (const stream of [child.stdout, child.stderr]) stream.on('data', d => output.push(String(d)));
  try { await until('the web engine', async () => (await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok, 60000); }
  catch (e) { diagnose(child, output); throw e; }
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
  const page = await until('the window', () => browser.contexts()[0].pages().find(p => p.url().includes('tauri.localhost')));
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.waitForSelector('#chips button', { state: 'attached', timeout: 30000 });   // the window may be minimized
  return { child, browser, page, errors };
}
async function stop({ child, browser }) {
  await browser.close().catch(() => {});
  spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f']);
  await until('the program to close', () => !ps("Get-Process Task-Reminder, msedgewebview2 -ErrorAction SilentlyContinue | Where-Object { $_.Name -eq 'Task-Reminder' }"));
  await sleep(1500);
}
async function picture(page, name, quality = 45) {
  fs.mkdirSync('shots', { recursive: true });
  await page.screenshot({ type: 'jpeg', quality, path: `shots/${name}.jpg` });
}
// the whole screen, to see the title bar as well (only a bonus: some test machines cannot do this)
function screenPicture(name) {
  try {
    ps(`Add-Type -AssemblyName System.Drawing, System.Windows.Forms
      $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
      $img = New-Object System.Drawing.Bitmap $b.Width, $b.Height
      [System.Drawing.Graphics]::FromImage($img).CopyFromScreen(0, 0, 0, 0, $img.Size)
      $img.Save('${path.resolve('shots', name + '.jpg')}', [System.Drawing.Imaging.ImageFormat]::Jpeg)`);
  } catch (e) { console.log('no picture of the whole screen:', e.message.split('\n')[0]); }
}
// the pop-ups Windows has kept, as their XML
const toastXml = () => ps(`[void][Windows.Data.Xml.Dom.XmlDocument,Windows.Data.Xml.Dom.XmlDocument,ContentType=WindowsRuntime]
  ${TOASTS}; @($h.GetHistory('com.taskreminder.desktop')) | ForEach-Object { $_.Content.GetXml() }`);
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
await until('the start-up entry', () => regValue(RUN, 'Task Reminder').includes('Task-Reminder.exe'));
await page.uncheck('#sLogin');
await until('the start-up entry to go', () => !regValue(RUN, 'Task Reminder'));
step('"start with Windows" adds and removes its entry');
clearToasts();
await page.click('#btnTestNotif');
await sleep(3000);
console.log('pop-ups Windows has on record (installed):', toasts());
if (+toasts() > 0) { assert(toastXml().includes('silent="true"'), 'Windows would add its own sound: ' + toastXml()); step('Windows adds no sound of its own'); }

/* ───────── the sounds are inside the program, and every theme draws ───────── */
const sounds = await page.evaluate(() => Promise.all([...document.querySelectorAll('#sSoundMode option')].map(o => o.value)
  .filter(v => !['chime', 'beep', 'custom', 'off'].includes(v))
  .map(v => new Promise(res => { const a = new Audio(`sounds/${v}.mp3`); a.onloadedmetadata = () => res(`${v} ${a.duration.toFixed(1)}s`); a.onerror = () => res(`${v} FAILED`); }))));
console.log('sounds:', sounds.join(', '));
assert(sounds.length === 8 && !sounds.some(s => s.includes('FAILED')));
step('the eight sounds load');
await page.click('#settingsForm .primary');
await page.fill('#title', 'Send the weekly report'); await page.click('#chips button:has-text("Tomorrow")'); await page.click('#addForm button[type=submit]');
await sleep(7500);
await iconsAre(app.child.pid, 'system');
// Windows 11 tucks new tray icons away; on this throwaway machine ours is brought out, so that the pictures show it
ps(`Get-ChildItem 'HKCU:\\Control Panel\\NotifyIconSettings' -ErrorAction SilentlyContinue |
  Where-Object { (Get-ItemProperty $_.PSPath).ExecutablePath -like '*Task-Reminder.exe' } |
  ForEach-Object { Set-ItemProperty $_.PSPath IsPromoted 1 -Type DWord }`);
const links = [startMenuLink, desktopLink()];
for (const file of links) assert(fs.existsSync(file), 'the installer made no shortcut ' + file);
await linksAre('system', links);
// two shortcuts that must stay as they are: one with an icon the person chose, one that starts something else
const chosen = path.join(path.dirname(links[1]), 'My own icon.lnk');
const other = path.join(path.dirname(links[1]), 'Something else.lnk');
const shellIcon = path.join(process.env.SystemRoot, 'System32', 'shell32.dll') + ',3';
makeLink(chosen, exe, shellIcon);
makeLink(other, path.join(process.env.SystemRoot, 'System32', 'notepad.exe'), ',0');
await taskbarIs('system');
for (const theme of ['white', 'grey', 'darkgrey', 'nearblack', 'black', 'purple', 'pink', 'sky', 'darkblue']) {
  await page.click('#btnSettings');
  await page.click(`.theme-opt[data-id="${theme}"]`);
  await page.click('#sClose');
  assert.strictEqual(await page.getAttribute('html', 'data-theme'), theme);
  await sleep(300);
  await picture(page, `theme-${theme}`, 60);
  await iconsAre(app.child.pid, theme);
  await linksAre(theme, links);
  await taskbarIs(theme);
  taskbarPicture(`taskbar-${theme}`);
}
await sleep(500); screenPicture('screen-darkblue');
assert.strictEqual(linkIcon(chosen).toLowerCase(), shellIcon.toLowerCase(), 'a shortcut with its own icon was changed');
assert.strictEqual(linkIcon(other), ',0', 'a shortcut to another program was changed');
for (const file of links) assert.strictEqual(linkAppId(file), 'com.taskreminder.desktop', 'the shortcut lost its identity: ' + file);
step('the taskbar button follows every theme while the app is open; other shortcuts are left alone');
await choose(page, 'pink', 'sky', 'purple');          // one right after the other: the last one must win
await linksAre('purple', links); await taskbarIs('purple');
await sleep(6000); await taskbarIs('purple');
await choose(page, 'darkblue');
await linksAre('darkblue', links); await taskbarIs('darkblue');
step('trying themes quickly ends on the last one');
// the icon is right from the start, before anything is chosen again
await stop(app);
app = await start(exe);
({ page } = app);
await iconsAre(app.child.pid, 'darkblue');
await taskbarIs('darkblue');
step('the taskbar and title bar icons take each theme’s colours, also straight after starting');
await page.click('#btnSettings'); await page.click('.theme-opt[data-id="system"]');
await page.click('#sClose');
await page.locator('.row:has-text("Send the weekly report") .tools button').last().click();
await until('the extra task to go', () => read(dataFile).tasks.length === 1);
await sleep(500);
assert.deepStrictEqual(app.errors, []);
await iconsAre(app.child.pid, 'system');
await linksAre('system', links);
await taskbarIs('system');
step('themes change and follow back to Windows');
await page.click('#btnSettings');
await page.check('#sFit'); await sleep(500); await page.uncheck('#sFit');
await picture(page, 'settings');
await page.click('#settingsForm .primary');

/* ───────── a reminder must fire while the window is closed to the tray ───────── */
const two = n => String(n).padStart(2, '0');
async function addDue(title, seconds) {
  const soon = new Date(Date.now() + seconds * 1000);
  await page.fill('#title', title);
  await page.click('#chips button:has-text("Pick date")');
  await page.fill('#dueDate', `${two(soon.getDate())}/${two(soon.getMonth() + 1)}/${soon.getFullYear()}`);
  await page.fill('#dueTime', `${two(soon.getHours())}:${two(soon.getMinutes())}:${two(soon.getSeconds())}`);
  await page.click('#addForm button[type=submit]');
}
clearToasts();
await addDue('Fires while hidden', 15);
await addDue('Due 30 seconds later', 45);
await until('the new tasks in the data file', () => read(dataFile).tasks.length === 3);
await picture(page, 'tasks');
assert.strictEqual(ps(`(Get-Process -Id ${app.child.pid}).CloseMainWindow()`), 'True');
await sleep(2000);
assert(alive(app.child), 'closing the window must leave it in the tray');
await until('the reminders', () => read(dataFile).tasks.filter(x => x.due).every(t => t.notified['0']), 60000);
step('stays in the tray when closed and still reminds');
await sleep(35000);                       // past the second deadline
console.log('pop-ups for the two tasks:', toasts());
assert.strictEqual(toasts(), '1', 'two tasks 30 seconds apart must give one pop-up');
assert(/2 tasks need attention/.test(toastXml()), toastXml());
step('tasks due together arrive as one pop-up');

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
await page.click('#sClose');

/* ───────── profiles, with a PIN, in the real program ───────── */
console.log('.. profiles');
await page.click('#tabTasks');                     // the list is only redrawn while its own tab is open
await page.click('#btnProfile'); await page.click('#addProfile');
await page.fill('#pName', 'Private'); await page.fill('#pPin', '4821'); await page.fill('#pPin2', '4821');
await picture(page, 'new-profile', 60);
await page.click('#profForm button[type=submit]');
await until('the second profile', () => read(dataFile).profiles.length === 2 && read(dataFile).profiles[1].pin.hash.length === 64);
assert.strictEqual(read(dataFile).tasks.length, 3, 'the first profile keeps its tasks');
assert.strictEqual(await page.locator('#lists .row').count(), 0, 'a new profile starts empty');
step('a second profile with a PIN');

assert.strictEqual(ps(`(Get-Process -Id ${app.child.pid}).CloseMainWindow()`), 'True');
await sleep(2000);
const back = spawn(exe, [], { stdio: 'ignore' });
await until('the second start to hand over', () => !alive(back));
await until('the PIN screen', () => page.isVisible('#lockScreen'));
assert(!(await page.isVisible('.wrap')), 'the profile must not show before the PIN');
await page.fill('#lockPin', '0000'); await page.click('#lockForm button[type=submit]');
await until('the refusal', async () => (await page.textContent('#lockError')).includes('Wrong'));
await picture(page, 'lock', 60);
await page.fill('#lockPin', '4821'); await page.click('#lockForm button[type=submit]');
await until('the profile to open', () => page.isVisible('.wrap'));
step('asks for the PIN after the tray, and only the right one opens it');

/* import must wait for the answer (the window's own confirm box does not, in this program) */
const incoming = path.join(os.tmpdir(), 'tr-import.json');
fs.writeFileSync(incoming, JSON.stringify({ tasks: [{ id: 'imp', title: 'Imported task' }], notes: [] }));
await page.click('#btnSettings');
await page.setInputFiles('#importFile', incoming);
await page.waitForSelector('#askDlg[open]');
await sleep(1500);
assert.strictEqual(read(dataFile).profiles[1].tasks.length, 0, 'imported before being answered');
await page.click('#askDlg button[value=no]');
await sleep(1000);
assert.strictEqual(read(dataFile).profiles[1].tasks.length, 0, 'imported although cancelled');
await page.setInputFiles('#importFile', incoming); await page.click('#askYes');
await until('the import', () => read(dataFile).profiles[1].tasks.length === 1);
assert.strictEqual(read(dataFile).tasks.length, 3);
await page.click('#sClose');
step('import asks first and changes only the profile you are in');
assert.deepStrictEqual(app.errors, []);
console.log('.. closing the program');
await stop(app);

app = await start(exe);
({ page } = app);
await until('the PIN screen at start', () => page.isVisible('#lockScreen'));
await page.click('#lockOthers button:has-text("My profile")');
await until('the first profile', () => page.isVisible('.wrap'));
await until('the choice on disk', () => read(dataFile).active === read(dataFile).profiles[0].id);
assert.deepStrictEqual(app.errors, []);
await stop(app);
step('locked from the start; another profile can still be opened');

/* ───────── "Start minimized": every start, in the tray or on the taskbar ───────── */
async function startWith(window, settings, args) {
  const file = read(settingsFile);
  Object.assign(file.settings, settings);
  Object.assign(file.window ||= {}, window);
  fs.writeFileSync(settingsFile, JSON.stringify(file));
  const running = await start(exe, args);
  await sleep(4000);
  return { ...running, shows: windowState(running.child.pid) };
}
let run = await startWith({ maximized: true }, { startMinimized: true, closeToTray: true });
assert.strictEqual(run.shows, 'none', 'should be in the tray only');
const again = spawn(exe, [], { stdio: 'ignore' });
await until('the second start to hand over', () => !alive(again));
await until('the window to appear', () => !['none', 'missing'].includes(windowState(run.child.pid)));
assert.strictEqual(windowState(run.child.pid), 'maximized', 'it was maximized last time');
await stop(run);
step('start minimized: in the tray; opening it again shows the window as it was');
run = await startWith({ maximized: false }, { startMinimized: true, closeToTray: false });
assert.strictEqual(run.shows, 'minimized', 'should be on the taskbar');
await stop(run);
step('start minimized with the tray off: on the taskbar');
run = await startWith({ maximized: false }, { startMinimized: false, closeToTray: true }, ['--hidden']);
assert.strictEqual(run.shows, 'normal', 'unticked means a normal start, also from the start-up entry 2.0 made');
await stop(run);
step('unticked: starts normally');

/* ───────── pinned to the taskbar ───────── */
console.log('.. pinning to the taskbar');
// The only way a program can pin on Windows 11 is a company policy; it is taken away again so that the pin is an ordinary one.
const layout = path.join(os.tmpdir(), 'tr-pin.xml');
fs.writeFileSync(layout, `<?xml version="1.0" encoding="utf-8"?>
<LayoutModificationTemplate xmlns="http://schemas.microsoft.com/Start/2014/LayoutModification" xmlns:defaultlayout="http://schemas.microsoft.com/Start/2014/FullDefaultLayout" xmlns:start="http://schemas.microsoft.com/Start/2014/StartLayout" xmlns:taskbar="http://schemas.microsoft.com/Start/2014/TaskbarLayout" Version="1">
  <CustomTaskbarLayoutCollection PinListPlacement="Replace"><defaultlayout:TaskbarLayout><taskbar:TaskbarPinList>
    <taskbar:DesktopApp DesktopApplicationLinkPath="${startMenuLink}"/>
  </taskbar:TaskbarPinList></defaultlayout:TaskbarLayout></CustomTaskbarLayoutCollection>
</LayoutModificationTemplate>`);
const EXPLORER = 'HKCU:\\Software\\Policies\\Microsoft\\Windows\\Explorer';
ps(`New-Item '${EXPLORER}' -Force | Out-Null
  New-ItemProperty '${EXPLORER}' -Name StartLayoutFile -Value '${layout}' -PropertyType ExpandString -Force | Out-Null
  New-ItemProperty '${EXPLORER}' -Name LockedStartLayout -Value 1 -PropertyType DWord -Force | Out-Null`);
restartExplorer();
ps(`Remove-ItemProperty '${EXPLORER}' -Name StartLayoutFile, LockedStartLayout`);
const pinnedLink = path.join(process.env.APPDATA, 'Microsoft\\Internet Explorer\\Quick Launch\\User Pinned\\TaskBar\\Task Reminder.lnk');
await until('the pin', () => fs.existsSync(pinnedLink));
await taskbarIs('system');
app = await start(exe);
({ page } = app);
await until('the window', () => page.isVisible('.wrap'));
const pinned = [...links, pinnedLink];
for (const theme of ['pink', 'sky', 'white', 'system', 'purple']) {
  await choose(page, theme);
  await linksAre(theme, pinned); await taskbarIs(theme);
  taskbarPicture(`pinned-${theme}`);
}
await stop(app);
await taskbarIs('purple'); taskbarPicture('pinned-closed');
ps("(New-Object -ComObject Shell.Application).MinimizeAll()"); await sleep(3000); screenPicture('desktop-purple');
assert.strictEqual(linkIcon(chosen).toLowerCase(), shellIcon.toLowerCase(), 'a shortcut with its own icon was changed');
step('a pinned taskbar icon follows the theme, and keeps it after the app is closed');
fs.rmSync(chosen); fs.rmSync(other);

/* ───────── installing again and uninstalling leave the two files alone ───────── */
const before = [fs.readFileSync(dataFile, 'utf8'), fs.readFileSync(settingsFile, 'utf8')];
const same = () => { assert.strictEqual(fs.readFileSync(dataFile, 'utf8'), before[0]); assert.strictEqual(fs.readFileSync(settingsFile, 'utf8'), before[1]); };
console.log('.. installing again');
assert.strictEqual(spawnSync(setup, ['/S']).status, 0);
same(); step('installing over it keeps both files');

/* ───────── the offline installer, on a PC that already has the Microsoft component ───────── */
const componentVersion = () => ps(`foreach ($k in 'HKLM:\\SOFTWARE\\WOW6432Node', 'HKCU:\\SOFTWARE') { (Get-ItemProperty "$k\\Microsoft\\EdgeUpdate\\Clients\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" -ErrorAction SilentlyContinue).pv }`);
const unpacked = path.join(os.tmpdir(), 'MicrosoftEdgeWebView2RuntimeInstaller.exe'); // only written if the installer is going to run it
fs.rmSync(unpacked, { force: true });
const had = componentVersion();
assert(had, 'this test machine was expected to have WebView2');
console.log('offline installer', size(offlineSetup), '— WebView2 already here:', had);
assert(fs.statSync(offlineSetup).size > 50 * 1048576, 'the offline installer does not carry the component');
assert.strictEqual(spawnSync(offlineSetup, ['/S']).status, 0, 'offline installer failed');
assert(!fs.existsSync(unpacked), 'it unpacked the component installer although the component is there');
assert.strictEqual(componentVersion(), had);
assert(fs.existsSync(exe));
assert(regValue('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Task Reminder', 'DisplayVersion').includes(version));
same(); step('the offline installer goes over the normal one: one app, files kept, component not installed again');

/* ───────── uninstall, then the .exe alone in another folder (no installer, no Start menu entry) ───────── */
const portable = fs.mkdtempSync(path.join(os.tmpdir(), 'tr portable مجلد-'));
const lone = path.join(portable, 'Task-Reminder.exe');
fs.copyFileSync(exe, lone);
assert.strictEqual(spawnSync(path.join(installDir, 'uninstall.exe'), ['/S']).status, 0);
await until('the program to be removed', () => !fs.existsSync(exe), 60000);
same(); step('uninstalling keeps both files');
for (const file of [...links, pinnedLink]) await until('the shortcut to be removed: ' + file, () => !fs.existsSync(file));
step('uninstalling removes the shortcuts, also with a theme’s icon on them');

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
