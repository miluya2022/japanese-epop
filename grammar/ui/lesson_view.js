// Lesson & Review Session View:
// 1) Overview card (examples + trap preview + source URL + on-demand AI quick summary)
// 2) Warmup (Word-Tile puzzle + Trap Buster 2-choice)
// 3) Strict hand-typed AI Production (Guided -> Roleplay micro-dialogue -> Personalized Free Creation)
//    with light Socratic 1-retry for minor issues, roleplay reply, notebook save & AI follow-up chat
// 4) Summary & FSRS update

import {
  checkTileAnswer,
  isExactReferenceMatch,
  verdictToRating,
  roundStars,
} from '../core/grammar_engine.js';
import { normalizeGradeResult } from '../core/ai_grader.js';
import { esc, speakJp, stopSpeak, playChime, renderStars, statusLabel } from './utils.js';

const VERDICT_META = {
  natural: { icon: '🌟', title: '道地自然！', cls: 'gm-verdict-natural' },
  correct_improvable: { icon: '✅', title: '文法正確（可更自然）', cls: 'gm-verdict-good' },
  minor_issue: { icon: '🟡', title: '差一點！小失誤', cls: 'gm-verdict-minor' },
  incorrect: { icon: '🔴', title: '句型需要調整', cls: 'gm-verdict-incorrect' },
};

const MODE_LABELS = {
  guided: '引導造句',
  roleplay: '情境角色微對話',
  free: '生活化自由造句',
};

export function createLessonController(ctx) {
  const {
    container,
    session,
    lessonsById,
    state,
    storage,
    aiClient,
    sourceViewer,
    notify,
    onExitToHome,
    onCompleteSession,
    onOpenSettings,
    onStartNextNew,
    onAddSpottedWord,
    onReportSummary,
  } = ctx;

  // Ephemeral UI state for current step (also mirrored into session draft for seamless resume)
  let stepUi = {
    showKana: state.settings.showFurigana !== false,
    hideHint: Boolean(state.settings.hideGuidedHint),
    // Tile
    selectedTiles: Array.isArray(session.draftTiles) ? session.draftTiles : [],
    tileChecked: Boolean(session.draftTileChecked),
    tileCorrect: Boolean(session.draftTileCorrect),
    // Trap
    trapSelectedIdx: session.steps[session.stepIndex]?.options?.[session.draftTrapIdx] ? session.draftTrapIdx : null,
    // Production
    inputText: session.draftInput || '',
    attempt: session.draftAttempt || 1,
    grading: false,
    gradeResult: session.draftGradeResult || null,
    disputed: Boolean(session.draftDisputed), // a second look was already asked for this sentence
    gradedText: session.draftGradedText || '', // the sentence gradeResult is about
    socraticPending: Boolean(session.draftSocraticPending),
    revealedAnswer: Boolean(session.draftRevealed),
    // Composition helper: a grammar hint caps this step's rating at Good (kept in the draft)
    usedGrammarHint: Boolean(session.draftUsedGrammarHint),
    helperOpen: false,
    helperBusy: false,
    helperResult: null,
    helperError: '',
    helperQuery: '',
    localFallbackShown: Boolean(session.draftLocalFallback),
    aiError: '',
    savedToNotebook: false,
    // Follow-up
    followUpOpen: false,
    followUpHistory: Array.isArray(session.draftFollowUp) ? session.draftFollowUp : [],
    followUpBusy: false,
    followUpInput: '',
    // AI summary
    summaryLoading: false,
    // Roleplay loading
    roleplayLoading: false,
    roleplayError: '',
  };

  // A draft may hold a malformed result saved by an older version: ask again instead of failing to open.
  try {
    if (stepUi.gradeResult) stepUi.gradeResult = { ...stepUi.gradeResult, ...normalizeGradeResult(stepUi.gradeResult) };
  } catch {
    stepUi.gradeResult = null;
  }

  let disposed = false;
  let isComposing = false;
  const roleplayPromises = new Map();

  function currentStep() {
    return session.steps[session.stepIndex];
  }

  function stepLesson(step) {
    const lid = step?.lessonId || session.lessonId;
    return lessonsById[lid];
  }

  function persistDraft() {
    if (disposed) return;
    if (session.completed) {
      storage.clearDraft();
      return;
    }
    storage.saveDraft({
      session: {
        ...session,
        draftInput: stepUi.inputText,
        draftAttempt: stepUi.attempt,
        draftGradeResult: stepUi.gradeResult,
        draftGradedText: stepUi.gradedText,
        draftDisputed: stepUi.disputed,
        draftSocraticPending: stepUi.socraticPending,
        draftRevealed: stepUi.revealedAnswer,
        draftUsedGrammarHint: stepUi.usedGrammarHint,
        draftTiles: stepUi.selectedTiles,
        draftTileChecked: stepUi.tileChecked,
        draftTileCorrect: stepUi.tileCorrect,
        draftTrapIdx: stepUi.trapSelectedIdx,
        draftLocalFallback: stepUi.localFallbackShown,
        draftFollowUp: stepUi.followUpHistory,
      },
    });
  }

  function resetStepUi() {
    stepUi = {
      showKana: state.settings.showFurigana !== false,
      hideHint: Boolean(state.settings.hideGuidedHint),
      selectedTiles: [],
      tileChecked: false,
      tileCorrect: false,
      trapSelectedIdx: null,
      inputText: '',
      attempt: 1,
      grading: false,
      gradeResult: null,
      gradedText: '',
      disputed: false,
      socraticPending: false,
      revealedAnswer: false,
      usedGrammarHint: false,
      helperOpen: false,
      helperBusy: false,
      helperResult: null,
      helperError: '',
      helperQuery: '',
      localFallbackShown: false,
      savedToNotebook: false,
      followUpOpen: false,
      followUpHistory: [],
      followUpBusy: false,
      followUpInput: '',
      summaryLoading: false,
      roleplayLoading: false,
      roleplayError: '',
    };
  }

  // Another accepted answer is shown as the learner typed it, not replaced by the reference sentence.
  function exactResult(step, text, praise) {
    const isReference = isExactReferenceMatch(text, step.answerJp);
    return {
      verdict: 'natural',
      used_target_grammar: true,
      missing_common_kanji: [],
      socratic_hint: '',
      corrected_sentence: isReference ? step.answerJp : text,
      corrected_kana: isReference ? step.answerKana || '' : '',
      natural_alternative: { jp: '', kana: '', zh: '', note: '' },
      issues: [],
      praise: isReference ? praise : '答對了！這也是正確的寫法。',
      _exactShortcut: true,
    };
  }

  function hasAiAccess() {
    return Boolean(aiClient?.isManaged || storage.getApiKey());
  }

  function requestRoleplay(idx) {
    const st = session.steps[idx];
    const lesson = stepLesson(st);
    if (!lesson) return;
    const settle = (error) => {
      if (disposed || session.stepIndex !== idx) return;
      stepUi.roleplayLoading = false;
      stepUi.roleplayError = error;
      render();
    };
    const p = aiClient
      .generateRoleplayPrompt({ lesson })
      .then((data) => {
        st.roleplayData = data;
        persistDraft();
        settle('');
      })
      .catch((err) => {
        roleplayPromises.delete(idx); // so that reaching the step (or pressing retry) asks again
        settle(err.message);
      });
    roleplayPromises.set(idx, p);
  }

  // Prefetch roleplay opening line in the background during overview/warmup so it feels instant
  function prefetchRoleplaySteps() {
    if (!hasAiAccess()) return;
    session.steps.forEach((st, idx) => {
      if (st.type === 'production' && st.mode === 'roleplay' && !st.roleplayData && !roleplayPromises.has(idx)) requestRoleplay(idx);
    });
  }

  function stepProgressLabel(step, idx) {
    if (!step) return '完成結算';
    if (step.type === 'overview') return '1. 速覽重點';
    if (step.type === 'tile') return '2. 暖身・語塊拼圖';
    if (step.type === 'trap') return '2. 暖身・避雷找碴';
    if (step.type === 'production') {
      const prods = session.steps.filter((s) => s.type === 'production');
      const prodNum = prods.indexOf(step) + 1;
      return `${session.kind === 'review' ? '複習' : '3. 實戰'}・${MODE_LABELS[step.mode]} (${prodNum}/${prods.length})`;
    }
    return `步驟 ${idx + 1}`;
  }

  function advanceStep() {
    stopSpeak();
    if (session.stepIndex < session.steps.length - 1) {
      session.stepIndex += 1;
      resetStepUi();
      persistDraft();
      render({ toTop: true });
      ensureCurrentRoleplayLoaded();
    } else {
      finishSession();
    }
  }

  function ensureCurrentRoleplayLoaded() {
    const st = currentStep();
    if (!st || st.type !== 'production' || st.mode !== 'roleplay' || st.roleplayData) return;
    if (!hasAiAccess()) {
      stepUi.roleplayError = '尚未設定 Gemini API Key，無法即時生成角色微對話。';
      render();
      return;
    }
    const idx = session.stepIndex;
    stepUi.roleplayLoading = true;
    stepUi.roleplayError = '';
    render();
    if (!roleplayPromises.has(idx)) requestRoleplay(idx);
  }

  function recordProductionOutcome(step, verdict, retries, userSentence, correctedJp, kana, zh, usedGrammarHint = false) {
    const rating = verdictToRating(verdict, retries, usedGrammarHint);
    session.results.push({
      lessonId: step.lessonId || session.lessonId,
      seq: step.seq,
      mode: step.mode,
      verdict,
      rating,
      usedRetry: retries > 0,
      retries,
      usedGrammarHint,
      userSentence,
      correctedJp: correctedJp || userSentence,
      kana: kana || '',
      zh: zh || step.zh || '',
    });
  }

  function finishSession() {
    if (session.completed) return;
    session.completed = true;
    playChime('complete');
    const summary = onCompleteSession(session);
    storage.clearDraft();
    renderSummary(summary);
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  function renderSessionTopBar(step) {
    const lesson = stepLesson(step);
    const pct = Math.round(((session.stepIndex + 1) / session.steps.length) * 100);
    const sourceUrl = lesson?.url || session.url || '';
    return `
      <div class="gm-session-bar">
        <div class="gm-session-bar-top">
          <button type="button" id="gm-session-exit" class="gm-btn gm-btn-ghost gm-btn-sm" style="padding:4px 8px">← 返回</button>
          <span class="gm-session-step-label">${esc(stepProgressLabel(step, session.stepIndex))}</span>
          ${
            sourceUrl
              ? `<button type="button" id="gm-top-source-link" class="gm-source-link">📖 教學</button>`
              : ''
          }
        </div>
        <div class="gm-progress-track"><div class="gm-progress-fill" style="width:${pct}%"></div></div>
      </div>
    `;
  }

  function bindTopBar() {
    const exitBtn = container.querySelector('#gm-session-exit');
    if (exitBtn) {
      exitBtn.addEventListener('click', () => {
        stopSpeak();
        persistDraft();
        notify('已保留目前進度，隨時可接續');
        onExitToHome();
      });
    }
    const srcLink = container.querySelector('#gm-top-source-link');
    if (srcLink) {
      srcLink.addEventListener('click', () => {
        persistDraft();
        const lesson = stepLesson(currentStep());
        if (lesson && sourceViewer) sourceViewer.open(lesson);
      });
    }
  }

  // ==================== Step 1: Overview ====================
  function renderOverview(step) {
    const lesson = stepLesson(step);
    const cachedSummary = storage.getCachedSummary(lesson.id);

    container.innerHTML = `
      ${renderSessionTopBar(step)}
      <div class="gm-main">
        <section class="gm-card">
          <div class="gm-card-head">
            <span class="gm-tag gm-tag-green">${esc(lesson.level)} · Ch.${lesson.chapter}-${esc(lesson.subOrder)}</span>
            <button type="button" id="gm-ov-kana-toggle" class="gm-btn gm-btn-ghost gm-btn-sm">
              ${stepUi.showKana ? '隱藏讀音' : '顯示讀音'}
            </button>
          </div>
          <h1 class="gm-title">${esc(lesson.title)}</h1>
          <p class="gm-subtitle">30 秒抓重點，等等就能直接開口造句！</p>

          <div class="gm-example-list">
            ${step.examples
              .map(
                (ex) => `
              <div class="gm-example-item">
                <div>
                  <div class="gm-jp">${esc(ex.jp)}</div>
                  ${stepUi.showKana && ex.kana ? `<div class="gm-kana">${esc(ex.kana)}</div>` : ''}
                  <div class="gm-zh">${esc(ex.zh)}</div>
                </div>
                <button type="button" class="gm-speak-btn" data-speak="${esc(ex.jp)}" aria-label="朗讀例句">🔊</button>
              </div>
            `
              )
              .join('')}
          </div>

          ${
            step.trapPreview
              ? `
            <div class="gm-card gm-card-amber" style="padding:12px 14px;margin:10px 0">
              <div style="font-size:12px;font-weight:800;color:var(--gm-amber);margin-bottom:4px">⚠️ 本課常見地雷：${esc(step.trapPreview.topic)}</div>
              <div style="font-size:13.5px">${esc(step.trapPreview.tip)}</div>
            </div>
          `
              : ''
          }

          ${
            cachedSummary
              ? `
            <div class="gm-summary-box">
              <div class="gm-summary-row"><b>接續公式：</b>${esc(cachedSummary.formula)}</div>
              <div class="gm-summary-row"><b>一句語感：</b>${esc(cachedSummary.nuance)}</div>
              <div class="gm-summary-row"><b>避雷提醒：</b>${esc(cachedSummary.watch_out)}</div>
              ${onReportSummary ? `<button type="button" id="gm-ov-report" class="gm-btn gm-btn-ghost gm-btn-sm" ${stepUi.summaryReported ? 'disabled' : ''}>${stepUi.summaryReported ? '✓ 已回報' : '回報速講有誤'}</button>` : ''}
            </div>
          `
              : ''
          }

          <div class="gm-btn-row" style="margin-top:14px">
            <button type="button" id="gm-ov-source-btn" class="gm-btn gm-btn-amber gm-btn-sm">
              📖 看原課程教學
            </button>
            <button type="button" id="gm-ov-ai-summary" class="gm-btn gm-btn-secondary gm-btn-sm" ${stepUi.summaryLoading ? 'disabled' : ''}>
              ${stepUi.summaryLoading ? '<span class="gm-spinner"></span> 整理中…' : cachedSummary ? '✨ 重新整理速講' : '✨ AI 一句話速講'}
            </button>
          </div>
          <p class="gm-subtitle" style="margin-top:8px;font-size:11.5px;text-align:center">
            在 App 內直接展開原課程教學，點左上角「← 回到解題」立即回來
          </p>
        </section>

        <button type="button" id="gm-ov-next" class="gm-btn gm-btn-primary gm-btn-block">
          懂了，開始暖身 →
        </button>
      </div>
    `;

    bindTopBar();
    container.querySelector('#gm-ov-kana-toggle').addEventListener('click', () => {
      stepUi.showKana = !stepUi.showKana;
      render();
    });
    container.querySelectorAll('[data-speak]').forEach((btn) => {
      btn.addEventListener('click', () => speakJp(btn.dataset.speak));
    });
    container.querySelector('#gm-ov-source-btn').addEventListener('click', () => {
      persistDraft();
      if (sourceViewer) sourceViewer.open(lesson);
    });
    container.querySelector('#gm-ov-report')?.addEventListener('click', async () => {
      const ui = stepUi;
      if (ui.summaryReported) return;
      ui.summaryReported = true;
      render();
      try {
        await onReportSummary({
          word_id: lesson.id,
          word: lesson.title,
          sentence: cachedSummary.formula,
          translation: `${cachedSummary.nuance}｜${cachedSummary.watch_out}`,
          category: 'other',
          note: '文法速講有誤',
        });
        if (!disposed) notify('已回報，謝謝！也可以按「重新整理速講」換一個版本。');
      } catch (err) {
        ui.summaryReported = false;
        if (!disposed) {
          notify(err.message);
          if (stepUi === ui) render();
        }
      }
    });
    container.querySelector('#gm-ov-ai-summary').addEventListener('click', async () => {
      if (!hasAiAccess()) {
        notify('請先到「設定」填入 Gemini API Key');
        return;
      }
      const ui = stepUi;
      ui.summaryLoading = true;
      render();
      try {
        const sum = await aiClient.generateQuickSummary({ lesson, forceRefresh: Boolean(cachedSummary) });
        storage.setCachedSummary(lesson.id, sum);
      } catch (err) {
        if (!disposed) notify(err.message);
      } finally {
        ui.summaryLoading = false;
        if (!disposed && stepUi === ui) render();
      }
    });
    container.querySelector('#gm-ov-next').addEventListener('click', () => advanceStep());
  }

  // ==================== Step 2A: Word-Tile Puzzle ====================
  function renderTile(step) {
    const usedIds = new Set(stepUi.selectedTiles.map((t) => t.id));
    const zoneClass = stepUi.tileChecked
      ? stepUi.tileCorrect
        ? 'gm-correct'
        : 'gm-wrong'
      : '';

    container.innerHTML = `
      ${renderSessionTopBar(step)}
      <div class="gm-main">
        <section class="gm-card">
          <div class="gm-card-head">
            <span class="gm-tag gm-tag-green">暖身・語塊拼圖</span>
            ${step.hasDistractor ? '<span class="gm-tag gm-tag-amber">含 1 個干擾塊</span>' : ''}
          </div>
          <p class="gm-subtitle">請依語序點擊下方詞塊，組出對應的日文句子：</p>
          <div class="gm-title" style="margin-top:8px;font-size:18px">${esc(step.zh)}</div>

          <div class="gm-tile-answer-zone ${zoneClass}" id="gm-tile-zone">
            ${
              stepUi.selectedTiles.length
                ? stepUi.selectedTiles
                    .map(
                      (t, i) =>
                        `<button type="button" class="gm-tile gm-tile-picked" data-remove-tile="${i}" ${stepUi.tileChecked ? 'disabled' : ''}>${esc(t.text)}</button>`
                    )
                    .join('')
                : `<span class="gm-muted" style="font-size:13px">點擊下方詞塊排在這裡…</span>`
            }
          </div>

          <div class="gm-tile-bank">
            ${step.shuffledTiles
              .map(
                (t) =>
                  `<button type="button" class="gm-tile ${usedIds.has(t.id) ? 'gm-tile-used' : ''}" data-pick-tile="${esc(t.id)}" ${stepUi.tileChecked ? 'disabled' : ''}>${esc(t.text)}</button>`
              )
              .join('')}
          </div>

          ${
            stepUi.tileChecked
              ? `
            <div class="gm-verdict-banner ${stepUi.tileCorrect ? 'gm-verdict-natural' : 'gm-verdict-incorrect'}">
              <div class="gm-verdict-title">
                <span>${stepUi.tileCorrect ? '✓ 語序完全正確！' : '差一點！正確語序如下：'}</span>
                <button type="button" class="gm-speak-btn" data-speak="${esc(step.answerJp)}" aria-label="朗讀">🔊</button>
              </div>
              <div class="gm-jp" style="margin-top:6px">${esc(step.answerJp)}</div>
              ${step.answerKana ? `<div class="gm-kana">${esc(step.answerKana)}</div>` : ''}
            </div>
            <button type="button" id="gm-tile-next" class="gm-btn gm-btn-primary gm-btn-block">下一題 →</button>
          `
              : `
            <div class="gm-btn-row">
              <button type="button" id="gm-tile-clear" class="gm-btn gm-btn-secondary gm-btn-sm" ${stepUi.selectedTiles.length ? '' : 'disabled'}>清空</button>
              <button type="button" id="gm-tile-check" class="gm-btn gm-btn-primary" style="flex:2" ${stepUi.selectedTiles.length ? '' : 'disabled'}>檢查語序</button>
            </div>
          `
          }
        </section>
      </div>
    `;

    bindTopBar();
    container.querySelectorAll('[data-pick-tile]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tile = step.shuffledTiles.find((t) => t.id === btn.dataset.pickTile);
        if (tile && !usedIds.has(tile.id)) {
          stepUi.selectedTiles.push(tile);
          persistDraft();
          render();
        }
      });
    });
    container.querySelectorAll('[data-remove-tile]').forEach((btn) => {
      btn.addEventListener('click', () => {
        stepUi.selectedTiles.splice(Number(btn.dataset.removeTile), 1);
        persistDraft();
        render();
      });
    });
    container.querySelector('#gm-tile-clear')?.addEventListener('click', () => {
      stepUi.selectedTiles = [];
      persistDraft();
      render();
    });
    container.querySelector('#gm-tile-check')?.addEventListener('click', () => {
      const ok = checkTileAnswer(
        stepUi.selectedTiles.map((t) => t.text),
        step.correctTiles
      );
      stepUi.tileChecked = true;
      stepUi.tileCorrect = ok;
      persistDraft();
      playChime(ok ? 'ok' : 'error');
      render();
    });
    container.querySelectorAll('[data-speak]').forEach((btn) => {
      btn.addEventListener('click', () => speakJp(btn.dataset.speak));
    });
    container.querySelector('#gm-tile-next')?.addEventListener('click', () => advanceStep());
  }

  // ==================== Step 2B: Trap Buster ====================
  function renderTrap(step) {
    const lesson = stepLesson(step);
    const answered = stepUi.trapSelectedIdx !== null;
    const pickedOpt = answered ? step.options[stepUi.trapSelectedIdx] : null;
    const isCorrect = Boolean(pickedOpt?.isCorrect);

    container.innerHTML = `
      ${renderSessionTopBar(step)}
      <div class="gm-main">
        <section class="gm-card">
          <div class="gm-card-head">
            <span class="gm-tag gm-tag-amber">⚠️ 暖身・避雷找碴</span>
            <span class="gm-subtitle">${esc(step.topic)}</span>
          </div>
          <h2 class="gm-title" style="font-size:17px">${esc(step.question)}</h2>

          <div class="gm-trap-options">
            ${step.options
              .map((opt, idx) => {
                let cls = '';
                let badge = '';
                if (answered) {
                  if (opt.isCorrect) {
                    cls = 'gm-opt-correct';
                    badge = '○';
                  } else if (idx === stepUi.trapSelectedIdx) {
                    cls = 'gm-opt-wrong';
                    badge = '×';
                  }
                }
                return `
                  <button type="button" class="gm-trap-opt ${cls}" data-trap-opt="${idx}" ${answered ? 'disabled' : ''}>
                    <span>${esc(opt.text)}</span>
                    ${badge ? `<strong style="font-size:18px">${badge}</strong>` : ''}
                  </button>
                `;
              })
              .join('')}
          </div>

          ${
            answered
              ? `
            <div class="gm-verdict-banner ${isCorrect ? 'gm-verdict-natural' : 'gm-verdict-minor'}">
              <div class="gm-verdict-title">
                <span>${isCorrect ? '✓ 成功避雷！' : '踩雷了！已收入「易錯避雷本」'}</span>
                <button type="button" class="gm-speak-btn" data-speak="${esc(step.correctOption)}" aria-label="朗讀正確句">🔊</button>
              </div>
              <div style="margin-top:6px;font-size:14px">${esc(step.explanation)}</div>
            </div>
            <button type="button" id="gm-trap-next" class="gm-btn gm-btn-primary gm-btn-block">開始實戰造句 →</button>
          `
              : ''
          }
        </section>
      </div>
    `;

    bindTopBar();
    container.querySelectorAll('[data-trap-opt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.trapOpt);
        stepUi.trapSelectedIdx = idx;
        persistDraft();
        const opt = step.options[idx];
        playChime(opt.isCorrect ? 'ok' : 'error');
        if (!opt.isCorrect) {
          storage.recordTrapMistake(state, {
            lessonId: lesson.id,
            lessonTitle: lesson.title,
            level: lesson.level,
            topic: step.topic,
            correctOption: step.correctOption,
            wrongOption: step.wrongOption,
            explanation: step.explanation,
          });
        }
        render();
      });
    });
    container.querySelectorAll('[data-speak]').forEach((btn) => {
      btn.addEventListener('click', () => speakJp(btn.dataset.speak));
    });
    container.querySelector('#gm-trap-next')?.addEventListener('click', () => advanceStep());
  }

  // ==================== Composition helper (spoiler-free words & hints while typing) ====================
  function helperInner() {
    const res = stepUi.helperResult;
    const capTag = stepUi.usedGrammarHint
      ? '<span class="gm-helper-cap">已使用文法提示（本題評級上限：熟練 Good）</span>'
      : '';
    if (!stepUi.helperOpen) {
      return `<div class="gm-helper-head"><button type="button" class="gm-btn gm-btn-ghost gm-btn-sm" data-helper="toggle" aria-expanded="false">💡 造句小幫手</button>${capTag}</div>`;
    }
    const busy = stepUi.helperBusy ? 'disabled' : '';
    return `
      <div class="gm-helper-head"><button type="button" class="gm-btn gm-btn-ghost gm-btn-sm" data-helper="toggle" aria-expanded="true">💡 造句小幫手 ▴</button>${capTag}</div>
      <div class="gm-helper-body">
        <div class="gm-helper-quick">
          <button type="button" class="gm-btn gm-btn-secondary gm-btn-sm" data-helper="vocab" ${busy}>🔤 推薦本題可用單字</button>
          <button type="button" class="gm-btn gm-btn-secondary gm-btn-sm" data-helper="grammar_hint" ${busy} title="使用後本題評級上限為熟練（Good）">🧩 提醒目標文法接續</button>
        </div>
        <form class="gm-chat-form gm-helper-form" data-helper-form>
          <input type="text" class="gm-input" data-helper-query placeholder="例：「延誤」日文怎麼說？" value="${esc(stepUi.helperQuery)}" maxlength="200" ${busy}>
          <button type="submit" class="gm-btn gm-btn-primary gm-btn-sm" ${busy}>${stepUi.helperBusy ? '…' : '問'}</button>
        </form>
        ${stepUi.helperBusy ? '<div class="gm-subtitle"><span class="gm-spinner"></span> 小幫手查詢中…</div>' : ''}
        ${stepUi.helperError ? `<div class="gm-helper-error">${esc(stepUi.helperError)}</div>` : ''}
        ${
          res && !stepUi.helperBusy
            ? `${res.words.length ? `<div class="gm-helper-words">${res.words
                .map(
                  (w, i) => `
              <div class="gm-helper-word">
                <div class="gm-helper-word-main"><span class="gm-jp">${esc(w.word)}</span>${w.kana && w.kana !== w.word ? `<span class="gm-kana">（${esc(w.kana)}）</span>` : ''}<span class="gm-helper-meaning">｜${esc(w.meaning)}</span>${w.note ? `<div class="gm-subtitle">${esc(w.note)}</div>` : ''}</div>
                <div class="gm-helper-word-actions">
                  <button type="button" class="gm-speak-btn" style="width:30px;height:30px;font-size:14px" data-helper-speak="${i}" aria-label="朗讀${esc(w.word)}">🔊</button>
                  ${onAddSpottedWord ? `<button type="button" class="gm-btn gm-btn-ghost gm-btn-sm" data-helper-add="${i}">＋ 收到隨見單字</button>` : ''}
                </div>
              </div>`
                )
                .join('')}</div>` : ''}
              ${res.tip ? `<div class="gm-helper-tip">💡 ${esc(res.tip)}</div>` : ''}
              ${!res.words.length && !res.tip ? '<div class="gm-subtitle">小幫手沒有找到合適的建議，換個問法試試。</div>' : ''}`
            : ''
        }
      </div>`;
  }

  function bindHelper(el, step, lesson) {
    const refresh = () => {
      const current = container.querySelector('#gm-helper'); // the panel may have been redrawn while waiting
      if (current) current.innerHTML = helperInner();
    };
    const ask = async (mode, query = '') => {
      if (stepUi.helperBusy) return;
      if (mode === 'custom' && !query) {
        notify('請先輸入想問小幫手的問題');
        return;
      }
      const stepIndex = session.stepIndex;
      stepUi.helperBusy = true;
      stepUi.helperError = '';
      refresh();
      try {
        const res = await aiClient.askCompositionHelper({
          lesson,
          exercise: step,
          roleplayData: step.roleplayData || null,
          userDraft: stepUi.inputText,
          mode,
          query,
        });
        if (disposed || session.stepIndex !== stepIndex) return;
        stepUi.helperResult = res;
        if (mode === 'custom') stepUi.helperQuery = '';
        if (res.used_grammar_hint) {
          stepUi.usedGrammarHint = true;
          persistDraft();
        }
      } catch (err) {
        if (disposed || session.stepIndex !== stepIndex) return;
        stepUi.helperError = err.message || '小幫手暫時無法回應，請稍後再試。';
      } finally {
        if (!disposed && session.stepIndex === stepIndex) {
          stepUi.helperBusy = false;
          refresh();
        }
      }
    };
    el.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b || b.disabled) return;
      const action = b.dataset.helper;
      if (action === 'toggle') {
        stepUi.helperOpen = !stepUi.helperOpen;
        refresh();
        if (stepUi.helperOpen && !stepUi.helperResult) el.querySelector('[data-helper-query]')?.focus({ preventScroll: true });
      } else if (action === 'vocab' || action === 'grammar_hint') {
        ask(action);
      } else if (b.dataset.helperSpeak !== undefined) {
        const w = stepUi.helperResult?.words?.[Number(b.dataset.helperSpeak)];
        if (w) speakJp(w.kana || w.word);
      } else if (b.dataset.helperAdd !== undefined) {
        const w = stepUi.helperResult?.words?.[Number(b.dataset.helperAdd)];
        if (!w) return;
        persistDraft();
        onAddSpottedWord({
          word: w.word,
          kana: w.kana,
          meaning: w.meaning,
          context: `文法練習「${lesson.title}」：${step.roleplayData?.situation_zh || step.zh || step.prompt || ''}`.slice(0, 300),
        });
      }
    });
    el.addEventListener('input', (e) => {
      if (e.target.matches('[data-helper-query]')) stepUi.helperQuery = e.target.value;
    });
    el.addEventListener('submit', (e) => {
      if (!e.target.matches('[data-helper-form]')) return;
      e.preventDefault();
      if (e.isComposing) return;
      ask('custom', stepUi.helperQuery.trim());
    });
  }

  // ==================== Step 3: Active Production (Strict Hand-Typing + AI Grading) ====================
  function renderProduction(step) {
    const lesson = stepLesson(step);
    const hasKey = hasAiAccess();
    const result = stepUi.gradeResult;
    const showFullResult = Boolean(result) && (!stepUi.socraticPending || stepUi.revealedAnswer);
    const isFinalStep = session.stepIndex === session.steps.length - 1;

    // Build prompt card body depending on mode (guided / roleplay / free)
    let promptHtml = '';
    if (step.mode === 'roleplay') {
      const rp = step.roleplayData;
      if (stepUi.roleplayLoading) {
        promptHtml = `
          <div class="gm-roleplay-bubble" style="text-align:center;padding:22px">
            <span class="gm-spinner"></span> 正在請日本朋友準備對話開場…
          </div>
        `;
      } else if (rp) {
        promptHtml = `
          <div class="gm-subtitle" style="margin-bottom:6px">場景：${esc(rp.situation_zh)}</div>
          <div class="gm-roleplay-bubble">
            <div class="gm-roleplay-role">
              <span>💬 ${esc(rp.role)}</span>
              <button type="button" class="gm-speak-btn" style="width:30px;height:30px;font-size:14px" data-speak="${esc(rp.opening_jp)}" aria-label="朗讀對方對話">🔊</button>
            </div>
            <div class="gm-jp">${esc(rp.opening_jp)}</div>
            ${stepUi.showKana && rp.opening_kana ? `<div class="gm-kana">${esc(rp.opening_kana)}</div>` : ''}
            <div class="gm-zh">${esc(rp.opening_zh)}</div>
          </div>
          <div class="gm-hint-strip">
            <strong>🎯 你的回覆任務：</strong>${esc(rp.task_zh)}
          </div>
        `;
      } else {
        promptHtml = `
          <div class="gm-card gm-card-amber" style="padding:12px 14px;margin:8px 0">
            <div style="font-size:13.5px;margin-bottom:8px">${esc(stepUi.roleplayError || '尚未生成角色對話。')}</div>
            <div class="gm-btn-row">
              ${
                hasKey
                  ? `<button type="button" id="gm-rp-retry" class="gm-btn gm-btn-primary gm-btn-sm">重新生成對話</button>`
                  : `<button type="button" id="gm-goto-settings" class="gm-btn gm-btn-primary gm-btn-sm">去設定 API Key</button>`
              }
              <button type="button" id="gm-rp-skip" class="gm-btn gm-btn-secondary gm-btn-sm">先跳過這題</button>
            </div>
          </div>
        `;
      }
    } else if (step.mode === 'free') {
      promptHtml = `
        <div class="gm-title" style="font-size:17px">${esc(step.zh || `用「${lesson.title}」造一句你自己的句子`)}</div>
        <div class="gm-hint-strip">
          <div class="gm-hint-head">
            <span>自由活用靈感（可改成你今天、通勤或興趣的真實句子）</span>
          </div>
          <div class="gm-hint-keywords">${esc(step.prompt)}</div>
          ${step.readingHint ? `<div class="gm-kana">讀音參考：${esc(step.readingHint)}</div>` : ''}
        </div>
      `;
    } else {
      // guided
      promptHtml = `
        <div class="gm-title" style="font-size:18px">${esc(step.zh || step.prompt)}</div>
        ${
          step.prompt
            ? `
          <div class="gm-hint-strip">
            <div class="gm-hint-head">
              <span>參考關鍵詞（請自行手打）</span>
              <button type="button" id="gm-toggle-hint" class="gm-btn gm-btn-ghost gm-btn-sm" style="padding:2px 8px;min-height:26px;white-space:nowrap;flex:none">
                ${stepUi.hideHint ? '👁 顯示提示' : '🙈 隱藏提示'}
              </button>
            </div>
            ${
              stepUi.hideHint
                ? `<div class="gm-muted" style="font-size:13px">已隱藏提示詞（硬派模式）</div>`
                : `
                  <div class="gm-hint-keywords">${esc(step.prompt)}</div>
                  ${step.readingHint ? `<div class="gm-kana">${esc(step.readingHint)}</div>` : ''}
                `
            }
          </div>
        `
            : ''
        }
      `;
    }

    const aiErrorCard = () => {
      return `
        <section class="gm-card" style="margin-top:12px">
          <div class="gm-verdict-banner gm-verdict-minor">
            <div class="gm-verdict-title"><span>⚠️ 暫時無法連線 AI 批改</span></div>
            <div style="font-size:13px;margin-top:4px">${esc(stepUi.aiError)}</div>
          </div>
          <div class="gm-btn-row" style="margin-top:10px">
            <button type="button" id="gm-ai-retry" class="gm-btn gm-btn-primary gm-btn-sm" ${stepUi.grading ? 'disabled' : ''}>再試一次</button>
            <button type="button" id="gm-ai-fallback" class="gm-btn gm-btn-secondary gm-btn-sm">先對照參考答案自評 →</button>
          </div>
        </section>
      `;
    };

    // Correct it as often as needed: until the AI finds nothing wrong, or the learner gives up.
    // The first time only a hint is shown; from the second time on, the reasons too.
    let feedbackHtml = '';
    if (result && stepUi.socraticPending && !stepUi.revealedAnswer && !stepUi.localFallbackShown) {
      feedbackHtml = `
        <div class="gm-verdict-banner gm-verdict-minor" style="margin-top:12px">
          <div class="gm-verdict-title">
            <span>${result.verdict === 'incorrect' ? '🔴 句型需要調整，再改改看' : '🟡 差一點！再改改看'}</span>
            <span class="gm-tag">第 ${stepUi.attempt} 次</span>
          </div>
          <p style="margin:6px 0 0;font-size:14.5px;font-weight:600">${esc(result.socratic_hint || result.issues?.[0]?.explanation || (result.used_target_grammar ? '再檢查看看接續、助詞或常用漢字！' : `這句還沒用到本課文法「${lesson.title}」，換個方式試試看！`))}</p>
          ${
            stepUi.attempt > 1 && result.issues?.length
              ? `<div class="gm-issue-list" style="margin-top:8px">${result.issues
                  .map((iss) => `<div class="gm-issue-item"><span class="gm-issue-seg">${esc(iss.segment)}</span><div style="margin-top:3px">${esc(iss.explanation)}</div></div>`)
                  .join('')}</div>`
              : result.issues?.some((iss) => iss.segment && stepUi.gradedText.includes(iss.segment))
                ? `<div style="margin-top:6px;font-size:12.5px">🔎 看看這裡：<strong>${result.issues.filter((iss) => iss.segment && stepUi.gradedText.includes(iss.segment)).map((iss) => esc(iss.segment)).join('、')}</strong></div>`
                : ''
          }
          ${
            result.missing_common_kanji?.length
              ? `<div style="margin-top:6px;font-size:12.5px">💡 建議轉換常用漢字的詞：<strong>${result.missing_common_kanji.map(esc).join('、')}</strong></div>`
              : ''
          }
          <div class="gm-btn-row" style="margin-top:10px">
            ${stepUi.disputed || !stepUi.gradedText ? '' : `<button type="button" id="gm-dispute-btn" class="gm-btn gm-btn-secondary gm-btn-sm" ${stepUi.grading ? 'disabled' : ''}>🙋 我覺得沒錯，請 AI 再看一次</button>`}
            <button type="button" id="gm-reveal-btn" class="gm-btn gm-btn-secondary gm-btn-sm">放棄這句，看完整解答</button>
          </div>
        </div>
        ${stepUi.aiError ? aiErrorCard() : ''}
      `;
    } else if (showFullResult) {
      const meta = VERDICT_META[result.verdict] || VERDICT_META.incorrect;
      const bestSentence = result.corrected_sentence || stepUi.inputText;
      feedbackHtml = `
        <section class="gm-card" style="margin-top:12px">
          <div class="gm-verdict-banner ${meta.cls}">
            <div class="gm-verdict-title">
              <span>${meta.icon} ${meta.title}</span>
              <span class="gm-tag ${result.used_target_grammar ? 'gm-tag-green' : 'gm-tag-error'}">
                ${result.used_target_grammar ? '✓ 命中目標文法' : '⚠️ 未用到目標文法'}
              </span>
            </div>
            ${result.praise ? `<div style="margin-top:5px;font-size:13.5px">${esc(result.praise)}</div>` : ''}
          </div>

          ${
            step.mode === 'roleplay' && result.roleplay_reply?.jp
              ? `
            <div class="gm-roleplay-reply">
              <div class="gm-roleplay-role">
                <span>💬 ${esc(step.roleplayData?.role || '對方')} 接著回你：</span>
                <button type="button" class="gm-speak-btn" style="width:30px;height:30px;font-size:14px" data-speak="${esc(result.roleplay_reply.jp)}" aria-label="朗讀回應">🔊</button>
              </div>
              <div class="gm-jp" style="font-size:16px">${esc(result.roleplay_reply.jp)}</div>
              ${result.roleplay_reply.kana ? `<div class="gm-kana">${esc(result.roleplay_reply.kana)}</div>` : ''}
              <div class="gm-zh">${esc(result.roleplay_reply.zh)}</div>
            </div>
          `
              : ''
          }

          ${
            result.issues?.length
              ? `
            <div class="gm-issue-list">
              ${result.issues
                .map(
                  (iss) => `
                <div class="gm-issue-item">
                  <span class="gm-issue-seg">${esc(iss.segment)}</span>
                  <span class="gm-tag" style="margin-right:4px">${esc(iss.category)}</span>
                  <div style="margin-top:3px">${esc(iss.explanation)}</div>
                </div>
              `
                )
                .join('')}
            </div>
          `
              : ''
          }

          ${
            result.corrected_sentence
              ? `
            <div class="gm-correction-block">
              <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px">
                <div>
                  <small class="gm-block-label">貼近原意的正確說法</small>
                  <div class="gm-jp">${esc(result.corrected_sentence)}</div>
                  ${result.corrected_kana ? `<div class="gm-kana">${esc(result.corrected_kana)}</div>` : ''}
                </div>
                <button type="button" class="gm-speak-btn" data-speak="${esc(result.corrected_sentence)}" aria-label="朗讀修正句">🔊</button>
              </div>
            </div>
          `
              : ''
          }

          ${
            result.natural_alternative?.jp && result.natural_alternative.jp !== result.corrected_sentence
              ? `
            <div class="gm-correction-block" style="background:#F2FAF8;border-color:#B8DDD7">
              <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px">
                <div>
                  <small class="gm-block-label" style="color:var(--gm-green)">✨ 日本人更自然的說法</small>
                  <div class="gm-jp">${esc(result.natural_alternative.jp)}</div>
                  ${result.natural_alternative.kana ? `<div class="gm-kana">${esc(result.natural_alternative.kana)}</div>` : ''}
                  ${result.natural_alternative.zh ? `<div class="gm-zh">${esc(result.natural_alternative.zh)}</div>` : ''}
                  ${result.natural_alternative.note ? `<div class="gm-subtitle" style="margin-top:4px">💡 ${esc(result.natural_alternative.note)}</div>` : ''}
                </div>
                <button type="button" class="gm-speak-btn" data-speak="${esc(result.natural_alternative.jp)}" aria-label="朗讀地道說法">🔊</button>
              </div>
            </div>
          `
              : ''
          }

          ${
            result._exactShortcut && hasKey
              ? `<button type="button" id="gm-ask-ai-nuance" class="gm-btn gm-btn-ghost gm-btn-sm gm-btn-block" style="margin-bottom:6px" ${stepUi.grading ? 'disabled' : ''}>${stepUi.grading ? '<span class="gm-spinner"></span> AI 老師批改中…' : '✨ 也想請 AI 看看更自然的母語說法'}</button>`
              : ''
          }

          <div class="gm-btn-row" style="margin-top:10px">
            <button type="button" id="gm-save-nb-btn" class="gm-btn ${stepUi.savedToNotebook ? 'gm-btn-secondary' : 'gm-btn-amber'} gm-btn-sm" ${stepUi.savedToNotebook ? 'disabled' : ''}>
              ${stepUi.savedToNotebook ? '★ 已收入造句本' : '⭐ 收入我的造句本'}
            </button>
            ${
              hasKey
                ? `<button type="button" id="gm-toggle-followup" class="gm-btn gm-btn-secondary gm-btn-sm">💬 追問 AI</button>`
                : ''
            }
          </div>

          ${
            stepUi.followUpOpen
              ? `
            <div class="gm-followup">
              <div class="gm-chat-log">
                ${
                  stepUi.followUpHistory.length
                    ? stepUi.followUpHistory
                        .map(
                          (m) =>
                            `<div class="gm-chat-msg ${m.role === 'user' ? 'gm-chat-user' : 'gm-chat-ai'}">${esc(m.text)}</div>`
                        )
                        .join('')
                    : `<div class="gm-subtitle">想問為什麼助詞不同、能不能換別種說法？直接問！</div>`
                }
              </div>
              <form class="gm-chat-form" id="gm-followup-form">
                <input type="text" id="gm-followup-input" class="gm-input" placeholder="輸入想問的問題…" value="${esc(stepUi.followUpInput)}" ${stepUi.followUpBusy ? 'disabled' : ''}>
                <button type="submit" class="gm-btn gm-btn-primary gm-btn-sm" ${stepUi.followUpBusy ? 'disabled' : ''}>${stepUi.followUpBusy ? '…' : '問'}</button>
              </form>
            </div>
          `
              : ''
          }

          <button type="button" id="gm-prod-next" class="gm-btn gm-btn-primary gm-btn-block" style="margin-top:12px" data-best-sentence="${esc(bestSentence)}">
            ${isFinalStep ? '完成本輪結算 🎉' : '下一題 →'}
          </button>
        </section>
      `;
    } else if (stepUi.localFallbackShown) {
      // Offline / no-key local reference comparison fallback
      feedbackHtml = `
        <section class="gm-card" style="margin-top:12px">
          <div class="gm-verdict-banner gm-verdict-minor">
            <div class="gm-verdict-title"><span>${hasKey ? '📋 離線／參考答案自評模式' : '📋 本機對照模式（未設 API Key）'}</span></div>
            <div style="font-size:13px;margin-top:4px">${step.answerJp ? '以下為題庫參考解答，請自行對照語序與常用漢字：' : '本題為開放自由造句，請對照本課例句自我評估是否正確套用目標文法：'}</div>
          </div>
          <div class="gm-correction-block">
            <div style="display:flex;justify-content:space-between;gap:8px">
              <div>
                <small class="gm-block-label">${step.answerJp ? '參考解答' : '本課參考例句'}</small>
                <div class="gm-jp">${esc(step.answerJp || lesson.examples?.[0]?.jp || '（請自行確認是否正確使用本課文法）')}</div>
                ${step.answerKana ? `<div class="gm-kana">${esc(step.answerKana)}</div>` : !step.answerJp && lesson.examples?.[0]?.zh ? `<div class="gm-zh">${esc(lesson.examples[0].zh)}</div>` : ''}
              </div>
              ${step.answerJp || lesson.examples?.[0]?.jp ? `<button type="button" class="gm-speak-btn" data-speak="${esc(step.answerJp || lesson.examples[0].jp)}">🔊</button>` : ''}
            </div>
          </div>
          <div class="gm-btn-row">
            <button type="button" id="gm-local-good" class="gm-btn gm-btn-primary gm-btn-sm">我寫對了 →</button>
            <button type="button" id="gm-local-again" class="gm-btn gm-btn-secondary gm-btn-sm">還要加強 →</button>
          </div>
        </section>
      `;
    } else if (stepUi.aiError) {
      feedbackHtml = aiErrorCard();
    }

    const canType =
      !showFullResult &&
      !stepUi.localFallbackShown &&
      (step.mode !== 'roleplay' || Boolean(step.roleplayData));

    container.innerHTML = `
      ${renderSessionTopBar(step)}
      <div class="gm-main">
        <section class="gm-card">
          <div class="gm-card-head">
            <span class="gm-tag gm-tag-green">${esc(lesson.level)} · ${esc(MODE_LABELS[step.mode])}</span>
            <span class="gm-subtitle" style="max-width:58%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(lesson.title)}</span>
          </div>

          ${promptHtml}

          ${canType && hasKey && aiClient?.askCompositionHelper ? '<div id="gm-helper" class="gm-helper"></div>' : ''}

          ${
            canType
              ? `
            <textarea
              id="gm-prod-input"
              class="gm-textarea"
              lang="ja"
              autocomplete="off"
              autocorrect="off"
              autocapitalize="off"
              spellcheck="false"
              placeholder="請用日文鍵盤親手打出完整句子…"
              ${stepUi.grading ? 'disabled' : ''}
            >${esc(stepUi.inputText)}</textarea>
            <div class="gm-strict-note">⚡ 嚴格實戰模式：常用漢字請記得轉換，不使用點擊貼詞。</div>
            <button type="button" id="gm-prod-submit" class="gm-btn gm-btn-primary gm-btn-block" ${stepUi.grading ? 'disabled' : ''}>
              ${
                stepUi.grading
                  ? '<span class="gm-spinner" style="border-color:rgba(255,255,255,.3);border-top-color:#fff"></span> AI 老師批改中…'
                  : stepUi.socraticPending
                    ? '修正後再送一次 →'
                    : hasKey
                      ? '送出給 AI 批改 →'
                      : '對照參考答案 →'
              }
            </button>
          `
              : ''
          }
        </section>

        ${feedbackHtml}
      </div>
    `;

    bindTopBar();

    const helperEl = container.querySelector('#gm-helper');
    if (helperEl) {
      helperEl.innerHTML = helperInner();
      bindHelper(helperEl, step, lesson);
    }

    container.querySelectorAll('[data-speak]').forEach((btn) => {
      btn.addEventListener('click', () => speakJp(btn.dataset.speak));
    });

    container.querySelector('#gm-toggle-hint')?.addEventListener('click', () => {
      stepUi.hideHint = !stepUi.hideHint;
      render();
    });

    container.querySelector('#gm-rp-retry')?.addEventListener('click', () => {
      roleplayPromises.delete(session.stepIndex);
      ensureCurrentRoleplayLoaded();
    });

    container.querySelector('#gm-goto-settings')?.addEventListener('click', () => {
      persistDraft();
      onOpenSettings();
    });

    container.querySelector('#gm-rp-skip')?.addEventListener('click', () => advanceStep());

    const textarea = container.querySelector('#gm-prod-input');
    if (textarea) {
      textarea.addEventListener('compositionstart', () => {
        isComposing = true;
      });
      textarea.addEventListener('compositionend', () => {
        isComposing = false;
      });
      textarea.addEventListener('input', (e) => {
        stepUi.inputText = e.target.value;
        persistDraft();
      });
      textarea.addEventListener('keydown', (e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !isComposing) {
          e.preventDefault();
          container.querySelector('#gm-prod-submit')?.click();
        }
      });
    }

    container.querySelector('#gm-prod-submit')?.addEventListener('click', async () => {
      const text = (stepUi.inputText || '').trim();
      if (!text) {
        notify('請先輸入你的日文造句');
        return;
      }

      // Offline/no-key fallback
      if (!hasKey) {
        if (step.answerJp && isExactReferenceMatch(text, step.answerJp, step.alt)) {
          stepUi.gradeResult = exactResult(step, text, '與標準參考句完全一致（漢字也全對）！');
          stepUi.socraticPending = false;
          playChime('ok');
          persistDraft();
          render();
          return;
        }
        stepUi.localFallbackShown = true;
        persistDraft();
        render();
        return;
      }

      // Short-circuit exact strict-kanji reference match on guided mode to save API latency/cost
      if (
        step.mode === 'guided' &&
        step.answerJp &&
        isExactReferenceMatch(text, step.answerJp, step.alt)
      ) {
        if (stepUi.socraticPending) stepUi.attempt += 1;
        stepUi.gradeResult = exactResult(step, text, '完美命中標準句，文法與漢字完全正確！');
        stepUi.socraticPending = false;
        playChime('ok');
        persistDraft();
        render();
        return;
      }

      if (stepUi.socraticPending && text === stepUi.gradedText) {
        notify('句子還沒有修改，改好再送出；想不到可以按「放棄這句」。');
        return;
      }

      await runAiGrading(step, lesson, text);
    });

    container.querySelector('#gm-ask-ai-nuance')?.addEventListener('click', async () => {
      await runAiGrading(step, lesson, (stepUi.inputText || '').trim(), { nuanceOnly: true });
    });

    container.querySelector('#gm-dispute-btn')?.addEventListener('click', async () => {
      await runAiGrading(step, lesson, stepUi.gradedText, { dispute: true });
    });

    container.querySelector('#gm-reveal-btn')?.addEventListener('click', () => {
      stepUi.revealedAnswer = true;
      stepUi.socraticPending = false;
      persistDraft();
      render();
    });

    container.querySelector('#gm-save-nb-btn')?.addEventListener('click', () => {
      const bestJp = result?.corrected_sentence || stepUi.inputText.trim();
      const added = storage.addNotebookEntry(state, {
        lessonId: lesson.id,
        lessonTitle: lesson.title,
        level: lesson.level,
        jp: bestJp,
        kana: result?.corrected_kana || '',
        zh: step.zh || step.roleplayData?.task_zh || '',
        aiNote: result?.natural_alternative?.note || result?.praise || '',
      });
      stepUi.savedToNotebook = true;
      notify(added ? '已收入「我的造句本」⭐' : '這句已經在造句本裡囉');
      render();
    });

    container.querySelector('#gm-toggle-followup')?.addEventListener('click', () => {
      stepUi.followUpOpen = !stepUi.followUpOpen;
      render();
      showFollowUp();
    });

    container.querySelector('#gm-followup-input')?.addEventListener('input', (e) => {
      stepUi.followUpInput = e.target.value;
    });

    container.querySelector('#gm-followup-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = container.querySelector('#gm-followup-input');
      const q = (input?.value || '').trim();
      if (!q || stepUi.followUpBusy) return;
      const ui = stepUi; // the answer belongs to this step, even if the learner has moved on
      ui.followUpHistory.push({ role: 'user', text: q });
      ui.followUpInput = '';
      ui.followUpBusy = true;
      render();
      showFollowUp();
      try {
        const reply = await aiClient.askFollowUp({
          lesson,
          exercise: step,
          userSentence: ui.inputText,
          gradingResult: ui.gradeResult,
          history: ui.followUpHistory.slice(0, -1),
          question: q,
        });
        ui.followUpHistory.push({ role: 'model', text: reply });
      } catch (err) {
        ui.followUpHistory.push({ role: 'model', text: `（無法連線：${err.message}）` });
      } finally {
        ui.followUpBusy = false;
        if (!disposed && stepUi === ui) {
          persistDraft();
          render();
          showFollowUp();
        }
      }
    });

    container.querySelector('#gm-prod-next')?.addEventListener('click', () => {
      const verdict = result?.verdict || 'incorrect';
      recordProductionOutcome(
        step,
        verdict,
        stepUi.attempt - 1,
        stepUi.inputText.trim(),
        result?.corrected_sentence,
        result?.corrected_kana,
        step.zh,
        stepUi.usedGrammarHint
      );
      advanceStep();
    });

    container.querySelector('#gm-local-good')?.addEventListener('click', () => {
      recordProductionOutcome(step, 'correct_improvable', stepUi.attempt - 1 + (stepUi.socraticPending ? 1 : 0), stepUi.inputText.trim(), step.answerJp, step.answerKana, step.zh);
      advanceStep();
    });

    container.querySelector('#gm-local-again')?.addEventListener('click', () => {
      recordProductionOutcome(step, 'incorrect', stepUi.attempt - 1 + (stepUi.socraticPending ? 1 : 0), stepUi.inputText.trim(), step.answerJp, step.answerKana, step.zh);
      advanceStep();
    });

    container.querySelector('#gm-ai-retry')?.addEventListener('click', async () => {
      const text = (stepUi.inputText || '').trim();
      if (!text) return;
      await runAiGrading(step, lesson, text);
    });

    container.querySelector('#gm-ai-fallback')?.addEventListener('click', () => {
      stepUi.aiError = '';
      stepUi.localFallbackShown = true;
      persistDraft();
      render();
    });
  }

  function showFollowUp() {
    container.querySelector('#gm-followup-form')?.scrollIntoView?.({ block: 'nearest' });
  }

  async function runAiGrading(step, lesson, text, { nuanceOnly = false, dispute = false } = {}) {
    const ui = stepUi; // a late result must not land on the next step
    if (ui.grading) return;
    ui.grading = true;
    ui.aiError = '';
    render();
    try {
      const attemptNum = ui.socraticPending && !dispute ? ui.attempt + 1 : ui.attempt;
      const res = await aiClient.gradeSentence({
        lesson,
        exercise: step,
        userSentence: text,
        attempt: attemptNum,
        roleplayData: step.roleplayData || null,
        previous:
          ui.socraticPending && ui.gradeResult
            ? { sentence: ui.gradedText, issues: ui.gradeResult.issues, hint: ui.gradeResult.socratic_hint }
            : null,
        dispute,
      });
      if (disposed || stepUi !== ui) return;

      // The sentence already matched the reference answer: only the other way to say it is added, never a lower verdict.
      if (nuanceOnly) {
        const more = res.natural_alternative;
        ui.gradeResult = {
          ...ui.gradeResult,
          natural_alternative: more,
          praise: more.jp && more.jp !== text ? ui.gradeResult.praise : '這句已經很自然，AI 沒有更推薦的說法。',
          _exactShortcut: false,
        };
        persistDraft();
        return;
      }

      ui.attempt = attemptNum;
      ui.gradeResult = res;
      ui.gradedText = text;
      ui.disputed = dispute;
      // The result is about the disputed sentence; an edit made meanwhile is kept only while corrections go on.
      if (dispute && !['minor_issue', 'incorrect'].includes(res.verdict)) ui.inputText = text;

      if (res.verdict === 'minor_issue' || res.verdict === 'incorrect') {
        ui.socraticPending = true;
        ui.revealedAnswer = false;
        playChime('error');
      } else {
        ui.socraticPending = false;
        ui.revealedAnswer = true;
        playChime(res.verdict === 'natural' || res.verdict === 'correct_improvable' ? 'ok' : 'error');
      }
      persistDraft();
    } catch (err) {
      if (!disposed && stepUi === ui) {
        const msg = err?.message || '目前無法連線 AI 批改服務，可重試或改用參考答案自評。';
        ui.aiError = /failed to fetch|load failed|networkerror/i.test(msg)
          ? '無法連線到 AI 服務，請檢查網路後再試，或改用參考答案自評。'
          : msg;
        notify(ui.aiError);
      }
    } finally {
      ui.grading = false;
      if (!disposed && stepUi === ui) {
        render();
        container.querySelector('.gm-verdict-banner')?.scrollIntoView?.({ block: 'nearest' });
      }
    }
  }

  // ==================== Step 4: Summary ====================
  function renderSummary(summary) {
    const isNew = session.kind === 'new_lesson';
    const lesson = isNew ? lessonsById[session.lessonId] : null;
    const rec = isNew ? state.records[session.lessonId] : null;

    container.innerHTML = `
      <div class="gm-main" style="padding-top:24px">
        <section class="gm-card gm-card-accent" style="text-align:center">
          <div style="font-size:38px;line-height:1.1;margin-bottom:8px">🎉</div>
          <h1 class="gm-title" style="font-size:21px">${isNew ? '今日新文法完成！' : '今日複習完成！'}</h1>
          ${
            lesson
              ? `<p class="gm-subtitle" style="margin-bottom:10px">${esc(lesson.level)} · ${esc(lesson.title)}</p>`
              : ''
          }
          ${
            session.results.length
              ? `<div style="margin-bottom:4px">本輪表現 ${renderStars(roundStars(session.results))}</div>`
              : ''
          }
          ${rec ? `<p class="gm-subtitle" style="margin-bottom:8px">熟練度：${statusLabel(rec).text}（之後複習也答對，就會變成已熟記）</p>` : ''}
          <div class="gm-btn-row" style="justify-content:center;gap:8px;margin-top:10px">
            <span class="gm-pill gm-pill-amber">🔥 連續 ${state.daily.streak || 1} 天</span>
            <span class="gm-pill gm-pill-teal">✍️ 本輪造句 ${session.results.length} 句</span>
            ${rec?.intervalDays ? `<span class="gm-tag">${rec.intervalDays < 1 ? '12 小時後複習' : `${rec.intervalDays} 天後複習`}</span>` : ''}
          </div>
        </section>

        ${
          session.results.length
            ? `
          <section class="gm-card">
            <h2 class="gm-title" style="font-size:15px;margin-bottom:10px">本輪活用句子回顧</h2>
            <div class="gm-example-list" style="margin:0">
              ${session.results
                .map(
                  (r) => `
                <div class="gm-example-item">
                  <div>
                    <div class="gm-jp" style="font-size:15.5px">${esc(r.correctedJp)}</div>
                    ${r.kana ? `<div class="gm-kana">${esc(r.kana)}</div>` : ''}
                    ${r.zh ? `<div class="gm-zh">${esc(r.zh)}</div>` : ''}
                  </div>
                  <button type="button" class="gm-speak-btn" data-speak="${esc(r.correctedJp)}" aria-label="朗讀">🔊</button>
                </div>
              `
                )
                .join('')}
            </div>
          </section>
        `
            : ''
        }

        <div class="gm-btn-row">
          <button type="button" id="gm-sum-home" class="gm-btn gm-btn-primary">回到今日首頁</button>
          ${
            summary?.hasNextNew
              ? `<button type="button" id="gm-sum-next" class="gm-btn gm-btn-secondary">再學下一課</button>`
              : ''
          }
        </div>
      </div>
    `;

    container.querySelectorAll('[data-speak]').forEach((btn) => {
      btn.addEventListener('click', () => speakJp(btn.dataset.speak));
    });
    container.querySelector('#gm-sum-home').addEventListener('click', () => onExitToHome());
    container.querySelector('#gm-sum-next')?.addEventListener('click', () => onStartNextNew());
  }

  function render({ toTop = false } = {}) {
    if (disposed || session.completed) return; // the summary is drawn separately
    const step = currentStep();
    if (!step) return;
    const y = window.scrollY;
    if (step.type === 'overview') renderOverview(step);
    else if (step.type === 'tile') renderTile(step);
    else if (step.type === 'trap') renderTrap(step);
    else if (step.type === 'production') renderProduction(step);
    if (toTop) window.scrollTo({ top: 0, behavior: 'instant' });
    else if (window.scrollY !== y) window.scrollTo({ top: y, behavior: 'instant' });
  }

  // Initial render first: a broken draft fails here, before anything is saved or requested
  render({ toTop: true });
  persistDraft();
  prefetchRoleplaySteps();
  ensureCurrentRoleplayLoaded();

  return {
    render,
    dispose() {
      disposed = true;
    },
  };
}
