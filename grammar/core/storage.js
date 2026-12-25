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

const LEVELS = ['N5', 'N4', 'N3', 'N2', 'N1'];
const DEFAULT_MODEL = 'gemini-3.5-flash-lite';

// Only these settings are ever stored, merged or uploaded. Anything else (for example an API key) stays out.
const SETTING_FIELDS = {
  startLevel: (v) => LEVELS.includes(v),
  dailyNewTarget: (v) => Number.isInteger(v) && v >= 1 && v <= 20,
  showFurigana: (v) => typeof v === 'boolean',
  hideGuidedHint: (v) => typeof v === 'boolean',
  model: (v) => typeof v === 'string' && /^gemini-[a-z0-9.-]{1,40}$/.test(v),
};

// Sync metadata lives in `records` under ids starting with "~", each stamped with lastReviewedAt.
// Older App versions share the same cloud row: they keep unknown records and let the newest one win, but drop
// unknown keys in `daily`. They never show these ids because every screen looks records up by lesson.
const RESET = '~reset'; // everything up to this time was cleared
const STREAK = '~streak'; // { epoch, date, value }
const SETTING = '~set:'; // + field -> { value }
const DELETED = '~del:'; // + notebook key -> tombstone
const DAY = '~day:'; // + device -> { epoch, date, reviews, sentences, ids }
const LEGACY_DEVICE = 'legacy';
const NO_RESET = -1;

const asObject = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const asList = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
const asNumber = (v) => (Number.isFinite(Number(v)) ? Math.max(0, Number(v)) : 0);
const asDate = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? v : '');
const cleanNumbers = (o, keys) => ({ ...o, ...Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, asNumber(o[k])])) });
const cleanTexts = (o, keys) => Object.fromEntries(keys.map((k) => [k, String(o[k] ?? '')]));
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/** JSON with sorted keys: Postgres jsonb reorders keys, so plain strings cannot be compared. */
export function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map((v) => stableStringify(v ?? null)).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

// Total order over tuples, so that picking a winner never depends on which side it came from.
function compare(a, b) {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
  }
  return 0;
}
const later = (a, b, rank) => (!a ? b : !b ? a : compare(rank(a), rank(b)) >= 0 ? a : b);

function joinMaps(a, b, join) {
  const out = { ...a };
  for (const k of Object.keys(b)) out[k] = has(out, k) ? join(out[k], b[k]) : b[k];
  return out;
}

const effectiveTime = (item, field) => Math.max(asNumber(item?.[field]), asNumber(item?.restoredAt));
export const recordTime = (rec) => Math.max(effectiveTime(rec, 'lastReviewedAt'), asNumber(rec?.skippedAt));
const notebookKey = (item) => `${item.lessonId || ''}::${String(item.jp).trim()}`;
const trapKey = (item) => `${item.lessonId || ''}::${item.topic}`;
const resetTime = (records) => (has(asObject(records), RESET) ? asNumber(records[RESET]?.lastReviewedAt) : NO_RESET);

// Values that only grow (stars, wrong counts, practised exercises) are kept as { value: latest time seen }.
// `parts` stores those times only when they come from different reviews; it is void after the next review.
function partsOf(item, at, name, values) {
  const saved = asObject(item.parts);
  const out = saved.at === at ? { ...asObject(saved[name]) } : {};
  for (const v of values) if (!has(out, v)) out[v] = at;
  return out;
}
const joinTimes = (a, b) => joinMaps(a, b, Math.max);
const maxValue = (times) => Math.max(0, ...Object.keys(times).map(Number));
function newestOnly(times, since, prune) {
  const out = {};
  for (const [v, t] of Object.entries(times)) {
    if (t <= since) continue;
    if (prune && Object.entries(times).some(([w, u]) => Number(w) > Number(v) && u >= t)) continue;
    out[v] = t;
  }
  return out;
}
function savedParts(at, groups) {
  const mixed = Object.values(groups).some((times) => Object.values(times).some((t) => t !== at));
  return mixed ? { parts: { at, ...groups } } : {};
}

/** Read a stored or uploaded state into independently mergeable pieces. */
function readPieces(raw) {
  const s = asObject(raw);
  const records = asObject(s.records);
  const reset = resetTime(records);
  const out = { reset, settings: {}, lessons: {}, deleted: {}, notebook: {}, traps: {}, days: {} };

  const def = defaultState().settings;
  for (const [field, valid] of Object.entries(SETTING_FIELDS)) {
    const stamped = asObject(records[SETTING + field]);
    const at = asNumber(stamped.lastReviewedAt);
    if (at && valid(stamped.value)) {
      out.settings[field] = { value: stamped.value, at };
      continue;
    }
    let value = asObject(s.settings)[field];
    if (field === 'model' && value === 'gemini-2.5-flash') value = DEFAULT_MODEL; // the previous default
    if (!valid(value)) value = def[field];
    out.settings[field] = { value, at: 0, isDefault: value === def[field] }; // an unstamped default is not a choice
  }

  for (const [id, value] of Object.entries(records)) {
    const rec = asObject(value);
    if (id.startsWith(DELETED)) out.deleted[id.slice(DELETED.length)] = asNumber(rec.lastReviewedAt);
    if (id.startsWith(DAY)) {
      out.days[id.slice(DAY.length)] = {
        epoch: has(rec, 'epoch') ? asNumber(rec.epoch) : NO_RESET,
        date: asDate(rec.date),
        reviews: asNumber(rec.reviews),
        sentences: asNumber(rec.sentences),
        ids: (Array.isArray(rec.ids) ? rec.ids : []).map(String),
        at: asNumber(rec.lastReviewedAt),
      };
    }
    if (id.startsWith('~')) continue;
    const { skipped, skippedAt, stars, usedExerciseSeqs, parts, ...body } = rec;
    const at = effectiveTime(rec, 'lastReviewedAt');
    const studied = Boolean(rec.status) && rec.status !== 'new';
    out.lessons[id] = {
      review: studied ? { at, body } : null,
      skip: { at: recordTime(rec), value: Boolean(skipped) },
      stars: studied ? partsOf(rec, at, 'stars', [asNumber(stars)]) : {},
      seqs: studied ? partsOf(rec, at, 'seqs', Array.isArray(usedExerciseSeqs) ? usedExerciseSeqs : []) : {},
    };
  }

  for (const item of asList(s.notebook)) {
    if (!item.jp) continue;
    const key = notebookKey(item);
    out.notebook[key] = laterItem(out.notebook[key], { at: effectiveTime(item, 'createdAt'), body: item });
  }
  for (const item of asList(s.traps)) {
    if (!item.topic) continue;
    const { wrongCount, parts, ...body } = item;
    const at = effectiveTime(item, 'updatedAt');
    const key = trapKey(item);
    const trap = { at, body, wrong: partsOf(item, at, 'wrong', [asNumber(wrongCount) || 1]) };
    out.traps[key] = has(out.traps, key) ? joinTrap(out.traps[key], trap) : trap;
  }

  // Older versions only write daily totals: whatever the per-device counters do not explain is theirs.
  const daily = asObject(s.daily);
  const plainDate = asDate(daily.date);
  out.date = [plainDate, ...Object.values(out.days).map((d) => d.date)].sort().pop();
  if (plainDate && plainDate === out.date) {
    const known = totals(Object.entries(out.days).filter(([dev, d]) => dev !== LEGACY_DEVICE && d.epoch === reset && d.date === plainDate));
    const rest = {
      epoch: reset,
      date: plainDate,
      reviews: Math.max(0, asNumber(daily.reviewCount) - known.reviews),
      sentences: Math.max(0, asNumber(daily.sentencesCreated) - known.sentences),
      ids: (Array.isArray(daily.newCompletedIds) ? daily.newCompletedIds : []).map(String).filter((id) => !known.ids.includes(id)),
      at: 0,
    };
    if (rest.reviews || rest.sentences || rest.ids.length) {
      out.days[LEGACY_DEVICE] = out.days[LEGACY_DEVICE] ? joinDay(out.days[LEGACY_DEVICE], rest) : rest;
    }
  }

  const streak = asObject(records[STREAK]);
  const lastActive = asDate(daily.lastActiveDate);
  out.streak =
    asDate(streak.date) && streak.date >= lastActive
      ? { epoch: has(streak, 'epoch') ? asNumber(streak.epoch) : NO_RESET, date: streak.date, value: asNumber(streak.value), at: asNumber(streak.lastReviewedAt) }
      : { epoch: reset, date: lastActive, value: asNumber(daily.streak), at: 0 };
  return out;
}

const laterItem = (a, b) => later(a, b, (x) => [x.at, stableStringify(x.body)]);
const joinTrap = (a, b) => ({ ...laterItem(a, b), wrong: joinTimes(a.wrong, b.wrong) });
const joinLesson = (a, b) => ({
  review: later(a.review, b.review, (x) => [x.at, asNumber(x.body.reps), stableStringify(x.body)]),
  skip: later(a.skip, b.skip, (x) => [x.at, x.value]),
  stars: joinTimes(a.stars, b.stars),
  seqs: joinTimes(a.seqs, b.seqs),
});
function joinDay(a, b) {
  const order = compare([a.epoch, a.date], [b.epoch, b.date]);
  if (order) return order > 0 ? a : b;
  return {
    ...a,
    reviews: Math.max(a.reviews, b.reviews),
    sentences: Math.max(a.sentences, b.sentences),
    ids: Array.from(new Set([...a.ids, ...b.ids])),
    at: Math.max(a.at, b.at),
  };
}
function totals(days) {
  return {
    reviews: days.reduce((n, [, d]) => n + d.reviews, 0),
    sentences: days.reduce((n, [, d]) => n + d.sentences, 0),
    ids: Array.from(new Set(days.flatMap(([, d]) => d.ids))).sort(),
  };
}

function joinPieces(a, b) {
  return {
    reset: Math.max(a.reset, b.reset),
    settings: joinMaps(a.settings, b.settings, (x, y) => later(x, y, (v) => [v.at, v.isDefault ? 0 : 1, stableStringify(v.value)])),
    lessons: joinMaps(a.lessons, b.lessons, joinLesson),
    deleted: joinTimes(a.deleted, b.deleted),
    notebook: joinMaps(a.notebook, b.notebook, laterItem),
    traps: joinMaps(a.traps, b.traps, joinTrap),
    days: joinMaps(a.days, b.days, joinDay),
    date: a.date >= b.date ? a.date : b.date,
    streak: later(a.streak, b.streak, (x) => [x.epoch, x.date, x.value, x.at]),
  };
}

/** Write merged pieces back as a normal state that older versions can also read. */
function writeState(p) {
  const since = p.reset;
  const epoch = since === NO_RESET ? {} : { epoch: since };
  const records = {};
  if (since !== NO_RESET) records[RESET] = { lastReviewedAt: since };

  const settings = {};
  for (const [field, { value, at }] of Object.entries(p.settings)) {
    settings[field] = value;
    if (at) records[SETTING + field] = { value, lastReviewedAt: at };
  }

  for (const [id, { review, skip, stars, seqs }] of Object.entries(p.lessons)) {
    if (review && review.at > since) {
      const starTimes = newestOnly(stars, since, true);
      const seqTimes = newestOnly(seqs, since, false);
      records[id] = {
        ...review.body,
        stars: maxValue(starTimes),
        usedExerciseSeqs: Object.keys(seqTimes).map(Number).sort((x, y) => x - y),
        skipped: skip.value,
        ...(skip.at > review.at ? { skippedAt: skip.at } : {}),
        ...savedParts(review.at, { stars: starTimes, seqs: seqTimes }),
      };
    } else if (skip.at > since) {
      records[id] = { status: 'new', stars: 0, usedExerciseSeqs: [], skipped: skip.value, lastReviewedAt: skip.at };
    }
  }

  const notebook = [];
  for (const [key, at] of Object.entries(p.deleted)) if (at > since) records[DELETED + key] = { lastReviewedAt: at };
  for (const [key, { at, body }] of Object.entries(p.notebook)) {
    if (at > since && !(has(p.deleted, key) && p.deleted[key] >= at)) notebook.push(body);
  }
  notebook.sort((x, y) => asNumber(y.createdAt) - asNumber(x.createdAt) || compare([notebookKey(x)], [notebookKey(y)]));

  const traps = [];
  for (const { at, body, wrong } of Object.values(p.traps)) {
    if (at <= since) continue;
    const wrongTimes = newestOnly(wrong, since, true);
    traps.push({ ...body, wrongCount: maxValue(wrongTimes), ...savedParts(at, { wrong: wrongTimes }) });
  }
  traps.sort((x, y) => asNumber(y.updatedAt) - asNumber(x.updatedAt) || compare([trapKey(x)], [trapKey(y)]));

  const days = Object.entries(p.days).filter(([, d]) => d.epoch === since && d.date === p.date);
  for (const [device, d] of days) {
    records[DAY + device] = { ...epoch, date: d.date, reviews: d.reviews, sentences: d.sentences, ids: d.ids.slice().sort(), lastReviewedAt: d.at };
  }
  const today = totals(days);
  const streak = p.streak.epoch === since ? p.streak : { date: '', value: 0 };
  if (streak.date) records[STREAK] = { ...epoch, date: streak.date, value: streak.value, lastReviewedAt: streak.at };

  return {
    version: 1,
    settings,
    records,
    daily: {
      date: p.date || todayKey(),
      newCompletedIds: today.ids,
      reviewCount: today.reviews,
      sentencesCreated: today.sentences,
      streak: streak.value,
      lastActiveDate: streak.value ? streak.date : '',
    },
    notebook,
    traps,
  };
}

/**
 * Merge two grammar state snapshots for multi-device offline sync.
 * The result does not depend on argument order, grouping or repetition (tests/grammar_fixes.test.cjs).
 */
export function mergeGrammarStates(localState, remoteState) {
  return writeState(joinPieces(readPieces(localState), readPieces(remoteState)));
}

/** Streak to show now: a streak not continued yesterday or today is over. */
export function currentStreak(daily, now = new Date()) {
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  return (daily?.lastActiveDate || '') >= todayKey(yesterday) ? asNumber(daily.streak) : 0;
}

export function createStorage(backend = globalThis.localStorage, options = {}) {
  const prefix = options.namespace || DEFAULT_PREFIX;
  const KEYS = {
    STATE: `${prefix}state`,
    API_KEY: `${DEFAULT_PREFIX}gemini_api_key`,
    DRAFT: `${prefix}session_draft`,
    AI_SUMMARY: `${DEFAULT_PREFIX}ai_summary_cache`,
    META: `${prefix}sync_meta`,
    DEVICE: `${DEFAULT_PREFIX}device_id`,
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

    // One-time migration from standalone preview storage: the first account on this device takes it over,
    // then the old key is renamed so that later accounts never inherit it.
    if (prefix !== DEFAULT_PREFIX) {
      const legacyRaw = readRaw(`${DEFAULT_PREFIX}state`);
      const legacy = safeParse(legacyRaw, null);
      if (legacy && typeof legacy === 'object' && (Object.keys(legacy.records || {}).length || (legacy.notebook || []).length)) {
        if (!saved && !otherAccountExists()) {
          saved = legacy;
          writeRaw(KEYS.STATE, JSON.stringify(legacy));
        }
        writeRaw(`${DEFAULT_PREFIX}state_migrated`, legacyRaw);
        writeRaw(`${DEFAULT_PREFIX}state`, null);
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

    // Smoothly upgrade previous default model to gemini-3.5-flash-lite (a model the learner picked is stamped)
    if (!merged.settings.model || (merged.settings.model === 'gemini-2.5-flash' && !merged.records[`${SETTING}model`])) {
      merged.settings.model = DEFAULT_MODEL;
    }

    rollDaily(merged);
    return merged;
  }

  // Another account already used the grammar module on this device, so the preview data was taken over by it.
  function otherAccountExists() {
    try {
      for (let i = 0; i < (backend?.length || 0); i++) {
        if (/^gm_v1_u_.+_state$/.test(backend.key(i)) && backend.key(i) !== KEYS.STATE) return true;
      }
    } catch {
      // Storage without key enumeration
    }
    return false;
  }

  /** Start new daily counters when the calendar day changed. Returns true when it did. */
  function rollDaily(state) {
    const today = todayKey();
    if (state.daily.date === today) return false;
    state.daily = { ...state.daily, date: today, newCompletedIds: [], reviewCount: 0, sentencesCreated: 0 };
    saveState(state);
    return true;
  }

  // Timestamp for a new change: later than the last reset and than the value it replaces, even if clocks differ.
  function stamp(state, after = 0) {
    return Math.max(Date.now(), resetTime(state.records) + 1, after + 1);
  }

  function deviceId() {
    let id = readRaw(KEYS.DEVICE);
    if (!id) {
      id = Math.random().toString(36).slice(2, 10);
      writeRaw(KEYS.DEVICE, id);
    }
    return id;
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
    state.records[STREAK] = { ...epochOf(state), date: today, value: state.daily.streak, lastReviewedAt: stamp(state) };
    return state;
  }

  function epochOf(state) {
    const reset = resetTime(state.records);
    return reset === NO_RESET ? {} : { epoch: reset };
  }

  /** Count finished practice under this device's own counter, so that devices add up instead of overwriting. */
  function recordStudy(state, { sentences = 0, reviews = 0, lessonId = '' }) {
    rollDaily(state);
    const key = DAY + deviceId();
    const epoch = epochOf(state);
    const prev = asObject(state.records[key]);
    const own = prev.date === state.daily.date && prev.epoch === epoch.epoch ? prev : { reviews: 0, sentences: 0, ids: [] };
    state.records[key] = {
      ...epoch,
      date: state.daily.date,
      reviews: own.reviews + reviews,
      sentences: own.sentences + sentences,
      ids: Array.from(new Set([...own.ids, ...(lessonId ? [lessonId] : [])])),
      lastReviewedAt: stamp(state),
    };
    state.daily.reviewCount = (state.daily.reviewCount || 0) + reviews;
    state.daily.sentencesCreated = (state.daily.sentencesCreated || 0) + sentences;
    if (lessonId && !state.daily.newCompletedIds.includes(lessonId)) state.daily.newCompletedIds.push(lessonId);
    saveState(state);
  }

  function saveSettings(state, patch) {
    state.settings = { ...state.settings };
    for (const [field, value] of Object.entries(patch)) {
      if (!SETTING_FIELDS[field]?.(value)) continue;
      state.settings[field] = value;
      const key = SETTING + field;
      state.records[key] = { value, lastReviewedAt: stamp(state, asNumber(state.records[key]?.lastReviewedAt)) };
    }
    saveState(state);
  }

  /** "已熟悉・跳過" is stamped on its own, so it never competes with a review from another device. */
  function setSkipped(state, lessonId, skipped) {
    const prev = state.records[lessonId];
    const at = stamp(state, recordTime(prev));
    state.records[lessonId] =
      prev?.status && prev.status !== 'new'
        ? { ...prev, skipped, skippedAt: at }
        : { status: 'new', stars: 0, usedExerciseSeqs: [], skipped, lastReviewedAt: at };
    saveState(state);
  }

  /** Clear all progress in place and leave a reset time, so that older data in the cloud is dropped on sync. */
  function resetState(state) {
    const times = [
      ...Object.entries(state.records).filter(([id]) => !id.startsWith(SETTING)).map(([, rec]) => recordTime(rec)),
      ...state.notebook.map((n) => effectiveTime(n, 'createdAt')),
      ...state.traps.map((t) => effectiveTime(t, 'updatedAt')),
    ];
    const reset = Math.max(stamp(state), ...times);
    const records = { [RESET]: { lastReviewedAt: reset } };
    for (const [id, rec] of Object.entries(state.records)) if (id.startsWith(SETTING)) records[id] = rec;
    records[STREAK] = { epoch: reset, date: todayKey(), value: 0, lastReviewedAt: reset };
    Object.assign(state, { records, daily: defaultState().daily, notebook: [], traps: [] });
    saveState(state);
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
      ...entry,
      createdAt: stamp(state, asNumber(state.records[DELETED + notebookKey(entry)]?.lastReviewedAt)),
    });
    saveState(state);
    return true;
  }

  function removeNotebookEntry(state, entryId) {
    for (const n of state.notebook) {
      if (n.id !== entryId) continue;
      state.records[DELETED + notebookKey(n)] = { lastReviewedAt: stamp(state, effectiveTime(n, 'createdAt')) };
    }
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
      existing.updatedAt = stamp(state, effectiveTime(existing, 'updatedAt'));
    } else {
      state.traps.unshift({
        id: `tr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        wrongCount: 1,
        mastered: false,
        ...trapEntry,
        updatedAt: stamp(state),
      });
    }
    saveState(state);
  }

  function toggleTrapMastered(state, trapId) {
    const item = state.traps.find((t) => t.id === trapId);
    if (item) {
      item.mastered = !item.mastered;
      item.updatedAt = stamp(state, effectiveTime(item, 'updatedAt'));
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
    // A restore replaces everything: clear first, then stamp the backup as newer than whatever the cloud still has.
    const next = loadState();
    resetState(next);
    const restoredAt = stamp(next);
    // Round-trip through the merge to drop unknown settings and force numbers (a backup may come from anywhere).
    const backup = mergeGrammarStates(parsed.state, null);
    for (const [id, rec] of Object.entries(backup.records)) {
      if (id.startsWith('~')) continue;
      const { parts, ...clean } = rec;
      next.records[id] = { ...cleanNumbers(clean, ['stability', 'difficulty', 'reps', 'lapses', 'intervalDays', 'dueAt', 'lastReviewedAt', 'skippedAt']), restoredAt };
    }
    next.notebook = backup.notebook.map((n) => ({
      ...cleanTexts(n, ['id', 'lessonId', 'lessonTitle', 'level', 'jp', 'kana', 'zh', 'aiNote']),
      createdAt: asNumber(n.createdAt),
      restoredAt,
    }));
    next.traps = backup.traps.map((t) => ({
      ...cleanTexts(t, ['id', 'lessonId', 'lessonTitle', 'level', 'topic', 'correctOption', 'wrongOption', 'explanation']),
      wrongCount: t.wrongCount,
      mastered: Boolean(t.mastered),
      updatedAt: asNumber(t.updatedAt),
      restoredAt,
    }));
    saveSettings(next, backup.settings);
    if (backup.daily.lastActiveDate) {
      next.daily.streak = backup.daily.streak;
      next.daily.lastActiveDate = backup.daily.lastActiveDate;
      next.records[STREAK] = { ...epochOf(next), date: backup.daily.lastActiveDate, value: backup.daily.streak, lastReviewedAt: restoredAt };
    }
    if (backup.daily.date === todayKey()) {
      recordStudy(next, { sentences: backup.daily.sentencesCreated, reviews: backup.daily.reviewCount });
      for (const lessonId of backup.daily.newCompletedIds) recordStudy(next, { lessonId });
    }
    saveState(next);
    const summaries = Object.entries(asObject(parsed.aiSummaryCache)).filter(([, v]) => v && typeof v === 'object');
    if (summaries.length) writeRaw(KEYS.AI_SUMMARY, JSON.stringify(Object.fromEntries(summaries)));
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
    rollDaily,
    stamp,
    touchStreak,
    recordStudy,
    saveSettings,
    setSkipped,
    resetState,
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
