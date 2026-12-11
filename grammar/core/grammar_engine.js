// Pure JS Grammar Learning Engine (zero DOM dependencies, unit-testable).
// Handles tile puzzle generation, trap quiz formatting, 4-step lesson assembly,
// daily schedule planning, and FSRS-style spaced repetition scheduling.

export const LEVEL_ORDER = ['N5', 'N4', 'N3', 'N2', 'N1'];
const DAY_MS = 24 * 60 * 60 * 1000;

// Deterministic PRNG (Mulberry32) so tests can be reproducible while UI can pass Date.now()
export function createRng(seed = Date.now()) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle(arr, rng = Math.random) {
  const out = arr.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function normalizeSentence(text) {
  return String(text || '')
    .trim()
    .replace(/[\s\u3000]+/g, '')
    .replace(/[。．.]+$/g, '');
}

/**
 * Exact reference match check (strict kanji mode: requires exact characters,
 * ignoring only whitespace and trailing period).
 */
export function isExactReferenceMatch(userText, referenceJp) {
  if (!userText || !referenceJp) return false;
  return normalizeSentence(userText) === normalizeSentence(referenceJp);
}

/**
 * Split a Japanese sentence into 3-6 natural word/phrase tiles.
 * Uses space-separated kana reading as a boundary guide when aligned,
 * otherwise falls back to particle/punctuation chunking.
 */
export function segmentJapaneseTiles(jp, kana = '') {
  const cleanJp = String(jp || '').trim();
  if (!cleanJp) return [];

  // Strategy A: try splitting by punctuation + common particle boundaries
  // Keep particles attached to preceding noun/phrase (bunsetsu style), e.g. "窓から" "海が" "見えます。"
  const rawChunks = [];
  let buf = '';
  const chars = Array.from(cleanJp);

  const isPunct = (ch) => /[、。！？「」『』・]/.test(ch);
  const isKanji = (ch) => /[\u4e00-\u9faf\u3400-\u4dbf々]/.test(ch);
  const isKata = (ch) => /[\u30a0-\u30ffー]/.test(ch);
  const isHira = (ch) => /[\u3040-\u309f]/.test(ch);

  const particles1 = new Set(['は', 'が', 'を', 'に', 'で', 'へ', 'と', 'も', 'の', 'や', 'か']);
  const particles2 = ['から', 'まで', 'より', 'けど', 'ので', 'のに', 'だけ', 'しか', 'など', 'ても', 'でも', 'には', 'では'];

  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    buf += ch;

    // Split immediately after clause punctuation
    if (ch === '、' || ch === '。' || ch === '！' || ch === '？') {
      if (buf.trim()) rawChunks.push(buf);
      buf = '';
      continue;
    }

    const next = chars[i + 1] || '';
    const next2 = (chars[i + 1] || '') + (chars[i + 2] || '');

    // Don't split if next char is punctuation or closing quote
    if (!next || isPunct(next)) continue;

    // Check 2-char particle ending at current position
    const tail2 = buf.slice(-2);
    if (
      buf.length >= 3 &&
      particles2.includes(tail2) &&
      (isKanji(next) || isKata(next) || !isHira(next))
    ) {
      rawChunks.push(buf);
      buf = '';
      continue;
    }

    // Check 1-char particle ending at current position followed by content word start
    if (
      buf.length >= 2 &&
      particles1.has(ch) &&
      !particles2.includes(ch + next) &&
      !particles1.has(next) &&
      (isKanji(next) || isKata(next) || (buf.length >= 3 && isHira(next) && !['て', 'で', 'た', 'だ', 'ない', 'ます'].some((s) => next2.startsWith(s))))
    ) {
      rawChunks.push(buf);
      buf = '';
    }
  }
  if (buf.trim()) rawChunks.push(buf);

  // Balance chunk count to 3..6 tiles so mobile tapping feels crisp
  let tiles = rawChunks.filter(Boolean);

  // If too few tiles (< 3), try splitting long chunks (> 6 chars) gently at transition points
  if (tiles.length < 3) {
    const expanded = [];
    for (const chunk of tiles) {
      if (chunk.length >= 6) {
        const mid = Math.ceil(chunk.length / 2);
        expanded.push(chunk.slice(0, mid), chunk.slice(mid));
      } else {
        expanded.push(chunk);
      }
    }
    tiles = expanded;
  }

  // If too many tiles (> 6), merge shortest adjacent pairs
  while (tiles.length > 6) {
    let minIdx = 0;
    let minLen = Infinity;
    for (let i = 0; i < tiles.length - 1; i++) {
      const combined = tiles[i].length + tiles[i + 1].length;
      if (combined < minLen) {
        minLen = combined;
        minIdx = i;
      }
    }
    tiles.splice(minIdx, 2, tiles[minIdx] + tiles[minIdx + 1]);
  }

  return tiles;
}

const DISTRACTOR_SWAPS = [
  ['が', 'を'],
  ['を', 'が'],
  ['は', 'が'],
  ['に', 'で'],
  ['で', 'に'],
  ['へ', 'で'],
  ['から', 'まで'],
  ['まで', 'から'],
  ['けど', 'ので'],
  ['ので', 'のに'],
  ['のに', 'ので'],
  ['ても', 'たら'],
  ['です。', 'でした。'],
  ['ます。', 'ません。'],
  ['ません。', 'ます。'],
];

/**
 * Create a plausible single distractor tile by swapping a particle/ending
 * on one of the real tiles.
 */
export function makeDistractorTile(tiles, rng = Math.random) {
  const existing = new Set(tiles);
  const candidates = [];
  for (const tile of tiles) {
    for (const [from, to] of DISTRACTOR_SWAPS) {
      if (tile.endsWith(from) && tile.length > from.length) {
        const fake = tile.slice(0, -from.length) + to;
        if (!existing.has(fake)) candidates.push(fake);
      }
    }
  }
  if (!candidates.length) return null;
  return candidates[Math.floor(rng() * candidates.length)];
}

/**
 * Build a Word-Tile warmup quiz from a lesson's examples.
 */
export function buildTileQuiz(lesson, options = {}) {
  const rng = options.rng || Math.random;
  const excludeSeqs = new Set(options.excludeSeqs || []);
  const pool = (lesson.examples || []).filter(
    (ex) => ex.jp && ex.zh && !excludeSeqs.has(ex.seq) && ex.jp.length >= 5 && ex.jp.length <= 36
  );
  const fallbackPool = (lesson.examples || []).filter((ex) => ex.jp && ex.zh && !excludeSeqs.has(ex.seq));
  const candidates = pool.length ? pool : fallbackPool;
  if (!candidates.length) return null;

  const chosen = candidates[Math.floor(rng() * candidates.length)];
  const correctTiles = segmentJapaneseTiles(chosen.jp, chosen.kana);
  if (correctTiles.length < 2) return null;

  const distractor = options.withDistractor === false ? null : makeDistractorTile(correctTiles, rng);
  const allTiles = distractor
    ? correctTiles.map((text, i) => ({ id: `t${i}`, text, isDistractor: false })).concat([
        { id: 'd0', text: distractor, isDistractor: true },
      ])
    : correctTiles.map((text, i) => ({ id: `t${i}`, text, isDistractor: false }));

  // Ensure shuffled order differs from correct order when possible
  let shuffledTiles = shuffle(allTiles, rng);
  if (
    shuffledTiles.slice(0, correctTiles.length).map((t) => t.text).join('') === correctTiles.join('') &&
    shuffledTiles.length > 2
  ) {
    [shuffledTiles[0], shuffledTiles[shuffledTiles.length - 1]] = [
      shuffledTiles[shuffledTiles.length - 1],
      shuffledTiles[0],
    ];
  }

  return {
    type: 'tile',
    seq: chosen.seq,
    zh: chosen.zh,
    answerJp: chosen.jp,
    answerKana: chosen.kana || '',
    correctTiles,
    shuffledTiles,
    hasDistractor: Boolean(distractor),
  };
}

export function checkTileAnswer(selectedTexts, correctTiles) {
  return normalizeSentence(selectedTexts.join('')) === normalizeSentence(correctTiles.join(''));
}

/**
 * Build a Trap Buster 2-choice quiz from lesson's （罠） exercises.
 */
export function buildTrapQuiz(lesson, options = {}) {
  const rng = options.rng || Math.random;
  const excludeSeqs = new Set(options.excludeSeqs || []);
  const traps = (lesson.exercises || []).filter(
    (ex) => ex.kind === 'trap' && ex.trapQuiz && !excludeSeqs.has(ex.seq)
  );
  const pool = traps.length
    ? traps
    : (lesson.exercises || []).filter((ex) => ex.kind === 'trap' && ex.trapQuiz);
  if (!pool.length) return null;

  const ex = pool[Math.floor(rng() * pool.length)];
  const q = ex.trapQuiz;
  const pair = shuffle(
    [
      { text: q.correctOption, isCorrect: true, label: q.correctLabel || '正確用法' },
      { text: q.wrongOption, isCorrect: false, label: q.wrongLabel || '常見誤用' },
    ],
    rng
  );

  return {
    type: 'trap',
    seq: ex.seq,
    mode: q.mode,
    topic: q.topic,
    question: q.question,
    options: pair,
    correctOption: q.correctOption,
    wrongOption: q.wrongOption,
    explanation: q.explanation,
    readingHint: ex.readingHint || '',
  };
}

/**
 * Pick an unseen exercise of preferred kinds, falling back to seen ones if exhausted.
 */
export function pickExercise(lesson, preferredKinds, usedSeqs = [], rng = Math.random) {
  const used = new Set(usedSeqs);
  const all = (lesson.exercises || []).filter((e) => preferredKinds.includes(e.kind));
  if (!all.length) return null;

  // Prefer exercises that have Chinese prompt/translation and haven't been practiced yet
  const unseenWithZh = all.filter((e) => !used.has(e.seq) && e.zh);
  if (unseenWithZh.length) return unseenWithZh[Math.floor(rng() * unseenWithZh.length)];

  const unseenAny = all.filter((e) => !used.has(e.seq));
  if (unseenAny.length) return unseenAny[Math.floor(rng() * unseenAny.length)];

  const withZh = all.filter((e) => e.zh);
  const pool = withZh.length ? withZh : all;
  return pool[Math.floor(rng() * pool.length)];
}

/**
 * Assemble a complete 4-step commute lesson session (~3 mins):
 *  - overview (3 examples + trap preview + source URL)
 *  - warmup: 1 tile puzzle + 1 trap quiz (or 2nd tile if lesson has no trap quiz)
 *  - practice (3 AI-graded full-typing exercises):
 *      1) guided (CSV guided/transform/dialogue)
 *      2) roleplay (AI Japanese friend/staff micro-dialogue)
 *      3) free (CSV free creation or personalized life prompt)
 */
export function buildNewLessonSession(lesson, record = null, options = {}) {
  const rng = options.rng || Math.random;
  const usedSeqs = record?.usedExerciseSeqs || [];
  const steps = [];

  // Step 1: Overview
  const overviewExamples = (lesson.examples || []).slice(0, 3);
  const firstTrap = (lesson.exercises || []).find((e) => e.kind === 'trap');
  steps.push({
    type: 'overview',
    lessonId: lesson.id,
    title: lesson.title,
    level: lesson.level,
    url: lesson.url,
    examples: overviewExamples,
    trapPreview: firstTrap
      ? {
          topic: firstTrap.prompt,
          tip: firstTrap.zh || firstTrap.answerJp,
          answerJp: firstTrap.answerJp,
        }
      : null,
  });

  // Step 2: Warmup (local, zero API latency)
  const tile1 = buildTileQuiz(lesson, { rng });
  if (tile1) steps.push(tile1);

  const trap1 = buildTrapQuiz(lesson, { rng });
  if (trap1) {
    steps.push(trap1);
  } else {
    const tile2 = buildTileQuiz(lesson, { rng, excludeSeqs: tile1 ? [tile1.seq] : [] });
    if (tile2) steps.push(tile2);
  }

  // Step 3: 3 Active Production exercises (strict hand-typing + AI grading)
  const guidedEx = pickExercise(lesson, ['guided', 'transform', 'dialogue'], usedSeqs, rng);
  if (guidedEx) {
    steps.push({
      type: 'production',
      mode: 'guided',
      seq: guidedEx.seq,
      lessonId: lesson.id,
      prompt: guidedEx.prompt,
      readingHint: guidedEx.readingHint || '',
      zh: guidedEx.zh || '',
      answerJp: guidedEx.answerJp || '',
      answerKana: guidedEx.answerKana || '',
      aiOnly: Boolean(guidedEx.aiOnly),
    });
  }

  // Exercise 2: Roleplay micro-dialogue (AI generates opening line in background during warmup)
  steps.push({
    type: 'production',
    mode: 'roleplay',
    seq: -1,
    lessonId: lesson.id,
    prompt: `使用「${lesson.title}」自然回覆對方的話`,
    readingHint: '',
    zh: '',
    answerJp: '',
    answerKana: '',
    roleplayData: null,
  });

  // Exercise 3: Personalized Free Creation
  const freeEx = pickExercise(lesson, ['free'], usedSeqs, rng);
  steps.push({
    type: 'production',
    mode: 'free',
    seq: freeEx ? freeEx.seq : -2,
    lessonId: lesson.id,
    prompt: freeEx ? freeEx.prompt : '自由造句（結合你的日常生活、通勤或興趣）',
    readingHint: freeEx?.readingHint || '',
    zh: freeEx?.zh || `請用「${lesson.title}」造一句貼近你自己日常生活的真實句子。`,
    answerJp: freeEx?.answerJp || '',
    answerKana: freeEx?.answerKana || '',
    isCustomFree: !freeEx,
  });

  return {
    kind: 'new_lesson',
    lessonId: lesson.id,
    level: lesson.level,
    title: lesson.title,
    url: lesson.url,
    startedAt: Date.now(),
    stepIndex: 0,
    steps,
    results: [],
  };
}

/**
 * Assemble a short ~2 min review session (up to maxItems=3 due lessons).
 * Picks unseen exercises from each due lesson and mixes in 1 roleplay when >= 2 items.
 */
export function buildReviewSession(dueLessons, records = {}, options = {}) {
  const rng = options.rng || Math.random;
  const maxItems = options.maxItems || 3;
  const selected = dueLessons.slice(0, maxItems);
  const steps = [];

  selected.forEach((lesson, idx) => {
    const rec = records[lesson.id];
    const usedSeqs = rec?.usedExerciseSeqs || [];
    // Make the middle item a roleplay challenge for variety when there are >= 2 review items
    if (idx === 1 && selected.length >= 2) {
      steps.push({
        type: 'production',
        mode: 'roleplay',
        seq: -1,
        lessonId: lesson.id,
        lessonTitle: lesson.title,
        lessonLevel: lesson.level,
        lessonUrl: lesson.url,
        prompt: `使用「${lesson.title}」自然回覆對方的話`,
        readingHint: '',
        zh: '',
        answerJp: '',
        answerKana: '',
        roleplayData: null,
      });
      return;
    }

    const ex =
      pickExercise(lesson, ['guided', 'transform', 'free', 'dialogue'], usedSeqs, rng) ||
      (lesson.exercises || [])[0];
    if (ex) {
      steps.push({
        type: 'production',
        mode: ex.kind === 'free' ? 'free' : 'guided',
        seq: ex.seq,
        lessonId: lesson.id,
        lessonTitle: lesson.title,
        lessonLevel: lesson.level,
        lessonUrl: lesson.url,
        prompt: ex.prompt,
        readingHint: ex.readingHint || '',
        zh: ex.zh || '',
        answerJp: ex.answerJp || '',
        answerKana: ex.answerKana || '',
        aiOnly: Boolean(ex.aiOnly),
      });
    }
  });

  return {
    kind: 'review',
    startedAt: Date.now(),
    stepIndex: 0,
    steps,
    results: [],
  };
}

/**
 * Map AI grading verdict + retry state to an FSRS rating.
 */
export function verdictToRating(verdict, usedRetry = false) {
  if (verdict === 'natural') return usedRetry ? 'good' : 'easy';
  if (verdict === 'correct_improvable') return usedRetry ? 'hard' : 'good';
  if (verdict === 'minor_issue') return 'hard';
  return 'again';
}

/**
 * FSRS-inspired spaced repetition scheduler for grammar lessons.
 * Keeps intervals sensible for daily commute study:
 *   again -> 0.5 day (12h), hard -> max(1, S*1.2), good -> max(1, S*2.2), easy -> max(3, S*3.1)
 */
export function scheduleGrammarFsrs(prevRecord, rating, nowMs = Date.now()) {
  const prev = prevRecord || {
    status: 'new',
    stars: 0,
    stability: 0,
    difficulty: 5.0,
    reps: 0,
    lapses: 0,
    dueAt: 0,
    lastReviewedAt: 0,
    usedExerciseSeqs: [],
    skipped: false,
  };

  let stability = prev.stability || 0;
  let difficulty = prev.difficulty ?? 5.0;
  let reps = prev.reps || 0;
  let lapses = prev.lapses || 0;
  let intervalDays = 1;

  if (rating === 'again') {
    lapses += 1;
    difficulty = Math.min(10, Number((difficulty + 0.8).toFixed(2)));
    stability = Math.max(0.5, Number(((stability || 1) * 0.4).toFixed(2)));
    intervalDays = 0.5;
  } else if (rating === 'hard') {
    reps += 1;
    difficulty = Math.min(10, Number((difficulty + 0.2).toFixed(2)));
    stability = stability < 1 ? 1.0 : Number((stability * 1.25).toFixed(2));
    intervalDays = Math.max(1, Math.round(stability));
  } else if (rating === 'good') {
    reps += 1;
    difficulty = Math.max(1, Number((difficulty - 0.1).toFixed(2)));
    stability = stability < 1 ? 2.0 : Number((stability * 2.1).toFixed(2));
    intervalDays = Math.max(1, Math.round(stability));
  } else {
    // easy
    reps += 1;
    difficulty = Math.max(1, Number((difficulty - 0.3).toFixed(2)));
    stability = stability < 1 ? 4.0 : Number((stability * 2.9).toFixed(2));
    intervalDays = Math.max(3, Math.round(stability));
  }

  // Cap at 180 days
  intervalDays = Math.min(180, intervalDays);
  const dueAt = nowMs + intervalDays * DAY_MS;

  // Star mastery:
  // 1 star: introduced/warmed up; 2 stars: completed production at least once;
  // 3 stars: stability >= 14 days and last rating wasn't again
  let stars = Math.max(prev.stars || 0, 1);
  if (rating !== 'again') stars = Math.max(stars, 2);
  if (stability >= 14 && rating !== 'again') stars = 3;

  const status =
    rating === 'again'
      ? 'weak'
      : stability >= 14
        ? 'mastered'
        : 'learning';

  return {
    ...prev,
    status,
    stars,
    stability,
    difficulty,
    reps,
    lapses,
    intervalDays,
    dueAt,
    lastReviewedAt: nowMs,
    skipped: false,
  };
}

/**
 * Compute today's commute dashboard state from index metadata and user progress.
 */
export function computeDailyPlan(indexLessons, records = {}, settings = {}, daily = {}, nowMs = Date.now()) {
  const startLevel = settings.startLevel || 'N5';
  const dailyNewTarget = settings.dailyNewTarget || 1;
  const startIdx = Math.max(0, LEVEL_ORDER.indexOf(startLevel));
  const allowedLevels = new Set(LEVEL_ORDER.slice(startIdx));

  // Find next unlearned, non-skipped lesson starting from startLevel
  let nextNewLesson = null;
  for (const lesson of indexLessons) {
    if (!allowedLevels.has(lesson.level)) continue;
    const rec = records[lesson.id];
    if (!rec || (rec.status === 'new' && !rec.skipped)) {
      nextNewLesson = lesson;
      break;
    }
  }

  // Find due lessons (learned, not skipped, dueAt <= nowMs), sorted most overdue first
  const dueLessons = indexLessons
    .filter((lesson) => {
      const rec = records[lesson.id];
      return rec && !rec.skipped && rec.status !== 'new' && rec.dueAt > 0 && rec.dueAt <= nowMs;
    })
    .sort((a, b) => (records[a.id].dueAt || 0) - (records[b.id].dueAt || 0));

  // Stats across all lessons
  let learnedCount = 0;
  let masteredCount = 0;
  let weakCount = 0;
  let skippedCount = 0;
  for (const lesson of indexLessons) {
    const rec = records[lesson.id];
    if (!rec) continue;
    if (rec.skipped) {
      skippedCount += 1;
      continue;
    }
    if (rec.status === 'mastered') {
      learnedCount += 1;
      masteredCount += 1;
    } else if (rec.status === 'learning') {
      learnedCount += 1;
    } else if (rec.status === 'weak') {
      learnedCount += 1;
      weakCount += 1;
    }
  }

  return {
    nextNewLesson,
    dueLessons,
    newDoneToday: (daily.newCompletedIds || []).length,
    dailyNewTarget,
    reviewDoneToday: daily.reviewCount || 0,
    sentencesCreatedToday: daily.sentencesCreated || 0,
    streak: daily.streak || 0,
    stats: {
      total: indexLessons.length,
      learned: learnedCount,
      mastered: masteredCount,
      weak: weakCount,
      skipped: skippedCount,
    },
  };
}
