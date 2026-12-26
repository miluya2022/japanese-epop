// Level-split grammar JSON loader with in-memory caching.

const levelCache = new Map();
let indexCache = null;
const clips = new Map();

/** Storage path of the VOICEVOX clip for this exact sentence, or '' when it has none. */
export function clipFor(text) {
  return clips.get(String(text || '').trim()) || '';
}

export function createDataLoader(basePath = './data') {
  const cleanBase = basePath.replace(/\/+$/, '');

  // Every read failure carries code LOAD, so callers can tell "offline" from "broken data".
  async function readJson(file, label) {
    try {
      const res = await fetch(`${cleanBase}/${file}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      const status = /^HTTP \d+$/.test(err?.message) ? `（${err.message}）` : '，請確認網路後再試一次';
      throw Object.assign(new Error(`無法載入${label}${status}`), { code: 'LOAD' });
    }
  }

  async function loadIndex() {
    if (indexCache) return indexCache;
    indexCache = await readJson('index.json', '文法目錄');
    return indexCache;
  }

  async function loadLevel(level) {
    const key = String(level || 'N5').toUpperCase();
    if (levelCache.has(key)) return levelCache.get(key);
    const data = await readJson(`${key.toLowerCase()}.json`, ` ${key} 題庫`);
    levelCache.set(key, data);
    for (const lesson of data.lessons || []) for (const ex of lesson.examples || []) if (ex.clip) clips.set(ex.jp, ex.clip);
    return data;
  }

  async function getLesson(lessonId) {
    const idx = await loadIndex();
    const meta = idx.lessons.find((l) => l.id === lessonId);
    if (!meta) return null;
    const lvData = await loadLevel(meta.level);
    return lvData.lessons.find((l) => l.id === lessonId) || null;
  }

  function clearCache() {
    indexCache = null;
    levelCache.clear();
  }

  return { loadIndex, loadLevel, getLesson, clearCache };
}
