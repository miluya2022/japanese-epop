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
import { createStorage, currentStreak, mergeGrammarStates, recordTime, stableStringify } from '../core/storage.js';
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
    streak: currentStreak(state.daily),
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
  const state = storage.loadState(); // always updated in place: a running lesson holds the same object
  let indexData = null;
  let subPage = 'home'; // 'home' | 'catalog' | 'notebook' | 'settings'
  let activeSession = null;
  let controller = null;
  let loadingSession = false;
  let catalogView = null;
  let destroyed = false;
  let syncStatusText = '準備同步…';
  let syncTimer = null;
  let syncInFlight = false;
  let syncAgain = false;
  let changeCount = 0;

  const catalogUi = {
    level: state.settings.startLevel || 'N5',
    filter: 'all',
    query: '',
    limit: 40,
  };
  let notebookTab = 'sentences';

  const aiClient = createEdgeAiClient({
    callEdge: async (action, payload) => {
      if (!bridge.grammarAi) throw new Error('目前環境尚未啟用雲端文法 AI。');
      try {
        return await bridge.grammarAi(action, payload);
      } catch (err) {
        const msg = err?.message || '';
        if (/failed to fetch|load failed|networkerror|timeout|逾時/i.test(msg)) {
          throw new Error('無法連線到 AI 服務，請檢查網路後再試，或改用參考答案自評。');
        }
        throw err;
      }
    },
    getModel: () => state.settings.model || 'gemini-3.5-flash-lite',
  });

  const sourceViewer = createSourceViewer({ storage, aiClient, notify });

  // ==================== Offline-first Cloud Sync ====================
  const cloudFields = (s) => ({
    settings: s.settings,
    records: s.records,
    daily: s.daily,
    notebook: s.notebook,
    traps: s.traps,
  });
  // A sync may outlive this page: never write one account's progress into another account's row.
  const sameAccount = () => {
    const current = window.epopCloud?.userId?.();
    return current === undefined || current === userId;
  };

  async function syncWithCloud() {
    if (!bridge.grammarLoad || !bridge.grammarSave) {
      syncStatusText = '本機模式（未連接雲端）';
      return;
    }
    if (navigator.onLine === false) {
      syncStatusText = '離線中 · 進度已存在此裝置';
      return;
    }
    if (syncInFlight) {
      syncAgain = true;
      return;
    }
    syncInFlight = true;
    try {
      let done = false;
      for (let attempt = 0; attempt < 4 && !done; attempt++) {
        if (!sameAccount()) return;
        const remote = await bridge.grammarLoad();
        if (!sameAccount()) return;
        // After leaving the page another instance may have saved newer progress, so start from storage.
        const current = destroyed ? storage.loadState() : state;
        const before = stableStringify(current);
        const merged = mergeGrammarStates(current, remote);
        Object.assign(current, merged);
        storage.saveState(current);
        const payload = JSON.parse(JSON.stringify(cloudFields(merged)));
        if (stableStringify(merged) !== before) refreshAfterSync();

        const seen = changeCount;
        let revision = remote?.revision || 0;
        const nothingYet =
          !remote &&
          !storage.getSyncMeta().dirty &&
          !Object.keys(merged.records).length &&
          !merged.notebook.length &&
          !merged.traps.length;
        const unchanged = remote && stableStringify(payload) === stableStringify(cloudFields(remote));
        if (!nothingYet && !unchanged) {
          const saved = await bridge.grammarSave(payload, revision);
          if (saved?.conflict) continue;
          revision = saved?.revision || revision + 1;
        }
        storage.setSyncMeta({ revision, dirty: changeCount !== seen, lastSyncedAt: Date.now() });
        done = true;
      }
      if (!done) throw new Error('其他裝置正在同步');
      syncStatusText = '已同步雲端 · 跨裝置即時接續';
      const statusEl = hostEl.querySelector('#gm-cloud-sync-status');
      if (statusEl && !destroyed) statusEl.textContent = syncStatusText;
    } catch (err) {
      syncStatusText = `待同步（${err?.message || '網路暫時不穩'}）`;
    } finally {
      syncInFlight = false;
      if (syncAgain) {
        syncAgain = false;
        syncWithCloud();
      }
    }
  }

  function markDirtyAndSync() {
    changeCount += 1;
    storage.saveState(state);
    storage.setSyncMeta({ dirty: true });
    clearTimeout(syncTimer);
    syncTimer = setTimeout(syncWithCloud, 800);
  }

  // Redraw after background changes, but never replace a search box that is being typed in.
  function refreshAfterSync() {
    if (destroyed || !indexData || activeSession || loadingSession) return;
    if (subPage === 'catalog' && catalogView && document.activeElement?.id === 'gm-catalog-search') catalogView.refreshList();
    else render();
  }

  const handleOnline = () => syncWithCloud();
  const handleVisible = () => {
    if (document.visibilityState !== 'visible') return;
    if (storage.rollDaily(state)) refreshAfterSync();
    syncWithCloud();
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
        <span>文法連勝 🔥 <b>${currentStreak(state.daily)}</b> 天 · 今日造句 ✍️ <b>${Number(state.daily.sentencesCreated) || 0}</b> 句</span>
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
      storage.setSkipped(state, nextNew.id, true);
      markDirtyAndSync();
      notify(`已跳過「${nextNew.title}」，為你換下一課`);
      render();
    });
    bodyEl.querySelector('#gm-home-preview-source')?.addEventListener('click', async () => {
      if (!nextNew) return;
      const full = (await loader.getLesson(nextNew.id).catch(() => null)) || nextNew;
      if (destroyed || activeSession || loadingSession) return;
      sourceViewer.open(full);
    });
    bodyEl.querySelector('#gm-start-review')?.addEventListener('click', () => startReview(plan));
  }

  // ==================== Session Starters ====================
  function endSession() {
    controller?.dispose();
    controller = null;
    activeSession = null;
    onSessionModeChange(false);
  }

  // Load the lessons, then launch. The page may be left while loading; a failure always returns to a usable page.
  async function openSession(loadingText, prepare, onFail = (err) => err.message) {
    controller?.dispose();
    controller = null;
    activeSession = null;
    loadingSession = true;
    hostEl.innerHTML = `<div class="gm-loading"><span class="gm-spinner"></span> ${loadingText}</div>`;
    try {
      const { session, lessonsById } = await prepare();
      loadingSession = false;
      if (destroyed) return;
      launchSession(session, lessonsById);
    } catch (err) {
      loadingSession = false;
      if (destroyed) return;
      endSession();
      notify(onFail(err));
      render();
    }
  }

  function confirmReplaceDraft(targetKind) {
    const draft = storage.loadDraft();
    const ds = draft?.session;
    if (!ds || ds.completed) return true;
    const hasProgress = (ds.stepIndex || 0) > 0 || Boolean((ds.draftInput || '').trim());
    if (!hasProgress) return true;
    const title = ds.title || ds.lessonTitle || ds.steps?.[0]?.lessonTitle || '上次練習';
    if (typeof window.confirm === 'function') {
      return window.confirm(`目前還有未完成的「${title}」，要放棄進度並改${targetKind === 'review' ? '做複習' : '練這課'}嗎？`);
    }
    return true;
  }

  function startNewLesson(lessonId) {
    // The same lesson half done: go on from there. "捨棄" on the home page starts it over.
    const ds = storage.loadDraft()?.session;
    if (ds && !ds.completed && ds.kind === 'new_lesson' && ds.lessonId === lessonId && ((ds.stepIndex || 0) > 0 || (ds.draftInput || '').trim())) {
      notify('已接續上次做到一半的進度');
      return resumeFromDraft(ds);
    }
    if (!confirmReplaceDraft('new_lesson')) return;
    return openSession('正在準備課程內容…', async () => {
      const lesson = await loader.getLesson(lessonId);
      if (!lesson) throw new Error('找不到該課程資料');
      return { session: buildNewLessonSession(lesson, state.records[lesson.id]), lessonsById: { [lesson.id]: lesson } };
    });
  }

  function startReview(plan) {
    if (!confirmReplaceDraft('review')) return;
    return openSession('正在挑選複習新題…', async () => {
      let targetMetas = plan.dueLessons.slice(0, 3);
      if (!targetMetas.length) {
        targetMetas = indexData.lessons
          .filter((l) => state.records[l.id] && !state.records[l.id].skipped && state.records[l.id].status !== 'new')
          .sort((a, b) => (state.records[a.id].lastReviewedAt || 0) - (state.records[b.id].lastReviewedAt || 0))
          .slice(0, 3);
      }
      if (!targetMetas.length) throw new Error('目前還沒有可複習的文法');
      const lessonsById = {};
      const fullLessons = [];
      for (const meta of targetMetas) {
        const full = await loader.getLesson(meta.id);
        if (full) {
          lessonsById[full.id] = full;
          fullLessons.push(full);
        }
      }
      return { session: buildReviewSession(fullLessons, state.records, { maxItems: 3 }), lessonsById };
    });
  }

  function resumeFromDraft(draftSession) {
    return openSession(
      '正在還原上次進度…',
      async () => {
        const neededIds = new Set();
        if (draftSession.lessonId) neededIds.add(draftSession.lessonId);
        (draftSession.steps || []).forEach((st) => {
          if (st.lessonId) neededIds.add(st.lessonId);
        });
        const lessonsById = {};
        for (const lid of neededIds) {
          const full = await loader.getLesson(lid);
          if (!full) throw new Error('草稿的課程已不存在');
          lessonsById[lid] = full;
        }
        return { session: draftSession, lessonsById };
      },
      (err) => {
        // Only a broken draft is thrown away; when the lesson cannot be downloaded the draft stays.
        if (err.code === 'LOAD') return '目前讀不到課程內容，連線後再繼續';
        storage.clearDraft();
        return '無法還原草稿，已回到文法首頁';
      }
    );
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

    controller = createLessonController({
      container: mountTarget,
      session,
      lessonsById,
      state,
      storage: syncedStorage,
      aiClient,
      sourceViewer,
      notify,
      onAddSpottedWord: bridge.onAddSpottedWord || null,
      onReportSummary: bridge.onReportSummary || null,
      onExitToHome: () => {
        endSession();
        subPage = 'home';
        render();
      },
      onOpenSettings: () => {
        endSession();
        subPage = 'settings';
        render();
      },
      onCompleteSession: (doneSession) => handleSessionComplete(doneSession),
      onStartNextNew: () => {
        const plan = computeDailyPlan(indexData.lessons, state.records, state.settings, state.daily);
        if (plan.nextNewLesson) startNewLesson(plan.nextNewLesson.id);
        else {
          endSession();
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
      updated.lastReviewedAt = storage.stamp(state, recordTime(prev));
      updated.usedExerciseSeqs = Array.from(seqs);
      state.records[lid] = updated;
    }

    const isNew = doneSession.kind === 'new_lesson';
    storage.recordStudy(state, {
      sentences: doneSession.results.length,
      reviews: isNew ? 0 : doneSession.results.length,
      lessonId: isNew ? doneSession.lessonId : '',
    });
    storage.touchStreak(state);

    markDirtyAndSync();

    const nextPlan = computeDailyPlan(indexData.lessons, state.records, state.settings, state.daily);
    return { hasNextNew: Boolean(nextPlan.nextNewLesson) };
  }

  // ==================== Render ====================
  function render() {
    if (destroyed || !indexData || activeSession || loadingSession) return;
    storage.rollDaily(state);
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
      catalogView = renderCatalogView(bodyEl, {
        indexData,
        state,
        catalogUi,
        onStartLesson: (id) => startNewLesson(id),
        onToggleSkip: (id) => {
          storage.setSkipped(state, id, !state.records[id]?.skipped);
          markDirtyAndSync();
          notify(state.records[id].skipped ? '已標記跳過此課' : '已恢復此課排程');
          render();
        },
        onUpdateCatalogUi: (patch) => {
          Object.assign(catalogUi, patch);
          render();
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
          await syncWithCloud();
          notify(syncStatusText);
          render();
        },
        onSaveSettings: (patch) => {
          storage.saveSettings(state, patch);
          if (patch.startLevel) catalogUi.level = patch.startLevel;
          markDirtyAndSync();
        },
        onSaveApiKey: () => {},
        onImported: (restored) => {
          Object.assign(state, restored);
          catalogUi.level = state.settings.startLevel || 'N5';
          markDirtyAndSync();
          render();
        },
        onResetAll: () => {
          storage.clearDraft();
          storage.resetState(state);
          markDirtyAndSync();
          notify('已清除所有文法學習進度');
          subPage = 'home';
          render();
        },
      });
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
      syncWithCloud();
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
      sourceViewer.destroy();
      clearTimeout(syncTimer);
      if (storage.getSyncMeta().dirty) syncWithCloud(); // do not wait for the next visit
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisible);
      if (activeSession) endSession();
    },
  };
}
