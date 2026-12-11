// AI Grader & Tutor Adapter for the standalone grammar module.
// Currently uses DirectGeminiAdapter (Gemini 2.5 Flash with Structured JSON Output)
// reading the user's API key from localStorage.
// Designed as a clean adapter so future integration can swap to a Supabase Edge Function
// without changing any UI code.

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

const GRADE_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    verdict: {
      type: 'STRING',
      enum: ['natural', 'correct_improvable', 'minor_issue', 'incorrect'],
    },
    used_target_grammar: { type: 'BOOLEAN' },
    missing_common_kanji: {
      type: 'ARRAY',
      items: { type: 'STRING' },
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
    praise: { type: 'STRING' },
  },
  required: [
    'verdict',
    'used_target_grammar',
    'missing_common_kanji',
    'socratic_hint',
    'corrected_sentence',
    'corrected_kana',
    'natural_alternative',
    'issues',
    'praise',
  ],
};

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

export class AiGraderError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function createAiClient({ getApiKey, getModel = () => 'gemini-2.5-flash', fetchImpl = globalThis.fetch }) {
  async function callGemini({ systemPrompt, contents, schema = null, temperature = 0.35, maxOutputTokens = 900, apiKeyOverride = '' }) {
    const apiKey = (apiKeyOverride || getApiKey() || '').trim();
    if (!apiKey) {
      throw new AiGraderError('NO_KEY', '尚未設定 Gemini API Key，請先至「設定」分頁填入。');
    }

    const model = getModel() || 'gemini-2.5-flash';
    const url = `${GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const isFlash = model === 'gemini-2.5-flash';
    const generationConfig = {
      temperature,
      maxOutputTokens: isFlash ? Math.max(maxOutputTokens, 1600) : Math.max(maxOutputTokens, 3072),
    };
    if (isFlash) {
      generationConfig.thinkingConfig = { thinkingBudget: 0 };
    }
    if (schema) {
      generationConfig.responseMimeType = 'application/json';
      generationConfig.responseSchema = schema;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 22000);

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
    const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('').trim();
    if (!text) {
      throw new AiGraderError('EMPTY', 'AI 沒有回傳內容，請再試一次。');
    }

    if (schema) {
      try {
        return JSON.parse(text);
      } catch {
        throw new AiGraderError('PARSE', 'AI 回傳格式異常，請再試一次。');
      }
    }
    return text;
  }

  /**
   * Grade a learner's Japanese sentence with strict practical standards:
   * - Must actually use target grammar
   * - Missing common kanji for the lesson level is flagged as minor_issue
   * - Socratic 1-line hint provided for minor_issue
   * - For roleplay mode, also returns a 1-sentence in-character reply
   */
  async function gradeSentence({ lesson, exercise, userSentence, attempt = 1, roleplayData = null }) {
    const sampleLines = (lesson.examples || [])
      .slice(0, 3)
      .map((e) => `  - ${e.jp}（${e.zh}）`)
      .join('\n');

    const isRoleplay = exercise.mode === 'roleplay';
    const systemPrompt = [
      '你是嚴謹但鼓勵人心的日文文法實戰教練，所有解說一律使用繁體中文（台灣用語），精簡好在手機閱讀。',
      '【評分規則（嚴格實戰派）】',
      '1. 目標文法檢核：使用者必須實際且正確地用出本課目標文法。若語法沒錯但根本沒用到本課文法，used_target_grammar=false 且 verdict 必須是 "incorrect"。',
      '2. 常用漢字嚴格把關：對於本課 JLPT 等級（及更基礎等級）常見的漢字詞彙（例：私、海、見る、行く、天気、会社 等），若使用者全打平假名未轉換成漢字，請將該詞列入 missing_common_kanji，且 verdict 最高只能為 "minor_issue"，在 issues 與 socratic_hint 中友善提醒轉換成常用漢字。但本來就慣用假名書寫的詞（例：ありがとう、わかる、〜けれど、〜てしまう、とても、すぐ、ください 等）絕對不要扣分！',
      '3. 語意彈性：只要目標文法正確、符合題目語境且自然，即使跟參考答案用字不同（如選用其他合理詞彙或視情境用禮貌/普通體），依然可以給 "natural" 或 "correct_improvable"。',
      '4. 四級 verdict 定義：',
      '   - "natural"：目標文法正確、常用漢字正確、母語自然度高。',
      '   - "correct_improvable"：文法與常用漢字皆正確，但母語者有更道地自然的說法。',
      '   - "minor_issue"：大方向對，但有小失誤（如單一助詞錯誤、輕微接續小錯、或常見詞未轉漢字）。',
      '   - "incorrect"：沒用到目標文法、句型結構錯誤、或意思偏離題意。',
      '5. socratic_hint：當 verdict="minor_issue" 時，寫一句不直接破梗的精準引導提示（35字內），讓使用者能自己修正再試一次；其他 verdict 留空字串即可。',
      '6. corrected_sentence：盡量貼近使用者原意的正確日文（含標準常用漢字）；corrected_kana 為對應平假名讀音（詞間加空白）。',
      '7. natural_alternative：提供一句母語者更自然的說法（jp, kana, zh, note），note 控制在 40 字內說明語感差異。',
      '8. issues：每項 explanation 控制在 45 字內，直擊重點；完全沒錯時給空陣列 []。',
      '9. praise：一句具體鼓勵（25字內）。',
      isRoleplay
        ? '10. 本題為「情境角色微對話」，請務必填寫 roleplay_reply（jp, kana, zh），用剛才對話角色的口吻對使用者的正確意思自然接話 1 句，營造真實對話感。'
        : '10. 非微對話題，roleplay_reply 可省略或給空字串。',
    ].join('\n');

    const contextLines = [
      `【本課資訊】`,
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

    contextLines.push(`【使用者第 ${attempt} 次作答】\n${userSentence}`);

    return callGemini({
      systemPrompt,
      contents: [{ role: 'user', parts: [{ text: contextLines.join('\n') }] }],
      schema: GRADE_RESPONSE_SCHEMA,
      temperature: 0.25,
      maxOutputTokens: 1000,
    });
  }

  /**
   * Generate a short Japanese friend/staff opening line for Step 3 Exercise 2 (Roleplay).
   */
  async function generateRoleplayPrompt({ lesson }) {
    const sampleLines = (lesson.examples || [])
      .slice(0, 3)
      .map((e) => `- ${e.jp}（${e.zh}）`)
      .join('\n');

    const systemPrompt = [
      '你是日文情境對話設計師，所有中文說明一律用繁體中文（台灣用語）。',
      '請針對指定 JLPT 文法設計一個「1 句開場白」的日常生活微對話情境（例如日本朋友、咖啡廳店員、同事、鄰居），讓學習者很自然地需要用這個目標文法來回話。',
      '規則：',
      '1. opening_jp 難度須符合該課 JLPT 等級，簡短口語自然（10～35 字日文）。',
      '2. opening_kana 為對應平假名讀音（詞間加空白）。',
      '3. situation_zh 簡短交代場景（18字內），task_zh 明確告訴學習者要用目標文法回應什麼內容（30字內），但不要直接給出日文答案。',
    ].join('\n');

    const userPrompt = [
      `等級：${lesson.level}`,
      `目標文法：${lesson.title}`,
      `參考例句：\n${sampleLines}`,
      '請產出一個全新、有趣且生活化的微對話開場。',
    ].join('\n');

    return callGemini({
      systemPrompt,
      contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
      schema: ROLEPLAY_PROMPT_SCHEMA,
      temperature: 0.75,
      maxOutputTokens: 450,
    });
  }

  /**
   * On-demand "AI 一句話速講" for Step 1 Overview card.
   */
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
      '你是精簡俐落的日文文法老師，專為通勤手機閱讀撰寫極短速記卡（繁體中文・台灣用語）。',
      '1. formula：簡明的接續公式（例：動詞辞書形／名詞＋の＋ことがある），35字內。',
      '2. nuance：一句話點破核心語感與使用時機，55字內。',
      '3. watch_out：台灣學習者最常踩的一個坑或容易混淆的相似句型，55字內。',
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
      temperature: 0.3,
      maxOutputTokens: 400,
    });
  }

  /**
   * Follow-up chat about the current graded grammar question.
   */
  async function askFollowUp({ lesson, exercise, userSentence, gradingResult, history = [], question }) {
    const systemPrompt = [
      '你是親切、專業且精簡的日文文法家教，一律使用繁體中文（台灣用語）回答。',
      '使用者剛在手機上做完這道文法造句題，請直接回答他的追問，長度控制在 80～180 字內方便手機閱讀，必要時給簡短例句（附中譯）。',
      `【本題背景】`,
      `- 等級／文法：${lesson.level} ${lesson.title}`,
      `- 題目：${exercise.zh || exercise.prompt}`,
      `- 使用者造句：${userSentence}`,
      gradingResult?.corrected_sentence ? `- 修正句：${gradingResult.corrected_sentence}` : '',
      gradingResult?.natural_alternative?.jp ? `- 地道說法：${gradingResult.natural_alternative.jp}` : '',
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
      temperature: 0.4,
      maxOutputTokens: 500,
    });
  }

  async function testConnection(apiKeyOverride) {
    const reply = await callGemini({
      apiKeyOverride,
      systemPrompt: '你是連線測試器，只回覆 OK 兩個字。',
      contents: [{ role: 'user', parts: [{ text: 'ping' }] }],
      temperature: 0,
      maxOutputTokens: 16,
    });
    return Boolean(reply);
  }

  return {
    isManaged: false,
    gradeSentence,
    generateRoleplayPrompt,
    generateQuickSummary,
    askFollowUp,
    testConnection,
  };
}

/**
 * Integrated PWA adapter: calls Supabase Edge Function `grammar-ai` using the signed-in user's JWT.
 * No client-side API key needed.
 */
export function createEdgeAiClient({ callEdge, getModel = () => 'gemini-2.5-flash' }) {
  async function invoke(action, payload) {
    try {
      return await callEdge(action, { model: getModel() || 'gemini-2.5-flash', ...payload });
    } catch (err) {
      if (err instanceof AiGraderError) throw err;
      throw new AiGraderError('EDGE', err?.message || 'AI 服務暫時無法使用，請稍後再試。');
    }
  }

  async function gradeSentence({ lesson, exercise, userSentence, attempt = 1, roleplayData = null }) {
    const data = await invoke('grade', {
      lesson: {
        id: lesson.id,
        level: lesson.level,
        title: lesson.title,
        examples: (lesson.examples || []).slice(0, 4).map((e) => ({ jp: e.jp, zh: e.zh })),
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
    });
    if (!data?.result) throw new AiGraderError('EMPTY', 'AI 沒有回傳批改結果，請再試一次。');
    return data.result;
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
    return data.result;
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

  return {
    isManaged: true,
    gradeSentence,
    generateRoleplayPrompt,
    generateQuickSummary,
    askFollowUp,
    testConnection: async () => true,
  };
}
