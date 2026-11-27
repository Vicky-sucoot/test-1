// IndexedDB 封裝：題庫、作答、錯題、收藏、進度全部存在使用者自己的裝置
const DB_NAME = 'fin-quiz';
const DB_VERSION = 1;
const STORES = {
  banks: { keyPath: 'id' }, // { id, meta, questions }
  qstats: { keyPath: 'qid' }, // 每題統計與錯題狀態
  attempts: { keyPath: 'aid', autoIncrement: true }, // 每次作答歷史
  favs: { keyPath: 'qid' },
  sessions: { keyPath: 'id' }, // 練習／測驗場次（含進行中）
  kv: { keyPath: 'key' },
};

let dbp = null;
export function openDB() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const [name, opt] of Object.entries(STORES)) {
        if (!db.objectStoreNames.contains(name)) {
          const s = db.createObjectStore(name, opt);
          if (name === 'attempts') { s.createIndex('qid', 'qid'); s.createIndex('sessionId', 'sessionId'); }
          if (name === 'sessions') s.createIndex('createdAt', 'createdAt');
        }
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

function wrap(req) {
  return new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
}

export async function get(store, key) {
  const db = await openDB();
  return wrap(db.transaction(store).objectStore(store).get(key));
}
export async function getAll(store) {
  const db = await openDB();
  return wrap(db.transaction(store).objectStore(store).getAll());
}
export async function put(store, value) {
  const db = await openDB();
  const tx = db.transaction(store, 'readwrite');
  const r = wrap(tx.objectStore(store).put(value));
  await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error); });
  return r;
}
export async function del(store, key) {
  const db = await openDB();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).delete(key);
  await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
}
export async function clear(store) {
  const db = await openDB();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).clear();
  await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
}
/** 單一交易內寫入多個 store：ops = [[store, value], ...] */
export async function putMany(ops) {
  const db = await openDB();
  const names = [...new Set(ops.map((o) => o[0]))];
  const tx = db.transaction(names, 'readwrite');
  for (const [store, value] of ops) tx.objectStore(store).put(value);
  await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error); });
}
export async function kvGet(key, fallback = null) {
  const r = await get('kv', key);
  return r ? r.value : fallback;
}
export async function kvSet(key, value) { return put('kv', { key, value }); }
