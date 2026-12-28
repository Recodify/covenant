import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { apply, profile } from '../extension/lib/model.js';
import { backup, extractArchive, restore } from '../extension/lib/archive.js';

const trip = '12345678-1234-1234-1234-123456789abc';
const rail = '23456789-1234-1234-1234-123456789abc';
const project = 'g-p-0123456789abcdef0123456789abcdef';
const { route } = globalThis.ChatGPTAdapter;
const archive = JSON.parse(await readFile(new URL('fixtures/conversations.json', import.meta.url)));

function setup() {
  const data = profile('Personal workspace');
  return apply(data, { type: 'capture', chats: [
    { ...route(`/c/${trip}`), title: 'Trip notes' },
    { ...route(`/g/${project}-travel/c/${rail}`), title: 'Rail options' }
  ], projects: [[project, 'Travel']] });
}

function makeFolder(data, name, parent, project = null) {
  apply(data, { type: 'folder', action: 'create', name, parent, project });
  return data.folders.at(-1);
}

test('recognises native conversation and Project routes and rejects shared or off-origin links', () => {
  assert.deepEqual(route(`/g/${project}-travel/c/${rail}?model=auto`), {
    id: rail, project, path: `/g/${project}-travel/c/${rail}`
  });
  assert.deepEqual(route(`/c/${trip}`), { id: trip, path: `/c/${trip}` });
  assert.equal(route(`https://example.com/c/${trip}`), null);
  assert.equal(route(`/share/${trip}`), null);
  assert.equal(route(`/g/g-custom-thing/c/${rail}`).project, undefined);
});

test('converts only archive metadata and measures the exported visible branch', () => {
  const { chats } = extractArchive(archive);
  assert.equal(chats[0].created, 1784376000000);
  assert.equal(chats[0].count, 2);
  assert.equal(chats[0].duration, 600000);
  assert.deepEqual(Object.keys(chats[0].times), ['message-a', 'message-b', 'message-d']);
  assert.doesNotMatch(JSON.stringify(chats), /PRIVATE FIXTURE CONTENT/);
  const broken = structuredClone(archive);
  broken[0].mapping.first.parent = 'last';
  const { chats: invalid } = extractArchive(broken);
  assert.equal(invalid[0].count, null);
  assert.equal(invalid[0].duration, null);
});

test('organisation changes preserve provider metadata and do not cross Project boundaries', () => {
  const data = setup();
  const general = makeFolder(data, 'Personal');
  const root = makeFolder(data, 'Travel planning', null, project);
  const child = makeFolder(data, 'Transport', root.id, project);
  const sibling = makeFolder(data, 'Flights', root.id, project);
  apply(data, { type: 'folder', action: 'reorder', id: sibling.id, direction: -1 });
  assert.deepEqual(data.folders.slice(-2).map(folder => folder.id), [sibling.id, child.id]);
  assert.throws(() => apply(data, { type: 'folder', action: 'update', id: root.id, name: root.name, parent: child.id }), /outside this folder/);
  assert.throws(() => apply(data, { type: 'chats', ids: [trip, rail], field: 'folder', value: general.id }), /same Project/);
  apply(data, { type: 'chats', ids: [rail], field: 'folder', value: child.id });
  apply(data, { type: 'folder', action: 'delete', id: child.id });
  assert.equal(data.chats[rail].folder, root.id);
  assert.equal(data.chats[rail].project, project);
  assert.equal(data.chats[trip].project, undefined);
});

test('backs up and restores isolated local metadata, including state and observed timestamps', () => {
  const data = setup();
  const folder = makeFolder(data, 'Weekend');
  apply(data, { type: 'enrich', ...extractArchive(archive) });
  apply(data, { type: 'state', id: 'active', name: 'Working' });
  for (const [field, value] of [['starred', true], ['addTags', ['work', 'train']], ['summary', 'Compare routes.'],
    ['state', 'active'], ['folder', folder.id]]) apply(data, { type: 'chats', field, value, ids: [trip] });
  const exported = JSON.parse(JSON.stringify(backup(data)));
  const copy = restore(exported);
  assert.notEqual(copy.id, data.id);
  assert.equal(copy.states[0].name, 'Working');
  assert.equal(copy.chats[trip].starred, true);
  assert.deepEqual(copy.chats[trip].tags, ['work', 'train']);
  assert.equal(copy.chats[trip].folder, folder.id);
  assert.equal(copy.chats[trip].times['message-a'], 1784376000000);
  assert.equal(copy.chats[rail].created, null);
  assert.equal(copy.chats[trip].summary, 'Compare routes.');
  exported.profile.chats[trip].path = 'javascript:alert(1)';
  assert.throws(() => restore(exported), /Invalid conversation/);
});

test('a stronger Project observation moves a conversation out of an incompatible virtual folder', () => {
  const data = setup();
  const folder = makeFolder(data, 'General notes');
  apply(data, { type: 'chats', field: 'folder', value: folder.id, ids: [trip] });
  apply(data, { type: 'capture', chats: [route(`/g/${project}/c/${trip}`)], projects: [] });
  apply(data, { type: 'capture', chats: [route(`/c/${trip}`)], projects: [] });
  assert.equal(data.chats[trip].folder, null);
  assert.equal(data.chats[trip].project, project);
  assert.equal(data.chats[trip].path, `/g/${project}/c/${trip}`);
  apply(data, { type: 'enrich', ...extractArchive(archive) });
  assert.equal(data.chats[trip].project, project);
});
