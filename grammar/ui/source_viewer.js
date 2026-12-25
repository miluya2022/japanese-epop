// In-App Fullscreen Source Lesson Viewer (Drawer / Modal)
// Keeps the user 100% inside the app so they can ALWAYS return to their active exercise
// via the sticky top "← 回到解題" bar or mobile back swipe (history.pushState + popstate).
// Provides 2 tabs:
//   1) Embedded original webpage (iframe) with fallback guidance + optional external open
//   2) Offline-ready full lesson sheet (all examples + all （罠） traps + cached AI summary)

import { esc, speakJp, stopSpeak } from './utils.js';

export function createSourceViewer({ storage, aiClient, notify }) {
  let overlayEl = null;
  let activeLesson = null;
  let activeTab = 'web'; // 'web' | 'sheet'
  let pushedHistory = false;
  let summaryLoading = false;

  function ensureOverlay() {
    if (overlayEl) return overlayEl;
    overlayEl = document.createElement('div');
    overlayEl.id = 'gm-source-viewer';
    overlayEl.className = 'gm-viewer-overlay';
    overlayEl.setAttribute('role', 'dialog');
    overlayEl.setAttribute('aria-modal', 'true');
    overlayEl.hidden = true;
    document.body.appendChild(overlayEl);
    return overlayEl;
  }

  function handlePopState() {
    if (overlayEl && !overlayEl.hidden) {
      pushedHistory = false;
      closeInternal();
    }
  }

  window.addEventListener('popstate', handlePopState);

  function closeInternal() {
    stopSpeak();
    if (!overlayEl) return;
    overlayEl.hidden = true;
    overlayEl.innerHTML = '';
    document.body.style.overflow = '';
    activeLesson = null;
  }

  function close() {
    if (!overlayEl || overlayEl.hidden) return;
    if (pushedHistory) {
      pushedHistory = false;
      window.history.back();
      // Fallback in case history.back() doesn't trigger popstate immediately
      setTimeout(() => {
        if (overlayEl && !overlayEl.hidden) closeInternal();
      }, 120);
    } else {
      closeInternal();
    }
  }

  function render() {
    if (!overlayEl || !activeLesson) return;
    const lesson = activeLesson;
    const cachedSummary = storage.getCachedSummary(lesson.id);
    const traps = (lesson.exercises || []).filter((e) => e.kind === 'trap');

    overlayEl.innerHTML = `
      <div class="gm-viewer-shell">
        <div class="gm-viewer-header">
          <button type="button" id="gm-viewer-back" class="gm-viewer-back-btn">
            ← 回到解題
          </button>
          <div class="gm-viewer-title-wrap">
            <div class="gm-viewer-title">${esc(lesson.title)}</div>
            <div class="gm-viewer-sub">${esc(lesson.level)} · 原課程參考（進度已保留）</div>
          </div>
          <a
            class="gm-viewer-ext"
            href="${esc(lesson.url)}"
            target="_blank"
            rel="noopener noreferrer"
            title="在瀏覽器新分頁開啟"
          >外開 ↗</a>
        </div>

        <div class="gm-viewer-tabs" role="tablist">
          <button type="button" class="gm-viewer-tab ${activeTab === 'web' ? 'active' : ''}" data-vtab="web">
            🌐 原課程網頁
          </button>
          <button type="button" class="gm-viewer-tab ${activeTab === 'sheet' ? 'active' : ''}" data-vtab="sheet">
            📚 本課完整例句 (${(lesson.examples || []).length})
          </button>
        </div>

        <div class="gm-viewer-body">
          ${
            activeTab === 'web'
              ? `
            <div class="gm-viewer-iframe-wrap">
              <div class="gm-viewer-iframe-note">
                <span>看完直接點左上角「← 回到解題」即可接續；若網頁因網路或安全驗證未顯示，可切到「📚 本課完整例句」。</span>
              </div>
              <iframe
                id="gm-viewer-iframe"
                class="gm-viewer-iframe"
                src="${esc(lesson.url)}"
                title="${esc(lesson.title)}"
                referrerpolicy="no-referrer"
              ></iframe>
            </div>
          `
              : `
            <div class="gm-viewer-sheet">
              <div class="gm-card" style="margin-bottom:12px">
                <div class="gm-card-head">
                  <span class="gm-tag gm-tag-green">${esc(lesson.level)} · Ch.${lesson.chapter}-${esc(lesson.subOrder)}</span>
                  <button type="button" id="gm-viewer-ai-btn" class="gm-btn gm-btn-secondary gm-btn-sm" ${summaryLoading ? 'disabled' : ''}>
                    ${summaryLoading ? '<span class="gm-spinner"></span> 整理中…' : cachedSummary ? '✨ 重新整理 AI 速講' : '✨ AI 一句話速講'}
                  </button>
                </div>
                <h2 class="gm-title" style="font-size:18px;margin-bottom:4px">${esc(lesson.title)}</h2>
                ${
                  cachedSummary
                    ? `
                  <div class="gm-summary-box">
                    <div class="gm-summary-row"><b>接續公式：</b>${esc(cachedSummary.formula)}</div>
                    <div class="gm-summary-row"><b>一句語感：</b>${esc(cachedSummary.nuance)}</div>
                    <div class="gm-summary-row"><b>避雷提醒：</b>${esc(cachedSummary.watch_out)}</div>
                  </div>
                `
                    : `<p class="gm-subtitle">點擊右上角「✨ AI 一句話速講」可快速整理接續公式與語感重點。</p>`
                }
              </div>

              ${
                traps.length
                  ? `
                <div class="gm-card gm-card-amber" style="margin-bottom:12px">
                  <h3 style="margin:0 0 8px;font-size:14px;color:var(--gm-amber)">⚠️ 本課常見地雷整理 (${traps.length})</h3>
                  <div class="gm-example-list" style="margin:0">
                    ${traps
                      .map(
                        (t) => `
                      <div style="padding:8px 0;border-top:1px solid rgba(154,80,24,0.14)">
                        <div style="font-weight:750;font-size:13.5px">${esc(t.prompt)}</div>
                        ${t.zh ? `<div style="font-size:13px;margin-top:2px">${esc(t.zh)}</div>` : ''}
                        ${t.answerJp ? `<div class="gm-jp" style="font-size:13.5px;margin-top:3px">${esc(t.answerJp)}</div>` : ''}
                      </div>
                    `
                      )
                      .join('')}
                  </div>
                </div>
              `
                  : ''
              }

              <div class="gm-card">
                <h3 style="margin:0 0 8px;font-size:14px;color:var(--gm-green)">📖 本課全部例句 (${(lesson.examples || []).length})</h3>
                <div class="gm-example-list" style="margin:0">
                  ${(lesson.examples || [])
                    .map(
                      (ex) => `
                    <div class="gm-example-item">
                      <div>
                        <div class="gm-jp" style="font-size:16px">${esc(ex.jp)}</div>
                        ${ex.kana ? `<div class="gm-kana">${esc(ex.kana)}</div>` : ''}
                        <div class="gm-zh">${esc(ex.zh)}</div>
                      </div>
                      <button type="button" class="gm-speak-btn" data-speak="${esc(ex.jp)}" aria-label="朗讀例句">🔊</button>
                    </div>
                  `
                    )
                    .join('')}
                </div>
              </div>
            </div>
          `
          }
        </div>
      </div>
    `;

    overlayEl.querySelector('#gm-viewer-back').addEventListener('click', () => close());
    overlayEl.querySelectorAll('[data-vtab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeTab = btn.dataset.vtab;
        render();
      });
    });
    overlayEl.querySelectorAll('[data-speak]').forEach((btn) => {
      btn.addEventListener('click', () => speakJp(btn.dataset.speak));
    });
    overlayEl.querySelector('#gm-viewer-ai-btn')?.addEventListener('click', async () => {
      if (!aiClient?.isManaged && !storage.getApiKey()) {
        notify('請先到「設定」填入 Gemini API Key');
        return;
      }
      summaryLoading = true;
      render();
      try {
        const sum = await aiClient.generateQuickSummary({ lesson, forceRefresh: Boolean(cachedSummary) });
        storage.setCachedSummary(lesson.id, sum);
      } catch (err) {
        notify(err.message);
      } finally {
        summaryLoading = false;
        render();
      }
    });
  }

  function open(lesson, options = {}) {
    if (!lesson || !lesson.url) return;
    ensureOverlay();
    activeLesson = lesson;
    activeTab = options.initialTab || 'web';
    summaryLoading = false;
    overlayEl.hidden = false;
    document.body.style.overflow = 'hidden';

    if (!pushedHistory) {
      try {
        window.history.pushState({ gmSourceViewer: true }, '');
        pushedHistory = true;
      } catch {
        // Ignore history API restrictions
      }
    }
    render();
  }

  function destroy() {
    window.removeEventListener('popstate', handlePopState);
    if (overlayEl && !overlayEl.hidden) {
      if (pushedHistory) window.history.back();
      closeInternal();
    }
    pushedHistory = false;
    overlayEl?.remove();
    overlayEl = null;
  }

  return { open, close, destroy };
}
