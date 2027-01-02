// Catalog View: browse N5–N1 lessons, search, filter by status, start any lesson, or toggle skip.

import { LEVEL_ORDER } from '../core/grammar_engine.js';
import { esc, renderStars, statusLabel, formatDueText } from './utils.js';

export function renderCatalogView(container, ctx) {
  const { indexData, state, catalogUi, onStartLesson, onToggleSkip, onUpdateCatalogUi } = ctx;
  const activeLevel = catalogUi.level || state.settings.startLevel || 'N5';
  const activeFilter = catalogUi.filter || 'all';
  const maxShow = () => catalogUi.limit || 40;

  const norm = (s) => String(s || '').normalize('NFKC').replace(/[〜～~]/g, '').trim().toLowerCase();
  // Titles mostly use the ます form, so a dictionary form is also looked up as one (行く → 行きます).
  const spellings = (query) => {
    if (query === 'する') return [query, 'します'];
    const i = 'うくぐすつぬぶむる'.indexOf(query.slice(-1));
    if (query.length < 2 || i < 0) return [query];
    const stem = query.slice(0, -1);
    const out = [query];
    if (query.endsWith('る')) out.push(stem.length > 1 ? stem : `${stem}ま`);
    const masu = stem + 'いきぎしちにびみり'[i];
    out.push(masu.length > 2 ? masu : `${masu}ま`);
    return out;
  };
  const levelLessons = indexData.lessons.filter((l) => l.level === activeLevel);
  const findLessons = () => {
    const query = norm(catalogUi.query);
    const wanted = spellings(query);
    const pool = query && !catalogUi.levelOnly ? indexData.lessons : levelLessons;
    return pool.filter((l) => {
      const rec = state.records[l.id];
      if (query) {
        const hay = norm(`${l.level} ${l.title} ${l.chapter}-${l.subOrder} ${l.id}`);
        if (!wanted.some((q) => hay.includes(q))) return false;
      }
      if (activeFilter === 'new') return !rec || (rec.status === 'new' && !rec.skipped);
      if (activeFilter === 'learning') return rec && !rec.skipped && rec.status === 'learning';
      if (activeFilter === 'mastered') return rec && !rec.skipped && rec.status === 'mastered';
      if (activeFilter === 'weak') return rec && !rec.skipped && rec.status === 'weak';
      if (activeFilter === 'skipped') return rec && rec.skipped;
      return true;
    });
  };

  const filterDefs = [
    ['all', '全部'],
    ['new', '未學'],
    ['learning', '熟悉中'],
    ['weak', '待加強'],
    ['mastered', '⭐ 已熟記'],
    ['skipped', '已跳過'],
  ];

  container.innerHTML = `
    <div class="gm-level-tabs" role="tablist" aria-label="JLPT 等級">
      ${LEVEL_ORDER.map(
        (lv) => `
        <button type="button" class="gm-level-tab ${lv === activeLevel ? 'active' : ''}" data-level="${lv}">
          ${lv}<br><small style="font-weight:500;opacity:.8">${indexData.counts[lv]}</small>
        </button>`
      ).join('')}
    </div>

    <input
      type="search"
      id="gm-catalog-search"
      class="gm-input"
      placeholder="搜尋文法（例：見える、わけ、27-2）"
      value="${esc(catalogUi.query || '')}"
    >

    <div class="gm-filter-pills">
      ${filterDefs
        .map(
          ([k, label]) => `
        <button type="button" class="gm-filter-pill ${activeFilter === k ? 'active' : ''}" data-filter="${k}">
          ${label}
        </button>`
        )
        .join('')}
    </div>

    <div id="gm-catalog-results" style="display:contents"></div>
  `;

  // Only the results are redrawn while typing: replacing the search box breaks Japanese/Chinese input methods.
  const resultsEl = container.querySelector('#gm-catalog-results');
  function refreshList() {
    const searching = Boolean(norm(catalogUi.query));
    if (!searching) catalogUi.levelOnly = false;
    const isGlobalSearch = searching && !catalogUi.levelOnly;
    // While every level is searched no level is marked as the current one.
    container.querySelectorAll('[data-level]').forEach((btn) => btn.classList?.toggle('active', !isGlobalSearch && btn.dataset.level === activeLevel));
    const filtered = findLessons();
    const visible = filtered.slice(0, maxShow());
    resultsEl.innerHTML = `
    <div class="gm-subtitle">共 ${filtered.length} 課符合條件${isGlobalSearch ? '（跨全部等級搜尋）' : searching ? `（只搜尋 ${activeLevel}，再按一次 ${activeLevel} 搜尋全部等級）` : ''}</div>

    <div class="gm-lesson-list">
      ${
        visible.length
          ? visible
              .map((l) => {
                const rec = state.records[l.id];
                const st = statusLabel(rec);
                const due = rec && !rec.skipped && rec.dueAt ? formatDueText(rec) : '';
                return `
                  <div class="gm-lesson-row">
                    <button type="button" class="gm-lesson-row-main" data-start-lesson="${esc(l.id)}">
                      <div class="gm-lesson-row-title">${esc(l.title)}</div>
                      <div class="gm-lesson-row-meta">
                        ${isGlobalSearch ? `<span class="gm-tag">${esc(l.level)}</span>` : ''}
                        <span>Ch.${l.chapter}-${esc(l.subOrder)}</span>
                        <span class="gm-tag ${st.cls}">${st.text}</span>
                        ${rec && rec.stars ? renderStars(rec.stars) : ''}
                        ${due ? `<span>${due}</span>` : ''}
                        ${l.trapQuizCount ? `<span>⚠️ 避雷 ${l.trapQuizCount}</span>` : ''}
                      </div>
                    </button>
                    <button
                      type="button"
                      class="gm-btn gm-btn-ghost gm-btn-sm"
                      data-toggle-skip="${esc(l.id)}"
                      title="${rec?.skipped ? '取消跳過' : '標記已熟悉跳過'}"
                    >
                      ${rec?.skipped ? '恢復' : '跳過'}
                    </button>
                  </div>
                `;
              })
              .join('')
          : `<div class="gm-empty">這個篩選條件目前沒有課程。</div>`
      }
    </div>

    ${
      filtered.length > visible.length
        ? `<button type="button" id="gm-catalog-more" class="gm-btn gm-btn-secondary gm-btn-block">載入更多（還有 ${filtered.length - visible.length} 課）</button>`
        : ''
    }
    `;
    resultsEl.querySelectorAll('[data-start-lesson]').forEach((btn) => {
      btn.addEventListener('click', () => onStartLesson(btn.dataset.startLesson));
    });
    resultsEl.querySelectorAll('[data-toggle-skip]').forEach((btn) => {
      btn.addEventListener('click', () => onToggleSkip(btn.dataset.toggleSkip));
    });
    resultsEl.querySelector('#gm-catalog-more')?.addEventListener('click', () => {
      catalogUi.limit = maxShow() + 40;
      refreshList();
    });
  }
  refreshList();

  container.querySelectorAll('[data-level]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const searching = Boolean(norm(catalogUi.query));
      const again = catalogUi.levelOnly && btn.dataset.level === activeLevel;
      onUpdateCatalogUi({ level: btn.dataset.level, levelOnly: searching && !again, limit: 40 });
    });
  });

  container.querySelectorAll('[data-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      onUpdateCatalogUi({ filter: btn.dataset.filter, limit: 40 });
    });
  });

  const searchEl = container.querySelector('#gm-catalog-search');
  if (searchEl) {
    searchEl.addEventListener('input', (e) => {
      Object.assign(catalogUi, { query: e.target.value, limit: 40 });
      refreshList();
    });
  }

  return { refreshList };
}
