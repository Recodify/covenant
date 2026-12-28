import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, globSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const extension = fileURLToPath(new URL('../extension/', import.meta.url));
const fixture = await readFile(new URL('fixtures/chatgpt.html', import.meta.url));
const archive = fileURLToPath(new URL('fixtures/conversations.json', import.meta.url));
const origin = 'https://chatgpt.com';
const first = '/c/12345678-1234-1234-1234-123456789abc';
const project = 'g-p-0123456789abcdef0123456789abcdef';
const chromium = process.env.CHROMIUM_BIN || globSync(join(homedir(), '.cache/ms-playwright/chromium-*/chrome-linux64/chrome')).sort().at(-1) ||
  ['/usr/bin/chromium', '/usr/bin/chromium-browser'].find(existsSync);

async function eventually(check, message) {
  const deadline = Date.now() + 10000;
  let error;
  while (Date.now() < deadline) {
    try {
      const result = await check();
      if (result) return result;
    } catch (failure) { error = failure; }
    await delay(80);
  }
  throw new Error(message, { cause: error });
}

async function connect(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  const pending = new Map();
  let sequence = 0;
  const listeners = new Map();
  socket.addEventListener('message', event => {
    const packet = JSON.parse(event.data);
    if (packet.id) {
      const waiter = pending.get(packet.id);
      pending.delete(packet.id);
      if (packet.error) waiter.reject(new Error(packet.error.message));
      else waiter.resolve(packet.result);
    } else {
      listeners.get(packet.method)?.(packet.params, packet.sessionId);
    }
  });
  socket.addEventListener('close', () => {
    for (const waiter of pending.values()) waiter.reject(new Error('Chromium connection closed.'));
    pending.clear();
  });
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params, sessionId }));
  });
  return { send, listeners, close: () => socket.close() };
}

async function fixtureBrowser(t, directory, { strictStyles = false, nativeTimes = true } = {}) {
  const body = nativeTimes ? fixture : Buffer.from(fixture.toString().replace(/ data-message-created-at="[^"]+"/g, ''));
  await rm(join(directory, 'DevToolsActivePort'), { force: true });
  const child = spawn(chromium, [
    '--headless=new', '--disable-gpu', '--disable-background-networking', '--disable-sync',
    '--no-first-run', '--no-default-browser-check', '--no-proxy-server',
    '--host-resolver-rules=MAP chatgpt.com ~NOTFOUND', '--remote-debugging-port=0',
    `--user-data-dir=${directory}`, `--disable-extensions-except=${extension}`, `--load-extension=${extension}`,
    '--window-size=1320,920', ...(process.env.FIXTURE_CHROMIUM_NO_SANDBOX === '1' ? ['--no-sandbox'] : []), 'about:blank'
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  let logs = '';
  child.stderr.on('data', chunk => { logs = (logs + chunk).slice(-16000); });
  const exited = new Promise(resolve => child.once('exit', resolve));
  let cdp;
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    cdp?.close();
    child.kill();
    await exited;
  };
  t.after(stop);
  const address = await eventually(async () => {
    const [port, path] = (await readFile(join(directory, 'DevToolsActivePort'), 'utf8')).trim().split('\n');
    return path && `ws://127.0.0.1:${port}${path}`;
  }, 'Chromium did not start').catch(error => { throw new Error(logs || error.message, { cause: error }); });
  try { cdp = await connect(address); }
  catch (error) { throw new Error(logs || error.message, { cause: error }); }
  const targets = async () => (await cdp.send('Target.getTargets')).targetInfos;
  const attach = async targetId => {
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    return (method, params) => cdp.send(method, params, sessionId);
  };
  const blank = (await targets()).find(target => target.type === 'page');
  const page = await attach(blank.targetId);
  cdp.listeners.set('Fetch.requestPaused', ({ requestId }) => {
    page('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [
      { name: 'content-type', value: 'text/html; charset=utf-8' },
      ...(strictStyles ? [{ name: 'content-security-policy', value: "style-src 'none'" }] : [])
    ], body: body.toString('base64') }).catch(() => {});
  });
  await page('Fetch.enable', { patterns: [{ urlPattern: `${origin}/*`, resourceType: 'Document' }] });
  await page('Page.navigate', { url: origin + first });
  return { stop, page, targets, attach, send: cdp.send };
}

async function execute(session, expression) {
  const { result, exceptionDetails } = await session('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
  return result.value;
}

async function click(session, selector) {
  await execute(session, `document.querySelector(${JSON.stringify(selector)}).click()`);
}

async function change(session, selector, value) {
  await execute(session, `(() => {
    const control = document.querySelector(${JSON.stringify(selector)});
    control.value = ${JSON.stringify(value)};
    control.dispatchEvent(new Event('input', { bubbles: true }));
    control.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
}

async function openManager(browser) {
  const point = await eventually(() => execute(browser.page, `(() => {
    const launcher = document.querySelector('[data-chatgpt-organiser-launcher]');
    const box = launcher?.getBoundingClientRect();
    if (!box?.width) return null;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    return document.elementFromPoint(x, y) === launcher ? { x, y } : null;
  })()`), 'Native launcher did not become clickable');
  await browser.page('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point });
  await browser.page('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point });
  const target = await eventually(async () => (await browser.targets()).find(target =>
    target.type === 'page' && target.url.includes('/manager/index.html#')), 'Extension manager window did not appear').catch(async error => {
    const targets = (await browser.targets()).map(target => [target.type, target.url.split('#')[0]]);
    throw new Error(`${error.message}. Targets: ${JSON.stringify(targets)}`, { cause: error });
  });
  return { manager: await browser.attach(target.targetId) };
}

async function textIncludes(session, selector, expected) {
  return eventually(() => execute(session, `document.querySelector(${JSON.stringify(selector)})?.textContent.includes(${JSON.stringify(expected)})`),
    `${selector} did not contain "${expected}"`);
}

async function upload(session, selector, file) {
  const { root } = await session('DOM.getDocument');
  const { nodeId } = await session('DOM.querySelector', { nodeId: root.nodeId, selector });
  await session('DOM.setFileInputFiles', { nodeId, files: [file] });
}

test('Chromium extension manages native fixture chats and restores backups and persists metadata across restarts', { timeout: 65000 }, async t => {
  assert.ok(chromium && existsSync(chromium), 'Set CHROMIUM_BIN to a Chromium executable that supports --load-extension.');
  const directory = await mkdtemp(join(tmpdir(), 'chatgpt-organiser-test-'));
  let browser;
  t.after(async () => {
    await browser?.stop();
    await rm(directory, { recursive: true, force: true, maxRetries: 5 });
  });
  browser = await fixtureBrowser(t, directory);
  await eventually(() => execute(browser.page, "document.querySelectorAll('article > div').length === 4"),
    'Expected one native timestamp and no timestamp for content-authored time elements');
  assert.equal(await execute(browser.page, "getComputedStyle(document.querySelector('#page-header')).pointerEvents"), 'none');
  let { manager } = await openManager(browser);
  await eventually(() => execute(manager, "document.activeElement.id === 'profile-input'"), 'Profile picker did not load');
  await change(manager, '#profile-input', 'Personal');
  await click(manager, '#create-profile button');
  await textIncludes(manager, '#profile-name', 'Personal');
  await click(manager, '#capture');
  await textIncludes(manager, '#range', '2 of 2');
  assert.equal(await execute(manager, "document.querySelector('tbody a').origin"), origin);
  await click(manager, '#new-folder');
  await change(manager, '#folder-project', project);
  await change(manager, '#folder-name', 'Transport');
  await click(manager, '#save-folder');
  await textIncludes(manager, '#folder-tree', 'Transport');
  await execute(manager, `(() => {
    const link = [...document.querySelectorAll('tbody a')].find(a => a.textContent === 'Rail options');
    const folder = [...document.querySelectorAll('#folder-tree button')].find(button => button.textContent === 'Transport');
    const dataTransfer = new DataTransfer();
    for (const [node, kind] of [[link, 'dragstart'], [folder, 'dragover'], [folder, 'drop'], [link, 'dragend']]) {
      node.dispatchEvent(new DragEvent(kind, { bubbles: true, cancelable: true, dataTransfer }));
    }
  })()`);
  await textIncludes(manager, '#notice', 'Moved 1 conversation');
  await change(manager, '#search', 'Trip');
  await click(manager, 'tbody input[type="checkbox"]');
  await change(manager, '#bulk-action', 'state');
  await change(manager, '#bulk-value select', 'pending');
  await click(manager, '#apply-bulk');
  await textIncludes(manager, 'tbody', 'Pending');
  await change(manager, '#bulk-action', 'addTags');
  await change(manager, '#bulk-value input', 'travel, summer');
  await click(manager, '#apply-bulk');
  await textIncludes(manager, 'tbody', 'travel, summer');
  await click(manager, 'tbody button.star');
  await eventually(() => execute(manager, "document.querySelector('tbody button.star').getAttribute('aria-pressed') === 'true'"),
    'Star did not persist');
  await click(manager, '#preferences');
  await upload(manager, '#enrich', archive);
  await textIncludes(manager, '#notice', 'Imported metadata for 1');
  await click(manager, '#columns input[value="count"]');
  await textIncludes(manager, 'td[data-column="count"]', '2');
  await click(manager, '#columns input[value="duration"]');
  await textIncludes(manager, 'td[data-column="duration"]', '10');
  await change(manager, '#time-mode', 'iso');
  await click(manager, '#close');
  await eventually(() => execute(browser.page, "document.querySelectorAll('article > div').length === 5"), 'Imported message timestamp did not appear');
  await execute(browser.page, 'document.querySelector("#spa").click()');
  await eventually(() => execute(browser.page, 'location.pathname.startsWith("/c/3456789a") && !document.querySelector("article")'),
    'SPA fixture did not navigate');
  await eventually(() => execute(browser.page, `
    !document.querySelector('#page-header') &&
    document.querySelector('[data-chatgpt-organiser-launcher]')?.dataset.placement === 'page'
  `), 'Organise disappeared when the native header was removed during navigation');
  ({ manager } = await openManager(browser));
  await textIncludes(manager, '#profile-list', 'Personal');
  await click(manager, '#profile-list button');
  await textIncludes(manager, '#range', '2 of 2');
  await click(manager, '#capture');
  await textIncludes(manager, '#range', '3 of 3');
  await textIncludes(manager, 'tbody', 'Lazy history chat');
  await textIncludes(manager, 'tbody', 'Pending');
  await textIncludes(manager, 'tbody', 'Transport');
  await click(manager, '#preferences');
  await browser.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: directory });
  await click(manager, '#backup');
  const backupFile = join(directory, 'chatgpt-organiser-v1.json');
  const backup = await eventually(async () => JSON.parse(await readFile(backupFile, 'utf8')), 'Backup did not download');
  assert.equal(backup.profile.chats[first.split('/').at(-1)].state, 'pending');
  assert.doesNotMatch(JSON.stringify(backup), /PRIVATE FIXTURE CONTENT/);
  await click(manager, '#switch');
  await upload(manager, '#restore', backupFile);
  await textIncludes(manager, '#profile-name', 'Personal (restored 1)');
  await textIncludes(manager, 'tbody', 'Pending');
  await click(manager, '#switch');
  await change(manager, '#profile-input', 'Work');
  await click(manager, '#create-profile button');
  await textIncludes(manager, '#range', '0 conversations');
  await click(manager, '#close');
  await browser.stop();
  browser = await fixtureBrowser(t, directory);
  await eventually(() => execute(browser.page, "document.querySelectorAll('article > div').length === 4"),
    'Restart did not restore per-profile suppression of ambiguous imported timestamps');
  ({ manager } = await openManager(browser));
  await textIncludes(manager, '#profile-list', 'Work');
  await execute(manager, "[...document.querySelectorAll('#profile-list button')].find(button => button.textContent === 'Personal').click()");
  await textIncludes(manager, 'tbody', 'Pending');
  await change(manager, '#state-filter', 'pending');
  await textIncludes(manager, '#range', '1 of 1');
  await change(manager, '#state-filter', '');
  await change(manager, '#search', 'Rail options');
  await click(manager, 'tbody a');
  await eventually(() => execute(browser.page, `location.pathname === '/g/${project}-travel/c/23456789-1234-1234-1234-123456789abc'`),
    'The conversation link did not open in the top-level native ChatGPT tab');
});

test('Organise remounts after the page replaces or removes the launcher and works under strict styles', { timeout: 30000 }, async t => {
  assert.ok(chromium && existsSync(chromium), 'Set CHROMIUM_BIN to a Chromium executable that supports --load-extension.');
  const directory = await mkdtemp(join(tmpdir(), 'chatgpt-organiser-fallback-'));
  let browser;
  t.after(async () => {
    await browser?.stop();
    await rm(directory, { recursive: true, force: true, maxRetries: 5 });
  });
  browser = await fixtureBrowser(t, directory, { strictStyles: true, nativeTimes: false });
  const launcherSelector = '[data-chatgpt-organiser-launcher]';
  await eventually(() => execute(browser.page, `document.querySelector('${launcherSelector}')?.isConnected`),
    'Initial launcher did not mount');
  await execute(browser.page, `document.querySelector('${launcherSelector}').remove()`);
  await eventually(() => execute(browser.page, `document.querySelector('${launcherSelector}')?.parentElement.id === 'page-header'`),
    'The launcher was not restored after the page removed it');
  await execute(browser.page, `(() => {
    document.documentElement.className = 'dark';
    const original = document.querySelector('#page-header');
    const replacement = document.createElement('header');
    replacement.setAttribute('role', 'banner');
    original.replaceWith(replacement);
  })()`);
  await eventually(() => execute(browser.page, `document.querySelector('${launcherSelector}')?.parentElement.getAttribute('role') === 'banner'`),
    'The launcher was not moved to the replacement header');
  let { manager } = await openManager(browser);
  await eventually(() => execute(manager, "document.activeElement.id === 'profile-input' && !document.querySelector('#timestamp-hint').hidden"),
    'Manager could not access the original tab or show the missing timestamp hint');
  assert.equal(await execute(manager, 'getComputedStyle(document.documentElement).colorScheme'), 'dark');
  assert.equal(await execute(browser.page, "document.querySelectorAll('article > div').length"), 3);
  await change(manager, '#profile-input', 'Personal');
  await click(manager, '#create-profile button');
  await textIncludes(manager, '#profile-name', 'Personal');
  await click(manager, '#capture');
  await textIncludes(manager, '#range', '2 of 2');
  await click(manager, '#preferences');
  await upload(manager, '#enrich', archive);
  await textIncludes(manager, '#notice', 'Imported metadata for 1');
  await click(manager, '#close');
  await eventually(() => execute(browser.page, "document.querySelectorAll('article > div').length === 5"),
    'Imported authoritative timestamps did not render under the strict page policy');
  ({ manager } = await openManager(browser));
  await textIncludes(manager, '#profile-list', 'Personal');
  await click(manager, '#profile-list button');
  await change(manager, '#search', 'Rail options');
  await textIncludes(manager, 'tbody', 'Rail options');
  await click(manager, 'tbody a');
  await eventually(() => execute(browser.page, `location.pathname === '/g/${project}-travel/c/23456789-1234-1234-1234-123456789abc'`),
    'Manager did not open the conversation in the original ChatGPT tab');
});
