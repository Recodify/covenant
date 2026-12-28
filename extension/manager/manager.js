import '../lib/format.js';
import { extractArchive } from '../lib/archive.js';
import { columns, folderProject } from '../lib/model.js';

const { formatTime, formatDuration, unknown } = globalThis.OrganiserFormat;
const $ = id => document.getElementById(id);
const [token] = location.hash.slice(1).split('/');
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const perPage = 50;
const selected = new Set();
let data;
let currentContext;
let page = 0;
let sort = { field: 'title', direction: 1 };
let folderFilter = '';
let folderEdit;
let dragIds = [];
let busy = false;
let folderPaths = new Map();
let stateNames = new Map();

function el(tag, text, attrs = {}) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
}

function options(select, choices, fallback = '') {
  const previous = select.value || fallback;
  select.replaceChildren(...choices.map(([value, label]) => el('option', label, { value })));
  if (choices.some(([value]) => value === previous)) select.value = previous;
}

async function send(action, fields = {}) {
  const result = await chrome.runtime.sendMessage({ kind: 'manager', action, token, id: data?.id, ...fields });
  if (!result || result.error) throw new Error(result?.error || 'The organiser lost its connection to ChatGPT.');
  return result.value;
}

function notice(message, error = false) {
  $('notice').textContent = message || '';
  $('notice').dataset.error = String(error);
  $('notice').hidden = !message;
}

function run(work) {
  return async event => {
    event?.preventDefault();
    if (busy) return;
    busy = true;
    document.body.setAttribute('aria-busy', 'true');
    notice('');
    try { await work(event); }
    catch (error) { notice(error.message, true); }
    finally {
      busy = false;
      document.body.removeAttribute('aria-busy');
    }
  };
}

function projectName(project) {
  if (project === undefined) return unknown;
  if (project === null) return 'No Project';
  return data.projects[project] || `Project ${project.slice(-8)}`;
}

function projects() {
  return Object.keys(data.projects).sort((first, second) => collator.compare(projectName(first), projectName(second)))
    .map(id => [id, projectName(id)]);
}

function renderDiagnostics() {
  const context = currentContext;
  if (!context) return;
  const values = [
    ['Native route', context.current?.id ? 'Conversation' : context.current?.project ? 'Project' : 'Other'],
    ['Rendered chat links or current chat', String(context.chats.length)],
    ['Observed Projects', String(context.projects.length)],
    ['Rendered message identifiers', String(context.messageNodes)],
    ['Native timestamp fields', String(context.nativeTimestamps)],
    ['Message timestamps displayed', String(context.displayedTimestamps)],
    ['Navigation regions', String(context.navigationRegions)],
    ['Launcher', context.nativeLauncher === 'header' ? 'ChatGPT header' : context.nativeLauncher === 'page' ? 'Fixed page control' : 'Browser toolbar'],
    ['Local metadata read', context.decorationError ? 'Failed' : 'Ready']
  ];
  $('diagnostics').replaceChildren(...values.flatMap(([key, value]) => [el('dt', key), el('dd', value)]));
}

async function showProfiles() {
  data = null;
  $('workspace').hidden = true;
  $('profiles').hidden = false;
  $('profile-name').hidden = $('preferences').hidden = $('switch').hidden = true;
  const result = await send('load');
  currentContext = result.context;
  document.documentElement.style.colorScheme = currentContext.theme || 'light dark';
  $('timestamp-hint').hidden = !currentContext.current?.id || Boolean(currentContext.nativeTimestamps || currentContext.displayedTimestamps);
  $('profile-list').replaceChildren(...result.profiles.map(profile => {
    const button = el('button', profile.name, { type: 'button' });
    button.addEventListener('click', run(async () => openProfile(await send('read', { id: profile.id }))));
    return button;
  }));
  ($('profile-list').firstElementChild || $('profile-input')).focus();
}

function openProfile(profile) {
  selected.clear();
  page = 0;
  folderFilter = '';
  folderEdit = undefined;
  $('folder-form').hidden = true;
  $('tools').hidden = true;
  $('preferences').setAttribute('aria-expanded', 'false');
  $('search').value = $('star-filter').value = $('bulk-action').value = '';
  for (const id of ['state-filter', 'project-filter', 'tag-filter']) $(id).replaceChildren();
  $('workspace').hidden = false;
  $('profiles').hidden = true;
  $('profile-name').hidden = $('preferences').hidden = $('switch').hidden = false;
  setData(profile);
  $('search').focus();
}

function setData(profile) {
  data = profile;
  if (!data.settings.columns.includes(sort.field)) sort = { field: 'title', direction: 1 };
  const byId = new Map(data.folders.map(folder => [folder.id, folder]));
  folderPaths = new Map();
  for (const folder of data.folders) {
    const lineage = [];
    let next = folder;
    while (next && !folderPaths.has(next.id)) {
      lineage.push(next);
      next = byId.get(next.parent);
    }
    let path = next ? folderPaths.get(next.id) : '';
    for (const item of lineage.reverse()) {
      path = path ? `${path} / ${item.name}` : item.name;
      folderPaths.set(item.id, path);
    }
  }
  stateNames = new Map(data.states.map(state => [state.id, state.name]));
  $('profile-name').textContent = data.name;
  options($('project-filter'), [['', 'All Projects'], ['unknown', 'Unknown Project'], ['none', 'No Project'], ...projects()]);
  options($('state-filter'), [['', 'All states'], ['none', 'No state'], ...stateNames]);
  const tags = new Set(Object.values(data.chats).flatMap(chat => chat.tags));
  options($('tag-filter'), [['', 'All tags'], ...[...tags].sort(collator.compare).map(tag => [tag, tag])]);
  const currentFolder = byId.get(folderFilter);
  if (!currentFolder && folderFilter !== 'none') folderFilter = '';
  if (folderEdit && !byId.has(folderEdit)) { folderEdit = undefined; $('folder-form').hidden = true; }
  renderFolders();
  renderSettings();
  renderBulk();
  renderTable();
}

async function edit(value) {
  setData(await send('edit', { value }));
}

function folderButton(key, name, depth = 0) {
  const button = el('button', name, { type: 'button', class: 'folder-entry', 'data-folder': key });
  button.style.paddingInlineStart = `${6 + 12 * Math.min(depth, 12)}px`;
  button.setAttribute('aria-current', String(folderFilter === key));
  button.addEventListener('click', () => {
    folderFilter = key;
    page = 0;
    syncFolderSelection();
    renderTable();
    if (key && key !== 'none') showFolderForm(key);
    else { folderEdit = undefined; $('folder-form').hidden = true; }
  });
  if (key) {
    const canDrop = () => dragIds.length && (key === 'none' || dragIds.every(id =>
      folderProject(data.chats[id]) === data.folders.find(folder => folder.id === key)?.project));
    button.addEventListener('dragover', event => {
      if (!canDrop()) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      button.dataset.drop = 'true';
    });
    button.addEventListener('dragleave', () => { delete button.dataset.drop; });
    button.addEventListener('drop', run(async event => {
      delete button.dataset.drop;
      if (!canDrop()) return;
      const ids = dragIds;
      dragIds = [];
      await edit({ type: 'chats', field: 'folder', value: key === 'none' ? null : key, ids });
      notice(`Moved ${ids.length} ${ids.length === 1 ? 'conversation' : 'conversations'}.`);
      $('folder-tree').querySelector(`[data-folder="${key}"]`)?.focus();
    }));
  }
  return button;
}

function syncFolderSelection() {
  for (const button of $('folder-tree').querySelectorAll('[data-folder]')) {
    button.setAttribute('aria-current', String(button.dataset.folder === folderFilter));
  }
}

function renderFolders() {
  const focus = document.activeElement?.dataset.folder;
  const tree = $('folder-tree');
  tree.replaceChildren(folderButton('', 'All folders'), folderButton('none', 'Unfiled'));
  const groups = new Map();
  for (const folder of data.folders) {
    const key = folder.parent || folder.project || 'general';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(folder);
  }
  for (const [project, name] of [['general', 'General'], ...projects()]) {
    const roots = groups.get(project);
    if (!roots?.length) continue;
    tree.append(el('h3', name));
    const stack = [...roots].reverse().map(folder => [folder, 0]);
    while (stack.length) {
      const [folder, depth] = stack.pop();
      tree.append(folderButton(folder.id, folder.name, depth));
      for (const child of [...(groups.get(folder.id) || [])].reverse()) stack.push([child, depth + 1]);
    }
  }
  if (focus !== undefined) tree.querySelector(`[data-folder="${focus}"]`)?.focus();
}

function showFolderForm(id, defaultProject = '', parent = '') {
  const item = data.folders.find(folder => folder.id === id);
  folderEdit = item?.id;
  $('folder-form').hidden = false;
  $('folder-name').value = item?.name || '';
  options($('folder-project'), [['', 'General'], ...projects()]);
  $('folder-project').value = item?.project ?? defaultProject;
  $('folder-project').disabled = Boolean(item);
  $('save-folder').textContent = item ? 'Save folder' : 'Create folder';
  for (const control of ['up-folder', 'down-folder', 'delete-folder']) $(control).hidden = !item;
  setFolderParents(item ? item.parent : parent);
}

function setFolderParents(parent = '') {
  const descendants = new Set(folderEdit ? [folderEdit] : []);
  if (folderEdit) {
    const children = new Map();
    for (const item of data.folders) {
      if (!children.has(item.parent)) children.set(item.parent, []);
      children.get(item.parent).push(item.id);
    }
    const pending = [...descendants];
    while (pending.length) for (const id of children.get(pending.pop()) || []) { descendants.add(id); pending.push(id); }
  }
  const candidates = data.folders.filter(folder => folder.project === ($('folder-project').value || null) && !descendants.has(folder.id));
  options($('folder-parent'), [['', 'Top level'], ...candidates.map(folder => [folder.id, folderPaths.get(folder.id)])]);
  $('folder-parent').value = candidates.some(folder => folder.id === parent) ? parent : '';
}

function renderSettings() {
  $('time-mode').value = data.settings.time;
  $('show-times').checked = data.settings.showTimes;
  $('columns').replaceChildren(...Object.entries(columns).map(([id, name]) => {
    const wrapper = el('label', null, { class: 'check' });
    const box = el('input', null, { type: 'checkbox', value: id });
    box.checked = data.settings.columns.includes(id);
    box.disabled = id === 'title';
    box.addEventListener('change', run(saveSettings));
    wrapper.append(box, name);
    return wrapper;
  }));
  options($('edit-state'), [['', 'New state'], ...stateNames]);
  syncStateForm();
  renderDiagnostics();
}

function syncStateForm() {
  const id = $('edit-state').value;
  $('state-name').value = stateNames.get(id) || '';
  $('save-state').textContent = id ? 'Rename' : 'Add state';
  $('delete-state').hidden = !id;
}

async function saveSettings(event) {
  const columnKey = event?.target.closest('#columns') ? event.target.value : null;
  await edit({ type: 'settings', value: { time: $('time-mode').value, showTimes: $('show-times').checked,
    columns: [...$('columns').querySelectorAll('input:checked')].map(box => box.value) } });
  if (columnKey) $('columns').querySelector(`input[value="${columnKey}"]`)?.focus();
}

function value(chat, key) {
  switch (key) {
    case 'project': return chat.project === undefined ? null : projectName(chat.project);
    case 'folder': return chat.folder ? folderPaths.get(chat.folder) : 'Unfiled';
    case 'state': return chat.state ? stateNames.get(chat.state) : 'No state';
    case 'tags': return chat.tags.join(', ');
    default: return chat[key];
  }
}

function filteredRows() {
  const query = $('search').value.trim().toLocaleLowerCase();
  const terms = query.split(/\s+/).filter(Boolean);
  const project = $('project-filter').value;
  const state = $('state-filter').value;
  const tag = $('tag-filter').value;
  const stars = $('star-filter').value;
  const rows = Object.values(data.chats).filter(chat => {
    if (folderFilter && (chat.folder ?? 'none') !== folderFilter) return false;
    if (project && (chat.project === undefined ? 'unknown' : chat.project ?? 'none') !== project) return false;
    if (state && (chat.state ?? 'none') !== state) return false;
    if (tag && !chat.tags.includes(tag)) return false;
    if (stars && chat.starred !== (stars === 'yes')) return false;
    if (!terms.length) return true;
    const searchable = ['title', 'project', 'folder', 'state', 'tags', 'summary'].map(key => value(chat, key) ?? unknown)
      .join(' ').toLocaleLowerCase();
    return terms.every(term => searchable.includes(term));
  });
  const { field, direction } = sort;
  const ranked = rows.map(chat => [chat, value(chat, field) ?? null]);
  ranked.sort(([first, a], [second, b]) => {
    if (a === null || b === null) return (a === null) - (b === null) || first.id.localeCompare(second.id);
    const order = typeof a === 'string' ? collator.compare(a, b) : Number(a) - Number(b);
    return order * direction || first.id.localeCompare(second.id);
  });
  return ranked.map(([chat]) => chat);
}

function checkBox(key, text, checked, change) {
  const box = el('input', null, { type: 'checkbox', 'aria-label': text, 'data-table-key': key });
  box.checked = checked;
  box.addEventListener('change', () => { change(box.checked); renderBulk(); renderTable(); });
  return box;
}

function cell(chat, key) {
  const td = el('td', null, { 'data-column': key });
  const item = value(chat, key);
  if (key === 'title') {
    const link = el('a', item || 'Unknown title', {
      href: new URL(chat.path, 'https://chatgpt.com').href, target: '_blank', rel: 'noopener noreferrer', draggable: 'true',
      title: 'Open in ChatGPT. Drag to a virtual folder to file.', 'data-table-key': `open-${chat.id}`
    });
    link.addEventListener('click', event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      send('navigate', { path: chat.path }).catch(error => notice(error.message, true));
    });
    link.addEventListener('dragstart', event => {
      dragIds = selected.has(chat.id) ? [...selected] : [chat.id];
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.clearData();
      event.dataTransfer.setData('application/x-chatgpt-organiser', 'conversation');
    });
    link.addEventListener('dragend', () => {
      dragIds = [];
      for (const folder of $('folder-tree').querySelectorAll('[data-drop]')) delete folder.dataset.drop;
    });
    td.append(link);
  } else if (key === 'starred') {
    const star = el('button', item ? '★' : '☆', { type: 'button', class: 'star', 'aria-pressed': String(item),
      'aria-label': `Star ${chat.title || 'conversation'}`, 'data-table-key': `star-${chat.id}` });
    star.addEventListener('click', run(() => edit({ type: 'chats', field: 'starred', value: !item, ids: [chat.id] })));
    td.append(star);
  } else if (item == null || key === 'summary' && !item) {
    td.dataset.unknown = 'true';
    td.textContent = unknown;
  } else if (key === 'created' || key === 'modified') {
    td.append(el('time', formatTime(item, data.settings.time), { datetime: new Date(item).toISOString(),
      title: formatTime(item, 'local') }));
  } else if (key === 'duration') {
    td.textContent = formatDuration(item);
    td.title = 'Time between first and last visible messages on the exported branch';
  } else {
    td.textContent = item || (item === 0 ? '0' : '—');
  }
  return td;
}

function renderTable() {
  const focused = document.activeElement?.dataset.tableKey;
  const rows = filteredRows();
  page = Math.max(0, Math.min(page, Math.ceil(rows.length / perPage) - 1));
  const start = page * perPage;
  const visible = rows.slice(start, start + perPage);
  $('range').textContent = rows.length ? `${start + 1}–${start + visible.length} of ${rows.length}` : '0 conversations';
  $('previous').disabled = page === 0;
  $('next').disabled = start + perPage >= rows.length;
  $('table-wrap').hidden = visible.length === 0;
  $('empty').hidden = visible.length > 0;
  $('empty').textContent = Object.keys(data.chats).length ?
    'No conversations match these filters.' : 'Add visible chats from ChatGPT or import ChatGPT metadata in Settings.';
  const fields = data.settings.columns;
  const head = el('thead');
  const header = el('tr');
  const selection = el('th', null, { scope: 'col' });
  const all = checkBox('select-page', 'Select conversations on this page', visible.every(chat => selected.has(chat.id)), checked => {
    for (const chat of visible) checked ? selected.add(chat.id) : selected.delete(chat.id);
  });
  all.indeterminate = visible.some(chat => selected.has(chat.id)) && !all.checked;
  selection.append(all);
  header.append(selection);
  for (const field of fields) {
    const th = el('th', null, { scope: 'col' });
    if (sort.field === field) th.setAttribute('aria-sort', sort.direction === 1 ? 'ascending' : 'descending');
    const button = el('button', columns[field] + (sort.field === field ? (sort.direction === 1 ? ' ↑' : ' ↓') : ''),
      { type: 'button', 'data-table-key': `sort-${field}` });
    button.addEventListener('click', () => {
      sort = { field, direction: sort.field === field ? -sort.direction : 1 };
      page = 0;
      renderTable();
    });
    th.append(button);
    header.append(th);
  }
  head.append(header);
  const body = el('tbody');
  for (const chat of visible) {
    const row = el('tr', null, { 'data-selected': String(selected.has(chat.id)) });
    const choice = el('td');
    choice.append(checkBox(`select-${chat.id}`, `Select ${chat.title || 'conversation'}`, selected.has(chat.id), checked => {
      checked ? selected.add(chat.id) : selected.delete(chat.id);
    }));
    row.append(choice, ...fields.map(field => cell(chat, field)));
    body.append(row);
  }
  $('table').replaceChildren(head, body);
  if (focused) {
    const target = $('table').querySelector(`[data-table-key="${focused}"]`);
    (target && visible.length ? target : $('search')).focus({ preventScroll: true });
  }
}

function renderBulk() {
  $('bulk').hidden = !selected.size;
  $('selection-count').textContent = `${selected.size} selected`;
  const action = $('bulk-action');
  action.querySelector('[value="summary"]').disabled = selected.size !== 1;
  if (action.value === 'summary' && selected.size !== 1) action.value = '';
  const container = $('bulk-value');
  const previous = container.firstElementChild?.value;
  const existingAction = container.dataset.action;
  container.replaceChildren();
  container.dataset.action = action.value;
  $('apply-bulk').disabled = !action.value;
  let input;
  switch (action.value) {
    case 'state':
      input = el('select', null, { 'aria-label': 'Set lifecycle state' });
      options(input, [['', 'No state'], ...stateNames]);
      break;
    case 'folder': {
      input = el('select', null, { 'aria-label': 'Destination folder' });
      const groups = new Set([...selected].map(id => folderProject(data.chats[id])));
      const folders = groups.size === 1 ? data.folders.filter(folder => groups.has(folder.project)) : [];
      options(input, [['', 'Unfiled'], ...folders.map(folder => [folder.id, folderPaths.get(folder.id)])]);
      break;
    }
    case 'summary':
      input = el('textarea', null, { 'aria-label': 'Concise summary', maxlength: 500, rows: 2, placeholder: 'Concise summary' });
      input.value = data.chats[[...selected][0]].summary;
      break;
    case 'addTags': case 'removeTags':
      input = el('input', null, { 'aria-label': 'Comma-separated tags', placeholder: 'Tags, comma-separated', required: '' });
      break;
  }
  if (input) {
    if (existingAction === action.value && previous !== undefined && (input.tagName !== 'SELECT' ||
      [...input.options].some(option => option.value === previous))) input.value = previous;
    container.append(input);
  }
}

async function readFile(file) {
  if (file.size > 100 * 1024 * 1024) throw new Error('This JSON file exceeds 100 MiB. Select a smaller export part.');
  try { return JSON.parse(await file.text()); }
  catch { throw new Error('Could not read a valid JSON file.'); }
}

function closeManager() {
  send('close').catch(() => window.close());
}

$('close').addEventListener('click', closeManager);
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    event.preventDefault();
    closeManager();
  }
});
$('create-profile').addEventListener('submit', run(async () => {
  const result = await send('create', { name: $('profile-input').value });
  $('profile-input').value = '';
  openProfile(result);
}));
$('switch').addEventListener('click', run(showProfiles));
$('preferences').addEventListener('click', () => {
  $('tools').hidden = !$('tools').hidden;
  $('preferences').setAttribute('aria-expanded', String(!$('tools').hidden));
});
$('capture').addEventListener('click', run(async () => {
  const result = await send('capture');
  currentContext = result.context;
  setData(result.profile);
  notice(currentContext.chats.length ? `Catalogued ${currentContext.chats.length} visible conversations.` :
    'No conversation links detected. Open a chat or expand ChatGPT’s history and try again.');
}));
$('time-mode').addEventListener('change', run(saveSettings));
$('show-times').addEventListener('change', run(saveSettings));
$('edit-state').addEventListener('change', syncStateForm);
$('state-form').addEventListener('submit', run(async () => {
  const id = $('edit-state').value || undefined;
  await edit({ type: 'state', id, name: $('state-name').value });
  notice('Saved lifecycle state.');
}));
$('delete-state').addEventListener('click', run(async () => {
  await edit({ type: 'state', id: $('edit-state').value, remove: true });
  $('edit-state').focus();
  notice('Deleted lifecycle state.');
}));
$('new-folder').addEventListener('click', () => {
  const item = data.folders.find(folder => folder.id === folderFilter);
  const project = item?.project || (Object.hasOwn(data.projects, $('project-filter').value) ? $('project-filter').value : '');
  showFolderForm(undefined, project, item?.id);
  $('folder-name').focus();
});
$('folder-project').addEventListener('change', () => setFolderParents());
$('folder-form').addEventListener('submit', run(async () => {
  const name = $('folder-name').value;
  const project = $('folder-project').value || null;
  const parent = $('folder-parent').value || null;
  await edit({ type: 'folder', action: folderEdit ? 'update' : 'create', id: folderEdit, name, project, parent });
  notice('Saved virtual folder.');
  if (!folderEdit) $('folder-name').value = '';
}));
for (const [control, change] of [['up-folder', { action: 'reorder', direction: -1 }],
  ['down-folder', { action: 'reorder', direction: 1 }], ['delete-folder', { action: 'delete' }]]) {
  $(control).addEventListener('click', run(async () => {
    await edit({ type: 'folder', id: folderEdit, ...change });
    if (change.action === 'delete') { $('new-folder').focus(); notice('Deleted virtual folder.'); }
  }));
}
for (const id of ['search', 'project-filter', 'state-filter', 'tag-filter', 'star-filter']) {
  $(id).addEventListener(id === 'search' ? 'input' : 'change', () => { page = 0; renderTable(); });
}
for (const [id, increment] of [['previous', -1], ['next', 1]]) {
  $(id).addEventListener('click', () => { page += increment; renderTable(); $('table-wrap').scrollTop = 0; });
}
$('clear-selection').addEventListener('click', () => {
  selected.clear();
  renderBulk();
  renderTable();
  $('search').focus();
});
$('bulk-action').addEventListener('change', renderBulk);
$('bulk').addEventListener('submit', run(async () => {
  const action = $('bulk-action').value;
  const input = $('bulk-value').firstElementChild?.value;
  const ids = [...selected];
  let field = action;
  let value = input;
  if (action === 'star' || action === 'unstar') { field = 'starred'; value = action === 'star'; }
  if (['state', 'folder'].includes(action)) value ||= null;
  if (['addTags', 'removeTags'].includes(action)) {
    value = input.split(',').map(tag => tag.trim()).filter(Boolean);
    if (!value.length) throw new Error('Enter at least one tag.');
  }
  await edit({ type: 'chats', ids, field, value });
  notice(`Updated ${ids.length} ${ids.length === 1 ? 'conversation' : 'conversations'}.`);
}));
$('backup').addEventListener('click', run(async () => {
  const blob = new Blob([JSON.stringify(await send('backup'), null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = el('a', null, { href: url, download: 'chatgpt-organiser-v1.json' });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}));
$('restore').addEventListener('change', run(async () => {
  const file = $('restore').files[0];
  $('restore').value = '';
  if (!file) return;
  openProfile(await send('restore', { value: await readFile(file) }));
  notice('Restored backup as a separate local profile.');
}));
$('enrich').addEventListener('change', run(async () => {
  const files = [...$('enrich').files];
  $('enrich').value = '';
  let total = 0;
  for (const file of files) {
    try {
      const metadata = extractArchive(await readFile(file));
      setData(await send('enrich', { value: metadata }));
      total += metadata.chats.length;
    } catch (error) {
      throw new Error(`${file.name}: ${error.message}${total ? ` Earlier files updated ${total} records.` : ''}`);
    }
  }
  if (files.length) notice(`Imported metadata for ${total} conversation records.`);
}));

run(showProfiles)();
