// Presses the real update button, after a release has been published: a copy built with a low version number
// must find that release, replace itself with it and start again, leaving the two files as they were.
// Run by .github/workflows/release.yml on a throwaway Windows machine.
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import { chromium } from 'playwright-core';

const version = JSON.parse(fs.readFileSync('package.json')).version;
const PORT = 9222;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const sha = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const ps = script => execFileSync('powershell', ['-NoProfile', '-Command', script + '\nexit 0'], { encoding: 'utf8' }).trim();
const running = () => ps('(Get-Process Task-Reminder -ErrorAction SilentlyContinue).Id').split(/\s+/).filter(Boolean).map(Number);

let finished = false;
process.on('exit', code => { if (!finished && !code) { console.log('FAILED: the test stopped before its end'); process.exitCode = 1; } });

async function until(what, test, ms = 60000) {
  const end = Date.now() + ms;
  for (;;) {
    try { const v = await test(); if (v) return v; } catch (e) { /* not yet */ }
    if (Date.now() > end) throw new Error('timed out waiting for ' + what);
    await sleep(500);
  }
}
async function connect() {
  await until('the web engine', async () => (await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok, 90000);
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
  const page = await until('the window', () => browser.contexts()[0].pages().find(p => p.url().includes('tauri.localhost')));
  await page.waitForSelector('#chips button');
  await page.click('#btnSettings');
  return { browser, page };
}

const POLICY = 'HKLM\\Software\\Policies\\Microsoft\\Edge\\WebView2\\AdditionalBrowserArguments';
assert.strictEqual(spawnSync('reg', ['add', POLICY, '/v', 'Task-Reminder.exe', '/t', 'REG_SZ', '/d', `--remote-debugging-port=${PORT}`, '/f']).status, 0);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tr-update-'));
const exe = path.join(dir, 'Task-Reminder.exe');
fs.copyFileSync('src-tauri/target/release/Task-Reminder.exe', exe);
const before = sha(exe);
const released = sha('released/Task-Reminder.exe');

const first = spawn(exe, [], { stdio: 'ignore' });
let { page } = await connect();
await page.fill('#dndH', '2');
await page.click('#dndStart');
await page.click('#settingsForm .primary');
await page.fill('#title', 'Still here after the update');
await page.click('#addForm button[type=submit]');
const dataFile = path.join(dir, 'Task-Reminder-data.json');
await until('the task on disk', () => fs.readFileSync(dataFile, 'utf8').includes('Still here after the update'));
await page.click('#btnSettings');

await until(`the program to offer ${version}`, async () => {
  if (await page.isEnabled('#btnUpdate')) await page.click('#btnUpdate');
  await page.waitForFunction(() => !document.querySelector('#btnUpdate').disabled);
  const said = await page.textContent('#updateStatus');
  console.log('it says:', said);
  if (said.includes(`Version ${version} is available`)) return true;
  await sleep(20000); // GitHub limits how often one address may ask
  return false;
}, 300000);
assert((await page.locator('#nextNotes li').count()) > 0, 'the release says nothing about what is new');
await page.click('#btnUpdate');

await until('the new program to start', () => { const ids = running(); return ids.length === 1 && ids[0] !== first.pid; }, 120000);
assert.notStrictEqual(sha(exe), before);
assert.strictEqual(sha(exe), released, 'the program on disk is not the released one');
({ page } = await connect());
await until(`version ${version} on screen`, async () => (await page.textContent('#updateStatus')).includes(version));
assert(await page.isChecked('#dndSwitch'), 'the settings were lost');
assert(fs.readFileSync(dataFile, 'utf8').includes('Still here after the update'), 'the data was lost');
console.log(`ok - updated itself to ${version} and started again, data and settings kept`);
spawnSync('taskkill', ['/im', 'Task-Reminder.exe', '/t', '/f']);
finished = true;
process.exit(0);
