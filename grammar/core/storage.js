// LocalStorage persistence for the standalone grammar module.
// Strictly namespaced under `gm_v1_` so it never collides with the main PWA.
// Structured cleanly so a future Supabase sync adapter can replace read/write calls.

const DEFAULT_PREFIX = 'gm_v1_';

export function todayKey(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function defaultState() {
  return {
    version: 1,
    settings: {
      startLevel: 'N5',
      dailyNewTarget: 1,
      showFurigana: true,
      hideGuidedHint: false,
      model: 'gemini-3.5-flash-lite',
    },
    records: {},
    daily: {
      date: todayKey(),
      newCompletedIds: [],
      reviewCount: 0,
      sentencesCreated: 0,
      streak: 0,
      lastActiveDate: '',
    },
    notebook: [],
    traps: [],
  };
}

function safeParse(raw, fallback) {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

/**
 * Merge two grammar state snapshots safely for multi-device offline sync.
 * Keeps newer FSRS records, unions notebook & trap book entries, and preserves higher daily progress.
 */
export function mergeGrammarStates(localState, remoteState) {
  const def = defaultState();
  const a = localState || def;
  const b = remoteState || def;

  // Merge records by lessonId (prefer more recent lastReviewedAt, then higher reps)
  const mergedRecords = { ...(b.records || {}) };
  for (const [lid, lrec] of Object.entries(a.records || {})) {
    const rrec = mergedRecords[lid];
    if (!rrec) {
      mergedRecords[lid] = lrec;
      continue;
    }
    const lTime = lrec.lastReviewedAt || 0;
    const rTime = rrec.lastReviewedAt || 0;
    const winner = lTime > rTime ? lrec : rTime > lTime ? rrec : (lrec.reps || 0) >= (rrec.reps || 0) ? lrec : rrec;
    const seqUnion = Array.from(new Set([...(lrec.usedExerciseSeqs || []), ...(rrec.usedExerciseSeqs || [])]));
    mergedRecords[lid] = {
      ...winner,
      stars: Math.max(lrec.stars || 0, rrec.stars || 0),
      usedExerciseSeqs: seqUnion,
    };
  }

  // Merge notebook entries deduplicated by lessonId + jp
  const nbMap = new Map();
  for (const item of [...(b.notebook || []), ...(a.notebook || [])]) {
    if (!item || !item.jp) continue;
    const key = `${item.lessonId || ''}::${item.jp.trim()}`;
    const prev = nbMap.get(key);
    if (!prev || (item.createdAt || 0) >= (prev.createdAt || 0)) {
      nbMap.set(key, item);
    }
  }
  const mergedNotebook = Array.from(nbMap.values()).sort((x, y) => (y.createdAt || 0) - (x.createdAt || 0));

  // Merge trap book deduplicated by lessonId + topic
  const trMap = new Map();
  for (const item of [...(b.traps || []), ...(a.traps || [])]) {
    if (!item || !item.topic) continue;
    const key = `${item.lessonId || ''}::${item.topic}`;
    const prev = trMap.get(key);
    if (!prev) {
      trMap.set(key, item);
    } else {
      const newer = (item.updatedAt || 0) >= (prev.updatedAt || 0) ? item : prev;
      trMap.set(key, {
        ...newer,
        wrongCount: Math.max(item.wrongCount || 1, prev.wrongCount || 1),
      });
    }
  }
  const mergedTraps = Array.from(trMap.values()).sort((x, y) => (y.updatedAt || 0) - (x.updatedAt || 0));

  // Merge daily progress
  const ad = a.daily || def.daily;
  const bd = b.daily || def.daily;
  let mergedDaily;
  if (ad.date === bd.date) {
    mergedDaily = {
      date: ad.date,
      newCompletedIds: Array.from(new Set([...(ad.newCompletedIds || []), ...(bd.newCompletedIds || [])])),
      reviewCount: Math.max(ad.reviewCount || 0, bd.reviewCount || 0),
      sentencesCreated: Math.max(ad.sentencesCreated || 0, bd.sentencesCreated || 0),
      streak: Math.max(ad.streak || 0, bd.streak || 0),
      lastActiveDate: (ad.lastActiveDate || '') >= (bd.lastActiveDate || '') ? ad.lastActiveDate : bd.lastActiveDate,
    };
  } else {
    const newerDaily = (ad.date || '') >= (bd.date || '') ? ad : bd;
    mergedDaily = {
      ...newerDaily,
      streak: Math.max(ad.streak || 0, bd.streak || 0),
    };
  }

  return {
    version: 1,
    settings: { ...def.settings, ...(b.settings || {}), ...(a.settings || {}) },
    records: mergedRecords,
    daily: mergedDaily,
    notebook: mergedNotebook,
    traps: mergedTraps,
  };
}

export function createStorage(backend = globalThis.localStorage, options = {}) {
  const prefix = options.namespace || DEFAULT_PREFIX;
  const KEYS = {
    STATE: `${prefix}state`,
    API_KEY: `${DEFAULT_PREFIX}gemini_api_key`,
    DRAFT: `${prefix}session_draft`,
    AI_SUMMARY: `${DEFAULT_PREFIX}ai_summary_cache`,
    META: `${prefix}sync_meta`,
  };

  function readRaw(key) {
    try {
      return backend ? backend.getItem(key) : null;
    } catch {
      return null;
    }
  }

  function writeRaw(key, value) {
    try {
      if (!backend) return;
      if (value === null || value === undefined) backend.removeItem(key);
      else backend.setItem(key, value);
    } catch {
      // Ignore storage quota / private mode errors gracefully
    }
  }

  function loadState() {
    const def = defaultState();
    let saved = safeParse(readRaw(KEYS.STATE), null);

    // One-time seamless migration from standalone preview storage when signing in on the same device
    if (!saved && prefix !== DEFAULT_PREFIX) {
      const legacy = safeParse(readRaw(`${DEFAULT_PREFIX}state`), null);
      if (legacy && typeof legacy === 'object' && (Object.keys(legacy.records || {}).length || (legacy.notebook || []).length)) {
        saved = legacy;
        writeRaw(KEYS.STATE, JSON.stringify(legacy));
      }
    }

    if (!saved || typeof saved !== 'object') return def;

    const merged = {
      ...def,
      ...saved,
      settings: { ...def.settings, ...(saved.settings || {}) },
      records: saved.records || {},
      daily: { ...def.daily, ...(saved.daily || {}) },
      notebook: Array.isArray(saved.notebook) ? saved.notebook : [],
      traps: Array.isArray(saved.traps) ? saved.traps : [],
    };

    // Smoothly upgrade previous default model to gemini-3.5-flash-lite
    if (!merged.settings.model || merged.settings.model === 'gemini-2.5-flash') {
      merged.settings.model = 'gemini-3.5-flash-lite';
    }

    // Roll over daily counters when the calendar day changes
    const today = todayKey();
    if (merged.daily.date !== today) {
      merged.daily = {
        ...merged.daily,
        date: today,
        newCompletedIds: [],
        reviewCount: 0,
        sentencesCreated: 0,
      };
      saveState(merged);
    }
    return merged;
  }

  function saveState(state) {
    writeRaw(KEYS.STATE, JSON.stringify(state));
  }

  function touchStreak(state) {
    const today = todayKey();
    const prev = state.daily.lastActiveDate;
    if (prev === today) return state;

    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const yKey = todayKey(yesterday);

    if (prev === yKey) {
      state.daily.streak = (state.daily.streak || 0) + 1;
    } else {
      state.daily.streak = 1;
    }
    state.daily.lastActiveDate = today;
    return state;
  }

  // API Key kept strictly separate from exported backups
  function getApiKey() {
    return (readRaw(KEYS.API_KEY) || '').trim();
  }

  function setApiKey(key) {
    const clean = String(key || '').trim();
    if (!clean) writeRaw(KEYS.API_KEY, null);
    else writeRaw(KEYS.API_KEY, clean);
  }

  // Session Draft persistence so jumping to jp.ikuchannel.com and coming back never loses progress
  function loadDraft() {
    return safeParse(readRaw(KEYS.DRAFT), null);
  }

  function saveDraft(draft) {
    if (!draft) writeRaw(KEYS.DRAFT, null);
    else writeRaw(KEYS.DRAFT, JSON.stringify({ ...draft, savedAt: Date.now() }));
  }

  function clearDraft() {
    writeRaw(KEYS.DRAFT, null);
  }

  // AI Quick Summary cache per lessonId
  function getCachedSummary(lessonId) {
    const cache = safeParse(readRaw(KEYS.AI_SUMMARY), {});
    return cache[lessonId] || null;
  }

  function setCachedSummary(lessonId, summaryObj) {
    const cache = safeParse(readRaw(KEYS.AI_SUMMARY), {});
    cache[lessonId] = { ...summaryObj, cachedAt: Date.now() };
    writeRaw(KEYS.AI_SUMMARY, JSON.stringify(cache));
  }

  // Notebook ("我的造句本") helpers
  function addNotebookEntry(state, entry) {
    const exists = state.notebook.some(
      (n) => n.lessonId === entry.lessonId && n.jp.trim() === entry.jp.trim()
    );
    if (exists) return false;
    state.notebook.unshift({
      id: `nb_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      createdAt: Date.now(),
      ...entry,
    });
    saveState(state);
    return true;
  }

  function removeNotebookEntry(state, entryId) {
    state.notebook = state.notebook.filter((n) => n.id !== entryId);
    saveState(state);
  }

  // Trap book ("易錯避雷本") helpers
  function recordTrapMistake(state, trapEntry) {
    const existing = state.traps.find(
      (t) => t.lessonId === trapEntry.lessonId && t.topic === trapEntry.topic
    );
    if (existing) {
      existing.wrongCount = (existing.wrongCount || 1) + 1;
      existing.mastered = false;
      existing.updatedAt = Date.now();
    } else {
      state.traps.unshift({
        id: `tr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        wrongCount: 1,
        mastered: false,
        updatedAt: Date.now(),
        ...trapEntry,
      });
    }
    saveState(state);
  }

  function toggleTrapMastered(state, trapId) {
    const item = state.traps.find((t) => t.id === trapId);
    if (item) {
      item.mastered = !item.mastered;
      item.updatedAt = Date.now();
      saveState(state);
    }
  }

  // Safe export/import (never exports Gemini API Key!)
  function exportBackup() {
    const state = loadState();
    const summaries = safeParse(readRaw(KEYS.AI_SUMMARY), {});
    return JSON.stringify(
      {
        exportedAt: new Date().toISOString(),
        app: 'japanese-epop-grammar-preview',
        state,
        aiSummaryCache: summaries,
      },
      null,
      2
    );
  }

  function importBackup(jsonText) {
    const parsed = JSON.parse(jsonText);
    if (!parsed || !parsed.state || typeof parsed.state !== 'object') {
      throw new Error('備份檔格式不正確。');
    }
    const def = defaultState();
    const next = {
      ...def,
      ...parsed.state,
      settings: { ...def.settings, ...(parsed.state.settings || {}) },
    };
    saveState(next);
    if (parsed.aiSummaryCache && typeof parsed.aiSummaryCache === 'object') {
      writeRaw(KEYS.AI_SUMMARY, JSON.stringify(parsed.aiSummaryCache));
    }
    return next;
  }

  function getSyncMeta() {
    return safeParse(readRaw(KEYS.META), { revision: 0, dirty: false, lastSyncedAt: 0 });
  }

  function setSyncMeta(patch) {
    const next = { ...getSyncMeta(), ...patch };
    writeRaw(KEYS.META, JSON.stringify(next));
    return next;
  }

  return {
    loadState,
    saveState,
    touchStreak,
    getApiKey,
    setApiKey,
    loadDraft,
    saveDraft,
    clearDraft,
    getCachedSummary,
    setCachedSummary,
    addNotebookEntry,
    removeNotebookEntry,
    recordTrapMistake,
    toggleTrapMastered,
    exportBackup,
    importBackup,
    getSyncMeta,
    setSyncMeta,
  };
}
