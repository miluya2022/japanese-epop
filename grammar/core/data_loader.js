// Level-split grammar JSON loader with in-memory caching.

const levelCache = new Map();
let indexCache = null;

export function createDataLoader(basePath = './data') {
  const cleanBase = basePath.replace(/\/+$/, '');

  async function loadIndex() {
    if (indexCache) return indexCache;
    const res = await fetch(`${cleanBase}/index.json`);
    if (!res.ok) throw new Error(`無法載入文法目錄（HTTP ${res.status}）`);
    indexCache = await res.json();
    return indexCache;
  }

  async function loadLevel(level) {
    const key = String(level || 'N5').toUpperCase();
    if (levelCache.has(key)) return levelCache.get(key);
    const res = await fetch(`${cleanBase}/${key.toLowerCase()}.json`);
    if (!res.ok) throw new Error(`無法載入 ${key} 題庫（HTTP ${res.status}）`);
    const data = await res.json();
    levelCache.set(key, data);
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
