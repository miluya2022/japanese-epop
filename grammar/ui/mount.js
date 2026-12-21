// Embedded mount entry for integrating the grammar module into the main 日日勉強日 PWA.
// Uses Supabase Edge Function `grammar-ai` (via hostBridge.grammarAi) and offline-first
// cloud sync to `public.grammar_states` (via hostBridge.grammarLoad / grammarSave).

import { createDataLoader } from '../core/data_loader.js';
import {
  buildNewLessonSession,
  buildReviewSession,
  computeDailyPlan,
  scheduleGrammarFsrs,
} from '../core/grammar_engine.js';
import { createStorage, mergeGrammarStates } from '../core/storage.js';
import { createEdgeAiClient } from '../core/ai_grader.js';
import { renderCatalogView } from './catalog_view.js';
import { renderNotebookView } from './notebook_view.js';
import { renderSettingsView } from './settings_view.js';
import { createLessonController } from './lesson_view.js';
import { createSourceViewer } from './source_viewer.js';
import { esc, stopSpeak } from './utils.js';

/**
 * Lightweight local summary helper for the main PWA's "紀錄 (stats)" screen
 * so it can display grammar progress without mounting the full module.
 */
export function readLocalGrammarSummary(userId = '') {
  const ns = userId ? `gm_v1_u_${userId}_` : 'gm_v1_';
  const st = createStorage(window.localStorage, { namespace: ns });
  const state = st.loadState();
  let learned = 0;
  let mastered = 0;
  let weak = 0;
  for (const rec of Object.values(state.records || {})) {
    if (!rec || rec.skipped) continue;
    if (rec.status === 'mastered') {
      learned += 1;
      mastered += 1;
    } else if (rec.status === 'learning') {
      learned += 1;
    } else if (rec.status === 'weak') {
      learned += 1;
      weak += 1;
    }
  }
  return {
    learned,
    mastered,
    weak,
    notebookCount: (state.notebook || []).length,
    trapCount: (state.traps || []).filter((t) => !t.mastered).length,
    streak: state.daily?.streak || 0,
    sentencesToday: state.daily?.sentencesCreated || 0,
    newDoneToday: (state.daily?.newCompletedIds || []).length,
  };
}

export function mountGrammarModule(hostEl, bridge = {}) {
  const userId = bridge.userId || '';
  const dataBasePath = bridge.dataBasePath || './grammar/data';
  const notify = bridge.notify || (() => {});
  const onSessionModeChange = bridge.onSessionModeChange || (() => {});

  const namespace = userId ? `gm_v1_u_${userId}_` : 'gm_v1_';
  const loader = createDataLoader(dataBasePath);
  const storage = createStorage(window.localStorage, { namespace });
  let state = storage.loadState();
  let indexData = null;
  let subPage = 'home'; // 'home' | 'catalog' | 'notebook' | 'settings'
  let activeSession = null;
  let destroyed = false;
  let syncStatusText = '準備同步…';
  let syncTimer = null;
  let syncInFlight = false;

  const catalogUi = {
    level: state.settings.startLevel || 'N5',
    filter: 'all',
    query: '',
    limit: 40,
  };
  let notebookTab = 'sentences';

  const aiClient = createEdgeAiClient({
    callEdge: (action, payload) => {
      if (!bridge.grammarAi) throw new Error('目前環境尚未啟用雲端文法 AI。');
      return bridge.grammarAi(action, payload);
    },
    getModel: () => state.settings.model || 'gemini-3.5-flash-lite',
  });

  const sourceViewer = createSourceViewer({ storage, aiClient, notify });

  // ==================== Offline-first Cloud Sync ====================
  async function syncWithCloud(forcePush = false) {
    if (destroyed || !bridge.grammarLoad || !bridge.grammarSave) {
      syncStatusText = '本機模式（未連接雲端）';
      return;
    }
    if (navigator.onLine === false) {
      syncStatusText = '離線中 · 進度已存在此裝置';
      return;
    }
    if (syncInFlight) return;
    syncInFlight = true;
    try {
      const meta = storage.getSyncMeta();
      const remote = await bridge.grammarLoad();

      if (remote) {
        const merged = mergeGrammarStates(state, {
          settings: remote.settings,
          records: remote.records,
          daily: remote.daily,
          notebook: remote.notebook,
          traps: remote.traps,
        });
        const localStr = JSON.stringify(state);
        const remotePayloadStr = JSON.stringify({
          version: 1,
          settings: remote.settings,
          records: remote.records,
          daily: remote.daily,
          notebook: remote.notebook,
          traps: remote.traps,
        });
        const mergedStr = JSON.stringify(merged);

        state = merged;
        storage.saveState(state);

        if (forcePush || meta.dirty || mergedStr !== remotePayloadStr) {
          const saved = await bridge.grammarSave(
            {
              settings: state.settings,
              records: state.records,
              daily: state.daily,
              notebook: state.notebook,
              traps: state.traps,
            },
            remote.revision
          );
          if (saved?.conflict) {
            // Retry once after conflict
            syncInFlight = false;
            return syncWithCloud(true);
          }
          storage.setSyncMeta({
            revision: saved?.revision || remote.revision + 1,
            dirty: false,
            lastSyncedAt: Date.now(),
          });
        } else {
          storage.setSyncMeta({
            revision: remote.revision,
            dirty: false,
            lastSyncedAt: Date.now(),
          });
        }

        if (mergedStr !== localStr && !activeSession && !destroyed) {
          render();
        }
      } else {
        // First time syncing this user's grammar state to Supabase
        const hasAnyData =
          Object.keys(state.records || {}).length > 0 ||
          (state.notebook || []).length > 0 ||
          (state.traps || []).length > 0 ||
          forcePush ||
          meta.dirty;
        if (hasAnyData) {
          const saved = await bridge.grammarSave(
            {
              settings: state.settings,
              records: state.records,
              daily: state.daily,
              notebook: state.notebook,
              traps: state.traps,
            },
            0
          );
          storage.setSyncMeta({
            revision: saved?.revision || 1,
            dirty: false,
            lastSyncedAt: Date.now(),
          });
        }
      }
      syncStatusText = '已同步雲端 · 跨裝置即時接續';
      const statusEl = hostEl.querySelector('#gm-cloud-sync-status');
      if (statusEl) statusEl.textContent = syncStatusText;
    } catch (err) {
      syncStatusText = `待同步（${err?.message || '網路暫時不穩'}）`;
    } finally {
      syncInFlight = false;
    }
  }

  function markDirtyAndSync() {
    storage.saveState(state);
    storage.setSyncMeta({ dirty: true });
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      syncWithCloud(true);
    }, 800);
  }

  const handleOnline = () => syncWithCloud(false);
  const handleVisible = () => {
    if (document.visibilityState === 'visible') syncWithCloud(false);
  };
  window.addEventListener('online', handleOnline);
  document.addEventListener('visibilitychange', handleVisible);

  // ==================== Shell & Sub-Navigation ====================
  function renderSubNav() {
    const tabs = [
      ['home', '今日'],
      ['catalog', '課表'],
      ['notebook', '造句本'],
      ['settings', '設定'],
    ];
    return `
      <div class="gm-embedded-subnav">
        <div class="gm-subtabs" role="tablist" aria-label="文法功能切換">
          ${tabs
            .map(
              ([k, label]) =>
                `<button type="button" class="gm-subtab ${subPage === k ? 'active' : ''}" data-gm-sub="${k}">${label}</button>`
            )
            .join('')}
        </div>
      </div>
      <div class="gm-embedded-meta">
        <span>文法連勝 🔥 <b>${state.daily.streak || 0}</b> 天 · 今日造句 ✍️ <b>${state.daily.sentencesCreated || 0}</b> 句</span>
        <span>${esc(syncStatusText.split('·')[0].trim())}</span>
      </div>
    `;
  }

  function bindSubNav() {
    hostEl.querySelectorAll('[data-gm-sub]').forEach((btn) => {
      btn.addEventListener('click', () => {
        stopSpeak();
        subPage = btn.dataset.gmSub;
        render();
        window.scrollTo({ top: 0, behavior: 'instant' });
      });
    });
  }

  // ==================== Home Sub-Page ====================
  function renderHomeBody(bodyEl) {
    const plan = computeDailyPlan(indexData.lessons, state.records, state.settings, state.daily);
    const draft = storage.loadDraft();
    const nextNew = plan.nextNewLesson;
    const dueCount = plan.dueLessons.length;
    const learnedAvailable = plan.stats.learned > 0;

    bodyEl.innerHTML = `
      ${
        draft?.session
          ? `
        <div class="gm-draft-banner">
          <div style="min-width:0">
            <strong>接續上次文法練習</strong>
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

      <section class="gm-stats-grid" aria-label="文法學習摘要">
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

    bodyEl.querySelector('#gm-resume-draft')?.addEventListener('click', () => resumeFromDraft(draft.session));
    bodyEl.querySelector('#gm-drop-draft')?.addEventListener('click', () => {
      storage.clearDraft();
      render();
    });
    bodyEl.querySelector('#gm-start-new')?.addEventListener('click', () => {
      if (nextNew) startNewLesson(nextNew.id);
    });
    bodyEl.querySelector('#gm-skip-new')?.addEventListener('click', () => {
      if (!nextNew) return;
      state.records[nextNew.id] = {
        ...(state.records[nextNew.id] || { status: 'new', stars: 0, usedExerciseSeqs: [] }),
        skipped: true,
        lastReviewedAt: Date.now(),
      };
      markDirtyAndSync();
      notify(`已跳過「${nextNew.title}」，為你換下一課`);
      render();
    });
    bodyEl.querySelector('#gm-home-preview-source')?.addEventListener('click', async () => {
      if (!nextNew) return;
      const full = (await loader.getLesson(nextNew.id)) || nextNew;
      sourceViewer.open(full);
    });
    bodyEl.querySelector('#gm-start-review')?.addEventListener('click', () => startReview(plan));
  }

  // ==================== Session Starters ====================
  async function startNewLesson(lessonId) {
    hostEl.innerHTML = '<div class="gm-loading"><span class="gm-spinner"></span> 正在準備課程內容…</div>';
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
    hostEl.innerHTML = '<div class="gm-loading"><span class="gm-spinner"></span> 正在挑選複習新題…</div>';
    try {
      let targetMetas = plan.dueLessons.slice(0, 3);
      if (!targetMetas.length) {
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
    hostEl.innerHTML = '<div class="gm-loading"><span class="gm-spinner"></span> 正在還原上次進度…</div>';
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
    } catch {
      storage.clearDraft();
      notify('無法還原草稿，已回到文法首頁');
      render();
    }
  }

  function launchSession(session, lessonsById) {
    activeSession = session;
    onSessionModeChange(true);
    hostEl.innerHTML = '<div class="gm-embedded-root gm-embedded-session" id="gm-session-mount"></div>';
    const mountTarget = hostEl.querySelector('#gm-session-mount');

    // Wrap storage mutations that happen inside session (notebook / trap book) so they sync too
    const syncedStorage = {
      ...storage,
      addNotebookEntry(st, entry) {
        const added = storage.addNotebookEntry(st, entry);
        if (added) markDirtyAndSync();
        return added;
      },
      recordTrapMistake(st, trapEntry) {
        storage.recordTrapMistake(st, trapEntry);
        markDirtyAndSync();
      },
    };

    createLessonController({
      container: mountTarget,
      session,
      lessonsById,
      state,
      storage: syncedStorage,
      aiClient,
      sourceViewer,
      notify,
      onAddSpottedWord: bridge.onAddSpottedWord || null,
      onExitToHome: () => {
        activeSession = null;
        onSessionModeChange(false);
        subPage = 'home';
        render();
      },
      onOpenSettings: () => {
        activeSession = null;
        onSessionModeChange(false);
        subPage = 'settings';
        render();
      },
      onCompleteSession: (doneSession) => handleSessionComplete(doneSession),
      onStartNextNew: () => {
        const plan = computeDailyPlan(indexData.lessons, state.records, state.settings, state.daily);
        if (plan.nextNewLesson) startNewLesson(plan.nextNewLesson.id);
        else {
          activeSession = null;
          onSessionModeChange(false);
          subPage = 'home';
          render();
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
    if (doneSession.kind === 'new_lesson' && !byLesson.has(doneSession.lessonId)) {
      byLesson.set(doneSession.lessonId, [{ rating: 'hard', seq: -1 }]);
    }

    const rank = { again: 0, hard: 1, good: 2, easy: 3 };
    for (const [lid, items] of byLesson.entries()) {
      const prev = state.records[lid];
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

    markDirtyAndSync();

    const nextPlan = computeDailyPlan(indexData.lessons, state.records, state.settings, state.daily);
    return { hasNextNew: Boolean(nextPlan.nextNewLesson) };
  }

  // ==================== Render ====================
  function render(opts = {}) {
    if (destroyed || !indexData || activeSession) return;
    hostEl.innerHTML = `
      <div class="gm-embedded-root">
        ${renderSubNav()}
        <div id="gm-subpage-body" style="display:flex;flex-direction:column;gap:12px"></div>
      </div>
    `;
    bindSubNav();
    const bodyEl = hostEl.querySelector('#gm-subpage-body');

    if (subPage === 'home') {
      renderHomeBody(bodyEl);
    } else if (subPage === 'catalog') {
      renderCatalogView(bodyEl, {
        indexData,
        state,
        catalogUi,
        onStartLesson: (id) => startNewLesson(id),
        onToggleSkip: (id) => {
          const prev = state.records[id] || { status: 'new', stars: 0, usedExerciseSeqs: [] };
          state.records[id] = { ...prev, skipped: !prev.skipped, lastReviewedAt: Date.now() };
          markDirtyAndSync();
          notify(state.records[id].skipped ? '已標記跳過此課' : '已恢復此課排程');
          render();
        },
        onUpdateCatalogUi: (patch, extra) => {
          Object.assign(catalogUi, patch);
          render(extra);
        },
      });
    } else if (subPage === 'notebook') {
      renderNotebookView(bodyEl, {
        state,
        notebookTab,
        onSwitchTab: (tab) => {
          notebookTab = tab;
          render();
        },
        onDeleteSentence: (id) => {
          storage.removeNotebookEntry(state, id);
          markDirtyAndSync();
          notify('已從造句本移除');
          render();
        },
        onToggleTrapMastered: (id) => {
          storage.toggleTrapMastered(state, id);
          markDirtyAndSync();
          render();
        },
        onStartLesson: (id) => startNewLesson(id),
      });
    } else if (subPage === 'settings') {
      renderSettingsView(bodyEl, {
        state,
        apiKey: '',
        aiClient,
        storage,
        isCloudManaged: true,
        syncStatusText,
        notify,
        onSyncNow: async () => {
          await syncWithCloud(true);
          notify(syncStatusText);
          render();
        },
        onSaveSettings: (patch) => {
          state.settings = { ...state.settings, ...patch };
          if (patch.startLevel) catalogUi.level = patch.startLevel;
          markDirtyAndSync();
        },
        onSaveApiKey: () => {},
        onImported: (restored) => {
          state = restored;
          catalogUi.level = state.settings.startLevel || 'N5';
          markDirtyAndSync();
          render();
        },
        onResetAll: () => {
          storage.clearDraft();
          const keepSettings = { ...state.settings };
          state = {
            version: 1,
            settings: keepSettings,
            records: {},
            daily: {
              date: state.daily.date,
              newCompletedIds: [],
              reviewCount: 0,
              sentencesCreated: 0,
              streak: 0,
              lastActiveDate: '',
            },
            notebook: [],
            traps: [],
          };
          markDirtyAndSync();
          notify('已清除所有文法學習進度');
          subPage = 'home';
          render();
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

  // Boot embedded view
  hostEl.innerHTML = '<div class="gm-loading"><span class="gm-spinner"></span> 正在載入文法課表…</div>';
  loader
    .loadIndex()
    .then((idx) => {
      if (destroyed) return;
      indexData = idx;
      render();
      syncWithCloud(false);
    })
    .catch((err) => {
      if (destroyed) return;
      hostEl.innerHTML = `
        <div class="gm-card gm-card-error">
          <h2 class="gm-title" style="font-size:17px">無法載入文法題庫</h2>
          <p class="gm-subtitle">${esc(err.message)}</p>
        </div>
      `;
    });

  return {
    unmount() {
      destroyed = true;
      stopSpeak();
      sourceViewer.close();
      clearTimeout(syncTimer);
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisible);
      if (activeSession) {
        onSessionModeChange(false);
        activeSession = null;
      }
    },
  };
}
