// Saved chats, kept whole (screenshots included) because editing a stored transcript would invalidate it.
export const MAX_CHATS = 30;

const wrap = (req) => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });

let opening;
function db() {
  opening ??= new Promise((res, rej) => {
    const r = indexedDB.open('claude-zen', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('chats', { keyPath: 'id' }).createIndex('updatedAt', 'updatedAt');
    r.onsuccess = () => res(r.result);
    r.onerror = () => { opening = null; rej(r.error); };
  });
  return opening;
}
const store = async (mode) => (await db()).transaction('chats', mode).objectStore('chats');

// Newest first, without message bodies.
export async function listChats() {
  const s = await store('readonly');
  return new Promise((res, rej) => {
    const out = [];
    const r = s.index('updatedAt').openCursor(null, 'prev');
    r.onerror = () => rej(r.error);
    r.onsuccess = () => {
      const c = r.result;
      if (!c) return res(out);
      out.push({ id: c.value.id, title: c.value.title, updatedAt: c.value.updatedAt });
      c.continue();
    };
  });
}
export const getChat = async (id) => wrap((await store('readonly')).get(id));
export const deleteChat = async (id) => wrap((await store('readwrite')).delete(id));
export const clearChats = async () => wrap((await store('readwrite')).clear());

export async function saveChat(convo) {
  const s = await store('readwrite');
  await wrap(s.put(convo));
  const keys = await wrap(s.index('updatedAt').getAllKeys()); // oldest first
  await Promise.all(keys.slice(0, Math.max(0, keys.length - MAX_CHATS)).map((k) => wrap(s.delete(k))));
}
