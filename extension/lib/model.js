export const columns = {
  title: 'Title', project: 'Project', folder: 'Folder', created: 'Created',
  modified: 'Last modified', starred: 'Starred', tags: 'Tags', state: 'State',
  count: 'Messages', duration: 'Length', summary: 'Summary'
};
export const defaultColumns = ['title', 'project', 'folder', 'starred', 'tags', 'state', 'modified'];
const defaults = ['Active', 'Pending', 'Done', 'Reference'];
const own = (object, key) => Object.hasOwn(object, key);
export const label = (value, max = 80) => typeof value === 'string' ? value.trim().slice(0, max) : '';
export const unique = values => [...new Set(values)];
export const dateValue = value => typeof value === 'number' && value > 0 && value <= 8.64e15 ? value : null;
export const folderProject = chat => chat.project ?? null;

export function profile(name) {
  if (!label(name)) throw new Error('Enter a profile name.');
  return {
    id: crypto.randomUUID(), provider: 'chatgpt', name: label(name), revision: 0,
    chats: {}, projects: {}, folders: [], states: defaults.map(name => ({ id: name.toLowerCase(), name })),
    settings: { columns: defaultColumns, time: 'local', showTimes: true }
  };
}

export function settings(input) {
  if (!Array.isArray(input.columns) || !['local', 'iso', 'relative'].includes(input.time)) {
    throw new Error('Invalid display settings.');
  }
  return { columns: unique(['title', ...input.columns.filter(key => own(columns, key))]),
    time: input.time, showTimes: input.showTimes === true };
}

function mergeObservation(data, row, source) {
  const chat = data.chats[row.id] ??= { id: row.id, starred: false, tags: [], state: null, folder: null, summary: '' };
  const olderArchive = source === 'export' && (chat.modified ?? 0) > (row.modified ?? 0);
  if (row.title && (!olderArchive || !chat.title)) chat.title = row.title;
  const projectAccepted = own(row, 'project') && (!olderArchive || !own(chat, 'project')) &&
    (source === 'page' || chat.projectSource !== 'page' || (row.modified ?? 0) > (chat.modified ?? 0) && chat.projectSeenAt < row.modified);
  if (projectAccepted) {
    chat.project = row.project;
    chat.projectSource = source;
    chat.projectSeenAt = source === 'page' ? Date.now() : undefined;
    if (chat.folder && data.folders.find(folder => folder.id === chat.folder)?.project !== folderProject(chat)) chat.folder = null;
  }
  if (!chat.path || projectAccepted || !chat.project && source === 'page') chat.path = row.path;
  if (source !== 'export') return;
  chat.created ??= row.created;
  if (!olderArchive) {
    chat.modified = row.modified ?? chat.modified;
    chat.count = row.count;
    chat.duration = row.duration;
  }
  if (Object.keys(row.times).length) {
    chat.times = olderArchive ? { ...row.times, ...chat.times } : { ...chat.times, ...row.times };
  }
}

function editChats(data, change) {
  const ids = unique(change.ids);
  if (!ids.length) throw new Error('Select at least one conversation.');
  const chats = ids.map(id => own(data.chats, id) ? data.chats[id] : null);
  if (chats.includes(null)) throw new Error('A selected conversation is unavailable.');
  const { field, value } = change;
  if (field === 'folder') {
    const folder = data.folders.find(folder => folder.id === value);
    if (value !== null && (!folder || chats.some(chat => folderProject(chat) !== folder.project))) {
      throw new Error('Choose conversations from the same Project as the folder.');
    }
  }
  if (field === 'state' && value !== null && !data.states.some(state => state.id === value)) {
    throw new Error('Choose an existing state.');
  }
  const tags = ['addTags', 'removeTags'].includes(field) && Array.isArray(value) ?
    unique(value.map(tag => label(tag, 50)).filter(Boolean)) : [];
  for (const chat of chats) {
    switch (field) {
      case 'folder': case 'state': chat[field] = value; break;
      case 'starred': chat.starred = value === true; break;
      case 'summary':
        if (chats.length !== 1) throw new Error('Select one conversation to edit its summary.');
        chat.summary = label(value, 500);
        break;
      case 'addTags':
        if (unique([...chat.tags, ...tags]).length > 100) throw new Error('A conversation can have up to 100 tags.');
        chat.tags = unique([...chat.tags, ...tags]);
        break;
      case 'removeTags': chat.tags = chat.tags.filter(tag => !tags.includes(tag)); break;
      default: throw new Error('Unsupported conversation edit.');
    }
  }
}

function editFolder(data, change) {
  const item = data.folders.find(folder => folder.id === change.id);
  if (change.action !== 'create' && !item) throw new Error('Choose an existing folder.');
  if (change.action === 'delete') {
    for (const child of data.folders) if (child.parent === item.id) child.parent = item.parent;
    for (const chat of Object.values(data.chats)) if (chat.folder === item.id) chat.folder = item.parent;
    data.folders = data.folders.filter(folder => folder.id !== item.id);
    return;
  }
  if (change.action === 'reorder') {
    const siblings = data.folders.filter(folder => folder.project === item.project && folder.parent === item.parent);
    const other = siblings[siblings.indexOf(item) + Math.sign(change.direction)];
    if (other) {
      const first = data.folders.indexOf(item);
      const second = data.folders.indexOf(other);
      [data.folders[first], data.folders[second]] = [data.folders[second], data.folders[first]];
    }
    return;
  }
  if (!['create', 'update'].includes(change.action)) throw new Error('Unsupported folder edit.');
  const project = item ? item.project : change.project ?? null;
  if (project !== null && !own(data.projects, project)) throw new Error('Choose a known native Project.');
  const parent = change.parent ?? null;
  const byId = new Map(data.folders.map(folder => [folder.id, folder]));
  for (let next = parent; next; next = byId.get(next).parent) {
    if (next === item?.id || byId.get(next)?.project !== project || !byId.has(next)) {
      throw new Error('Choose a parent in the same Project outside this folder.');
    }
  }
  const name = label(change.name);
  if (!name) throw new Error('Enter a folder name.');
  if (data.folders.some(folder => folder.id !== item?.id && folder.project === project &&
    folder.parent === parent && folder.name.toLowerCase() === name.toLowerCase())) {
    throw new Error('A sibling folder already has that name.');
  }
  if (item) Object.assign(item, { name, parent });
  else data.folders.push({ id: crypto.randomUUID(), name, parent, project });
}

export function apply(data, change) {
  switch (change.type) {
    case 'capture': case 'enrich':
      for (const [id, name] of change.projects) data.projects[id] = name || data.projects[id] || null;
      for (const chat of change.chats) {
        if (chat.project && !own(data.projects, chat.project)) data.projects[chat.project] = null;
        mergeObservation(data, chat, change.type === 'capture' ? 'page' : 'export');
      }
      break;
    case 'chats': editChats(data, change); break;
    case 'folder': editFolder(data, change); break;
    case 'settings': data.settings = settings(change.value); break;
    case 'state': {
      const existing = data.states.find(state => state.id === change.id);
      if (change.id && !existing) throw new Error('Choose an existing state.');
      if (change.remove) {
        if (!existing) throw new Error('Choose a state to delete.');
        data.states = data.states.filter(state => state !== existing);
        for (const chat of Object.values(data.chats)) if (chat.state === existing.id) chat.state = null;
        break;
      }
      const name = label(change.name);
      if (!name || data.states.some(state => state !== existing && state.name.toLowerCase() === name.toLowerCase())) {
        throw new Error('Enter a unique state name.');
      }
      if (existing) existing.name = name;
      else data.states.push({ id: crypto.randomUUID(), name });
      break;
    }
    default: throw new Error('Unsupported update.');
  }
  data.revision += 1;
  return data;
}
