import './chatgpt.js';
import { apply, profile } from './lib/model.js';
import { backup, restore } from './lib/archive.js';
import { loadProfiles, saveProfile } from './lib/storage.js';

const { origin, route } = globalThis.ChatGPTAdapter;
const managerURL = chrome.runtime.getURL('manager/index.html');
let cache;
let writes = Promise.resolve();

async function profiles() {
  cache ??= loadProfiles().then(items => new Map(items.map(item => [item.id, item]))).catch(error => {
    cache = null;
    throw error;
  });
  return cache;
}

async function persist(data) {
  const all = await profiles();
  await saveProfile(data);
  all.set(data.id, data);
  return data;
}

function profileView(data) {
  const chats = Object.fromEntries(Object.entries(data.chats).map(([id, { times, ...chat }]) => [id, chat]));
  return { ...data, chats };
}

function topMessage(tab, message) {
  return chrome.tabs.sendMessage(tab, message, { frameId: 0 });
}

function pageSender(sender) {
  return sender.frameId === 0 && sender.tab && sender.url?.startsWith(`${origin}/`);
}

async function manager(message, sender) {
  const [url, fragment = ''] = (sender.url || '').split('#');
  const [token, sourceTab] = fragment.split('/');
  if (!sender.tab || sender.frameId !== 0 || url !== managerURL || !token || token !== message.token || !/^\d+$/.test(sourceTab ?? '')) {
    throw new Error('Open the organiser from a ChatGPT tab.');
  }
  const tab = Number(sourceTab);
  const action = message.action;
  const context = await topMessage(tab, { kind: 'context', token, snapshot: action === 'capture' || action === 'load' });
  if (!context) throw new Error('This organiser session has ended. Reopen it in ChatGPT.');
  if (action === 'close') {
    await topMessage(tab, { kind: 'close', token });
    await chrome.tabs.remove(sender.tab.id);
    return null;
  }
  if (action === 'navigate') {
    const target = route(message.path);
    if (!target?.id) throw new Error('Choose a native ChatGPT conversation.');
    await chrome.tabs.update(tab, { url: origin + target.path, active: true });
    await chrome.tabs.remove(sender.tab.id);
    return null;
  }
  const all = await profiles();
  if (action === 'load') {
    return { profiles: [...all.values()].map(({ id, name }) => ({ id, name })), context };
  }
  if (action === 'create' || action === 'restore') {
    const data = action === 'create' ? profile(message.name) : restore(message.value);
    if ([...all.values()].some(item => item.name.toLowerCase() === data.name.toLowerCase())) {
      if (action === 'create') throw new Error('That profile name already exists.');
      const base = data.name.slice(0, 60);
      let suffix = 1;
      while ([...all.values()].some(item => item.name.toLowerCase() === `${base} (restored ${suffix})`.toLowerCase())) suffix++;
      data.name = `${base} (restored ${suffix})`;
    }
    return profileView(await persist(data));
  }
  const data = all.get(message.id);
  if (!data) throw new Error('Choose a local profile.');
  if (action === 'read') return profileView(data);
  if (action === 'backup') return backup(data);
  const next = structuredClone(data);
  if (action === 'capture') {
    const updated = await persist(apply(next, { type: 'capture', ...context }));
    return { profile: profileView(updated), context };
  }
  if (action === 'enrich') return profileView(await persist(apply(next, { type: 'enrich', ...message.value })));
  if (action === 'edit') {
    if (!['chats', 'folder', 'settings', 'state'].includes(message.value?.type)) throw new Error('Unsupported edit.');
    return profileView(await persist(apply(next, message.value)));
  }
  throw new Error('Unsupported organiser action.');
}

chrome.action.onClicked.addListener(tab => {
  if (tab.id !== undefined) topMessage(tab.id, { kind: 'open' }).catch(() => {});
});

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return false;
  let task;
  if (message?.kind === 'decoration' && pageSender(sender)) {
    task = (async () => {
      const current = route(message.href);
      if (!current?.id) return null;
      const matches = [...(await profiles()).values()].filter(item => Object.hasOwn(item.chats, current.id));
      if (matches.length !== 1) return null;
      const { chats, settings, states } = matches[0];
      const chat = chats[current.id];
      return { starred: chat.starred, state: states.find(state => state.id === chat.state)?.name,
        times: chat.times, time: settings.time, showTimes: settings.showTimes };
    })();
  } else if (message?.kind === 'open-window' && pageSender(sender)) {
    task = (async () => {
      const tab = sender.tab.id;
      const allowed = await topMessage(tab, { kind: 'context', token: message.token });
      if (!allowed) throw new Error('This organiser session has ended.');
      if (Number.isInteger(message.windowId)) {
        try { return (await chrome.windows.update(message.windowId, { focused: true })).id; }
        catch { /* A closed window can be reopened. */ }
      }
      const window = await chrome.windows.create({
        url: `${managerURL}#${message.token}/${tab}`, type: 'popup', width: 1200, height: 820, focused: true
      });
      return window.id;
    })();
  } else if (message?.kind === 'manager') {
    task = writes.then(() => manager(message, sender));
    writes = task.catch(() => {});
  } else return false;
  task.then(value => reply({ value }), error => reply({ error: error.message || 'Local organiser operation failed.' }));
  return true;
});
