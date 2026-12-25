/**
 * IndexedDB persistence layer for iPhone PWA with localStorage fallback.
 * Stores:
 *  - chapters: { [chapterId]: ChapterObject }
 *  - progress: {
 *      questions: { [chapterId::kind::qId]: { chosen, graded, wrong, wrongCount, solved, note, updatedAt } },
 *      mastered:  { [chapterId::kdId]: { value: boolean, updatedAt: number } }
 *    }
 *  - meta: { activeChapterId, theme, quizMode, syncConfig, lastSyncedAt }
 */
const DB_NAME = 'StudyNotesPWA_v1';
const DB_VERSION = 1;
const STORE_KV = 'kv';
const FALLBACK_PREFIX = 'study_pwa_kv_';

let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    if (!('indexedDB' in window)) {
      resolve(null);
      return;
    }
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(STORE_KV)) {
          db.createObjectStore(STORE_KV);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

export async function requestPersistentStorage() {
  try {
    if (navigator.storage && navigator.storage.persist) {
      await navigator.storage.persist();
    }
  } catch {
    // ignore
  }
}

export async function kvGet(key, defaultValue = null) {
  const db = await openDB();
  if (db) {
    try {
      const val = await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_KV, 'readonly');
        const req = tx.objectStore(STORE_KV).get(key);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      if (val !== undefined) return val;
    } catch {
      // fall through
    }
  }
  try {
    const raw = localStorage.getItem(FALLBACK_PREFIX + key);
    if (raw) return JSON.parse(raw);
  } catch {
    // ignore
  }
  return defaultValue;
}

export async function kvSet(key, value) {
  const db = await openDB();
  if (db) {
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_KV, 'readwrite');
        tx.objectStore(STORE_KV).put(value, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      // fall through
    }
  }
  try {
    localStorage.setItem(FALLBACK_PREFIX + key, JSON.stringify(value));
  } catch {
    // localStorage quota exceeded is fine when IndexedDB succeeded
  }
}

export function createEmptyProgress() {
  return {
    questions: {},
    mastered: {}
  };
}

export function createDefaultMeta() {
  return {
    activeChapterId: 'fg_ch1',
    theme: 'light',
    quizMode: 'single',    // 'single' | 'list'
    wrongMode: 'list',     // 'list' | 'single'
    studyFontSize: 'sm',   // 'sm' | 'md' | 'lg'
    syncConfig: null,      // { owner, repo, branch, token }
    lastSyncedAt: null
  };
}

export async function loadAllLocalState() {
  const [chapters, progress, meta] = await Promise.all([
    kvGet('chapters', {}),
    kvGet('progress', createEmptyProgress()),
    kvGet('meta', createDefaultMeta())
  ]);
  return {
    chapters: chapters || {},
    progress: {
      questions: (progress && progress.questions) || {},
      mastered: (progress && progress.mastered) || {}
    },
    meta: Object.assign(createDefaultMeta(), meta || {})
  };
}

export async function saveChapters(chapters) {
  await kvSet('chapters', chapters);
}

export async function saveProgress(progress) {
  await kvSet('progress', progress);
}

export async function saveMeta(meta) {
  await kvSet('meta', meta);
}
