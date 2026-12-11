// Notebook View: "我的造句本" (saved learner sentences) + "易錯避雷本" (missed trap quizzes).

import { esc, speakJp } from './utils.js';

export function renderNotebookView(container, ctx) {
  const { state, notebookTab, onSwitchTab, onDeleteSentence, onToggleTrapMastered, onStartLesson } = ctx;
  const tab = notebookTab || 'sentences';
  const sentences = state.notebook || [];
  const traps = state.traps || [];
  const showKana = state.settings.showFurigana !== false;

  container.innerHTML = `
    <div class="gm-seg-tabs" role="tablist">
      <button type="button" class="gm-seg-tab ${tab === 'sentences' ? 'active' : ''}" data-nb-tab="sentences">
        ⭐ 我的造句本 (${sentences.length})
      </button>
      <button type="button" class="gm-seg-tab ${tab === 'traps' ? 'active' : ''}" data-nb-tab="traps">
        ⚠️ 易錯避雷本 (${traps.length})
      </button>
    </div>

    ${
      tab === 'sentences'
        ? sentences.length
          ? sentences
              .map(
                (item) => `
              <article class="gm-card">
                <div class="gm-card-head">
                  <span class="gm-tag gm-tag-green">${esc(item.level || '')} · ${esc(item.lessonTitle || '')}</span>
                  <button type="button" class="gm-speak-btn" data-speak="${esc(item.jp)}" aria-label="朗讀句子">🔊</button>
                </div>
                <div class="gm-jp">${esc(item.jp)}</div>
                ${showKana && item.kana ? `<div class="gm-kana">${esc(item.kana)}</div>` : ''}
                ${item.zh ? `<div class="gm-zh">${esc(item.zh)}</div>` : ''}
                ${item.aiNote ? `<div class="gm-subtitle" style="margin-top:6px">💡 ${esc(item.aiNote)}</div>` : ''}
                <div class="gm-btn-row" style="margin-top:10px">
                  <button type="button" class="gm-btn gm-btn-secondary gm-btn-sm" data-open-lesson="${esc(item.lessonId)}">再練這課</button>
                  <button type="button" class="gm-btn gm-btn-ghost gm-btn-sm" data-del-nb="${esc(item.id)}">移除</button>
                </div>
              </article>
            `
              )
              .join('')
          : `<div class="gm-card gm-empty">
               還沒有收藏自己造的句子。<br>
               在造句練習獲得 AI 認可後，點選「⭐ 收入我的造句本」，就會建立專屬於你的日文句庫！
             </div>`
        : traps.length
          ? traps
              .map(
                (t) => `
              <article class="gm-card ${t.mastered ? 'gm-card-soft' : ''}">
                <div class="gm-card-head">
                  <span class="gm-tag ${t.mastered ? 'gm-tag-green' : 'gm-tag-error'}">
                    ${t.mastered ? '✓ 已避雷' : `錯 ${t.wrongCount || 1} 次`}
                  </span>
                  <span class="gm-subtitle">${esc(t.level || '')} · ${esc(t.lessonTitle || '')}</span>
                </div>
                <div style="font-weight:750;margin-bottom:6px">${esc(t.topic || '')}</div>
                <div class="gm-correction-block" style="margin:6px 0">
                  <div class="gm-jp" style="font-size:15px;color:var(--gm-green)">○ ${esc(t.correctOption || '')}</div>
                  ${t.wrongOption ? `<div class="gm-jp" style="font-size:14px;color:var(--gm-error);text-decoration:line-through;margin-top:3px">× ${esc(t.wrongOption)}</div>` : ''}
                </div>
                ${t.explanation ? `<div class="gm-zh">${esc(t.explanation)}</div>` : ''}
                <div class="gm-btn-row" style="margin-top:10px">
                  <button type="button" class="gm-btn gm-btn-secondary gm-btn-sm" data-toggle-trap="${esc(t.id)}">
                    ${t.mastered ? '標回待注意' : '✓ 標記已避雷'}
                  </button>
                  <button type="button" class="gm-btn gm-btn-ghost gm-btn-sm" data-open-lesson="${esc(t.lessonId)}">重練此課</button>
                </div>
              </article>
            `
              )
              .join('')
          : `<div class="gm-card gm-empty">
               目前沒有踩雷紀錄 ✨<br>
               在暖身題「避雷找碴」答錯的題目會自動收到這裡，方便考前快速複習。
             </div>`
    }
  `;

  container.querySelectorAll('[data-nb-tab]').forEach((btn) => {
    btn.addEventListener('click', () => onSwitchTab(btn.dataset.nbTab));
  });

  container.querySelectorAll('[data-speak]').forEach((btn) => {
    btn.addEventListener('click', () => speakJp(btn.dataset.speak));
  });

  container.querySelectorAll('[data-del-nb]').forEach((btn) => {
    btn.addEventListener('click', () => onDeleteSentence(btn.dataset.delNb));
  });

  container.querySelectorAll('[data-toggle-trap]').forEach((btn) => {
    btn.addEventListener('click', () => onToggleTrapMastered(btn.dataset.toggleTrap));
  });

  container.querySelectorAll('[data-open-lesson]').forEach((btn) => {
    btn.addEventListener('click', () => onStartLesson(btn.dataset.openLesson));
  });
}
