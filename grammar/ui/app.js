// Standalone Grammar Module App Shell (Mobile-first commute UX).
// Exposes GrammarModule.mount() contract so it can later be embedded cleanly into the main PWA.

import { createDataLoader } from '../core/data_loader.js';
import {
  buildNewLessonSession,
  buildReviewSession,
  computeDailyPlan,
  scheduleGrammarFsrs,
} from '../core/grammar_engine.js';
import { createStorage } from '../core/storage.js';
import { createAiClient } from '../core/ai_grader.js';
import { renderCatalogView } from './catalog_view.js';
import { renderNotebookView } from './notebook_view.js';
import { renderSettingsView } from './settings_view.js';
import { createLessonController } from './lesson_view.js';
import { createSourceViewer } from './source_viewer.js';
import { esc, stopSpeak } from './utils.js';

const shellEl = document.getElementById('gm-root');
const mainEl = document.getElementById('gm-main');
const navEl = document.getElementById('gm-bottom-nav');
const streakEl = document.getElementById('gm-streak-pill');
const sentenceEl = document.getElementById('gm-sentence-pill');
const toastEl = document.getElementById('gm-toast');

const loader = createDataLoader('./data');
const storage = createStorage(window.localStorage);
let state = storage.loadState();
let indexData = null;
let currentPage = 'home';
let activeSession = null;

const catalogUi = {
  level: state.settings.startLevel || 'N5',
  filter: 'all',
  query: '',
  limit: 40,
};
let notebookTab = 'sentences';

const aiClient = createAiClient({
  getApiKey: () => storage.getApiKey(),
  getModel: () => state.settings.model || 'gemini-3.5-flash-lite',
});

let toastTimer = null;
function notify(msg) {
  if (!toastEl) return;
  toastEl.textContent = msg;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.hidden = true;
  }, 2600);
}

const sourceViewer = createSourceViewer({ storage, aiClient, notify });

function updateHeaderStats() {
  if (streakEl) streakEl.textContent = `🔥 ${state.daily.streak || 0} 天`;
  if (sentenceEl) sentenceEl.textContent = `✍️ ${state.daily.sentencesCreated || 0} 句`;
}

function updateNavActive() {
  navEl?.querySelectorAll('[data-nav]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.nav === currentPage);
  });
}

function setInSessionMode(inSession) {
  shellEl?.classList.toggle('gm-in-session', inSession);
}

// ==================== Home View (Dual Commute Action Cards) ====================
function renderHome() {
  const plan = computeDailyPlan(indexData.lessons, state.records, state.settings, state.daily);
  const draft = storage.loadDraft();
  const hasKey = Boolean(storage.getApiKey());
  const nextNew = plan.nextNewLesson;
  const dueCount = plan.dueLessons.length;
  const learnedAvailable = plan.stats.learned > 0;

  mainEl.innerHTML = `
    ${
      draft?.session
        ? `
      <div class="gm-draft-banner">
        <div style="min-width:0">
          <strong>接續上次練習</strong>
          <small style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">
            ${esc(draft.session.title || '今日複習')}（第 ${(draft.session.stepIndex || 0) + 1}/${draft.session.steps?.length || 1} 步）
          </small>
        </div>
        <div class="gm-draft-actions">
          <button type="button" id="gm-resume-draft" class="gm-btn gm-btn-amber gm-btn-sm">繼續</button>
          <button type="button" id="gm-drop-draft" class="gm-btn gm-btn-ghost gm-btn-sm" style="color:#FFFDF9;opacity:.8">捨棄</button>
        </div>
      </div>
    `
        : ''
    }

    ${
      !hasKey
        ? `
      <section class="gm-card gm-card-amber" style="padding:13px 15px">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px">
          <div style="font-size:13px">
            <strong>尚未設定 Gemini API Key</strong><br>
            <span class="gm-muted">暖身題直接可玩；填入 Key 即可開啟 AI 造句批改與角色微對話。</span>
          </div>
          <button type="button" id="gm-home-setup-key" class="gm-btn gm-btn-primary gm-btn-sm" style="flex:none">去設定</button>
        </div>
      </section>
    `
        : ''
    }

    <!-- Action Card 1: Learn Today's New Grammar (~3 mins) -->
    <section class="gm-card gm-card-accent">
      <div class="gm-card-head">
        <span class="gm-eyebrow">📘 學今日新文法（約 3 分鐘）</span>
        <span class="gm-tag gm-tag-green">今日 ${plan.newDoneToday} / ${plan.dailyNewTarget}</span>
      </div>
      ${
        nextNew
          ? `
        <div style="margin-bottom:4px">
          <span class="gm-tag">${esc(nextNew.level)} · Ch.${nextNew.chapter}-${esc(nextNew.subOrder)}</span>
        </div>
        <h2 class="gm-title">${esc(nextNew.title)}</h2>
        <p class="gm-subtitle" style="margin-bottom:14px">
          速覽 → 語塊／避雷暖身 → 3 題實戰造句（含角色微對話）
        </p>
        <button type="button" id="gm-start-new" class="gm-btn gm-btn-primary gm-btn-block">
          開始今日新文法 →
        </button>
        <div class="gm-btn-row" style="margin-top:8px">
          <button type="button" id="gm-skip-new" class="gm-btn gm-btn-ghost gm-btn-sm">✓ 我已熟悉・換下一課</button>
          <button type="button" id="gm-home-preview-source" class="gm-btn gm-btn-ghost gm-btn-sm">📖 先看原課程</button>
        </div>
      `
          : `
        <h2 class="gm-title">目前起點範圍的新文法已全數完成 🎉</h2>
        <p class="gm-subtitle">你可以到「課表」自由挑課，或在「設定」切換其他等級。</p>
      `
      }
    </section>

    <!-- Action Card 2: Do Today's Review (~2 mins) -->
    <section class="gm-card">
      <div class="gm-card-head">
        <span class="gm-eyebrow">🔁 做今日複習（約 2 分鐘）</span>
        <span class="gm-tag ${dueCount ? 'gm-tag-amber' : 'gm-tag-green'}">
          ${dueCount ? `${dueCount} 課到期` : '已清空 ✨'}
        </span>
      </div>
      <h2 class="gm-title" style="font-size:17px">
        ${
          dueCount
            ? `有 ${dueCount} 個文法準備好再次活用`
            : learnedAvailable
              ? '今日到期複習已完成！'
              : '學完第 1 課後就會自動排入複習'
        }
      </h2>
      <p class="gm-subtitle" style="margin-bottom:14px">
        ${
          dueCount
            ? `本次抽出最多 ${Math.min(3, dueCount)} 題全新練習題，絕不重複背同一句。`
            : learnedAvailable
              ? '如果還有空檔，也可以隨時抽 3 題已學文法保持手感。'
              : '系統採用 FSRS 間隔重複，在你快忘記前提醒你再造一次句。'
        }
      </p>
      <button
        type="button"
        id="gm-start-review"
        class="gm-btn ${dueCount ? 'gm-btn-primary' : 'gm-btn-secondary'} gm-btn-block"
        ${!dueCount && !learnedAvailable ? 'disabled' : ''}
      >
        ${dueCount ? `開始今日複習（${Math.min(3, dueCount)} 題）→` : learnedAvailable ? '加碼隨機複習已學文法 →' : '尚無可複習文法'}
      </button>
    </section>

    <!-- Compact Progress Strip -->
    <section class="gm-stats-grid" aria-label="學習進度摘要">
      <div class="gm-stat-box">
        <b>${plan.stats.learned}</b>
        <span>已學文法</span>
      </div>
      <div class="gm-stat-box">
        <b>${plan.stats.mastered}</b>
        <span>⭐ 3 星熟記</span>
      </div>
      <div class="gm-stat-box">
        <b>${state.notebook.length}</b>
        <span>造句本佳句</span>
      </div>
    </section>
  `;

  mainEl.querySelector('#gm-resume-draft')?.addEventListener('click', () => resumeFromDraft(draft.session));
  mainEl.querySelector('#gm-drop-draft')?.addEventListener('click', () => {
    storage.clearDraft();
    render();
  });
  mainEl.querySelector('#gm-home-setup-key')?.addEventListener('click', () => navigate('settings'));
  mainEl.querySelector('#gm-start-new')?.addEventListener('click', () => {
    if (nextNew) startNewLesson(nextNew.id);
  });
  mainEl.querySelector('#gm-skip-new')?.addEventListener('click', () => {
    if (!nextNew) return;
    state.records[nextNew.id] = {
      ...(state.records[nextNew.id] || { status: 'new', stars: 0, usedExerciseSeqs: [] }),
      skipped: true,
    };
    storage.saveState(state);
    notify(`已跳過「${nextNew.title}」，為你換下一課`);
    render();
  });
  mainEl.querySelector('#gm-home-preview-source')?.addEventListener('click', async () => {
    if (!nextNew) return;
    const full = (await loader.getLesson(nextNew.id)) || nextNew;
    sourceViewer.open(full);
  });
  mainEl.querySelector('#gm-start-review')?.addEventListener('click', () => startReview(plan));
}

// ==================== Session Starters ====================
async function startNewLesson(lessonId) {
  mainEl.innerHTML = '<div class="gm-loading"><span class="gm-spinner"></span> 正在準備課程內容…</div>';
  try {
    const lesson = await loader.getLesson(lessonId);
    if (!lesson) throw new Error('找不到該課程資料');
    const session = buildNewLessonSession(lesson, state.records[lesson.id]);
    launchSession(session, { [lesson.id]: lesson });
  } catch (err) {
    notify(err.message);
    render();
  }
}

async function startReview(plan) {
  mainEl.innerHTML = '<div class="gm-loading"><span class="gm-spinner"></span> 正在挑選複習新題…</div>';
  try {
    let targetMetas = plan.dueLessons.slice(0, 3);
    if (!targetMetas.length) {
      // Bonus review of already learned lessons (least recently reviewed first)
      targetMetas = indexData.lessons
        .filter((l) => state.records[l.id] && !state.records[l.id].skipped && state.records[l.id].status !== 'new')
        .sort((a, b) => (state.records[a.id].lastReviewedAt || 0) - (state.records[b.id].lastReviewedAt || 0))
        .slice(0, 3);
    }
    if (!targetMetas.length) {
      notify('目前還沒有可複習的文法');
      render();
      return;
    }
    const lessonsById = {};
    const fullLessons = [];
    for (const meta of targetMetas) {
      const full = await loader.getLesson(meta.id);
      if (full) {
        lessonsById[full.id] = full;
        fullLessons.push(full);
      }
    }
    const session = buildReviewSession(fullLessons, state.records, { maxItems: 3 });
    launchSession(session, lessonsById);
  } catch (err) {
    notify(err.message);
    render();
  }
}

async function resumeFromDraft(draftSession) {
  mainEl.innerHTML = '<div class="gm-loading"><span class="gm-spinner"></span> 正在還原上次進度…</div>';
  try {
    const neededIds = new Set();
    if (draftSession.lessonId) neededIds.add(draftSession.lessonId);
    (draftSession.steps || []).forEach((st) => {
      if (st.lessonId) neededIds.add(st.lessonId);
    });
    const lessonsById = {};
    for (const lid of neededIds) {
      const full = await loader.getLesson(lid);
      if (full) lessonsById[lid] = full;
    }
    launchSession(draftSession, lessonsById);
  } catch (err) {
    storage.clearDraft();
    notify('無法還原草稿，已回到首頁');
    render();
  }
}

function launchSession(session, lessonsById) {
  activeSession = session;
  setInSessionMode(true);
  createLessonController({
    container: mainEl,
    session,
    lessonsById,
    state,
    storage,
    aiClient,
    sourceViewer,
    notify,
    onExitToHome: () => {
      activeSession = null;
      setInSessionMode(false);
      navigate('home');
    },
    onOpenSettings: () => {
      activeSession = null;
      setInSessionMode(false);
      navigate('settings');
    },
    onCompleteSession: (doneSession) => handleSessionComplete(doneSession),
    onStartNextNew: () => {
      const plan = computeDailyPlan(indexData.lessons, state.records, state.settings, state.daily);
      if (plan.nextNewLesson) startNewLesson(plan.nextNewLesson.id);
      else {
        activeSession = null;
        setInSessionMode(false);
        navigate('home');
      }
    },
  });
}

function handleSessionComplete(doneSession) {
  const now = Date.now();
  const byLesson = new Map();

  for (const r of doneSession.results) {
    const lid = r.lessonId || doneSession.lessonId;
    if (!byLesson.has(lid)) byLesson.set(lid, []);
    byLesson.get(lid).push(r);
  }

  // If new lesson finished with 0 recorded results (e.g. skipped all production), still mark at least 'hard'
  if (doneSession.kind === 'new_lesson' && !byLesson.has(doneSession.lessonId)) {
    byLesson.set(doneSession.lessonId, [{ rating: 'hard', seq: -1 }]);
  }

  const rank = { again: 0, hard: 1, good: 2, easy: 3 };
  for (const [lid, items] of byLesson.entries()) {
    const prev = state.records[lid];
    // Combine item ratings conservatively (lowest rating governs next review so weak points resurface)
    let worst = 'easy';
    const seqs = new Set(prev?.usedExerciseSeqs || []);
    for (const it of items) {
      if (rank[it.rating] < rank[worst]) worst = it.rating;
      if (it.seq > 0) seqs.add(it.seq);
    }
    const updated = scheduleGrammarFsrs(prev, worst, now);
    updated.usedExerciseSeqs = Array.from(seqs);
    state.records[lid] = updated;
  }

  storage.touchStreak(state);
  state.daily.sentencesCreated = (state.daily.sentencesCreated || 0) + doneSession.results.length;
  if (doneSession.kind === 'new_lesson') {
    if (!state.daily.newCompletedIds.includes(doneSession.lessonId)) {
      state.daily.newCompletedIds.push(doneSession.lessonId);
    }
  } else {
    state.daily.reviewCount = (state.daily.reviewCount || 0) + doneSession.results.length;
  }

  storage.saveState(state);
  updateHeaderStats();

  const nextPlan = computeDailyPlan(indexData.lessons, state.records, state.settings, state.daily);
  return { hasNextNew: Boolean(nextPlan.nextNewLesson) };
}

// ==================== Navigation & Render ====================
function navigate(page) {
  stopSpeak();
  currentPage = page;
  setInSessionMode(false);
  updateNavActive();
  render();
  window.scrollTo({ top: 0, behavior: 'instant' });
}

function render(opts = {}) {
  if (!indexData) return;
  updateHeaderStats();
  updateNavActive();

  if (currentPage === 'home') {
    renderHome();
  } else if (currentPage === 'catalog') {
    renderCatalogView(mainEl, {
      indexData,
      state,
      catalogUi,
      onStartLesson: (id) => startNewLesson(id),
      onToggleSkip: (id) => {
        const prev = state.records[id] || { status: 'new', stars: 0, usedExerciseSeqs: [] };
        state.records[id] = { ...prev, skipped: !prev.skipped };
        storage.saveState(state);
        notify(state.records[id].skipped ? '已標記跳過此課' : '已恢復此課排程');
        render();
      },
      onUpdateCatalogUi: (patch, extra) => {
        Object.assign(catalogUi, patch);
        render(extra);
      },
    });
  } else if (currentPage === 'notebook') {
    renderNotebookView(mainEl, {
      state,
      notebookTab,
      onSwitchTab: (tab) => {
        notebookTab = tab;
        render();
      },
      onDeleteSentence: (id) => {
        storage.removeNotebookEntry(state, id);
        notify('已從造句本移除');
        render();
      },
      onToggleTrapMastered: (id) => {
        storage.toggleTrapMastered(state, id);
        render();
      },
      onStartLesson: (id) => startNewLesson(id),
    });
  } else if (currentPage === 'settings') {
    renderSettingsView(mainEl, {
      state,
      apiKey: storage.getApiKey(),
      aiClient,
      storage,
      notify,
      onSaveSettings: (patch) => {
        state.settings = { ...state.settings, ...patch };
        storage.saveState(state);
        if (patch.startLevel) catalogUi.level = patch.startLevel;
      },
      onSaveApiKey: (val) => storage.setApiKey(val),
      onImported: (restored) => {
        state = restored;
        catalogUi.level = state.settings.startLevel || 'N5';
        render();
      },
      onResetAll: () => {
        storage.clearDraft();
        const keepSettings = { ...state.settings };
        window.localStorage.removeItem('gm_v1_state');
        state = storage.loadState();
        state.settings = keepSettings;
        storage.saveState(state);
        notify('已清除所有學習進度');
        navigate('home');
      },
    });
  }

  if (opts?.keepFocusId) {
    const el = document.getElementById(opts.keepFocusId);
    if (el) {
      el.focus();
      const len = el.value?.length || 0;
      el.setSelectionRange?.(len, len);
    }
  }
}

// Wire navigation buttons
document.querySelectorAll('[data-nav]').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (activeSession) return;
    navigate(btn.dataset.nav);
  });
});

// Boot
async function boot() {
  try {
    indexData = await loader.loadIndex();
    updateHeaderStats();
    render();
  } catch (err) {
    mainEl.innerHTML = `
      <div class="gm-card gm-card-error">
        <h2 class="gm-title" style="font-size:17px">無法載入文法題庫</h2>
        <p class="gm-subtitle">${esc(err.message)}</p>
        <p class="gm-subtitle" style="margin-top:8px">若在本機測試，請透過靜態伺服器（如 python3 -m http.server）開啟，勿直接用 file:// 雙擊。</p>
      </div>
    `;
  }
}

boot();
