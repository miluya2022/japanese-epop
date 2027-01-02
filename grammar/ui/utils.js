// Shared UI utilities: HTML escaping, Japanese TTS, subtle chime, star formatting.

import { daysUntilDue } from '../core/grammar_engine.js';
import { clipFor } from '../core/data_loader.js';

export function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderStars(count = 0) {
  const n = Math.max(0, Math.min(3, Number(count) || 0));
  return `<span class="gm-stars" aria-label="本輪表現 ${n} 顆星">${'⭐'.repeat(n)}${'☆'.repeat(3 - n)}</span>`;
}

export function statusLabel(rec) {
  if (!rec) return { text: '未學', cls: '' };
  if (rec.skipped) return { text: '已跳過', cls: '' };
  if (rec.status === 'mastered') return { text: '已熟記', cls: 'gm-tag-green' };
  if (rec.status === 'weak') return { text: '待加強', cls: 'gm-tag-error' };
  if (rec.status === 'learning') return { text: '熟悉中', cls: 'gm-tag-amber' };
  return { text: '未學', cls: '' };
}

export function speakJp(text) {
  // The host app plays the VOICEVOX clip and falls back to the device voice by itself.
  const clip = clipFor(text);
  if (clip && typeof window.playGrammarClip === 'function') return window.playGrammarClip(clip, String(text));
  window.stopSpeech?.();
  // Inside the app, use the voice chosen in its settings.
  if (text && typeof window.speak === 'function') return window.speak(String(text));
  if (!text || !('speechSynthesis' in window)) return false;
  try {
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(String(text));
    u.lang = 'ja-JP';
    u.rate = 0.92;
    const voices = (window.speechSynthesis.getVoices() || []).filter((v) => /^ja/i.test(v.lang));
    const preferred =
      voices.find((v) => /kyoko|otoya|hattori|o-ren|google/i.test(v.name)) || voices[0];
    if (preferred) u.voice = preferred;
    window.speechSynthesis.speak(u);
    return true;
  } catch {
    return false;
  }
}

export function stopSpeak() {
  try {
    window.stopSpeech?.();
    window.speechSynthesis?.cancel();
  } catch {
    // ignore
  }
}

let audioCtx = null;
export function playChime(kind = 'ok') {
  try {
    if (localStorage.getItem('sound') === 'off') return; // the app's sound setting
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    audioCtx = audioCtx || new Ctx();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const notes =
      kind === 'complete'
        ? [784, 1046.5, 1318.5]
        : kind === 'error'
          ? [320, 260]
          : [880, 1174.6];
    const t0 = audioCtx.currentTime + 0.01;
    notes.forEach((freq, i) => {
      const o = audioCtx.createOscillator();
      const g = audioCtx.createGain();
      o.type = 'sine';
      o.frequency.value = freq;
      const t = t0 + i * 0.08;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.11, t + 0.015);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
      o.connect(g).connect(audioCtx.destination);
      o.start(t);
      o.stop(t + 0.27);
    });
  } catch {
    // ignore audio errors in headless/restricted browsers
  }
}

export function formatDueText(rec, nowMs = Date.now()) {
  if (!rec || !rec.dueAt) return '';
  const diffDays = daysUntilDue(rec, nowMs);
  if (diffDays <= 0) return '已到期';
  if (diffDays < 1) return '今天稍後複習';
  if (diffDays === 1) return '明天複習';
  return `${diffDays} 天後複習`;
}
