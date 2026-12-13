// Settings View: Start level, daily goal, local Gemini API key & test, backup export/import.

import { LEVEL_ORDER } from '../core/grammar_engine.js';
import { esc } from './utils.js';

export function renderSettingsView(container, ctx) {
  const {
    state,
    apiKey,
    aiClient,
    storage,
    isCloudManaged = false,
    syncStatusText = '',
    onSyncNow,
    onSaveSettings,
    onSaveApiKey,
    onImported,
    onResetAll,
    notify,
  } = ctx;
  const s = state.settings;

  const aiSectionHtml = isCloudManaged
    ? `
    <section class="gm-card gm-card-accent">
      <h2 class="gm-title" style="font-size:17px">☁️ 雲端 AI 與進度同步已自動連線</h2>
      <p class="gm-subtitle" style="margin-bottom:12px">
        已透過你的「日日勉強日」帳號自動啟用 Gemini AI 造句批改、情境微對話與跨裝置進度同步，無需手動輸入 API Key。
      </p>
      <div class="gm-field">
        <label for="gm-model-select">AI 批改模型</label>
        <select id="gm-model-select" class="gm-input">
          <option value="gemini-3.5-flash-lite" ${s.model === 'gemini-3.5-flash-lite' ? 'selected' : ''}>gemini-3.5-flash-lite（推薦：最新快又準）</option>
          <option value="gemini-2.5-flash" ${s.model === 'gemini-2.5-flash' ? 'selected' : ''}>gemini-2.5-flash（前代穩定版）</option>
          <option value="gemini-2.5-pro" ${s.model === 'gemini-2.5-pro' ? 'selected' : ''}>gemini-2.5-pro（更細膩、稍慢）</option>
        </select>
      </div>
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:6px">
        <small class="gm-muted" id="gm-cloud-sync-status">${esc(syncStatusText || '已連線雲端同步')}</small>
        <button type="button" id="gm-sync-now-btn" class="gm-btn gm-btn-secondary gm-btn-sm" style="flex:none">立即同步</button>
      </div>
    </section>
  `
    : `
    <section class="gm-card">
      <h2 class="gm-title" style="font-size:17px">🔑 AI 造句批改連線（獨立試用期）</h2>
      <p class="gm-subtitle" style="margin-bottom:12px">
        金鑰僅儲存在這支手機的瀏覽器本機空間（localStorage），絕不上傳或寫入任何伺服器，匯出備份時也會自動排除。
      </p>

      <div class="gm-field">
        <label for="gm-api-key">Gemini API Key</label>
        <input
          type="password"
          id="gm-api-key"
          class="gm-input"
          placeholder="貼上你的 AIza... 金鑰"
          value="${esc(apiKey)}"
          autocomplete="off"
        >
        <small id="gm-key-status">${apiKey ? '✅ 已在本機儲存金鑰' : '尚未設定（不填仍可玩速覽、語塊拼圖與避雷題）'}</small>
      </div>

      <div class="gm-field">
        <label for="gm-model-select">Gemini 模型</label>
        <select id="gm-model-select" class="gm-input">
          <option value="gemini-3.5-flash-lite" ${s.model === 'gemini-3.5-flash-lite' ? 'selected' : ''}>gemini-3.5-flash-lite（推薦：最新快又準）</option>
          <option value="gemini-2.5-flash" ${s.model === 'gemini-2.5-flash' ? 'selected' : ''}>gemini-2.5-flash（前代穩定版）</option>
          <option value="gemini-2.5-pro" ${s.model === 'gemini-2.5-pro' ? 'selected' : ''}>gemini-2.5-pro（更細膩、稍慢）</option>
        </select>
      </div>

      <div class="gm-btn-row">
        <button type="button" id="gm-save-key-btn" class="gm-btn gm-btn-primary gm-btn-sm">儲存金鑰</button>
        <button type="button" id="gm-test-key-btn" class="gm-btn gm-btn-secondary gm-btn-sm">測試連線</button>
      </div>
    </section>
  `;

  container.innerHTML = `
    ${aiSectionHtml}

    <section class="gm-card">
      <h2 class="gm-title" style="font-size:17px">📅 每日排程與練習偏好</h2>

      <div class="gm-field">
        <label for="gm-start-level">排程起始等級</label>
        <select id="gm-start-level" class="gm-input">
          ${LEVEL_ORDER.map(
            (lv) => `<option value="${lv}" ${s.startLevel === lv ? 'selected' : ''}>從 ${lv} 開始排程</option>`
          ).join('')}
        </select>
        <small>系統會依此等級順序推送每日新文法，但你隨時都能到「課表」跳選任何一課。</small>
      </div>

      <div class="gm-field">
        <label for="gm-daily-target">每日新文法目標</label>
        <select id="gm-daily-target" class="gm-input">
          ${[1, 2, 3]
            .map(
              (n) => `<option value="${n}" ${Number(s.dailyNewTarget) === n ? 'selected' : ''}>每天 ${n} 課（約 ${n * 3} 分鐘）</option>`
            )
            .join('')}
        </select>
      </div>

      <label class="gm-toggle-row">
        <span>
          <strong>預設顯示例句讀音假名</strong><br>
          <small class="gm-muted">在速覽卡與造句本顯示平假名讀音</small>
        </span>
        <input type="checkbox" id="gm-toggle-kana" ${s.showFurigana !== false ? 'checked' : ''}>
      </label>

      <label class="gm-toggle-row">
        <span>
          <strong>硬派模式：預設隱藏引導提示詞</strong><br>
          <small class="gm-muted">造句時只看中文情境，需要時再點擊展開關鍵詞</small>
        </span>
        <input type="checkbox" id="gm-toggle-hide-hint" ${s.hideGuidedHint ? 'checked' : ''}>
      </label>
    </section>

    <section class="gm-card">
      <h2 class="gm-title" style="font-size:17px">💾 學習紀錄備份</h2>
      <p class="gm-subtitle" style="margin-bottom:12px">
        獨立試用期進度存在手機瀏覽器內，建議定期匯出備份（備份檔不包含 API Key）。
      </p>
      <div class="gm-btn-row">
        <button type="button" id="gm-export-btn" class="gm-btn gm-btn-secondary gm-btn-sm">匯出 JSON 備份</button>
        <label class="gm-btn gm-btn-secondary gm-btn-sm" style="cursor:pointer">
          匯入還原
          <input type="file" id="gm-import-file" accept="application/json,.json" hidden>
        </label>
      </div>
      <div style="margin-top:14px;text-align:right">
        <button type="button" id="gm-reset-btn" class="gm-btn gm-btn-ghost gm-btn-sm" style="color:var(--gm-error)">清除全部學習進度</button>
      </div>
    </section>
  `;

  const keyInput = container.querySelector('#gm-api-key');
  const keyStatus = container.querySelector('#gm-key-status');

  container.querySelector('#gm-sync-now-btn')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    if (!onSyncNow) return;
    btn.disabled = true;
    btn.textContent = '同步中…';
    try {
      await onSyncNow();
    } finally {
      btn.disabled = false;
      btn.textContent = '立即同步';
    }
  });

  container.querySelector('#gm-save-key-btn')?.addEventListener('click', () => {
    const val = keyInput.value.trim();
    onSaveApiKey(val);
    keyStatus.textContent = val ? '✅ 已在本機儲存金鑰' : '已清除本機金鑰';
    notify(val ? 'Gemini API Key 已儲存於本機' : '已清除 API Key');
  });

  container.querySelector('#gm-test-key-btn')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const val = keyInput.value.trim();
    if (!val) {
      notify('請先貼上 Gemini API Key');
      return;
    }
    btn.disabled = true;
    btn.innerHTML = '<span class="gm-spinner"></span> 測試中…';
    try {
      await aiClient.testConnection(val);
      onSaveApiKey(val);
      keyStatus.textContent = '✅ 連線成功並已儲存金鑰！';
      notify('Gemini API 連線成功！');
    } catch (err) {
      keyStatus.textContent = `❌ ${err.message}`;
      notify(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = '測試連線';
    }
  });

  container.querySelector('#gm-model-select').addEventListener('change', (e) => {
    onSaveSettings({ model: e.target.value });
  });

  container.querySelector('#gm-start-level').addEventListener('change', (e) => {
    onSaveSettings({ startLevel: e.target.value });
    notify(`已切換排程起點為 ${e.target.value}`);
  });

  container.querySelector('#gm-daily-target').addEventListener('change', (e) => {
    onSaveSettings({ dailyNewTarget: Number(e.target.value) || 1 });
  });

  container.querySelector('#gm-toggle-kana').addEventListener('change', (e) => {
    onSaveSettings({ showFurigana: e.target.checked });
  });

  container.querySelector('#gm-toggle-hide-hint').addEventListener('change', (e) => {
    onSaveSettings({ hideGuidedHint: e.target.checked });
  });

  container.querySelector('#gm-export-btn').addEventListener('click', () => {
    const json = storage.exportBackup();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `grammar-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    notify('已下載學習備份 JSON（不含 API Key）');
  });

  container.querySelector('#gm-import-file').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const restored = storage.importBackup(text);
      onImported(restored);
      notify('備份已成功匯入！');
    } catch (err) {
      notify(`匯入失敗：${err.message}`);
    }
  });

  container.querySelector('#gm-reset-btn').addEventListener('click', () => {
    if (window.confirm('確定要清除所有文法學習進度、造句本與避雷本嗎？（API Key 會保留）')) {
      onResetAll();
    }
  });
}
