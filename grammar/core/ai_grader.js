// AI Grader & Tutor Adapter for the standalone & integrated grammar module.
// Default model: gemini-3.5-flash-lite (supports thinkingConfig.thinkingLevel).

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const DEFAULT_MODEL = 'gemini-3.5-flash-lite';

// The model fills the fields in this order: it quotes the grammar it found, lists the mistakes, and only then decides the verdict.
const GRADE_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    target_grammar_found: { type: 'STRING' },
    used_target_grammar: { type: 'BOOLEAN' },
    issues: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          segment: { type: 'STRING' },
          category: { type: 'STRING' },
          explanation: { type: 'STRING' },
        },
        required: ['segment', 'category', 'explanation'],
      },
    },
    missing_common_kanji: {
      type: 'ARRAY',
      items: { type: 'STRING' },
    },
    verdict: {
      type: 'STRING',
      enum: ['natural', 'correct_improvable', 'minor_issue', 'incorrect'],
    },
    socratic_hint: { type: 'STRING' },
    corrected_sentence: { type: 'STRING' },
    corrected_kana: { type: 'STRING' },
    natural_alternative: {
      type: 'OBJECT',
      properties: {
        jp: { type: 'STRING' },
        kana: { type: 'STRING' },
        zh: { type: 'STRING' },
        note: { type: 'STRING' },
      },
      required: ['jp', 'kana', 'zh', 'note'],
    },
    roleplay_reply: {
      type: 'OBJECT',
      properties: {
        jp: { type: 'STRING' },
        kana: { type: 'STRING' },
        zh: { type: 'STRING' },
      },
      required: ['jp', 'kana', 'zh'],
    },
    praise: { type: 'STRING' },
  },
  required: [
    'target_grammar_found',
    'used_target_grammar',
    'issues',
    'missing_common_kanji',
    'verdict',
    'socratic_hint',
    'corrected_sentence',
    'corrected_kana',
    'natural_alternative',
    'praise',
  ],
};

// Sent when the learner asks for a second look at the same sentence.
const DISPUTE_NOTE =
  '【請重新檢查】使用者認為這句沒有錯（例如其實有用到目標文法）。請不要沿用上次的結論，重新逐項檢查：上次判斷有誤就改判；確實有錯才維持，並把原因說得更具體。';

const ROLEPLAY_PROMPT_SCHEMA = {
  type: 'OBJECT',
  properties: {
    role: { type: 'STRING' },
    situation_zh: { type: 'STRING' },
    opening_jp: { type: 'STRING' },
    opening_kana: { type: 'STRING' },
    opening_zh: { type: 'STRING' },
    task_zh: { type: 'STRING' },
  },
  required: ['role', 'situation_zh', 'opening_jp', 'opening_kana', 'opening_zh', 'task_zh'],
};

const QUICK_SUMMARY_SCHEMA = {
  type: 'OBJECT',
  properties: {
    formula: { type: 'STRING' },
    nuance: { type: 'STRING' },
    watch_out: { type: 'STRING' },
  },
  required: ['formula', 'nuance', 'watch_out'],
};

const HELPER_SCHEMA = {
  type: 'OBJECT',
  properties: {
    used_grammar_hint: { type: 'BOOLEAN' },
    tip: { type: 'STRING' },
    words: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          word: { type: 'STRING' },
          kana: { type: 'STRING' },
          meaning: { type: 'STRING' },
          note: { type: 'STRING' },
        },
        required: ['word', 'kana', 'meaning', 'note'],
      },
    },
  },
  required: ['used_grammar_hint', 'tip', 'words'],
};

// Composition helper prompt (shared wording with the grammar-ai Edge Function): words and short hints only,
// never the finished sentence.
export function helperPrompt({ lesson, exercise, roleplayData, userDraft, mode, query }) {
  const systemPrompt = [
    '你是台灣籍日文造句小幫手，所有中文一律使用自然的繁體中文（台灣用語）。學習者正在親手用日文造句，你的任務是「給材料，不給答案」。',
    '【嚴格防破梗規則】',
    '1. 絕對不可以寫出完整的造句答案，也不可以幫使用者把本題的目標句型補完（不要給出含目標文法的完整句子或句子片段）。',
    '2. words 最多 4 個和本題或提問高度相關的單字／短片語：word 寫日文（常用漢字用漢字）、kana 寫平假名讀音、meaning 寫中文意思、note 寫 15 字內的用法差異或詞性。',
    '3. tip 寫 1 句 60 字內的簡短提示；沒有需要補充的就留空字串。',
    '4. used_grammar_hint：mode 為 grammar_hint，或使用者的提問直接問到本課目標文法的接續／變化規則時，設為 true，並可在 tip 說明接續方式（只講規則，不舉含本題內容的句子）；純查單字、一般副詞或片語時設為 false。',
    '5. mode 為 vocab 時，推薦能幫助完成本題情境的實用單字，不要推薦本課目標文法本身。',
  ].join('\n');
  const lines = [
    `【本課】${lesson?.level || ''} ${lesson?.title || ''}`,
    `【題型】${exercise?.mode === 'roleplay' ? '情境角色微對話' : exercise?.mode === 'free' ? '生活化自由造句' : '引導造句'}`,
  ];
  if (exercise?.mode === 'roleplay' && roleplayData) {
    lines.push(`- 情境：${roleplayData.situation_zh || ''}`);
    lines.push(`- 對方說：${roleplayData.opening_jp || ''}（${roleplayData.opening_zh || ''}）`);
    lines.push(`- 任務：${roleplayData.task_zh || ''}`);
  } else {
    if (exercise?.zh) lines.push(`- 題意：${exercise.zh}`);
    if (exercise?.prompt) lines.push(`- 提示關鍵詞：${exercise.prompt}`);
  }
  if (userDraft) lines.push(`【使用者目前的草稿】${String(userDraft).slice(0, 300)}`);
  lines.push(`【mode】${mode}`);
  if (mode === 'vocab') lines.push('請推薦本題可以用到的單字。');
  else if (mode === 'grammar_hint') lines.push('請提醒本課目標文法的接續方式。');
  else lines.push(`【使用者提問】${String(query || '').slice(0, 300)}`);
  return { systemPrompt, userPrompt: lines.join('\n') };
}

export function normalizeHelperResult(result, mode) {
  const words = (Array.isArray(result?.words) ? result.words : [])
    .slice(0, 4)
    .map((w) => ({
      word: String(w?.word || '').trim(),
      kana: String(w?.kana || '').trim(),
      meaning: String(w?.meaning || '').trim(),
      note: String(w?.note || '').trim(),
    }))
    .filter((w) => w.word);
  return {
    used_grammar_hint: mode === 'grammar_hint' || Boolean(result?.used_grammar_hint),
    tip: String(result?.tip || '').trim().slice(0, 120),
    words,
  };
}

export class AiGraderError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const VERDICTS = GRADE_RESPONSE_SCHEMA.properties.verdict.enum;
const text = (v) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');
const badFormat = () => new AiGraderError('PARSE', 'AI 回傳格式異常，請再試一次。');

/** Force the types the lesson page relies on. Without a valid verdict there is nothing to grade: ask again. */
export function normalizeGradeResult(result, userSentence = '') {
  if (!result || typeof result !== 'object' || !VERDICTS.includes(result.verdict)) throw badFormat();
  const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, text(o?.[k])]));
  const issues = []
    .concat(result.issues ?? [])
    .map((i) => (typeof i === 'string' ? pick({ explanation: i }, ['segment', 'category', 'explanation']) : pick(i, ['segment', 'category', 'explanation'])))
    .filter((i) => i.segment || i.explanation);
  // A word the learner did write in kanji is not missing its kanji.
  const listed = [].concat(result.missing_common_kanji ?? []).map(text).filter(Boolean);
  const missing = listed.filter((w) => !(/[\u3400-\u9fff々]/.test(w) && userSentence.includes(w)));
  // A lower verdict needs something to fix: with nothing named, the learner could never get past it.
  // Quoting the grammar from the sentence and still calling it unused is a contradiction: the quote wins.
  const found = text(result.target_grammar_found);
  const used = result.used_target_grammar === false && found.length > 1 && userSentence.includes(found) ? true : result.used_target_grammar;
  const nothingWrong = !issues.length && !missing.length && used !== false;
  const falseAlarm = nothingWrong && ['minor_issue', 'incorrect'].includes(result.verdict) && (listed.length > 0 || !text(result.socratic_hint));
  const verdict = falseAlarm ? 'natural' : result.verdict;
  return {
    verdict,
    used_target_grammar:
      typeof used === 'boolean' ? used : result.verdict !== 'incorrect',
    missing_common_kanji: missing,
    socratic_hint: falseAlarm ? '' : text(result.socratic_hint),
    corrected_sentence: text(result.corrected_sentence),
    corrected_kana: text(result.corrected_kana),
    natural_alternative: pick(result.natural_alternative, ['jp', 'kana', 'zh', 'note']),
    roleplay_reply: pick(result.roleplay_reply, ['jp', 'kana', 'zh']),
    issues,
    praise: text(result.praise),
  };
}

export function normalizeRoleplay(result) {
  if (!text(result?.opening_jp)) throw badFormat();
  return Object.fromEntries(ROLEPLAY_PROMPT_SCHEMA.required.map((k) => [k, text(result[k])]));
}

export function createAiClient({ getApiKey, getModel = () => DEFAULT_MODEL, fetchImpl = globalThis.fetch }) {
  async function callGemini({
    systemPrompt,
    contents,
    schema = null,
    temperature = 0.3,
    maxOutputTokens = 1400,
    thinkingLevel = 'minimal',
    apiKeyOverride = '',
  }) {
    const apiKey = (apiKeyOverride || getApiKey() || '').trim();
    if (!apiKey) {
      throw new AiGraderError('NO_KEY', '尚未設定 Gemini API Key，請先至「設定」分頁填入。');
    }

    const model = getModel() || DEFAULT_MODEL;
    const url = `${GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const isGemini3 = model.startsWith('gemini-3');
    const is25Flash = model === 'gemini-2.5-flash';
    const generationConfig = {
      temperature,
      maxOutputTokens: isGemini3
        ? Math.max(maxOutputTokens, 1600)
        : is25Flash
          ? Math.max(maxOutputTokens, 1400)
          : Math.max(maxOutputTokens, 3072),
    };
    if (isGemini3) {
      generationConfig.thinkingConfig = { thinkingLevel };
    } else if (is25Flash) {
      generationConfig.thinkingConfig = { thinkingBudget: 0 };
    }
    if (schema) {
      generationConfig.responseMimeType = 'application/json';
      generationConfig.responseSchema = schema;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 24000);

    let res;
    try {
      res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents,
          generationConfig,
        }),
      });
    } catch (err) {
      if (err?.name === 'AbortError') {
        throw new AiGraderError('TIMEOUT', 'AI 回應逾時，請檢查網路後再試一次。');
      }
      throw new AiGraderError('NETWORK', '無法連線至 Gemini API，請確認網路狀態。');
    } finally {
      clearTimeout(timer);
    }

    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      if (res.status === 400 || res.status === 403) {
        throw new AiGraderError('AUTH', 'Gemini API Key 無效或權限不足，請確認設定頁的金鑰。');
      }
      if (res.status === 429) {
        throw new AiGraderError('QUOTA', '已達 Gemini API 速率或配額上限，請稍候再試。');
      }
      throw new AiGraderError('HTTP', `Gemini API 回應異常（HTTP ${res.status}）${errBody ? '：' + errBody.slice(0, 120) : ''}`);
    }

    const data = await res.json();
    const text = data?.candidates?.[0]?.content?.parts
      ?.filter((p) => !p.thought)
      ?.map((p) => p.text || '')
      .join('')
      .trim();
    if (!text) {
      throw new AiGraderError('EMPTY', 'AI 沒有回傳內容，請再試一次。');
    }

    if (schema) {
      try {
        const cleaned = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
        return JSON.parse(cleaned);
      } catch {
        throw new AiGraderError('PARSE', 'AI 回傳格式異常，請再試一次。');
      }
    }
    return text;
  }

  async function gradeSentence({ lesson, exercise, userSentence, attempt = 1, roleplayData = null, previous = null, dispute = false }) {
    const sampleLines = (lesson.examples || [])
      .slice(0, 6)
      .map((e) => `  - ${e.jp}（${e.zh}）`)
      .join('\n');

    const isRoleplay = exercise.mode === 'roleplay';
    const systemPrompt = [
      '你是專業且務實的台灣籍日文文法教練，所有中文說明一律使用自然口語的繁體中文（台灣用語，不用大陸用語如「地道」改用「道地」），精簡好在手機閱讀。',
      '【評分原則：公平、看得出具體錯誤才扣分】',
      '判斷順序：先找出真正的錯誤寫進 issues 與 missing_common_kanji，再決定 verdict。兩者都空、也用了目標文法，就一定是 "natural" 或 "correct_improvable"。',
      '1. 目標文法檢核（從寬認定）：課名的「〜」代表任何內容，括號裡只是用法說明，不是必要條件。先在使用者句子裡找出對應本課句型的部分，原樣抄進 target_grammar_found。以下都算有用到：時態、否定、疑問、て形等活用變化；普通體或禮貌體；課名用「／」列出的任一形式；口語縮約；漢字或假名寫法不同；中間插入其他詞或調整語序；和課本例句或參考答案同一種句型。找得到就設 used_target_grammar=true，就算接續或助詞用錯也一樣（那屬於文法錯誤，不是沒用到）。整句確實找不到任何對應的部分，才設 used_target_grammar=false、target_grammar_found=""、verdict="incorrect"，並在 issues 說明少了哪個目標句型。',
      '2. 常用漢字合理把關：只針對該 JLPT 等級（及更基礎等級）極常見的日常漢字詞（例：私、海、山、駅、会社、天気、学校、行く、見る、食べる、飲む、買う、話す、書く、読む），若使用者只打平假名未轉換，才將該詞加入 missing_common_kanji 並將 verdict 最高判為 "minor_issue"。使用者已經寫成漢字的詞不可列入。日文慣用假名書寫的詞（例：ありがとう、わかる、できる、ください、〜てしまう、〜てみる、〜けれど、〜ので、とても、すぐ、まだ、もう、いつ、どこ、だれ、きれい、おいしい、こども、ともだち、かわいい）絕對不要扣分！',
      '3. 以下都不是錯誤，不可扣分：用詞、語序、禮貌體／普通體與參考答案不同；沒用到提示關鍵詞；省略主詞；句子簡短或內容平凡；缺句號等標點；數字寫法（2階／二階）；同一個詞的其他正確寫法；題目是一問一答（參考答案中間有「—」）時，只寫出用到目標文法的那一句。',
      '4. 四級 verdict 與各欄位必須嚴格一致（不可自相矛盾）：',
      '   - "natural"（預設）：目標文法正確、沒有錯誤，母語者在這個情境會這樣說。還有別種說法，不是降級的理由。此時 issues 必須為 []、missing_common_kanji 必須為 []、socratic_hint 必須為 ""、corrected_sentence 保留使用者原句（僅補標點）。',
      '   - "correct_improvable"：文法與漢字都正確，但母語者會明顯覺得彆扭或不合情境，而且你說得出原因。只是「也可以這樣說」或「這樣更好」時請給 "natural"。此時 issues 必須為 []、socratic_hint 為 ""，並在 natural_alternative 寫出更自然的說法與簡短語感說明。',
      '   - "minor_issue"：大方向對，但有具體的小失誤（如助詞誤用、輕微接續小錯、或基本漢字未轉換）。',
      '   - "incorrect"：沒用到目標文法、句型接續明顯錯誤、或答非所問。',
      '   - 判為 "minor_issue" 或 "incorrect" 時，使用者會看著提示自己再修改，次數不限：socratic_hint 必填，對應 issues[0]，用一句話（35字內）指出該檢查哪裡、往哪個方向想，不可寫出正確答案；issues 要一次列出句中所有錯誤，不要留到下一次才說。',
      '5. natural_alternative 不要硬湊：verdict="natural" 且沒有明顯更值得學的替代說法時，請將 natural_alternative 的 jp、kana、zh、note 全部填成空字串 ""，千萬不要重複原句或硬改得更怪！',
      '6. corrected_sentence 盡量保留使用者原本的意思做最小修正；corrected_kana 必須與 corrected_sentence 讀音完全一致（詞間加空白）。',
      '7. issues 每條 explanation 控制在 45 字內，直指原因；praise 寫一句具體不浮誇的鼓勵（25字內）。',
      isRoleplay
        ? '8. 本題為「情境角色微對話」：若 verdict 不是 "incorrect"（代表意思溝通成功），請填寫 roleplay_reply（jp, kana, zh），用對方角色口吻自然接話 1 句；若 verdict="incorrect" 則將 roleplay_reply 的 jp, kana, zh 全部留空 ""，不要硬接奇怪的對話。'
        : '8. 非微對話題，roleplay_reply 可省略或留空 ""。',
      '9. 若附有「上一次作答」，先確認上次指出的問題是否已修好。都修好且沒有真正的錯誤就給 "natural" 或 "correct_improvable"，不要為了挑剔而提出上次沒說的小問題。',
    ].join('\n');

    const contextLines = [
      '【本課資訊】',
      `- 等級：${lesson.level}`,
      `- 目標文法：${lesson.title}`,
      `- 課本例句：\n${sampleLines}`,
      `【本題類型】${exercise.mode === 'roleplay' ? '情境角色微對話' : exercise.mode === 'free' ? '生活化自由造句' : '引導造句'}`,
    ];

    if (isRoleplay && roleplayData) {
      contextLines.push(`- 對話角色：${roleplayData.role}`);
      contextLines.push(`- 情境：${roleplayData.situation_zh}`);
      contextLines.push(`- 對方剛剛說：${roleplayData.opening_jp}（${roleplayData.opening_zh}）`);
      contextLines.push(`- 使用者任務：${roleplayData.task_zh}`);
    } else {
      if (exercise.prompt) contextLines.push(`- 提示關鍵詞：${exercise.prompt}`);
      if (exercise.zh) contextLines.push(`- 中文情境／題意：${exercise.zh}`);
      if (exercise.answerJp) contextLines.push(`- 題庫參考答案（僅供參考，不限唯一解）：${exercise.answerJp}`);
    }

    if (previous?.sentence) {
      contextLines.push(`【上一次作答】\n${previous.sentence}`);
      contextLines.push(`- 上次指出的問題：${(previous.issues || []).map((i) => `${i.segment}：${i.explanation}`).join('；') || previous.hint || '（無）'}`);
    }
    contextLines.push(`【使用者第 ${attempt} 次作答】\n${userSentence}`);
    if (dispute) contextLines.push(DISPUTE_NOTE);

    return normalizeGradeResult(await callGemini({
      systemPrompt,
      contents: [{ role: 'user', parts: [{ text: contextLines.join('\n') }] }],
      schema: GRADE_RESPONSE_SCHEMA,
      temperature: 0.2,
      maxOutputTokens: 2500,
      thinkingLevel: 'low',
    }));
  }

  async function generateRoleplayPrompt({ lesson }) {
    const sampleLines = (lesson.examples || [])
      .slice(0, 4)
      .map((e) => `- ${e.jp}（${e.zh}）`)
      .join('\n');

    const systemPrompt = [
      '你是日文情境對話設計師，所有中文一律使用自然繁體中文（台灣用語）。',
      '請針對指定 JLPT 文法設計一個「拋球式 1 句開場白」的日常生活微對話，讓學習者回覆時「最自然、最順理成章地必須用到這個目標文法」。',
      '嚴格規則：',
      '1. 對方必須主動提問、邀請、或拋出具體話題（opening_jp 優先為問句或需要對方回應的話），且對方自己不要把目標文法先講完，要把目標文法留給學習者來說！',
      '2. opening_jp 必須自然口語且符合該課 JLPT 等級（8～30 字日文），不要生硬翻譯腔。',
      '3. opening_kana 必須是 opening_jp 的精確平假名讀音（詞間加空白，不可漏字或亂改字）。',
      '4. situation_zh 簡短交代對象與場景（18字內，例：和日本朋友在咖啡廳聊天）。',
      '5. task_zh 具體寫出學習者要表達的內容方向並提醒使用本課文法（35字內，例：請用「〜が見えます」告訴對方從你家看得到什麼風景），不可直接洩漏完整日文答案。',
    ].join('\n');

    const userPrompt = [
      `等級：${lesson.level}`,
      `目標文法：${lesson.title}`,
      `參考例句：\n${sampleLines}`,
      '請設計一個生活化、接球方向明確的微對話開場。',
    ].join('\n');

    return normalizeRoleplay(await callGemini({
      systemPrompt,
      contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
      schema: ROLEPLAY_PROMPT_SCHEMA,
      temperature: 0.55,
      maxOutputTokens: 1400,
      thinkingLevel: 'minimal',
    }));
  }

  async function generateQuickSummary({ lesson }) {
    const sampleLines = (lesson.examples || [])
      .slice(0, 4)
      .map((e) => `- ${e.jp}（${e.zh}）`)
      .join('\n');
    const trapLines = (lesson.exercises || [])
      .filter((e) => e.kind === 'trap')
      .slice(0, 2)
      .map((e) => `- ${e.prompt}：${e.zh}`)
      .join('\n');

    const systemPrompt = [
      '你是精簡俐落的台灣籍日文文法老師，專為通勤手機閱讀撰寫極短速記卡（繁體中文・台灣用語）。',
      '1. formula：只寫最精準的接續公式（例：名詞＋は＋名詞＋です；動詞辞書形＋ことがある），35字內，不要寫廢話。',
      '2. nuance：用台灣人一聽就懂的話，一句話點破核心語感與實際使用時機，55字內。',
      '3. watch_out：點出 1 個最真實、台灣學習者最常踩的坑或易混淆句型，55字內。',
    ].join('\n');

    const userPrompt = [
      `等級：${lesson.level}`,
      `文法：${lesson.title}`,
      `例句：\n${sampleLines}`,
      trapLines ? `常見陷阱：\n${trapLines}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    return callGemini({
      systemPrompt,
      contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
      schema: QUICK_SUMMARY_SCHEMA,
      temperature: 0.25,
      maxOutputTokens: 1400,
      thinkingLevel: 'minimal',
    });
  }

  async function askFollowUp({ lesson, exercise, userSentence, gradingResult, history = [], question }) {
    const issuesSummary = Array.isArray(gradingResult?.issues) && gradingResult.issues.length
      ? gradingResult.issues.map((i) => `${i.segment || ''}（${i.category || ''}）：${i.explanation || ''}`).join('；')
      : '';

    const systemPrompt = [
      '你是親切、專業且回答精準的台灣籍日文文法家教，一律使用自然繁體中文（台灣用語）。',
      '使用者剛在手機上做完這道文法造句題，請直接切入重點回答他的追問，不要客套寒暄，長度控制在 80～180 字內方便手機閱讀，必要時給 1～2 句簡短對比例句（附中譯）。',
      '請確保你的回答與剛才的批改結論一致；若剛才批改本身有疏漏，請坦率說明更正。',
      '【本題背景】',
      `- 等級／文法：${lesson.level} ${lesson.title}`,
      `- 題目：${exercise.zh || exercise.prompt}`,
      `- 使用者造句：${userSentence}`,
      gradingResult?.verdict ? `- 剛才判定：${gradingResult.verdict}` : '',
      issuesSummary ? `- 剛才指出的問題：${issuesSummary}` : '',
      gradingResult?.corrected_sentence ? `- 修正句：${gradingResult.corrected_sentence}` : '',
      gradingResult?.natural_alternative?.jp ? `- 更自然說法：${gradingResult.natural_alternative.jp}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    const contents = history
      .slice(-6)
      .map((m) => ({
        role: m.role === 'model' ? 'model' : 'user',
        parts: [{ text: String(m.text || '').slice(0, 600) }],
      }))
      .concat([{ role: 'user', parts: [{ text: String(question || '').trim().slice(0, 600) }] }]);

    return callGemini({
      systemPrompt,
      contents,
      schema: null,
      temperature: 0.35,
      maxOutputTokens: 1400,
      thinkingLevel: 'minimal',
    });
  }

  async function askCompositionHelper(params) {
    const { systemPrompt, userPrompt } = helperPrompt(params);
    const result = await callGemini({
      systemPrompt,
      contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
      schema: HELPER_SCHEMA,
      temperature: 0.3,
      maxOutputTokens: 1400,
      thinkingLevel: 'minimal',
    });
    return normalizeHelperResult(result, params.mode);
  }

  async function testConnection(apiKeyOverride) {
    const reply = await callGemini({
      apiKeyOverride,
      systemPrompt: '你是連線測試器，只回覆 OK 兩個字。',
      contents: [{ role: 'user', parts: [{ text: 'ping' }] }],
      temperature: 0,
      maxOutputTokens: 32,
      thinkingLevel: 'minimal',
    });
    return Boolean(reply);
  }

  return {
    isManaged: false,
    gradeSentence,
    generateRoleplayPrompt,
    generateQuickSummary,
    askFollowUp,
    askCompositionHelper,
    testConnection,
  };
}

/**
 * Integrated PWA adapter: calls Supabase Edge Function `grammar-ai` using the signed-in user's JWT.
 * No client-side API key needed.
 */
export function createEdgeAiClient({ callEdge, getModel = () => DEFAULT_MODEL }) {
  async function invoke(action, payload) {
    try {
      return await callEdge(action, { model: getModel() || DEFAULT_MODEL, ...payload });
    } catch (err) {
      if (err instanceof AiGraderError) throw err;
      if (/failed to fetch|load failed|networkerror/i.test(err?.message || '')) {
        throw new AiGraderError('NETWORK', '無法連線，請確認網路後再試一次。');
      }
      throw new AiGraderError('EDGE', err?.message || 'AI 服務暫時無法使用，請稍後再試。');
    }
  }

  async function gradeSentence({ lesson, exercise, userSentence, attempt = 1, roleplayData = null, previous = null, dispute = false }) {
    const data = await invoke('grade', {
      lesson: {
        id: lesson.id,
        level: lesson.level,
        title: lesson.title,
        examples: (lesson.examples || []).slice(0, 6).map((e) => ({ jp: e.jp, zh: e.zh })),
      },
      exercise: {
        mode: exercise.mode,
        prompt: exercise.prompt,
        zh: exercise.zh,
        answerJp: exercise.answerJp,
      },
      userSentence,
      attempt,
      roleplayData,
      previous,
      dispute,
    });
    if (!data?.result) throw new AiGraderError('EMPTY', 'AI 沒有回傳批改結果，請再試一次。');
    return normalizeGradeResult(data.result, userSentence);
  }

  async function generateRoleplayPrompt({ lesson }) {
    const data = await invoke('roleplay', {
      lesson: {
        id: lesson.id,
        level: lesson.level,
        title: lesson.title,
        examples: (lesson.examples || []).slice(0, 4).map((e) => ({ jp: e.jp, zh: e.zh })),
      },
    });
    if (!data?.result) throw new AiGraderError('EMPTY', 'AI 沒有回傳對話開場，請再試一次。');
    return normalizeRoleplay(data.result);
  }

  async function generateQuickSummary({ lesson, forceRefresh = false }) {
    const traps = (lesson.exercises || [])
      .filter((e) => e.kind === 'trap')
      .slice(0, 2)
      .map((e) => ({ prompt: e.prompt, zh: e.zh }));
    const data = await invoke('summary', {
      lesson: {
        id: lesson.id,
        level: lesson.level,
        title: lesson.title,
        examples: (lesson.examples || []).slice(0, 4).map((e) => ({ jp: e.jp, zh: e.zh })),
        traps,
      },
      forceRefresh,
    });
    if (!data?.result) throw new AiGraderError('EMPTY', 'AI 沒有回傳文法速講，請再試一次。');
    return data.result;
  }

  async function askFollowUp({ lesson, exercise, userSentence, gradingResult, history = [], question }) {
    const data = await invoke('followup', {
      lesson: { level: lesson.level, title: lesson.title },
      exercise: { zh: exercise.zh, prompt: exercise.prompt },
      userSentence,
      gradingResult,
      history,
      question,
    });
    if (!data?.reply) throw new AiGraderError('EMPTY', 'AI 沒有回傳回答，請再試一次。');
    return data.reply;
  }

  async function askCompositionHelper({ lesson, exercise, roleplayData = null, userDraft = '', mode = 'custom', query = '' }) {
    const data = await invoke('helper', {
      lesson: {
        level: lesson.level,
        title: lesson.title,
        examples: (lesson.examples || []).slice(0, 4).map((e) => ({ jp: e.jp, zh: e.zh })),
      },
      exercise: { mode: exercise.mode, zh: exercise.zh, prompt: exercise.prompt },
      roleplayData,
      userDraft,
      mode,
      query,
    });
    if (!data?.result) throw new AiGraderError('EMPTY', '小幫手沒有回傳內容，請再試一次。');
    return normalizeHelperResult(data.result, mode);
  }

  return {
    isManaged: true,
    gradeSentence,
    generateRoleplayPrompt,
    generateQuickSummary,
    askFollowUp,
    askCompositionHelper,
    testConnection: async () => true,
  };
}
