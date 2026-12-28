import '../chatgpt.js';
import { dateValue, label, profile, settings, unique } from './model.js';

const { route } = globalThis.ChatGPTAdapter;
const projectId = /^g-p-[a-f0-9]{16,64}$/;
const localId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const messageId = /^[a-zA-Z0-9_-]{1,100}$/;
const record = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const seconds = value => typeof value === 'number' ? dateValue(value * 1000) : null;
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

function branchStats(chat) {
  if (!record(chat.mapping) || typeof chat.current_node !== 'string') return { count: null, duration: null };
  const visited = new Set();
  const visible = [];
  let key = chat.current_node;
  while (key !== null) {
    if (typeof key !== 'string' || visited.has(key) || !Object.hasOwn(chat.mapping, key)) return { count: null, duration: null };
    visited.add(key);
    const node = chat.mapping[key];
    if (!record(node) || !Object.hasOwn(node, 'parent')) return { count: null, duration: null };
    const message = node.message;
    if (visibleMessage(message)) visible.push(message);
    key = node.parent;
  }
  const first = seconds(visible.at(-1)?.create_time);
  const last = seconds(visible[0]?.create_time);
  return { count: visible.length, duration: first && last && last >= first ? last - first : null };
}

function visibleMessage(message) {
  return ['user', 'assistant'].includes(message?.author?.role) &&
    message.metadata?.is_visually_hidden_from_conversation !== true && !message.author.name &&
    (!message.recipient || message.recipient === 'all');
}

export function extractArchive(input) {
  if (!Array.isArray(input)) throw new Error('Choose a ChatGPT conversations JSON file.');
  const chats = [];
  const projects = new Set();
  for (const item of input) {
    if (!record(item) || !record(item.mapping)) continue;
    const id = item.conversation_id ?? item.id;
    if (typeof id !== 'string' || !localId.test(id.toLowerCase())) continue;
    const project = typeof item.gizmo_id === 'string' && projectId.test(item.gizmo_id) ? item.gizmo_id : null;
    const target = route(project ? `/g/${project}/c/${id}` : `/c/${id}`);
    if (project) projects.add(project);
    else if (Object.hasOwn(item, 'gizmo_id') && item.gizmo_id === null) target.project = null;
    const times = Object.create(null);
    for (const node of Object.values(item.mapping)) {
      const message = node?.message;
      const time = seconds(message?.create_time);
      if (visibleMessage(message) && typeof message.id === 'string' && messageId.test(message.id) && time) times[message.id] = time;
    }
    chats.push({ ...target, title: label(item.title, 300), created: seconds(item.create_time),
      modified: seconds(item.update_time), ...branchStats(item), times });
  }
  if (!chats.length) throw new Error('No supported ChatGPT conversation records were found in this file.');
  return { chats, projects: [...projects].map(id => [id, null]) };
}

export function backup(data) {
  return { format: 'chatgpt-organiser', version: 1, profile: data };
}

export function restore(input) {
  if (input?.format !== 'chatgpt-organiser' || input.version !== 1 || input.profile?.provider !== 'chatgpt') {
    throw new Error('Unsupported organiser backup format or version.');
  }
  const source = input.profile;
  if (!Array.isArray(source.states) || !Array.isArray(source.folders) || !record(source.chats) || !record(source.projects)) {
    throw new Error('The backup is missing required profile data.');
  }
  const result = profile(source.name);
  result.settings = settings(source.settings ?? {});
  for (const [key, value] of Object.entries(source.projects)) {
    if (!projectId.test(key)) throw new Error('Invalid Project identifier in backup.');
    result.projects[key] = label(value, 300) || null;
  }
  const stateNames = new Set();
  const states = new Set();
  result.states = source.states.map(entry => {
    const id = entry?.id;
    const name = label(entry?.name);
    if (typeof id !== 'string' || (!localId.test(id) && !['active', 'pending', 'done', 'reference'].includes(id)) ||
        states.has(id) || !name || stateNames.has(name.toLowerCase())) throw new Error('Invalid or duplicate state in backup.');
    states.add(id);
    stateNames.add(name.toLowerCase());
    return { id, name };
  });
  const folders = new Map();
  const siblingNames = new Set();
  result.folders = source.folders.map(entry => {
    const { id, parent, project } = entry || {};
    const name = label(entry?.name);
    const sibling = JSON.stringify([project, parent, name.toLowerCase()]);
    if (typeof id !== 'string' || !localId.test(id) || folders.has(id) || !name || siblingNames.has(sibling) ||
        project !== null && !Object.hasOwn(result.projects, project) || parent !== null && !localId.test(parent)) {
      throw new Error('Invalid or duplicate folder in backup.');
    }
    const folder = { id, parent, project, name };
    siblingNames.add(sibling);
    folders.set(id, folder);
    return folder;
  });
  const checked = new Set();
  for (const folder of result.folders) {
    const visited = new Set();
    for (let next = folder; next && !checked.has(next.id); next = folders.get(next.parent)) {
      if (visited.has(next.id) || (next.parent && folders.get(next.parent)?.project !== folder.project)) {
        throw new Error('Invalid folder hierarchy in backup.');
      }
      visited.add(next.id);
    }
    for (const id of visited) checked.add(id);
  }
  for (const [key, value] of Object.entries(source.chats)) {
    const target = typeof value?.path === 'string' && route(value.path);
    if (!target?.id || target.id !== key || value.id !== key || (target.project && target.project !== value.project) ||
        (value.project != null && !Object.hasOwn(result.projects, value.project))) {
      throw new Error('Invalid conversation identifier, link or Project in backup.');
    }
    const times = Object.create(null);
    if (record(value.times)) {
      for (const [id, time] of Object.entries(value.times)) if (messageId.test(id) && dateValue(time)) times[id] = time;
    }
    if (value.state != null && !states.has(value.state) ||
        value.folder != null && folders.get(value.folder)?.project !== (value.project ?? null)) {
      throw new Error('Invalid conversation folder or state in backup.');
    }
    result.chats[key] = { ...target, title: label(value.title, 300) || null,
      ...(Object.hasOwn(value, 'project') ? { project: value.project } : {}),
      projectSource: value.projectSource === 'page' ? 'page' : 'export',
      projectSeenAt: dateValue(value.projectSeenAt), created: dateValue(value.created), modified: dateValue(value.modified),
      count: count(value.count), duration: value.duration === 0 ? 0 : dateValue(value.duration), times, starred: value.starred === true,
      tags: Array.isArray(value.tags) ? unique(value.tags.map(tag => label(tag, 50)).filter(Boolean)).slice(0, 100) : [],
      state: value.state ?? null, folder: value.folder ?? null, summary: label(value.summary, 500) };
  }
  return result;
}
