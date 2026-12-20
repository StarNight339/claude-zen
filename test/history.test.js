import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clearChats, deleteChat, getChat, listChats, MAX_CHATS, saveChat } from '../src/history.js';

test('saves whole chats, lists newest first, prunes the oldest, deletes', async () => {
  for (let i = 1; i <= MAX_CHATS + 2; i++) await saveChat({ id: `c${i}`, title: `t${i}`, updatedAt: i, messages: [{ role: 'user', content: [{ type: 'text', text: 'x' }] }] });
  const list = await listChats();
  assert.equal(list.length, MAX_CHATS);
  assert.equal(list[0].id, `c${MAX_CHATS + 2}`);
  assert.equal(await getChat('c1'), undefined);
  assert.equal((await getChat('c5')).messages[0].content[0].text, 'x');
  await deleteChat('c5');
  assert.equal(await getChat('c5'), undefined);
  await clearChats();
  assert.deepEqual(await listChats(), []);
});
