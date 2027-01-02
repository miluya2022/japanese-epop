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
 * ignoring only whitespace and punctuation, such as the dash between a question and its answer). `alt` lists other answers that count as correct.
 */
export function isExactReferenceMatch(userText, referenceJp, alt = []) {
  if (!userText || !referenceJp) return false;
  const key = (s) => normalizeSentence(s).replace(/[、。，．,.？?！!「」『』—―–-]/g, '');
  const typed = key(userText);
  return Boolean(typed) && [referenceJp, ...(alt || [])].some((ref) => typed === key(ref));
}

const JA_WORD_SEGMENTER =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('ja', { granularity: 'word' })
    : null;

const BUNSETSU_ATTACH_HIRA = new Set([
  'は', 'が', 'を', 'に', 'で', 'へ', 'と', 'も', 'の', 'や', 'か', 'よ', 'ね', 'わ', 'な', 'ぞ', 'さ',
  'って', 'んで', 'じゃ', 'ちゃ', 'から', 'まで', 'より', 'けど', 'けれど', 'けれども', 'ので', 'のに',
  'だけ', 'しか', 'など', 'ても', 'でも', 'には', 'では', 'とは', 'へは', 'ばかり', 'ほど', 'くらい',
  'ぐらい', 'ながら', 'たり', 'し', 'ば', 'たら', 'なら', 'ま', 'まし', 'ます', 'ました', 'ませ',
  'ません', 'でした', 'です', 'す', 'すか', 'ですか', 'だ', 'だった', 'ない', 'なかった', 'た', 'て',
  'い', 'いる', 'いた', 'いま', 'います', 'いませ', 'いません', 'ていた', 'ている', 'ていました',
  'ていません', 'ん', 'んだ', 'んです', 'のです', 'のか', 'んだった', 'そう', 'よう', 'もう', 'こう',
  'ろう', 'とう', 'のう', 'ぼう', 'ごう', 'ぞう', 'らしい', 'みたい', 'られる', 'れる', 'させる',
  'せる', 'ちゃう', 'じゃう', 'しまっ', 'しまう', 'しまい', 'しまった', 'しまいます', 'くれ', 'くれる',
  'くれない', 'くれた', 'あげ', 'あげる', 'もらっ', 'もらう', 'ほし', 'ほしい', 'たい', 'たく',
  'たかった', 'かった', 'くない', 'くなかった', 'くて', 'すぎて', 'すぎる', 'くだ', 'さい', 'ください',
  'さん', 'くん', 'ちゃん',
]);

const KANJI_SUFFIX_ATTACH = new Set([
  '中', '的', '化', '者', '員', '家', '生', '語', '人', '様', '回', '円', '個', '本', '枚', '匹',
  '台', '冊', '階', '歳', '才', '月', '日', '年', '時', '分', '秒', '週', '年間', '時間', '週間',
  'か月', 'ヶ月', '先生', '下さい',
]);

const PREFIX_GLUE_NEXT = new Set(['お', 'ご', '毎', '各', '約', '第', '不', '無', '非']);

const isOnlyKata = (s) => /^[ァ-ヶー]+$/.test(s);
const isOnlyHira = (s) => /^[ぁ-ゖー]+$/.test(s);
const isOnlyDigits = (s) => /^[0-9０-９一二三四五六七八九十百千万]+$/.test(s);
const isPunctToken = (s) => /^[、。！？「」『』（）()・…—―〜～,.\?!]+$/.test(s);
const isOpenQuoteToken = (s) => /^[「『（(]$/.test(s);

/**
 * Split a Japanese sentence into natural bunsetsu tiles without EVER cutting a word in half.
 * 1. Respects explicit spaces in jp when already cleanly chunked (3..7 parts).
 * 2. Uses ICU Intl.Segmenter('ja', { granularity: 'word' }) to respect real word boundaries.
 * 3. Glues fragmented katakana words, honorific prefixes (お/ご), verb/adj inflections,
 *    particles, counters, and punctuation into natural bunsetsu chunks (max 6 tiles).
 */
export function segmentJapaneseTiles(jp, _kana = '') {
  const cleanJp = String(jp || '').trim();
  if (!cleanJp) return [];

  const spaceSplit = cleanJp.split(/[\s\u3000]+/).filter(Boolean);
  if (spaceSplit.length >= 3 && spaceSplit.length <= 7) {
    return spaceSplit;
  }

  // Fallback if Intl.Segmenter is unavailable in an older runtime
  if (!JA_WORD_SEGMENTER) {
    return spaceSplit.length >= 2 ? spaceSplit : [cleanJp];
  }

  const rawTokens = Array.from(JA_WORD_SEGMENTER.segment(cleanJp))
    .map((s) => s.segment.trim())
    .filter(Boolean);

  // Pass A: Glue fragmented katakana words (イン+フル+エン+サー -> インフルエンサー)
  // and alphanumeric tokens, plus honorific prefixes (お+酒 -> お酒)
  const glued = [];
  for (let i = 0; i < rawTokens.length; i++) {
    const tok = rawTokens[i];
    const prev = glued[glued.length - 1];
    if (prev && isOnlyKata(prev) && isOnlyKata(tok)) {
      glued[glued.length - 1] += tok;
      continue;
    }
    if (prev && /^[A-Za-z0-9０-９]+$/.test(prev) && /^[A-Za-z0-9０-９]+$/.test(tok)) {
      glued[glued.length - 1] += tok;
      continue;
    }
    if (prev && PREFIX_GLUE_NEXT.has(prev) && !isPunctToken(tok)) {
      glued[glued.length - 1] += tok;
      continue;
    }
    glued.push(tok);
  }

  // Pass B: Build natural Japanese bunsetsu (content word + conjugations + particles + punctuation)
  const bunsetsu = [];
  for (let i = 0; i < glued.length; i++) {
    const tok = glued[i];
    const prev = bunsetsu[bunsetsu.length - 1];
    if (!prev) {
      bunsetsu.push(tok);
      continue;
    }
    if (isOpenQuoteToken(prev)) {
      bunsetsu[bunsetsu.length - 1] += tok;
      continue;
    }
    if (isPunctToken(tok) && !isOpenQuoteToken(tok)) {
      bunsetsu[bunsetsu.length - 1] += tok;
      continue;
    }
    if (/[、。！？]$/.test(prev)) {
      bunsetsu.push(tok);
      continue;
    }

    const prevEndsKanji = /[\u4e00-\u9faf々]$/.test(prev);
    const prevEndsHira = /[ぁ-ゖ]$/.test(prev);

    if (prevEndsKanji && KANJI_SUFFIX_ATTACH.has(tok)) {
      bunsetsu[bunsetsu.length - 1] += tok;
      continue;
    }

    const isInflectionOrParticle =
      isOnlyHira(tok) &&
      (BUNSETSU_ATTACH_HIRA.has(tok) ||
        tok.length === 1 ||
        (prevEndsKanji &&
          tok.length <= 4 &&
          !/^(もの|こと|とき|ひと|ところ|ため|よう|ほう|まま|わけ|はず|よく|まだ|もう|すぐ)$/.test(tok)) ||
        (prevEndsHira &&
          /^(まし|ます|ました|ませ|ません|です|でした|すか|ですか|ない|なかった|てい|ている|ていた|ていま|ていません|ていました|いま|います|いません|いました|せん|した|った|んだ|んで|って|もう|こう|そう|よう|れる|られる|せる|させる|ちゃう|じゃう|しまう|しまった|しまいます|ください|すぎる|すぎた|やすい|にくい|たい|たかった|かった|くない|はい|け)/.test(
            tok
          )));

    if (isInflectionOrParticle) {
      bunsetsu[bunsetsu.length - 1] += tok;
      continue;
    }

    if (isOnlyDigits(prev) && tok.length <= 3) {
      bunsetsu[bunsetsu.length - 1] += tok;
      continue;
    }

    bunsetsu.push(tok);
  }

  // Pass C: Merge down to at most 6 tiles by combining shortest adjacent pairs (never across punctuation)
  const tiles = bunsetsu.slice();
  while (tiles.length > 6) {
    let bestIdx = -1;
    let bestScore = Infinity;
    for (let i = 0; i < tiles.length - 1; i++) {
      if (/[、。！？]$/.test(tiles[i])) continue;
      const score = tiles[i].length + tiles[i + 1].length;
      if (score < bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    if (bestIdx < 0) bestIdx = 0;
    tiles.splice(bestIdx, 2, tiles[bestIdx] + tiles[bestIdx + 1]);
  }

  return tiles;
}

// Particle swaps that are wrong in any reading, judged from the tile that follows.
// は⇄が, に⇄で, から⇄まで and similar swaps are left out on purpose: they often build another correct sentence.
const FINAL_INTRANSITIVE = /^(あります|ありません|ありました|ある|います|いません|いました|いる|降り|降る|降っ|咲き|咲く|咲い|痛い|多い|少ない)/;
const PARTICLE_ERRORS = [
  // 雨が降る → ×雨を降る
  ['が', 'を', (next, isLast) => isLast && FINAL_INTRANSITIVE.test(next)],
  // バスに乗る → ×バスを乗る, 友達に会う → ×友達を会う
  ['に', 'を', (next) => /^(乗[りるっれ]|会[いうっえ]|座[りるっれ]|住[みむん])/.test(next)],
  // 東京に住む → ×東京で住む
  ['に', 'で', (next) => /^住[みむん]/.test(next)],
  // 学校へ行く → ×学校を行く (道を行く is fine)
  ['へ', 'を', (next, isLast, noun) => /^(行[きくっか]|来[またる]|帰[りるっ])/.test(next) && !/[道路外家]$/.test(noun)],
];
// A second を right before a plain を noun: 図書館で 本を → ×図書館を 本を
const PLAIN_OBJECT = /^[一-龯々ァ-ヶーA-Za-z0-9０-９おご]+を$/;
const BEFORE_OBJECT = /^(.*[一-龯々ァ-ヶー])(は|が|で|に|へ|と)$/;

const U_ROW = { い: 'う', き: 'く', ぎ: 'ぐ', し: 'す', ち: 'つ', に: 'ぬ', び: 'ぶ', み: 'む', り: 'る' };
const MASU = /(.?)([いきぎしちにびみり]|[えけげせぜてでねべめれじ]|[一-龯])(ます|ました|ません|ましょう)/;

// Endings that do not exist, as learners produce them: ×食べるます, ×学生だです, ×待ったください, ×高いだ
function brokenEnding(tile, isLast) {
  const masu = tile.match(MASU);
  if (masu && !/ますます/.test(tile)) {
    const [whole, before, stem, ending] = masu;
    let verb = U_ROW[stem] ? before + U_ROW[stem] : `${before}${stem}る`;
    if (stem === 'し' && !/[一-龯]/.test(before)) verb = `${before}する`;
    if (stem === 'い' && (!before || /[てで]/.test(before))) verb = `${before}いる`;
    return tile.replace(whole, verb + ending);
  }
  if (/[てで](ください|下さい)/.test(tile)) return tile.replace(/([てで])(ください|下さい)/, (_, te, rest) => (te === 'て' ? 'た' : 'だ') + rest);
  const desu = tile.match(/^(.*?[^だ])(です|でした|でしょう)/);
  if (desu) return tile.replace(desu[0], `${desu[1]}だ${desu[2]}`);
  if (!isLast) return null;
  const plain = tile.match(/^(.*?)([よね]*[。！？]*)$/);
  if (/だろう$/.test(plain[1])) return plain[1].replace(/だろう$/, 'だだろう') + plain[2];
  if (/だ$/.test(plain[1]) && !/まだ$/.test(plain[1])) return `${plain[1]}です${plain[2]}`; // ×学生だです
  const isVerbOrAdjective =
    /([一-龯][うくぐすつぬぶむる]|[れえけせてねべめげきぎりいみじ]る|[っんいしきれえけめべせてみりぎびねげ]た|んだ|しい|ない|[高安暑寒熱早速遅近遠長短広狭重軽強弱良悪若古甘辛痛赤青白黒深浅太細]い)$/.test(plain[1]) &&
    !/(あした|した|ふた|きた|みたい)$/.test(plain[1].replace(/[一-龯]した$/, ''));
  return isVerbOrAdjective ? `${plain[1]}だ${plain[2]}` : null;
}

/**
 * Create a single distractor tile that can never complete a correct sentence:
 * a wrong particle when the sentence allows one, otherwise an ending that does not exist.
 */
export function makeDistractorTile(tiles, rng = Math.random) {
  const existing = new Set(tiles);
  const particles = [];
  const endings = [];
  tiles.forEach((tile, i) => {
    const next = tiles[i + 1] || '';
    const isLast = i === tiles.length - 2;
    for (const [from, to, fits] of PARTICLE_ERRORS) {
      const noun = tile.slice(0, -from.length);
      if (noun && tile.endsWith(from) && /[一-龯々ァ-ヶー]$/.test(noun) && fits(next, isLast, noun)) particles.push(noun + to);
    }
    const beforeObject = PLAIN_OBJECT.test(next) && tile.match(BEFORE_OBJECT);
    if (beforeObject) particles.push(`${beforeObject[1]}を`);
    const broken = brokenEnding(tile, i === tiles.length - 1);
    if (broken) endings.push(broken);
  });
  const usable = (list) => list.filter((t) => !existing.has(t));
  const candidates = usable(particles).length ? usable(particles) : usable(endings);
  if (!candidates.length) return null;
  return candidates[Math.floor(rng() * candidates.length)];
}

/**
 * Build a Word-Tile warmup quiz from a lesson's examples.
 */
export function buildTileQuiz(lesson, options = {}) {
  const rng = options.rng || Math.random;
  const excludeSeqs = new Set(options.excludeSeqs || []);
  const isCleanSentence = (ex) =>
    ex.jp &&
    ex.zh &&
    !excludeSeqs.has(ex.seq) &&
    !/[→／×○（）()]/.test(ex.jp);

  const idealPool = (lesson.examples || []).filter((ex) => {
    if (!isCleanSentence(ex) || ex.jp.length < 5 || ex.jp.length > 36) return false;
    const t = segmentJapaneseTiles(ex.jp, ex.kana);
    return t.length >= 3 && t.length <= 6;
  });
  const usablePool = (lesson.examples || []).filter((ex) => {
    if (!isCleanSentence(ex)) return false;
    return segmentJapaneseTiles(ex.jp, ex.kana).length >= 2;
  });
  const fallbackPool = (lesson.examples || []).filter(
    // 「書きます → 書こう」 is a conjugation table row, not a sentence to put in order
    (ex) => ex.jp && ex.zh && !ex.jp.includes('→') && !excludeSeqs.has(ex.seq) && segmentJapaneseTiles(ex.jp, ex.kana).length >= 2
  );
  const candidates = idealPool.length ? idealPool : usablePool.length ? usablePool : fallbackPool;
  if (!candidates.length) return null;

  // Prefer sentences for which a safe distractor exists
  const withTrap = options.withDistractor === false ? [] : candidates.filter((ex) => makeDistractorTile(segmentJapaneseTiles(ex.jp, ex.kana), () => 0));
  const pool = withTrap.length ? withTrap : candidates;
  const chosen = pool[Math.floor(rng() * pool.length)];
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
      alt: guidedEx.alt || [],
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
    alt: freeEx?.alt || [],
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
        alt: ex.alt || [],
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
 * Map AI grading verdict + number of corrections to an FSRS rating.
 * Corrections are unlimited, so a sentence fixed once counts as Good and one that took more as Hard.
 * A grammar hint from the composition helper caps a natural sentence at Good; looking up words does not.
 */
export function verdictToRating(verdict, retries = 0, usedGrammarHint = false) {
  if (verdict === 'natural') return retries > 1 ? 'hard' : retries || usedGrammarHint ? 'good' : 'easy';
  if (verdict === 'correct_improvable') return retries ? 'hard' : 'good';
  if (verdict === 'minor_issue') return 'hard';
  return 'again';
}

/**
 * Stars for one finished round: 3 = every sentence passed in the end, however many corrections it took;
 * 2 = some were given up; 1 = none passed. How well a lesson is remembered is its status, not its stars.
 */
export function roundStars(results) {
  if (!results?.length) return 0;
  const passed = results.filter((r) => ['natural', 'correct_improvable'].includes(r.verdict)).length;
  return passed === results.length ? 3 : passed ? 2 : 1;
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
  const prevStability = stability;
  const prevInterval = Math.max(1, prev.intervalDays || prevStability || 1);
  const hasPrevReview = Boolean(prev.lastReviewedAt && reps + lapses > 0);
  const sameDayReview = hasPrevReview && dayNumber(nowMs) === dayNumber(prev.lastReviewedAt);
  // Whole calendar days, like the due date: a lesson due the next morning counts as one full day.
  const elapsedDays = hasPrevReview ? Math.max(0, dayNumber(nowMs) - dayNumber(prev.lastReviewedAt)) : prevInterval;
  const growthScale = !hasPrevReview ? 1 : sameDayReview ? 0 : Math.min(1, elapsedDays / prevInterval);

  if (rating === 'again') {
    lapses += 1;
    difficulty = Math.min(10, Number((difficulty + 0.8).toFixed(2)));
    // Cap post-lapse stability so a formerly mastered lesson must actually be re-consolidated
    stability = Math.min(5, Math.max(0.5, Number(((stability || 1) * 0.4).toFixed(2))));
    intervalDays = 0.5;
  } else if (rating === 'hard') {
    reps += 1;
    difficulty = Math.min(10, Number((difficulty + 0.2).toFixed(2)));
    const fullStability = stability < 1 ? 1.0 : Number((stability * 1.25).toFixed(2));
    stability = hasPrevReview
      ? Number((prevStability + (fullStability - prevStability) * growthScale).toFixed(2))
      : fullStability;
    intervalDays = sameDayReview ? Math.max(1, Math.round(prevInterval)) : Math.max(1, Math.round(stability));
  } else if (rating === 'good') {
    reps += 1;
    difficulty = Math.max(1, Number((difficulty - 0.1).toFixed(2)));
    const fullStability = stability < 1 ? 2.0 : Number((stability * 2.1).toFixed(2));
    stability = hasPrevReview
      ? Number((prevStability + (fullStability - prevStability) * growthScale).toFixed(2))
      : fullStability;
    intervalDays = sameDayReview ? Math.max(1, Math.round(prevInterval)) : Math.max(1, Math.round(stability));
  } else {
    // easy
    reps += 1;
    difficulty = Math.max(1, Number((difficulty - 0.3).toFixed(2)));
    const fullStability = stability < 1 ? 4.0 : Number((stability * 2.9).toFixed(2));
    stability = hasPrevReview
      ? Number((prevStability + (fullStability - prevStability) * growthScale).toFixed(2))
      : fullStability;
    intervalDays = sameDayReview ? Math.max(1, Math.round(prevInterval)) : Math.max(3, Math.round(stability));
  }

  // Cap at 180 days
  intervalDays = Math.min(180, intervalDays);
  const dueAt =
    rating !== 'again' && sameDayReview && prev.dueAt
      ? Math.max(prev.dueAt, nowMs + intervalDays * DAY_MS)
      : nowMs + intervalDays * DAY_MS;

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

const dayNumber = (ms) => {
  const d = new Date(ms);
  return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS);
};
/** Calendar days until review: due reviews open for the whole day, except the 12-hour retry after "again". */
export function daysUntilDue(rec, nowMs = Date.now()) {
  const days = dayNumber(rec.dueAt) - dayNumber(nowMs);
  if (rec.intervalDays < 1) return rec.dueAt <= nowMs ? 0 : days || 0.5;
  return Math.max(0, days);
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

  // Find due lessons (learned, not skipped, due today or earlier), sorted most overdue first
  const dueLessons = indexLessons
    .filter((lesson) => {
      const rec = records[lesson.id];
      return rec && !rec.skipped && rec.status !== 'new' && rec.dueAt > 0 && daysUntilDue(rec, nowMs) === 0;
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
