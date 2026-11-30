/* Pomodoro Tracker plugin (v3.0.1) — OM PDF Reader
 *
 *  - Configure open, user-defined Categories & Pomo Types (starter presets included, all editable/deletable).
 *  - Choose a Pomo Type and set the timer while reading (from the top toolbar pill or Pomodoro sidebar tab).
 *  - Automatically tracks active PDF, page range, and history in Data/pomodoro/ (plugins/pomodoro.py).
 *  - Main-window Dashboard with GitHub-style daily reading heatmap, breakdown by Pomo Type,
 *    breakdown per Document, chronological Timeline, manual logging, and CSV export.
 *
 * For other plugins: Reader.pomodoro.{ openDashboard, closeDashboard, toggleDashboard, isDashboardOpen }
 */
(() => {
  'use strict';

  const { h, api, state, icon } = Reader;
  const $ = (sel, root = document) => root.querySelector(sel);
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const JSON_HEADERS = { 'Content-Type': 'application/json' };

  const TAB_ID = 'pomodoro';
  const PRESET_MINS = [15, 25, 30, 45, 60];
  const SWATCHES = [
    '#d94f3d', '#e07a2f', '#d4a017', '#2f9e5b', '#0b7a86',
    '#3a7bd5', '#5d5fd6', '#9b59b6', '#d65a8a', '#7a6352',
  ];
  const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  // ---------------------------------------------------------------- Data & Timer State
  let categories = [];
  let types = [];
  let sessions = [];
  let prefs = { chime: true, autoBreak: false, dailyGoal: 4, lastTypeId: '', docTypes: {} };
  let selectedTypeId = '';

  const timer = {
    phase: 'focus',          // 'focus' | 'break'
    running: false,
    plannedSec: 25 * 60,
    remainingMs: 25 * 60 * 1000,
    endAt: 0,
    startedAt: 0,
    elapsedBeforePauseMs: 0,
    runStartMs: 0,
    docHash: '',
    docName: '',
    startPage: null,
    endPage: null,
    intervalId: null,
  };

  // Dashboard & UI state
  let dashOpen = false;
  let popoverEl = null;
  let popoverCleanup = null;
  let dashView = 'types';       // 'types' | 'docs' | 'timeline'
  let dashTypeFilter = '';      // '' or typeId
  let dashDocFilter = '';       // '' or docKey
  let dashCatFilter = 'all';    // 'all' or category id
  let dashDocQuery = '';
  let heatmapMetric = 'count';  // 'count' | 'minutes'
  let heatmapYear = 'rolling';  // 'rolling' | '2026' | ...
  let selectedDay = '';         // '' or 'YYYY-MM-DD'
  const expandedGroups = new Set();

  const sb = {};       // sidebar refs
  const tb = {};       // toolbar pill refs
  const dash = {};     // dashboard refs
  const setUI = {};    // settings refs
  let hmTipEl = null;

  // ---------------------------------------------------------------- Format & Date Helpers
  const pad2 = (n) => String(Math.max(0, Math.floor(n))).padStart(2, '0');

  function formatMMSS(ms) {
    const totalSec = Math.max(0, Math.ceil(ms / 1000));
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    return hrs > 0 ? `${hrs}:${pad2(mins)}:${pad2(secs)}` : `${pad2(mins)}:${pad2(secs)}`;
  }

  function formatDuration(totalSec) {
    const mins = Math.round(totalSec / 60);
    if (mins < 60) return `${mins}m`;
    const hVal = Math.floor(mins / 60);
    const mVal = mins % 60;
    return mVal ? `${hVal}h ${mVal}m` : `${hVal}h`;
  }

  function localDateKey(d = new Date()) {
    const dt = d instanceof Date ? d : new Date(d);
    return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
  }

  function parseDateKey(str) {
    const [y, m, d] = str.split('-').map(Number);
    return new Date(y, (m || 1) - 1, d || 1);
  }

  function formatPrettyDate(dateKey) {
    const dt = parseDateKey(dateKey);
    return `${DAY_SHORT[dt.getDay()]}, ${MONTH_SHORT[dt.getMonth()]} ${dt.getDate()}, ${dt.getFullYear()}`;
  }

  function formatTimeOfDay(ms) {
    const dt = new Date(ms);
    return `${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`;
  }

  function docKeyOf(s) {
    if (s.docHash) return `h:${s.docHash}`;
    if (s.docName) return `n:${s.docName}`;
    return '__none__';
  }

  function docLabelOf(s) {
    return s.docName || 'General reading (no PDF)';
  }

  function activeType() {
    return types.find((t) => t.id === selectedTypeId) || types[0] || {
      id: 'default', name: 'Deep Reading', category: 'fruits', emoji: '🍅', color: '#d94f3d', defaultMinutes: 25, breakMinutes: 5,
    };
  }

  function categoryMeta(catId, fallbackLabel = '') {
    if (!catId) return { id: '', label: 'Uncategorized', icon: '🏷️', emojis: [] };
    return categories.find((c) => c.id === catId) || { id: catId, label: fallbackLabel || catId, icon: '🏷️', emojis: [] };
  }

  function syncDocumentTitle() {
    const base = state.doc ? `${state.doc.filename} — OM PDF Reader` : 'OM PDF Reader';
    if (timer.running) {
      const t = activeType();
      const iconStr = timer.phase === 'break' ? '☕' : t.emoji;
      document.title = `${iconStr} ${formatMMSS(timer.remainingMs)} · ${base}`;
    } else {
      document.title = base;
    }
  }

  // ---------------------------------------------------------------- Offline Chime (Web Audio API)
  function playChime(isBreak = false) {
    if (!prefs.chime) return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      const notes = isBreak ? [523.25, 659.25] : [587.33, 739.99, 880.0];
      const now = ctx.currentTime;
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + idx * 0.16);
        gain.gain.setValueAtTime(0.0001, now + idx * 0.16);
        gain.gain.exponentialRampToValueAtTime(0.18, now + idx * 0.16 + 0.025);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.16 + 0.55);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + idx * 0.16);
        osc.stop(now + idx * 0.16 + 0.6);
      });
      setTimeout(() => { try { ctx.close(); } catch { /* ignore */ } }, 1400);
    } catch { /* audio blocked or unavailable */ }
  }

  // ---------------------------------------------------------------- Server Persistence
  async function savePrefs(patch) {
    Object.assign(prefs, patch);
    try {
      const res = await api('/api/pomodoro/prefs', {
        method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(patch),
      });
      if (res?.prefs) prefs = res.prefs;
    } catch { /* ignore */ }
  }

  async function selectType(typeId, { applyDuration = true, persist = true } = {}) {
    const found = types.find((t) => t.id === typeId);
    if (!found) return;
    selectedTypeId = found.id;
    if (!timer.running && applyDuration) {
      const mins = timer.phase === 'break' ? (found.breakMinutes || 5) : (found.defaultMinutes || 25);
      setTimerDuration(mins);
    }
    if (persist) {
      const patch = { lastTypeId: found.id };
      if (state.doc?.hash) {
        prefs.docTypes = { ...(prefs.docTypes || {}), [state.doc.hash]: found.id };
        patch.docTypes = { [state.doc.hash]: found.id };
      }
      savePrefs(patch);
    }
    renderAll();
  }

  function setTimerDuration(minutes) {
    const mins = clamp(Math.round(Number(minutes) || 25), 1, 180);
    timer.plannedSec = mins * 60;
    timer.remainingMs = timer.plannedSec * 1000;
    timer.elapsedBeforePauseMs = 0;
    timer.startedAt = 0;
    timer.runStartMs = 0;
    renderTimerDisplays();
  }

  function switchPhase(phase) {
    if (timer.running) return;
    timer.phase = phase;
    const t = activeType();
    const mins = phase === 'break' ? Math.max(1, t.breakMinutes || 5) : (t.defaultMinutes || 25);
    setTimerDuration(mins);
    renderAll();
  }

  function currentElapsedSec() {
    const activePart = timer.running ? Math.max(0, Date.now() - timer.runStartMs) : 0;
    return Math.round((timer.elapsedBeforePauseMs + activePart) / 1000);
  }

  // ---------------------------------------------------------------- Timer Engine
  function startTimer() {
    if (timer.running) return;
    const now = Date.now();
    if (!timer.startedAt) {
      timer.startedAt = now;
      timer.docHash = state.doc?.hash || '';
      timer.docName = state.doc?.filename || '';
      timer.startPage = state.doc ? state.page : null;
      timer.endPage = state.doc ? state.page : null;
    } else if (!timer.docHash && state.doc) {
      timer.docHash = state.doc.hash;
      timer.docName = state.doc.filename;
      timer.startPage = state.page;
      timer.endPage = state.page;
    }
    timer.running = true;
    timer.runStartMs = now;
    timer.endAt = now + timer.remainingMs;
    clearInterval(timer.intervalId);
    timer.intervalId = setInterval(tick, 250);
    tick();
    renderAll();
  }

  function pauseTimer() {
    if (!timer.running) return;
    const now = Date.now();
    timer.elapsedBeforePauseMs += Math.max(0, now - timer.runStartMs);
    timer.remainingMs = Math.max(0, timer.endAt - now);
    timer.running = false;
    clearInterval(timer.intervalId);
    timer.intervalId = null;
    syncDocumentTitle();
    renderAll();
  }

  function toggleTimer() {
    if (timer.running) pauseTimer();
    else startTimer();
  }

  async function resetOrStopTimer() {
    const wasFocus = timer.phase === 'focus';
    const elapsedSec = currentElapsedSec();
    const wasStarted = Boolean(timer.startedAt);
    if (timer.running) pauseTimer();

    if (wasFocus && wasStarted && elapsedSec >= 60 && elapsedSec < timer.plannedSec) {
      const mins = Math.max(1, Math.round(elapsedSec / 60));
      const logIt = await Reader.confirm(
        `You focused for ${mins} ${mins === 1 ? 'minute' : 'minutes'}. Log this partial Pomodoro session to your history?`,
        { title: 'Stop Pomodoro', confirmText: 'Log partial session', cancelText: 'Discard' },
      );
      if (logIt) {
        await recordSession({
          durationSec: Math.max(60, elapsedSec),
          status: 'partial',
        });
      }
    }

    const t = activeType();
    const mins = timer.phase === 'break' ? Math.max(1, t.breakMinutes || 5) : (t.defaultMinutes || 25);
    timer.docHash = '';
    timer.docName = '';
    timer.startPage = null;
    timer.endPage = null;
    setTimerDuration(mins);
    syncDocumentTitle();
    renderAll();
  }

  function tick() {
    if (!timer.running) return;
    const left = timer.endAt - Date.now();
    if (left <= 0) {
      timer.remainingMs = 0;
      completeTimer();
      return;
    }
    timer.remainingMs = left;
    renderTimerDisplays();
    syncDocumentTitle();
  }

  async function completeTimer() {
    clearInterval(timer.intervalId);
    timer.intervalId = null;
    timer.running = false;
    const finishedPhase = timer.phase;
    const t = activeType();

    playChime(finishedPhase === 'break');

    if (finishedPhase === 'focus') {
      await recordSession({
        durationSec: timer.plannedSec,
        status: 'completed',
      });
      Reader.toast(`${t.emoji} Completed ${Math.round(timer.plannedSec / 60)}m “${t.name}” Pomodoro!`);

      if (t.breakMinutes > 0) {
        timer.phase = 'break';
        setTimerDuration(t.breakMinutes);
        if (prefs.autoBreak) {
          startTimer();
          return;
        }
      } else {
        setTimerDuration(t.defaultMinutes || 25);
      }
    } else {
      Reader.toast('Break finished — ready for your next Pomodoro!');
      timer.phase = 'focus';
      setTimerDuration(t.defaultMinutes || 25);
    }

    timer.docHash = '';
    timer.docName = '';
    timer.startPage = null;
    timer.endPage = null;
    syncDocumentTitle();
    renderAll();
  }

  async function recordSession({ durationSec, status = 'completed', note = '', typeOverride = null, docOverride = null, dateOverride = null }) {
    const t = typeOverride || activeType();
    const endedAt = dateOverride
      ? new Date(`${dateOverride}T12:00:00`).getTime()
      : Date.now();
    const startedAt = timer.startedAt && !dateOverride
      ? timer.startedAt
      : Math.max(0, endedAt - durationSec * 1000);
    const docHash = docOverride !== null ? (docOverride.hash || '') : (timer.docHash || state.doc?.hash || '');
    const docName = docOverride !== null ? (docOverride.name || '') : (timer.docName || state.doc?.filename || '');

    const payload = {
      typeId: t.id,
      typeName: t.name,
      typeCategory: t.category || '',
      typeCategoryLabel: t.category ? categoryMeta(t.category).label : '',
      typeEmoji: t.emoji,
      typeColor: t.color,
      docHash,
      docName,
      startPage: docOverride !== null ? null : timer.startPage,
      endPage: docOverride !== null ? null : timer.endPage,
      plannedSec: dateOverride ? durationSec : timer.plannedSec,
      durationSec: Math.max(60, Math.round(durationSec)),
      startedAt,
      endedAt,
      date: dateOverride || localDateKey(endedAt),
      status,
      note,
    };
    try {
      const res = await api('/api/pomodoro/sessions', {
        method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(payload),
      });
      if (res?.session) {
        sessions.unshift(res.session);
        sessions.sort((a, b) => b.endedAt - a.endedAt);
      }
    } catch (err) {
      Reader.toast(err.message || 'Could not save Pomodoro session.');
    }
    renderAll();
  }

  // ---------------------------------------------------------------- Analytics & Streaks
  function scopedSessions({ includeSelectedDay = false } = {}) {
    return sessions.filter((s) => {
      if (dashTypeFilter && s.typeId !== dashTypeFilter) return false;
      if (dashDocFilter && docKeyOf(s) !== dashDocFilter) return false;
      if (includeSelectedDay && selectedDay && s.date !== selectedDay) return false;
      return true;
    });
  }

  function computeStreaks(list) {
    const daySet = new Set(list.map((s) => s.date));
    if (!daySet.size) return { current: 0, longest: 0, activeDays: 0 };

    const sortedDays = [...daySet].sort();
    let longest = 1;
    let run = 1;
    for (let i = 1; i < sortedDays.length; i++) {
      const prev = parseDateKey(sortedDays[i - 1]);
      const cur = parseDateKey(sortedDays[i]);
      const diff = Math.round((cur - prev) / 86400000);
      if (diff === 1) {
        run += 1;
        if (run > longest) longest = run;
      } else if (diff > 1) {
        run = 1;
      }
    }

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayKey = localDateKey(today);
    const yest = new Date(today);
    yest.setDate(yest.getDate() - 1);
    const yestKey = localDateKey(yest);

    let current = 0;
    let cursor = null;
    if (daySet.has(todayKey)) cursor = new Date(today);
    else if (daySet.has(yestKey)) cursor = new Date(yest);
    while (cursor && daySet.has(localDateKey(cursor))) {
      current += 1;
      cursor.setDate(cursor.getDate() - 1);
    }
    return { current, longest, activeDays: daySet.size };
  }

  function todaySessions() {
    const today = localDateKey();
    return sessions.filter((s) => s.date === today);
  }

  function currentDocSessions() {
    if (!state.doc) return [];
    const hash = state.doc.hash;
    return sessions.filter((s) => s.docHash === hash || (!s.docHash && s.docName === state.doc.filename));
  }

  // ---------------------------------------------------------------- Toolbar Pill & Quick Popover
  function buildToolbarPill() {
    tb.emoji = h('span', { class: 'pomo-pill-emoji', text: '🍅' });
    tb.time = h('span', { class: 'pomo-pill-time', text: '25:00' });
    tb.mainBtn = h('button', {
      class: 'pomo-pill-main', type: 'button',
      title: 'Pomodoro timer controls (click for quick picker)',
      onclick: (e) => { e.stopPropagation(); toggleQuickPopover(); },
    }, tb.emoji, tb.time);

    tb.toggleBtn = h('button', {
      class: 'pomo-pill-play', type: 'button',
      title: 'Start Pomodoro timer', 'aria-label': 'Start Pomodoro timer',
      onclick: (e) => { e.stopPropagation(); toggleTimer(); },
    }, icon('play'));

    tb.dashBtn = h('button', {
      class: 'pomo-pill-dash', type: 'button',
      title: 'Open Pomodoro history & daily heatmap', 'aria-label': 'Open Pomodoro dashboard',
      onclick: (e) => { e.stopPropagation(); closeQuickPopover(); toggleDashboard(); },
    }, icon('chart'));

    tb.progress = h('span', { class: 'pomo-pill-bar' });
    tb.root = h('div', { class: 'pomo-pill', id: 'pomo-pill', role: 'group', 'aria-label': 'Pomodoro timer' },
      tb.mainBtn, tb.toggleBtn, tb.dashBtn, tb.progress);

    const anchor = $('#btn-notebook-board') || $('#btn-crop') || $('#btn-theme');
    if (anchor) anchor.before(tb.root);
    else $('.toolbar')?.append(tb.root);
  }

  function closeQuickPopover() {
    if (popoverCleanup) { popoverCleanup(); popoverCleanup = null; }
    if (popoverEl) { popoverEl.remove(); popoverEl = null; }
  }

  function toggleQuickPopover() {
    if (popoverEl) { closeQuickPopover(); return; }
    const t = activeType();
    const curMins = Math.max(1, Math.round(timer.plannedSec / 60));

    const typeChips = h('div', { class: 'pomo-pop-types' }, ...types.map((item) => h('button', {
      class: 'pomo-type-chip', type: 'button',
      'aria-pressed': String(item.id === t.id),
      style: `--pomo-c:${item.color}`,
      title: `${item.name} (${item.defaultMinutes}m · ${categoryMeta(item.category).label})`,
      onclick: () => {
        selectType(item.id);
        closeQuickPopover();
        toggleQuickPopover();
      },
    }, h('span', { class: 'pomo-chip-em', text: item.emoji }), h('span', { class: 'pomo-chip-name', text: item.name }))));

    const customInput = h('input', {
      class: 'pomo-mins-input', type: 'number', min: '1', max: '180', value: String(curMins),
      'aria-label': 'Minutes',
    });
    customInput.disabled = timer.running;
    customInput.addEventListener('change', () => {
      if (!timer.running) { setTimerDuration(customInput.value); renderAll(); }
    });

    const presetRow = h('div', { class: 'pomo-presets' },
      ...PRESET_MINS.map((m) => h('button', {
        class: 'pomo-preset', type: 'button', text: `${m}m`,
        'aria-pressed': String(!timer.running && curMins === m),
        onclick: () => {
          if (timer.running) return;
          setTimerDuration(m);
          customInput.value = String(m);
          renderAll();
          closeQuickPopover();
          toggleQuickPopover();
        },
      })),
      customInput);
    presetRow.querySelectorAll('button').forEach((b) => { b.disabled = timer.running; });

    const phaseRow = h('div', { class: 'pomo-phase-seg', role: 'group', 'aria-label': 'Timer phase' },
      h('button', {
        class: 'pomo-phase-btn', type: 'button', text: 'Focus',
        'aria-pressed': String(timer.phase === 'focus'),
        onclick: () => { switchPhase('focus'); closeQuickPopover(); toggleQuickPopover(); },
      }),
      h('button', {
        class: 'pomo-phase-btn', type: 'button', text: 'Break',
        'aria-pressed': String(timer.phase === 'break'),
        onclick: () => { switchPhase('break'); closeQuickPopover(); toggleQuickPopover(); },
      }));
    phaseRow.querySelectorAll('button').forEach((b) => { b.disabled = timer.running; });

    const startBtn = h('button', {
      class: 'btn primary', type: 'button',
      onclick: () => { toggleTimer(); closeQuickPopover(); },
    }, icon(timer.running ? 'pause' : 'play'), h('span', { text: timer.running ? 'Pause' : 'Start' }));

    const resetBtn = h('button', {
      class: 'btn', type: 'button',
      onclick: () => { closeQuickPopover(); resetOrStopTimer(); },
    }, icon('reset'), h('span', { text: timer.startedAt ? 'Stop' : 'Reset' }));

    const manageBtn = h('button', {
      class: 'btn ghost', type: 'button', text: 'Types & Categories',
      onclick: () => { closeQuickPopover(); openTypesModal(); },
    });

    const dashBtn = h('button', {
      class: 'btn ghost', type: 'button', text: 'History & Heatmap',
      onclick: () => { closeQuickPopover(); openDashboard(); },
    });

    const todayList = todaySessions();
    const todayMins = Math.round(todayList.reduce((acc, s) => acc + s.durationSec, 0) / 60);

    popoverEl = h('div', { class: 'pomo-popover', role: 'dialog', 'aria-label': 'Pomodoro quick controls' },
      h('div', { class: 'pomo-pop-head' },
        h('span', { class: 'pomo-pop-title', text: `${t.emoji} ${t.name}` }),
        phaseRow),
      h('div', { class: 'pomo-pop-doc', text: state.doc ? `Reading: ${state.doc.filename} (p. ${state.page})` : 'No PDF open — session logs as General reading' }),
      h('div', { class: 'pomo-pop-label', text: 'Choose Pomo topic' }),
      typeChips,
      h('div', { class: 'pomo-pop-label', text: 'Timer duration (minutes)' }),
      presetRow,
      h('div', { class: 'pomo-pop-actions' }, startBtn, resetBtn, h('span', { class: 'spacer' }), manageBtn),
      h('div', { class: 'pomo-pop-foot' },
        h('span', { text: `Today: ${todayList.length}/${prefs.dailyGoal} pomos · ${todayMins}m` }),
        dashBtn));

    document.body.append(popoverEl);
    const ar = tb.root.getBoundingClientRect();
    const pr = popoverEl.getBoundingClientRect();
    const left = clamp(ar.right - pr.width, 10, window.innerWidth - pr.width - 10);
    const top = Math.min(ar.bottom + 8, window.innerHeight - pr.height - 10);
    popoverEl.style.left = `${Math.round(left)}px`;
    popoverEl.style.top = `${Math.round(Math.max(10, top))}px`;

    const onDown = (e) => {
      if (popoverEl && !popoverEl.contains(e.target) && !tb.root.contains(e.target)) closeQuickPopover();
    };
    const onKey = (e) => { if (e.key === 'Escape') closeQuickPopover(); };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    popoverCleanup = () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }

  // ---------------------------------------------------------------- Sidebar Tab UI
  function buildSidebarTab() {
    Reader.addTab({
      id: TAB_ID,
      title: 'Pomodoro',
      init(panel) {
        sb.panel = panel;

        sb.openDashBtn = h('button', {
          class: 'btn primary pomo-open-dash-btn', type: 'button',
          title: 'Open Pomodoro history and GitHub-style daily heatmap in the main window',
          onclick: toggleDashboard,
        }, icon('chart'), h('span', { text: 'History & Heatmap' }));

        // SVG progress ring
        const svgNS = 'http://www.w3.org/2000/svg';
        const ringSvg = document.createElementNS(svgNS, 'svg');
        ringSvg.setAttribute('viewBox', '0 0 140 140');
        ringSvg.setAttribute('class', 'pomo-ring-svg');
        const bgCircle = document.createElementNS(svgNS, 'circle');
        bgCircle.setAttribute('cx', '70'); bgCircle.setAttribute('cy', '70'); bgCircle.setAttribute('r', '60');
        bgCircle.setAttribute('class', 'pomo-ring-bg');
        sb.ringFg = document.createElementNS(svgNS, 'circle');
        sb.ringFg.setAttribute('cx', '70'); sb.ringFg.setAttribute('cy', '70'); sb.ringFg.setAttribute('r', '60');
        sb.ringFg.setAttribute('class', 'pomo-ring-fg');
        sb.ringFg.setAttribute('stroke-dasharray', String(2 * Math.PI * 60));
        sb.ringFg.setAttribute('stroke-dashoffset', '0');
        ringSvg.append(bgCircle, sb.ringFg);

        sb.ringEmoji = h('div', { class: 'pomo-ring-emoji', text: '🍅' });
        sb.ringTime = h('div', { class: 'pomo-ring-time', text: '25:00' });
        sb.ringPhase = h('div', { class: 'pomo-ring-phase', text: 'Focus' });

        sb.ringWrap = h('div', { class: 'pomo-ring-wrap' },
          ringSvg,
          h('div', { class: 'pomo-ring-center' }, sb.ringEmoji, sb.ringTime, sb.ringPhase));

        sb.phaseFocus = h('button', {
          class: 'pomo-phase-btn', type: 'button', text: 'Focus', 'aria-pressed': 'true',
          onclick: () => switchPhase('focus'),
        });
        sb.phaseBreak = h('button', {
          class: 'pomo-phase-btn', type: 'button', text: 'Break', 'aria-pressed': 'false',
          onclick: () => switchPhase('break'),
        });

        sb.playBtn = h('button', { class: 'btn primary pomo-play-btn', type: 'button', onclick: toggleTimer },
          icon('play'), h('span', { text: 'Start' }));
        sb.resetBtn = h('button', { class: 'btn', type: 'button', title: 'Stop or reset timer', onclick: resetOrStopTimer },
          icon('reset'), h('span', { text: 'Reset' }));
        sb.chimeBtn = h('button', {
          class: 'icon-btn', type: 'button', title: 'Toggle completion chime', 'aria-label': 'Toggle completion chime',
          onclick: () => { savePrefs({ chime: !prefs.chime }); renderAll(); },
        }, icon('volume'));

        sb.docContext = h('div', { class: 'pomo-doc-ctx' });

        // Topic / Pomo Type picker
        sb.typeGrid = h('div', { class: 'pomo-type-grid' });
        const manageTypesBtn = h('button', {
          class: 'btn ghost pomo-sm-btn', type: 'button', text: 'Customize',
          onclick: () => openTypesModal(),
        });

        // Duration presets + custom minutes
        sb.customMins = h('input', {
          class: 'pomo-mins-input', type: 'number', min: '1', max: '180', value: '25',
          title: 'Custom focus duration (minutes)', 'aria-label': 'Custom minutes',
        });
        sb.customMins.addEventListener('change', () => {
          if (!timer.running) { setTimerDuration(sb.customMins.value); renderAll(); }
        });
        sb.presetBtns = PRESET_MINS.map((m) => h('button', {
          class: 'pomo-preset', type: 'button', text: `${m}m`,
          onclick: () => { if (!timer.running) { setTimerDuration(m); renderAll(); } },
        }));

        // Today's basket
        sb.todayMeta = h('span', { class: 'pomo-basket-meta' });
        sb.todayBarFill = h('div', { class: 'pomo-goal-fill' });
        sb.todayBasket = h('div', { class: 'pomo-basket' });

        // Active document summary card
        sb.docStats = h('div', { class: 'pomo-doc-summary' });

        panel.append(
          h('div', { class: 'pomo-sb-top' }, sb.openDashBtn),
          h('div', { class: 'pomo-card pomo-timer-card' },
            h('div', { class: 'pomo-card-head' },
              h('div', { class: 'pomo-phase-seg', role: 'group', 'aria-label': 'Phase' }, sb.phaseFocus, sb.phaseBreak),
              sb.chimeBtn),
            sb.ringWrap,
            sb.docContext,
            h('div', { class: 'pomo-controls' }, sb.playBtn, sb.resetBtn)),
          h('div', { class: 'pomo-card' },
            h('div', { class: 'pomo-card-head' },
              h('h3', { class: 'pomo-sec-title', text: 'Pomo Topic' }),
              manageTypesBtn),
            sb.typeGrid),
          h('div', { class: 'pomo-card' },
            h('div', { class: 'pomo-card-head' },
              h('h3', { class: 'pomo-sec-title', text: 'Timer Length' }),
              h('span', { class: 'pomo-mins-unit', text: 'min' })),
            h('div', { class: 'pomo-presets' }, ...sb.presetBtns, sb.customMins)),
          h('div', { class: 'pomo-card' },
            h('div', { class: 'pomo-card-head' },
              h('h3', { class: 'pomo-sec-title', text: "Today's Basket" }),
              sb.todayMeta),
            h('div', { class: 'pomo-goal-track' }, sb.todayBarFill),
            sb.todayBasket),
          sb.docStats);
      },
      onShow() { renderSidebar(); },
    });
  }

  function renderTimerDisplays() {
    const t = activeType();
    const timeStr = formatMMSS(timer.remainingMs);
    const totalMs = Math.max(1000, timer.plannedSec * 1000);
    const pct = clamp(1 - timer.remainingMs / totalMs, 0, 1);
    const ringColor = timer.phase === 'break' ? '#2f9e5b' : t.color;

    if (tb.root) {
      tb.root.style.setProperty('--pomo-c', ringColor);
      tb.root.classList.toggle('is-running', timer.running);
      tb.root.classList.toggle('is-break', timer.phase === 'break');
      tb.emoji.textContent = timer.phase === 'break' ? '☕' : t.emoji;
      tb.time.textContent = timeStr;
      tb.progress.style.width = `${(pct * 100).toFixed(1)}%`;
      tb.toggleBtn.replaceChildren(icon(timer.running ? 'pause' : 'play'));
      tb.toggleBtn.title = timer.running ? 'Pause Pomodoro' : 'Start Pomodoro';
      tb.toggleBtn.setAttribute('aria-label', tb.toggleBtn.title);
    }

    if (sb.ringWrap) {
      sb.ringWrap.style.setProperty('--pomo-c', ringColor);
      sb.ringEmoji.textContent = timer.phase === 'break' ? '☕' : t.emoji;
      sb.ringTime.textContent = timeStr;
      sb.ringPhase.textContent = timer.phase === 'break'
        ? (timer.running ? 'Break · Running' : 'Break')
        : (timer.running ? `${t.name} · Focusing` : t.name);
      const circ = 2 * Math.PI * 60;
      sb.ringFg.setAttribute('stroke-dashoffset', String(circ * (1 - pct)));
    }
  }

  function renderSidebar() {
    if (!sb.panel) return;
    renderTimerDisplays();

    const t = activeType();
    const curMins = Math.max(1, Math.round(timer.plannedSec / 60));

    sb.phaseFocus.setAttribute('aria-pressed', String(timer.phase === 'focus'));
    sb.phaseBreak.setAttribute('aria-pressed', String(timer.phase === 'break'));
    sb.phaseFocus.disabled = timer.running;
    sb.phaseBreak.disabled = timer.running;

    sb.playBtn.replaceChildren(icon(timer.running ? 'pause' : 'play'), h('span', { text: timer.running ? 'Pause' : (timer.startedAt ? 'Resume' : 'Start') }));
    sb.resetBtn.replaceChildren(icon('reset'), h('span', { text: timer.startedAt ? 'Stop' : 'Reset' }));
    sb.chimeBtn.replaceChildren(icon(prefs.chime ? 'volume' : 'volumeOff'));
    sb.chimeBtn.title = prefs.chime ? 'Completion chime: on' : 'Completion chime: muted';
    sb.chimeBtn.setAttribute('aria-pressed', String(prefs.chime));

    if (state.doc) {
      const pgInfo = timer.startedAt && timer.startPage && timer.endPage && timer.startPage !== timer.endPage
        ? `p. ${Math.min(timer.startPage, timer.endPage)}–${Math.max(timer.startPage, timer.endPage)}`
        : `p. ${state.page}`;
      sb.docContext.replaceChildren(
        h('span', { class: 'pomo-doc-pill', title: state.doc.filename, text: `📄 ${state.doc.filename}` }),
        h('span', { class: 'pomo-doc-pg', text: pgInfo }));
    } else {
      sb.docContext.replaceChildren(h('span', { class: 'hint', text: 'Open a PDF to attach sessions automatically.' }));
    }

    sb.typeGrid.replaceChildren(...types.map((item) => h('button', {
      class: 'pomo-type-chip', type: 'button',
      'aria-pressed': String(item.id === t.id),
      style: `--pomo-c:${item.color}`,
      title: `${item.name} · ${categoryMeta(item.category).label} (${item.defaultMinutes}m / ${item.breakMinutes}m break)`,
      onclick: () => selectType(item.id),
    },
      h('span', { class: 'pomo-chip-em', text: item.emoji }),
      h('span', { class: 'pomo-chip-name', text: item.name }),
      h('span', { class: 'pomo-chip-dur', text: `${item.defaultMinutes}m` }))));

    sb.customMins.value = String(curMins);
    sb.customMins.disabled = timer.running;
    sb.presetBtns.forEach((btn, i) => {
      btn.setAttribute('aria-pressed', String(!timer.running && curMins === PRESET_MINS[i]));
      btn.disabled = timer.running;
    });

    // Today's basket
    const todayList = todaySessions();
    const todaySec = todayList.reduce((sum, s) => sum + s.durationSec, 0);
    const goal = Math.max(1, prefs.dailyGoal || 4);
    sb.todayMeta.textContent = `${todayList.length} / ${goal} · ${formatDuration(todaySec)}`;
    sb.todayBarFill.style.width = `${Math.min(100, Math.round((todayList.length / goal) * 100))}%`;

    if (todayList.length) {
      sb.todayBasket.replaceChildren(...todayList.slice().reverse().map((s) => h('span', {
        class: 'pomo-basket-item',
        style: `--pomo-c:${s.typeColor}`,
        title: `${s.typeName} · ${Math.round(s.durationSec / 60)}m${s.docName ? ` · ${s.docName}` : ''}`,
        text: s.typeEmoji,
      })));
    } else {
      sb.todayBasket.replaceChildren(h('span', { class: 'hint', text: 'No pomos collected today yet.' }));
    }

    // Current document summary
    if (state.doc) {
      const dList = currentDocSessions();
      const dSec = dList.reduce((sum, s) => sum + s.durationSec, 0);
      sb.docStats.hidden = false;
      sb.docStats.replaceChildren(
        h('div', { class: 'pomo-card' },
          h('div', { class: 'pomo-card-head' },
            h('h3', { class: 'pomo-sec-title', text: 'This PDF' }),
            h('span', { class: 'pomo-basket-meta', text: `${dList.length} ${dList.length === 1 ? 'pomo' : 'pomos'} · ${formatDuration(dSec)}` })),
          dList.length
            ? h('div', { class: 'pomo-basket' }, ...dList.slice(0, 18).map((s) => h('span', {
              class: 'pomo-basket-item', style: `--pomo-c:${s.typeColor}`,
              title: `${s.date} · ${s.typeName} (${Math.round(s.durationSec / 60)}m)`,
              text: s.typeEmoji,
            })))
            : h('span', { class: 'hint', text: 'Start a timer while reading to track this PDF.' }),
          dList.length
            ? h('button', {
              class: 'btn ghost pomo-doc-inspect-btn', type: 'button', text: 'View document history →',
              onclick: () => {
                dashView = 'docs';
                dashDocFilter = state.doc.hash ? `h:${state.doc.hash}` : `n:${state.doc.filename}`;
                expandedGroups.add(dashDocFilter);
                openDashboard();
              },
            })
            : ''));
    } else {
      sb.docStats.hidden = true;
      sb.docStats.replaceChildren();
    }

    Reader.setTabTitle(TAB_ID, todayList.length ? `Pomodoro (${todayList.length})` : 'Pomodoro');
  }

  // ---------------------------------------------------------------- Main-Window Dashboard
  function syncDashOverlay() {
    if (!dash.root || dash.root.hidden) return;
    const v = $('#viewer').getBoundingClientRect();
    const m = $('.main').getBoundingClientRect();
    dash.root.style.left = `${v.left - m.left}px`;
    dash.root.style.top = `${v.top - m.top}px`;
    dash.root.style.width = `${v.width}px`;
    dash.root.style.height = `${v.height}px`;
  }

  function buildDashboard() {
    const backBtn = h('button', {
      class: 'fv-btn fv-back', type: 'button', title: 'Close Pomodoro dashboard (Esc)',
      onclick: closeDashboard,
    }, icon('back'), h('span', { text: 'Back' }));

    const manageBtn = h('button', {
      class: 'btn', type: 'button', text: 'Types & Categories',
      onclick: () => openTypesModal(),
    });
    const manualBtn = h('button', {
      class: 'btn primary', type: 'button',
      onclick: () => openManualSessionModal(),
    }, icon('plus'), h('span', { text: 'Log session' }));

    const exportBtn = h('button', {
      class: 'btn ghost', type: 'button', title: 'Export reading history as CSV',
      onclick: () => {
        const a = h('a', { href: '/api/pomodoro/export.csv', download: '', hidden: '' });
        document.body.append(a); a.click(); a.remove();
      },
    }, icon('download'), h('span', { text: 'CSV' }));

    dash.bar = h('div', { class: 'pomo-dash-bar', role: 'toolbar', 'aria-label': 'Pomodoro dashboard controls' },
      backBtn,
      h('h2', { class: 'pomo-dash-title', text: 'Pomodoro Tracker' }),
      h('span', { class: 'spacer' }),
      manageBtn, exportBtn, manualBtn);

    dash.kpis = h('div', { class: 'pomo-kpi-grid' });

    // Heatmap section
    dash.hmTitle = h('h3', { class: 'pomo-panel-title', text: 'Daily Reading Activity' });
    dash.hmYearSel = h('select', { class: 'pomo-hm-select', 'aria-label': 'Heatmap timeframe' });
    dash.hmYearSel.addEventListener('change', () => { heatmapYear = dash.hmYearSel.value; renderDashboard(); });

    dash.hmTypeSel = h('select', { class: 'pomo-hm-select', 'aria-label': 'Filter by Pomo type' });
    dash.hmTypeSel.addEventListener('change', () => { dashTypeFilter = dash.hmTypeSel.value; renderDashboard(); });

    dash.hmDocSel = h('select', { class: 'pomo-hm-select pomo-hm-doc-select', 'aria-label': 'Filter by document' });
    dash.hmDocSel.addEventListener('change', () => { dashDocFilter = dash.hmDocSel.value; renderDashboard(); });

    dash.hmMetricCount = h('button', {
      class: 'pomo-phase-btn', type: 'button', text: 'Pomos', 'aria-pressed': 'true',
      onclick: () => { heatmapMetric = 'count'; renderDashboard(); },
    });
    dash.hmMetricMins = h('button', {
      class: 'pomo-phase-btn', type: 'button', text: 'Minutes', 'aria-pressed': 'false',
      onclick: () => { heatmapMetric = 'minutes'; renderDashboard(); },
    });

    dash.hmActiveFilter = h('div', { class: 'pomo-active-filters' });
    dash.hmGridWrap = h('div', { class: 'pomo-hm-scroll' });
    dash.hmLegend = h('div', { class: 'pomo-hm-legend' });

    const hmCard = h('section', { class: 'pomo-dash-card pomo-hm-card', 'aria-label': 'Reading heatmap' },
      h('div', { class: 'pomo-hm-head' },
        dash.hmTitle,
        h('span', { class: 'spacer' }),
        dash.hmTypeSel,
        dash.hmDocSel,
        dash.hmYearSel,
        h('div', { class: 'pomo-phase-seg', role: 'group', 'aria-label': 'Heatmap metric' }, dash.hmMetricCount, dash.hmMetricMins)),
      dash.hmActiveFilter,
      dash.hmGridWrap,
      dash.hmLegend);

    // Breakdown tabs
    dash.tabTypes = h('button', {
      class: 'pomo-view-tab', type: 'button', role: 'tab', 'aria-selected': 'true', text: 'By Pomo Type',
      onclick: () => { dashView = 'types'; renderDashboard(); },
    });
    dash.tabDocs = h('button', {
      class: 'pomo-view-tab', type: 'button', role: 'tab', 'aria-selected': 'false', text: 'Per Document',
      onclick: () => { dashView = 'docs'; renderDashboard(); },
    });
    dash.tabTimeline = h('button', {
      class: 'pomo-view-tab', type: 'button', role: 'tab', 'aria-selected': 'false', text: 'Timeline',
      onclick: () => { dashView = 'timeline'; renderDashboard(); },
    });

    dash.viewControls = h('div', { class: 'pomo-view-controls' });
    dash.viewBody = h('div', { class: 'pomo-view-body' });

    const historySection = h('section', { class: 'pomo-dash-card pomo-history-card', 'aria-label': 'Reading history breakdown' },
      h('div', { class: 'pomo-history-head' },
        h('div', { class: 'pomo-view-tabs', role: 'tablist' }, dash.tabTypes, dash.tabDocs, dash.tabTimeline),
        dash.viewControls),
      dash.viewBody);

    dash.scroll = h('div', { class: 'pomo-dash-scroll', tabindex: '-1' }, dash.kpis, hmCard, historySection);
    dash.root = h('section', {
      class: 'pomo-dashboard', id: 'pomo-dashboard', 'aria-label': 'Pomodoro dashboard', hidden: '',
    }, dash.bar, dash.scroll);

    $('.main').append(dash.root);
    new ResizeObserver(syncDashOverlay).observe($('#viewer'));
    window.addEventListener('resize', syncDashOverlay);
  }

  function openDashboard() {
    if (Reader.focus?.crop) Reader.focus.close?.();
    if (Reader.notebook?.isBoardOpen?.()) Reader.notebook.closeBoard();
    dashOpen = true;
    document.body.classList.add('pomo-open');
    dash.root.hidden = false;
    syncDashOverlay();
    syncDashButtons();
    renderDashboard();
    dash.scroll.focus({ preventScroll: true });
  }

  function closeDashboard() {
    if (!dashOpen) return;
    hideHeatmapTip();
    dashOpen = false;
    dash.root.hidden = true;
    document.body.classList.remove('pomo-open');
    syncDashButtons();
    $('#viewer')?.focus({ preventScroll: true });
  }

  function toggleDashboard() {
    if (dashOpen) closeDashboard();
    else openDashboard();
  }

  function syncDashButtons() {
    if (tb.dashBtn) {
      tb.dashBtn.classList.toggle('active', dashOpen);
      tb.dashBtn.setAttribute('aria-pressed', String(dashOpen));
    }
    if (sb.openDashBtn) {
      sb.openDashBtn.replaceChildren(
        icon('chart'),
        h('span', { text: dashOpen ? 'Close Dashboard' : 'History & Heatmap' }),
      );
      sb.openDashBtn.setAttribute('aria-pressed', String(dashOpen));
    }
  }

  // ---------------------------------------------------------------- GitHub-Style Heatmap Renderer
  function showHeatmapTip(cell, dayData) {
    hideHeatmapTip();
    const basket = dayData.emojis.slice(0, 12).join(' ') + (dayData.emojis.length > 12 ? ` +${dayData.emojis.length - 12}` : '');
    const docs = [...dayData.docs].slice(0, 3);
    hmTipEl = h('div', { class: 'pomo-hm-tip', role: 'tooltip' },
      h('div', { class: 'pomo-hm-tip-date', text: formatPrettyDate(dayData.date) }),
      dayData.count
        ? h('div', { class: 'pomo-hm-tip-stat', text: `${dayData.count} ${dayData.count === 1 ? 'pomo' : 'pomos'} · ${formatDuration(dayData.sec)}` })
        : h('div', { class: 'pomo-hm-tip-stat muted', text: 'No reading sessions' }),
      basket ? h('div', { class: 'pomo-hm-tip-basket', text: basket }) : '',
      docs.length ? h('div', { class: 'pomo-hm-tip-docs', text: docs.join(' · ') }) : '');
    document.body.append(hmTipEl);
    const cr = cell.getBoundingClientRect();
    const tr = hmTipEl.getBoundingClientRect();
    let left = cr.left + cr.width / 2 - tr.width / 2;
    left = clamp(left, 8, window.innerWidth - tr.width - 8);
    let top = cr.top - tr.height - 8;
    if (top < 8) top = cr.bottom + 8;
    hmTipEl.style.left = `${Math.round(left)}px`;
    hmTipEl.style.top = `${Math.round(top)}px`;
  }

  function hideHeatmapTip() {
    if (hmTipEl) { hmTipEl.remove(); hmTipEl = null; }
  }

  function renderHeatmap(list) {
    // Build day aggregation map
    const byDay = new Map();
    for (const s of list) {
      let d = byDay.get(s.date);
      if (!d) { d = { date: s.date, count: 0, sec: 0, emojis: [], docs: new Set() }; byDay.set(s.date, d); }
      d.count += 1;
      d.sec += s.durationSec;
      d.emojis.push(s.typeEmoji);
      if (s.docName) d.docs.add(s.docName);
    }

    // Determine date range
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    let rangeStart, rangeEnd;
    if (heatmapYear === 'rolling') {
      rangeEnd = new Date(today);
      rangeStart = new Date(today);
      rangeStart.setDate(rangeStart.getDate() - 364);
    } else {
      const y = Number(heatmapYear) || today.getFullYear();
      rangeStart = new Date(y, 0, 1);
      rangeEnd = new Date(y, 11, 31);
    }

    // Align grid start to Sunday on or before rangeStart
    const gridStart = new Date(rangeStart);
    gridStart.setDate(gridStart.getDate() - gridStart.getDay());
    // Align grid end to Saturday on or after rangeEnd
    const gridEnd = new Date(rangeEnd);
    gridEnd.setDate(gridEnd.getDate() + (6 - gridEnd.getDay()));

    // Compute dynamic thresholds from non-zero values in the range
    const vals = [];
    let rangeTotalPomos = 0;
    let rangeTotalSec = 0;
    const cursorTmp = new Date(rangeStart);
    while (cursorTmp <= rangeEnd) {
      const k = localDateKey(cursorTmp);
      const d = byDay.get(k);
      if (d) {
        rangeTotalPomos += d.count;
        rangeTotalSec += d.sec;
        vals.push(heatmapMetric === 'minutes' ? Math.round(d.sec / 60) : d.count);
      }
      cursorTmp.setDate(cursorTmp.getDate() + 1);
    }
    const maxVal = vals.length ? Math.max(...vals) : 0;
    const levelFor = (v) => {
      if (!v || maxVal <= 0) return 0;
      if (heatmapMetric === 'count' && maxVal <= 4) return clamp(v, 1, 4);
      const ratio = v / maxVal;
      if (ratio <= 0.25) return 1;
      if (ratio <= 0.5) return 2;
      if (ratio <= 0.75) return 3;
      return 4;
    };

    // Build week columns
    const weeks = [];
    const monthLabels = [];
    const cur = new Date(gridStart);
    let colIdx = 0;
    let lastMonth = -1;
    while (cur <= gridEnd) {
      const days = [];
      let monthTagged = false;
      for (let dow = 0; dow < 7; dow++) {
        const inRange = cur >= rangeStart && cur <= rangeEnd;
        const key = localDateKey(cur);
        if (inRange && !monthTagged && cur.getMonth() !== lastMonth && (cur.getDate() <= 7 || colIdx === 0)) {
          monthLabels.push({ col: colIdx, label: MONTH_SHORT[cur.getMonth()] });
          lastMonth = cur.getMonth();
          monthTagged = true;
        }
        const entry = byDay.get(key) || { date: key, count: 0, sec: 0, emojis: [], docs: new Set() };
        const metricVal = heatmapMetric === 'minutes' ? Math.round(entry.sec / 60) : entry.count;
        days.push({ inRange, key, entry, lvl: inRange ? levelFor(metricVal) : -1 });
        cur.setDate(cur.getDate() + 1);
      }
      weeks.push(days);
      colIdx += 1;
    }

    // Topic color tint when filtered to a single Pomo Type
    const filteredType = dashTypeFilter ? types.find((t) => t.id === dashTypeFilter) : null;
    if (filteredType) {
      dash.hmGridWrap.style.setProperty('--hm-accent', filteredType.color);
      dash.hmLegend.style.setProperty('--hm-accent', filteredType.color);
      dash.hmGridWrap.classList.add('is-tinted');
      dash.hmLegend.classList.add('is-tinted');
    } else {
      dash.hmGridWrap.style.removeProperty('--hm-accent');
      dash.hmLegend.style.removeProperty('--hm-accent');
      dash.hmGridWrap.classList.remove('is-tinted');
      dash.hmLegend.classList.remove('is-tinted');
    }

    const periodLabel = heatmapYear === 'rolling' ? 'the last 12 months' : heatmapYear;
    dash.hmTitle.textContent = `${rangeTotalPomos} ${rangeTotalPomos === 1 ? 'pomo' : 'pomos'} (${formatDuration(rangeTotalSec)}) in ${periodLabel}`;

    const monthRow = h('div', { class: 'pomo-hm-months', style: `--weeks:${weeks.length}` });
    for (const m of monthLabels) {
      monthRow.append(h('span', { class: 'pomo-hm-month', style: `grid-column:${m.col + 1}`, text: m.label }));
    }

    const dayAxis = h('div', { class: 'pomo-hm-weekdays' },
      h('span', { text: '' }),
      h('span', { text: 'Mon' }),
      h('span', { text: '' }),
      h('span', { text: 'Wed' }),
      h('span', { text: '' }),
      h('span', { text: 'Fri' }),
      h('span', { text: '' }));

    const todayKey = localDateKey();
    const cellsGrid = h('div', { class: 'pomo-hm-cells', style: `--weeks:${weeks.length}` });
    for (const wk of weeks) {
      const colEl = h('div', { class: 'pomo-hm-col' });
      for (const cellData of wk) {
        if (!cellData.inRange) {
          colEl.append(h('span', { class: 'pomo-hm-cell is-pad', 'aria-hidden': 'true' }));
          continue;
        }
        const isSel = selectedDay === cellData.key;
        const isToday = cellData.key === todayKey;
        const btn = h('button', {
          class: `pomo-hm-cell${isSel ? ' is-selected' : ''}${isToday ? ' is-today' : ''}`,
          type: 'button',
          'data-lvl': String(cellData.lvl),
          'aria-label': `${formatPrettyDate(cellData.key)}: ${cellData.entry.count} pomos, ${formatDuration(cellData.entry.sec)}`,
          'aria-pressed': String(isSel),
          onmouseenter: () => showHeatmapTip(btn, cellData.entry),
          onfocus: () => showHeatmapTip(btn, cellData.entry),
          onmouseleave: hideHeatmapTip,
          onblur: hideHeatmapTip,
          onclick: () => {
            selectedDay = selectedDay === cellData.key ? '' : cellData.key;
            hideHeatmapTip();
            renderDashboard();
          },
        });
        colEl.append(btn);
      }
      cellsGrid.append(colEl);
    }

    dash.hmGridWrap.replaceChildren(
      h('div', { class: 'pomo-hm-board' },
        h('div', { class: 'pomo-hm-corner' }),
        monthRow,
        dayAxis,
        cellsGrid));

    dash.hmLegend.replaceChildren(
      h('span', { class: 'hint', text: 'Click any square to filter history to that day.' }),
      h('span', { class: 'spacer' }),
      h('span', { class: 'pomo-hm-leg-lbl', text: 'Less' }),
      ...[0, 1, 2, 3, 4].map((lvl) => h('span', { class: 'pomo-hm-cell is-legend', 'data-lvl': String(lvl) })),
      h('span', { class: 'pomo-hm-leg-lbl', text: 'More' }));
  }

  // ---------------------------------------------------------------- Dashboard History Views
  function renderSessionRow(s, { showType = true, showDoc = true } = {}) {
    const canJump = Boolean(state.doc && ((s.docHash && state.doc.hash === s.docHash) || (!s.docHash && s.docName === state.doc.filename)));
    const pageStr = s.startPage
      ? (s.endPage && s.endPage !== s.startPage ? `p. ${Math.min(s.startPage, s.endPage)}–${Math.max(s.startPage, s.endPage)}` : `p. ${s.startPage}`)
      : '';

    const docEl = showDoc && s.docName
      ? (canJump && s.startPage
        ? h('button', {
          class: 'pomo-ses-doc is-link', type: 'button',
          title: `Jump to page ${s.endPage || s.startPage} in ${s.docName}`,
          onclick: () => { closeDashboard(); Reader.goTo(s.endPage || s.startPage); },
          text: `${s.docName}${pageStr ? ` · ${pageStr}` : ''}`,
        })
        : h('span', { class: 'pomo-ses-doc', text: `${s.docName}${pageStr ? ` · ${pageStr}` : ''}` }))
      : (pageStr && canJump
        ? h('button', {
          class: 'pomo-ses-doc is-link', type: 'button',
          title: `Jump to page ${s.endPage || s.startPage}`,
          onclick: () => { closeDashboard(); Reader.goTo(s.endPage || s.startPage); },
          text: pageStr,
        })
        : (pageStr ? h('span', { class: 'pomo-ses-doc', text: pageStr }) : ''));

    const statusBadge = s.status !== 'completed'
      ? h('span', { class: `pomo-badge is-${s.status}`, text: s.status })
      : '';

    const noteBtn = h('button', {
      class: 'btn ghost pomo-xs-btn', type: 'button', title: 'Add or edit session note',
      text: s.note ? 'Edit note' : '+ Note',
      onclick: async () => {
        const next = await Reader.prompt('Session note:', s.note || '', {
          title: `${s.typeEmoji} ${s.typeName} (${s.date})`,
          placeholder: 'What did you read or learn?', confirmText: 'Save',
        });
        if (next === null) return;
        try {
          const res = await api(`/api/pomodoro/sessions/${encodeURIComponent(s.id)}`, {
            method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify({ note: next }),
          });
          if (res?.session) {
            const idx = sessions.findIndex((x) => x.id === s.id);
            if (idx >= 0) sessions[idx] = res.session;
          }
          renderAll();
        } catch (err) { Reader.toast(err.message || 'Could not update session.'); }
      },
    });

    const delBtn = h('button', {
      class: 'btn ghost danger pomo-xs-btn', type: 'button', title: 'Delete session', text: 'Delete',
      onclick: async () => {
        if (!await Reader.confirm(`Delete this ${Math.round(s.durationSec / 60)}m “${s.typeName}” session from ${s.date}?`, {
          title: 'Delete session', confirmText: 'Delete', danger: true,
        })) return;
        try {
          await api(`/api/pomodoro/sessions/${encodeURIComponent(s.id)}`, { method: 'DELETE' });
          sessions = sessions.filter((x) => x.id !== s.id);
          renderAll();
        } catch (err) { Reader.toast(err.message || 'Could not delete session.'); }
      },
    });

    return h('div', { class: 'pomo-ses-row', style: `--pomo-c:${s.typeColor}` },
      showType ? h('span', { class: 'pomo-ses-type', title: s.typeCategory ? `${s.typeName} (${categoryMeta(s.typeCategory, s.typeCategoryLabel).label})` : s.typeName },
        h('span', { class: 'pomo-ses-em', text: s.typeEmoji }),
        h('span', { class: 'pomo-ses-tname', text: s.typeName })) : h('span', { class: 'pomo-ses-em', text: s.typeEmoji }),
      h('div', { class: 'pomo-ses-main' },
        h('div', { class: 'pomo-ses-top' },
          h('span', { class: 'pomo-ses-time', text: `${s.date} · ${formatTimeOfDay(s.startedAt)}` }),
          h('span', { class: 'pomo-ses-dur', text: `${Math.round(s.durationSec / 60)} min` }),
          statusBadge,
          docEl),
        s.note ? h('p', { class: 'pomo-ses-note', dir: 'auto', text: s.note }) : ''),
      h('div', { class: 'pomo-ses-actions' }, noteBtn, delBtn));
  }

  function renderByTypeView(list) {
    // Dynamic category filter bar (based on user's actual categories + any categories in history)
    const catBtns = [{ id: 'all', label: 'All', icon: '✨' }];
    const seenCats = new Set(['all']);
    for (const c of categories) {
      if (!seenCats.has(c.id)) {
        seenCats.add(c.id);
        catBtns.push({ id: c.id, label: c.label, icon: c.icon });
      }
    }
    let hasUncat = false;
    for (const s of list) {
      if (!s.typeCategory) { hasUncat = true; continue; }
      if (!seenCats.has(s.typeCategory)) {
        seenCats.add(s.typeCategory);
        catBtns.push({ id: s.typeCategory, label: s.typeCategoryLabel || s.typeCategory, icon: '🏷️' });
      }
    }
    if (hasUncat) catBtns.push({ id: '__none__', label: 'Uncategorized', icon: '🏷️' });
    if (!catBtns.some((c) => c.id === dashCatFilter)) dashCatFilter = 'all';

    if (catBtns.length > 2) {
      dash.viewControls.replaceChildren(
        h('div', { class: 'pomo-cat-pills', role: 'group', 'aria-label': 'Filter by category' },
          ...catBtns.map((c) => h('button', {
            class: 'pomo-cat-pill', type: 'button',
            'aria-pressed': String(dashCatFilter === c.id),
            onclick: () => { dashCatFilter = c.id; renderDashboard(); },
          }, h('span', { text: c.icon }), h('span', { text: c.label })))));
    } else {
      dash.viewControls.replaceChildren();
    }

    const filtered = dashCatFilter === 'all'
      ? list
      : dashCatFilter === '__none__'
        ? list.filter((s) => !s.typeCategory)
        : list.filter((s) => s.typeCategory === dashCatFilter);
    if (!filtered.length) {
      dash.viewBody.replaceChildren(h('div', { class: 'pomo-empty' },
        h('p', { class: 'hint', text: 'No Pomodoro sessions match the current filters.' }),
        h('button', { class: 'btn primary', type: 'button', text: 'Log a session', onclick: () => openManualSessionModal() })));
      return;
    }

    // Group by typeId (falling back to typeName + emoji for deleted/orphan snapshots)
    const map = new Map();
    let totalSecAll = 0;
    for (const s of filtered) {
      const key = s.typeId || `${s.typeEmoji}:${s.typeName}`;
      let g = map.get(key);
      if (!g) {
        const live = types.find((t) => t.id === s.typeId);
        g = {
          key,
          id: s.typeId,
          name: live?.name || s.typeName,
          emoji: live?.emoji || s.typeEmoji,
          category: live ? (live.category || '') : (s.typeCategory || ''),
          categoryLabel: s.typeCategoryLabel || '',
          color: live?.color || s.typeColor,
          sec: 0,
          sessions: [],
          docs: new Map(),
        };
        map.set(key, g);
      }
      g.sec += s.durationSec;
      totalSecAll += s.durationSec;
      g.sessions.push(s);
      const dk = docKeyOf(s);
      g.docs.set(dk, { label: docLabelOf(s), count: (g.docs.get(dk)?.count || 0) + 1 });
    }

    const groups = [...map.values()].sort((a, b) => b.sec - a.sec);

    // Proportional distribution bar
    const distBar = h('div', { class: 'pomo-dist-bar', title: 'Focus time distribution by Pomo Type' },
      ...groups.map((g) => h('span', {
        class: 'pomo-dist-seg',
        style: `flex:${g.sec};background:${g.color}`,
        title: `${g.emoji} ${g.name}: ${g.sessions.length} pomos · ${formatDuration(g.sec)} (${Math.round((g.sec / Math.max(1, totalSecAll)) * 100)}%)`,
      })));

    const cards = groups.map((g) => {
      const expKey = `type:${g.key}`;
      const isOpen = expandedGroups.has(expKey);
      const pct = Math.round((g.sec / Math.max(1, totalSecAll)) * 100);
      const cat = g.category ? categoryMeta(g.category, g.categoryLabel) : null;

      const toggle = () => {
        if (expandedGroups.has(expKey)) expandedGroups.delete(expKey);
        else expandedGroups.add(expKey);
        renderDashboard();
      };

      const filterThisBtn = h('button', {
        class: 'btn ghost pomo-xs-btn', type: 'button',
        text: dashTypeFilter === g.id ? 'Showing in heatmap' : 'Filter heatmap',
        onclick: (e) => {
          e.stopPropagation();
          dashTypeFilter = dashTypeFilter === g.id ? '' : g.id;
          renderDashboard();
        },
      });

      const docBadges = [...g.docs.values()]
        .sort((a, b) => b.count - a.count)
        .slice(0, 4)
        .map((d) => h('span', { class: 'pomo-mini-tag', text: `📄 ${d.label} (${d.count})` }));

      const basket = h('div', { class: 'pomo-card-basket' },
        ...g.sessions.slice(0, 24).map((s) => h('span', { text: s.typeEmoji, title: `${s.date} · ${Math.round(s.durationSec / 60)}m` })),
        g.sessions.length > 24 ? h('span', { class: 'hint', text: `+${g.sessions.length - 24}` }) : '');

      const head = h('div', {
        class: 'pomo-group-head', role: 'button', tabindex: '0', 'aria-expanded': String(isOpen),
        onclick: toggle,
        onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } },
      },
        h('span', { class: 'pomo-group-icon', text: g.emoji }),
        h('div', { class: 'pomo-group-info' },
          h('div', { class: 'pomo-group-title-row' },
            h('strong', { text: g.name }),
            cat ? h('span', { class: 'pomo-cat-tag', text: `${cat.icon} ${cat.label}` }) : ''),
          h('div', { class: 'pomo-group-sub', text: `${g.sessions.length} ${g.sessions.length === 1 ? 'pomo' : 'pomos'} · ${formatDuration(g.sec)} · ${pct}% of total` })),
        filterThisBtn,
        h('span', { class: 'pomo-chevron' }, icon(isOpen ? 'chevronUp' : 'chevronDown')));

      const card = h('article', { class: `pomo-group-card${isOpen ? ' is-open' : ''}`, style: `--pomo-c:${g.color}` },
        head,
        h('div', { class: 'pomo-group-meta' }, basket, docBadges.length ? h('div', { class: 'pomo-mini-tags' }, ...docBadges) : ''));

      if (isOpen) {
        card.append(h('div', { class: 'pomo-group-sessions' },
          ...g.sessions.map((s) => renderSessionRow(s, { showType: false, showDoc: true }))));
      }
      return card;
    });

    dash.viewBody.replaceChildren(distBar, h('div', { class: 'pomo-group-list' }, ...cards));
  }

  function renderPerDocumentView(list) {
    const search = h('input', {
      class: 'pomo-doc-search', type: 'search', value: dashDocQuery,
      placeholder: 'Filter documents…', 'aria-label': 'Filter documents',
    });
    search.addEventListener('input', () => {
      dashDocQuery = search.value;
      renderPerDocListOnly(list);
    });
    dash.viewControls.replaceChildren(search);
    renderPerDocListOnly(list);
  }

  function renderPerDocListOnly(list) {
    const q = dashDocQuery.trim().toLowerCase();
    const map = new Map();
    for (const s of list) {
      const key = docKeyOf(s);
      const label = docLabelOf(s);
      if (q && !label.toLowerCase().includes(q)) continue;
      let g = map.get(key);
      if (!g) {
        g = {
          key, label, docHash: s.docHash, docName: s.docName,
          sec: 0, lastAt: 0, sessions: [], typeCounts: new Map(),
        };
        map.set(key, g);
      }
      g.sec += s.durationSec;
      g.lastAt = Math.max(g.lastAt, s.endedAt);
      g.sessions.push(s);
      const tk = s.typeId || s.typeName;
      const prev = g.typeCounts.get(tk) || { emoji: s.typeEmoji, name: s.typeName, color: s.typeColor, count: 0 };
      prev.count += 1;
      g.typeCounts.set(tk, prev);
    }

    const groups = [...map.values()].sort((a, b) => b.sec - a.sec || b.lastAt - a.lastAt);
    if (!groups.length) {
      dash.viewBody.replaceChildren(h('div', { class: 'pomo-empty' },
        h('p', { class: 'hint', text: q ? 'No documents match your search.' : 'No recorded document reading sessions yet.' })));
      return;
    }

    const cards = groups.map((g) => {
      const expKey = `doc:${g.key}`;
      const isOpen = expandedGroups.has(expKey) || expandedGroups.has(g.key);
      const isCurrentlyOpen = Boolean(state.doc && ((g.docHash && state.doc.hash === g.docHash) || (!g.docHash && g.docName && state.doc.filename === g.docName)));

      const toggle = () => {
        if (expandedGroups.has(expKey) || expandedGroups.has(g.key)) {
          expandedGroups.delete(expKey); expandedGroups.delete(g.key);
        } else expandedGroups.add(expKey);
        renderDashboard();
      };

      const filterBtn = h('button', {
        class: 'btn ghost pomo-xs-btn', type: 'button',
        text: dashDocFilter === g.key ? 'Showing in heatmap' : 'Filter heatmap',
        onclick: (e) => {
          e.stopPropagation();
          dashDocFilter = dashDocFilter === g.key ? '' : g.key;
          renderDashboard();
        },
      });

      const typePills = [...g.typeCounts.values()]
        .sort((a, b) => b.count - a.count)
        .map((tp) => h('span', { class: 'pomo-mini-tag', style: `--pomo-c:${tp.color}`, text: `${tp.emoji} ${tp.name} ×${tp.count}` }));

      const head = h('div', {
        class: 'pomo-group-head', role: 'button', tabindex: '0', 'aria-expanded': String(isOpen),
        onclick: toggle,
        onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } },
      },
        h('span', { class: 'pomo-group-icon', text: g.docName ? '📄' : '📚' }),
        h('div', { class: 'pomo-group-info' },
          h('div', { class: 'pomo-group-title-row' },
            h('strong', { dir: 'auto', text: g.label }),
            isCurrentlyOpen ? h('span', { class: 'pomo-badge is-open-doc', text: 'Open now' }) : ''),
          h('div', { class: 'pomo-group-sub', text: `${g.sessions.length} ${g.sessions.length === 1 ? 'pomo' : 'pomos'} · ${formatDuration(g.sec)} · Last read ${localDateKey(g.lastAt)}` })),
        filterBtn,
        h('span', { class: 'pomo-chevron' }, icon(isOpen ? 'chevronUp' : 'chevronDown')));

      const card = h('article', { class: `pomo-group-card${isOpen ? ' is-open' : ''}` },
        head,
        h('div', { class: 'pomo-group-meta' }, h('div', { class: 'pomo-mini-tags' }, ...typePills)));

      if (isOpen) {
        card.append(h('div', { class: 'pomo-group-sessions' },
          ...g.sessions.map((s) => renderSessionRow(s, { showType: true, showDoc: false }))));
      }
      return card;
    });

    dash.viewBody.replaceChildren(h('div', { class: 'pomo-group-list' }, ...cards));
  }

  function renderTimelineView(list) {
    dash.viewControls.replaceChildren(
      h('span', { class: 'hint', text: `${list.length} ${list.length === 1 ? 'session' : 'sessions'} shown` }));
    if (!list.length) {
      dash.viewBody.replaceChildren(h('div', { class: 'pomo-empty' },
        h('p', { class: 'hint', text: 'No sessions logged yet. Start a Pomodoro timer while reading or log one manually.' })));
      return;
    }

    const byDate = new Map();
    for (const s of list) {
      if (!byDate.has(s.date)) byDate.set(s.date, []);
      byDate.get(s.date).push(s);
    }

    const groups = [...byDate.entries()].map(([date, dayList]) => {
      const daySec = dayList.reduce((acc, s) => acc + s.durationSec, 0);
      return h('div', { class: 'pomo-day-block' },
        h('div', { class: 'pomo-day-head' },
          h('strong', { text: formatPrettyDate(date) }),
          h('span', { class: 'pomo-day-sum', text: `${dayList.length} ${dayList.length === 1 ? 'pomo' : 'pomos'} · ${formatDuration(daySec)}` })),
        h('div', { class: 'pomo-group-sessions' }, ...dayList.map((s) => renderSessionRow(s))));
    });

    dash.viewBody.replaceChildren(...groups);
  }

  function renderDashboard() {
    if (!dashOpen || !dash.root) return;

    // Populate filter dropdowns
    const years = new Set([new Date().getFullYear()]);
    for (const s of sessions) {
      const y = Number(s.date.slice(0, 4));
      if (y >= 2000) years.add(y);
    }
    const sortedYears = [...years].sort((a, b) => b - a);
    dash.hmYearSel.replaceChildren(
      h('option', { value: 'rolling', text: 'Last 12 months' }),
      ...sortedYears.map((y) => h('option', { value: String(y), text: String(y) })));
    dash.hmYearSel.value = heatmapYear;

    // Type filter options (include live types + any deleted type snapshots in sessions)
    const typeOpts = new Map();
    for (const t of types) typeOpts.set(t.id, `${t.emoji} ${t.name}`);
    for (const s of sessions) {
      if (s.typeId && !typeOpts.has(s.typeId)) typeOpts.set(s.typeId, `${s.typeEmoji} ${s.typeName} (archived)`);
    }
    dash.hmTypeSel.replaceChildren(
      h('option', { value: '', text: 'All Pomo types' }),
      ...[...typeOpts.entries()].map(([id, lbl]) => h('option', { value: id, text: lbl })));
    if (dashTypeFilter && !typeOpts.has(dashTypeFilter)) dashTypeFilter = '';
    dash.hmTypeSel.value = dashTypeFilter;

    // Document filter options
    const docOpts = new Map();
    for (const s of sessions) {
      const dk = docKeyOf(s);
      if (!docOpts.has(dk)) docOpts.set(dk, docLabelOf(s));
    }
    dash.hmDocSel.replaceChildren(
      h('option', { value: '', text: 'All documents' }),
      ...[...docOpts.entries()].map(([dk, lbl]) => h('option', { value: dk, text: lbl })));
    if (dashDocFilter && !docOpts.has(dashDocFilter)) dashDocFilter = '';
    dash.hmDocSel.value = dashDocFilter;

    dash.hmMetricCount.setAttribute('aria-pressed', String(heatmapMetric === 'count'));
    dash.hmMetricMins.setAttribute('aria-pressed', String(heatmapMetric === 'minutes'));

    const scopeList = scopedSessions({ includeSelectedDay: false });
    const detailList = scopedSessions({ includeSelectedDay: true });

    // KPIs
    const totalSec = scopeList.reduce((acc, s) => acc + s.durationSec, 0);
    const streaks = computeStreaks(scopeList);
    const recentBasket = scopeList.slice(0, 6).map((s) => s.typeEmoji).join(' ');

    dash.kpis.replaceChildren(
      h('div', { class: 'pomo-kpi' },
        h('span', { class: 'pomo-kpi-lbl', text: 'Total Pomos' }),
        h('strong', { class: 'pomo-kpi-val', text: scopeList.length.toLocaleString('en-US') }),
        h('span', { class: 'pomo-kpi-sub', text: recentBasket || 'Start your first session' })),
      h('div', { class: 'pomo-kpi' },
        h('span', { class: 'pomo-kpi-lbl', text: 'Focus Time' }),
        h('strong', { class: 'pomo-kpi-val', text: formatDuration(totalSec) }),
        h('span', { class: 'pomo-kpi-sub', text: scopeList.length ? `Avg ${Math.round(totalSec / 60 / scopeList.length)}m / pomo` : '—' })),
      h('div', { class: 'pomo-kpi' },
        h('span', { class: 'pomo-kpi-lbl', text: 'Current Streak' }),
        h('strong', { class: 'pomo-kpi-val', text: `${streaks.current} ${streaks.current === 1 ? 'day' : 'days'}` }),
        h('span', { class: 'pomo-kpi-sub', text: `Best: ${streaks.longest} ${streaks.longest === 1 ? 'day' : 'days'}` })),
      h('div', { class: 'pomo-kpi' },
        h('span', { class: 'pomo-kpi-lbl', text: 'Active Days' }),
        h('strong', { class: 'pomo-kpi-val', text: String(streaks.activeDays) }),
        h('span', { class: 'pomo-kpi-sub', text: `Daily goal: ${prefs.dailyGoal} pomos` })));

    // Active filter chips
    const chips = [];
    if (dashTypeFilter) {
      chips.push(h('button', {
        class: 'pomo-filter-chip', type: 'button',
        text: `Topic: ${typeOpts.get(dashTypeFilter) || dashTypeFilter} ×`,
        onclick: () => { dashTypeFilter = ''; renderDashboard(); },
      }));
    }
    if (dashDocFilter) {
      chips.push(h('button', {
        class: 'pomo-filter-chip', type: 'button',
        text: `Document: ${docOpts.get(dashDocFilter) || dashDocFilter} ×`,
        onclick: () => { dashDocFilter = ''; renderDashboard(); },
      }));
    }
    if (selectedDay) {
      chips.push(h('button', {
        class: 'pomo-filter-chip is-day', type: 'button',
        text: `Day: ${formatPrettyDate(selectedDay)} ×`,
        onclick: () => { selectedDay = ''; renderDashboard(); },
      }));
    }
    if (chips.length > 1) {
      chips.push(h('button', {
        class: 'btn ghost pomo-xs-btn', type: 'button', text: 'Clear all',
        onclick: () => { dashTypeFilter = ''; dashDocFilter = ''; selectedDay = ''; renderDashboard(); },
      }));
    }
    dash.hmActiveFilter.replaceChildren(...chips);
    dash.hmActiveFilter.hidden = chips.length === 0;

    renderHeatmap(scopeList);

    // Breakdown view tabs
    dash.tabTypes.setAttribute('aria-selected', String(dashView === 'types'));
    dash.tabDocs.setAttribute('aria-selected', String(dashView === 'docs'));
    dash.tabTimeline.setAttribute('aria-selected', String(dashView === 'timeline'));

    if (dashView === 'types') renderByTypeView(detailList);
    else if (dashView === 'docs') renderPerDocumentView(detailList);
    else renderTimelineView(detailList);
  }

  // ---------------------------------------------------------------- Pomo Types & Open Categories Manager Modal
  function openTypesModal(initialEditId = null, initialTab = 'topics') {
    let modalTab = initialTab === 'categories' ? 'categories' : 'topics';

    // ---- Topics state
    let editingTypeId = initialEditId;
    let formCat = categories[0]?.id || '';
    let formEmoji = categories[0]?.icon || '🍅';
    let formColor = SWATCHES[0];

    // ---- Categories state
    let editingCatId = null;
    let catIcon = '🏷️';
    let catEmojis = ['🏷️'];

    // Modal tabs header
    const tabTopicsBtn = h('button', {
      class: 'pomo-view-tab', type: 'button', role: 'tab', text: 'Pomo Topics',
      onclick: () => switchModalTab('topics'),
    });
    const tabCatsBtn = h('button', {
      class: 'pomo-view-tab', type: 'button', role: 'tab', text: 'Categories',
      onclick: () => switchModalTab('categories'),
    });
    const tabBar = h('div', { class: 'pomo-tm-tabs-wrap' },
      h('div', { class: 'pomo-view-tabs', role: 'tablist', 'aria-label': 'Manager sections' }, tabTopicsBtn, tabCatsBtn),
      h('span', { class: 'hint pomo-tm-tabs-hint', text: 'Categories are optional & fully customizable.' }));

    // ============================================================ Pane 1: Pomo Topics
    const listEl = h('div', { class: 'pomo-tm-list' });
    const formTitle = h('h3', { class: 'pomo-tm-form-title', text: 'Create new Pomo Type' });
    const nameInput = h('input', { type: 'text', maxlength: '80', placeholder: 'Topic name (e.g. Organic Chemistry, Fiction…)', 'aria-label': 'Topic name' });
    const focusInput = h('input', { type: 'number', min: '1', max: '180', value: '25', 'aria-label': 'Default focus minutes' });
    const breakInput = h('input', { type: 'number', min: '0', max: '60', value: '5', 'aria-label': 'Default break minutes' });
    const emojiInput = h('input', { class: 'pomo-tm-emoji-in', type: 'text', maxlength: '16', value: formEmoji, 'aria-label': 'Selected emoji' });
    const catTabs = h('div', { class: 'pomo-tm-cats', role: 'radiogroup', 'aria-label': 'Category' });
    const emojiGrid = h('div', { class: 'pomo-tm-emojis' });
    const swatchRow = h('div', { class: 'pomo-tm-swatches' });
    const saveBtn = h('button', { class: 'btn primary', type: 'submit', text: 'Add Pomo Type' });
    const resetFormBtn = h('button', { class: 'btn ghost pomo-sm-btn', type: 'button', text: 'New type', hidden: '' });

    const moreEmojiBtn = h('button', {
      class: 'btn pomo-sm-btn', type: 'button', text: 'All emojis ▾',
      onclick: (e) => {
        e.stopPropagation();
        window.EmojiPicker?.open(moreEmojiBtn, {
          value: formEmoji, allowClear: false,
          onSelect: (em) => { if (em) { formEmoji = em; emojiInput.value = em; renderEmojiGrid(); } },
        });
      },
    });

    emojiInput.addEventListener('input', () => {
      formEmoji = emojiInput.value.trim() || (formCat ? categoryMeta(formCat).icon : '🍅');
      renderEmojiGrid();
    });

    function loadTopicIntoForm(item) {
      if (!item) {
        editingTypeId = null;
        formTitle.textContent = 'Create new Pomo Type';
        saveBtn.textContent = 'Add Pomo Type';
        resetFormBtn.hidden = true;
        nameInput.value = '';
        formCat = categories[0]?.id || '';
        formEmoji = formCat ? (categoryMeta(formCat).emojis[0] || categoryMeta(formCat).icon) : '🍅';
        emojiInput.value = formEmoji;
        formColor = SWATCHES[0];
        focusInput.value = '25';
        breakInput.value = '5';
      } else {
        editingTypeId = item.id;
        formTitle.textContent = `Edit “${item.name}”`;
        saveBtn.textContent = 'Save changes';
        resetFormBtn.hidden = false;
        nameInput.value = item.name;
        formCat = item.category && categories.some((c) => c.id === item.category) ? item.category : '';
        formEmoji = item.emoji;
        emojiInput.value = item.emoji;
        formColor = item.color;
        focusInput.value = String(item.defaultMinutes);
        breakInput.value = String(item.breakMinutes);
      }
      renderTopicCatPills();
      renderEmojiGrid();
      renderSwatches();
      renderTypeList();
    }

    resetFormBtn.addEventListener('click', () => loadTopicIntoForm(null));

    function renderTopicCatPills() {
      const pills = [
        h('button', {
          class: 'pomo-cat-pill', type: 'button',
          'aria-pressed': String(formCat === ''),
          onclick: () => {
            formCat = '';
            renderTopicCatPills();
            renderEmojiGrid();
          },
        }, h('span', { text: '🏷️' }), h('span', { text: 'None' })),
        ...categories.map((cat) => h('button', {
          class: 'pomo-cat-pill', type: 'button',
          'aria-pressed': String(formCat === cat.id),
          onclick: () => {
            formCat = cat.id;
            if (cat.emojis.length && !cat.emojis.includes(formEmoji)) {
              formEmoji = cat.emojis[0] || cat.icon;
              emojiInput.value = formEmoji;
            }
            renderTopicCatPills();
            renderEmojiGrid();
          },
        }, h('span', { text: cat.icon }), h('span', { text: cat.label }))),
        h('button', {
          class: 'pomo-cat-pill pomo-cat-add-pill', type: 'button',
          title: 'Create or customize categories',
          text: '+ Category',
          onclick: () => {
            loadCatIntoForm(null);
            switchModalTab('categories');
          },
        }),
      ];
      catTabs.replaceChildren(...pills);
    }

    function renderEmojiGrid() {
      const cat = formCat ? categories.find((c) => c.id === formCat) : null;
      const list = cat?.emojis?.length
        ? cat.emojis
        : (window.EmojiPicker?.getRecent?.() || ['🍅', '📚', '🧠', '⭐', '🔥', '💡', '🎯', '☕', '📝', '🚀', '💎', '🎧', '🌿', '🌸', '🍪', '🦉']).slice(0, 16);
      emojiGrid.replaceChildren(...list.map((em) => h('button', {
        class: 'emoji-opt', type: 'button', text: em,
        'aria-pressed': String(em === formEmoji),
        onclick: () => { formEmoji = em; emojiInput.value = em; renderEmojiGrid(); },
      })));
    }

    function renderSwatches() {
      swatchRow.replaceChildren(...SWATCHES.map((hex) => h('button', {
        class: 'fv-sw', type: 'button', style: `--c:${hex}`, title: hex, 'aria-label': `Color ${hex}`,
        'aria-pressed': String(formColor.toLowerCase() === hex.toLowerCase()),
        onclick: () => { formColor = hex; renderSwatches(); },
      })));
    }

    function renderTypeList() {
      listEl.replaceChildren(...types.map((item) => {
        const cat = item.category ? categoryMeta(item.category) : null;
        const metaText = cat
          ? `${cat.label} · ${item.defaultMinutes}m focus / ${item.breakMinutes}m break`
          : `${item.defaultMinutes}m focus / ${item.breakMinutes}m break`;
        const delBtn = h('button', {
          class: 'btn ghost danger pomo-xs-btn', type: 'button', text: 'Delete',
          onclick: async () => {
            if (!await Reader.confirm(`Delete Pomo Type “${item.name}”? Existing history entries will be preserved.`, {
              title: 'Delete Pomo Type', confirmText: 'Delete', danger: true,
            })) return;
            try {
              const res = await api(`/api/pomodoro/types/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
              types = res.types;
              if (selectedTypeId === item.id) selectedTypeId = types[0]?.id || '';
              if (editingTypeId === item.id) loadTopicIntoForm(null);
              else renderTypeList();
              renderAll();
            } catch (err) { Reader.toast(err.message || 'Could not delete Pomo Type.'); }
          },
        });
        delBtn.disabled = types.length <= 1;
        return h('div', {
          class: `pomo-tm-row${editingTypeId === item.id ? ' is-editing' : ''}`,
          style: `--pomo-c:${item.color}`,
        },
          h('span', { class: 'pomo-tm-em', text: item.emoji }),
          h('div', { class: 'pomo-tm-info' },
            h('strong', { text: item.name }),
            h('span', { class: 'hint', text: metaText })),
          h('button', {
            class: 'btn ghost pomo-xs-btn', type: 'button', text: 'Edit',
            onclick: () => loadTopicIntoForm(item),
          }),
          delBtn);
      }));
    }

    const topicForm = h('form', {
      class: 'pomo-tm-form',
      onsubmit: async (e) => {
        e.preventDefault();
        const name = nameInput.value.trim();
        if (!name) { Reader.toast('Enter a topic name first.'); nameInput.focus(); return; }
        const payload = {
          name,
          category: formCat,
          emoji: formEmoji.trim() || (formCat ? categoryMeta(formCat).icon : '🍅'),
          color: formColor,
          defaultMinutes: clamp(Number(focusInput.value) || 25, 1, 180),
          breakMinutes: clamp(Number(breakInput.value) || 0, 0, 60),
        };
        saveBtn.disabled = true;
        try {
          if (editingTypeId) {
            const res = await api(`/api/pomodoro/types/${encodeURIComponent(editingTypeId)}`, {
              method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(payload),
            });
            types = res.types;
            Reader.toast(`Updated “${payload.name}”.`);
            loadTopicIntoForm(null);
          } else {
            const res = await api('/api/pomodoro/types', {
              method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(payload),
            });
            types = res.types;
            Reader.toast(`Created ${payload.emoji} “${payload.name}”.`);
            loadTopicIntoForm(null);
          }
          renderAll();
        } catch (err) {
          Reader.toast(err.message || 'Could not save Pomo Type.');
        } finally {
          saveBtn.disabled = false;
        }
      },
    },
      h('div', { class: 'pomo-card-head' }, formTitle, resetFormBtn),
      h('label', { class: 'doc-note-field' },
        h('span', { class: 'doc-note-label', text: 'Topic name' }),
        nameInput),
      h('div', { class: 'doc-note-field' },
        h('span', { class: 'doc-note-label', text: 'Category (optional — create your own anytime)' }),
        catTabs),
      h('div', { class: 'doc-note-field' },
        h('div', { class: 'pomo-tm-emoji-head' },
          h('span', { class: 'doc-note-label', text: 'Choose Pomo icon' }),
          h('div', { class: 'pomo-tm-emoji-custom' }, emojiInput, moreEmojiBtn)),
        emojiGrid),
      h('div', { class: 'pomo-tm-grid2' },
        h('label', { class: 'doc-note-field' },
          h('span', { class: 'doc-note-label', text: 'Focus duration (min)' }),
          focusInput),
        h('label', { class: 'doc-note-field' },
          h('span', { class: 'doc-note-label', text: 'Break duration (min)' }),
          breakInput)),
      h('div', { class: 'doc-note-field' },
        h('span', { class: 'doc-note-label', text: 'Accent color' }),
        swatchRow),
      h('div', { class: 'popup-actions' }, saveBtn));

    const topicsPane = h('div', { class: 'pomo-tm-body' }, listEl, topicForm);

    // ============================================================ Pane 2: Open Categories Manager
    const catListEl = h('div', { class: 'pomo-tm-list' });
    const restoreCatsBtn = h('button', {
      class: 'btn ghost pomo-sm-btn pomo-restore-cats-btn', type: 'button',
      text: 'Restore starter presets',
      title: 'Re-add any deleted starter categories (Fruits, Vegetables, Cookies, Flowers, Animals)',
      onclick: async () => {
        try {
          const res = await api('/api/pomodoro/categories/restore-defaults', { method: 'POST' });
          categories = res.categories;
          renderCatList();
          renderTopicCatPills();
          renderAll();
          Reader.toast(res.added ? `Restored ${res.added} starter ${res.added === 1 ? 'category' : 'categories'}.` : 'All starter categories are already present.');
        } catch (err) { Reader.toast(err.message || 'Could not restore starter categories.'); }
      },
    });
    const catLeftCol = h('div', { class: 'pomo-cat-col' }, catListEl, restoreCatsBtn);

    const catFormTitle = h('h3', { class: 'pomo-tm-form-title', text: 'Create new Category' });
    const catResetBtn = h('button', { class: 'btn ghost pomo-sm-btn', type: 'button', text: 'New category', hidden: '' });
    const catNameInput = h('input', { type: 'text', maxlength: '80', placeholder: 'Category name (e.g. Drinks, Space, Gems, Languages…)', 'aria-label': 'Category name' });
    const catIconInput = h('input', { class: 'pomo-tm-emoji-in', type: 'text', maxlength: '16', value: catIcon, 'aria-label': 'Category icon' });
    const catPickIconBtn = h('button', {
      class: 'btn pomo-sm-btn', type: 'button', text: 'Pick icon ▾',
      onclick: (e) => {
        e.stopPropagation();
        window.EmojiPicker?.open(catPickIconBtn, {
          value: catIcon, allowClear: false,
          onSelect: (em) => {
            if (!em) return;
            catIcon = em;
            catIconInput.value = em;
            if (!catEmojis.includes(em)) { catEmojis.unshift(em); renderCatTray(); }
          },
        });
      },
    });
    catIconInput.addEventListener('input', () => {
      catIcon = catIconInput.value.trim() || '🏷️';
    });

    const catTrayEl = h('div', { class: 'pomo-cat-tray' });
    const catAddEmojiInput = h('input', {
      class: 'pomo-cat-add-in', type: 'text', maxlength: '64',
      placeholder: 'Paste emoji(s) or press Win + .', 'aria-label': 'Add emoji to category',
    });
    const addEmojiFromInput = () => {
      const raw = catAddEmojiInput.value.trim();
      if (!raw) return;
      const segs = typeof Intl !== 'undefined' && Intl.Segmenter
        ? [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(raw)].map((x) => x.segment.trim()).filter(Boolean)
        : raw.split(/\s+/).filter(Boolean);
      for (const em of segs) {
        if (!catEmojis.includes(em) && catEmojis.length < 48) catEmojis.push(em);
      }
      catAddEmojiInput.value = '';
      renderCatTray();
    };
    catAddEmojiInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); addEmojiFromInput(); }
    });
    const catAddEmojiBtn = h('button', { class: 'btn pomo-sm-btn', type: 'button', text: 'Add', onclick: addEmojiFromInput });
    const catBrowseEmojiBtn = h('button', {
      class: 'btn pomo-sm-btn', type: 'button', text: '+ Emoji Picker',
      onclick: (e) => {
        e.stopPropagation();
        window.EmojiPicker?.open(catBrowseEmojiBtn, {
          value: '', allowClear: false,
          onSelect: (em) => {
            if (em && !catEmojis.includes(em) && catEmojis.length < 48) {
              catEmojis.push(em);
              renderCatTray();
            }
          },
        });
      },
    });

    const catSaveBtn = h('button', { class: 'btn primary', type: 'submit', text: 'Add Category' });

    function renderCatTray() {
      if (!catEmojis.length) {
        catTrayEl.replaceChildren(h('span', { class: 'hint', text: 'Add emojis to show in this category tray.' }));
        return;
      }
      catTrayEl.replaceChildren(...catEmojis.map((em) => h('button', {
        class: 'pomo-tray-chip', type: 'button',
        title: `Remove ${em} from tray`,
        onclick: () => {
          catEmojis = catEmojis.filter((x) => x !== em);
          renderCatTray();
        },
      }, h('span', { text: em }), h('span', { class: 'pomo-tray-x', text: '×' }))));
    }

    function loadCatIntoForm(cat) {
      if (!cat) {
        editingCatId = null;
        catFormTitle.textContent = 'Create new Category';
        catSaveBtn.textContent = 'Add Category';
        catResetBtn.hidden = true;
        catNameInput.value = '';
        catIcon = '🏷️';
        catIconInput.value = catIcon;
        catEmojis = [];
      } else {
        editingCatId = cat.id;
        catFormTitle.textContent = `Edit “${cat.label}”`;
        catSaveBtn.textContent = 'Save changes';
        catResetBtn.hidden = false;
        catNameInput.value = cat.label;
        catIcon = cat.icon || '🏷️';
        catIconInput.value = catIcon;
        catEmojis = [...(cat.emojis || [])];
      }
      renderCatTray();
      renderCatList();
    }

    catResetBtn.addEventListener('click', () => loadCatIntoForm(null));

    function renderCatList() {
      if (!categories.length) {
        catListEl.replaceChildren(h('p', { class: 'hint', text: 'No categories yet. Create your own on the right, or restore starter presets below.' }));
        return;
      }
      catListEl.replaceChildren(...categories.map((cat) => h('div', {
        class: `pomo-tm-row${editingCatId === cat.id ? ' is-editing' : ''}`,
      },
        h('span', { class: 'pomo-tm-em', text: cat.icon }),
        h('div', { class: 'pomo-tm-info' },
          h('strong', { text: cat.label }),
          h('span', { class: 'hint', text: `${cat.emojis.length} ${cat.emojis.length === 1 ? 'icon' : 'icons'} · ${cat.emojis.slice(0, 6).join(' ')}` })),
        h('button', {
          class: 'btn ghost pomo-xs-btn', type: 'button', text: 'Edit',
          onclick: () => loadCatIntoForm(cat),
        }),
        h('button', {
          class: 'btn ghost danger pomo-xs-btn', type: 'button', text: 'Delete',
          onclick: async () => {
            if (!await Reader.confirm(`Delete category “${cat.label}”? Any Pomo Topics using it will simply become uncategorized, and your reading history stays intact.`, {
              title: 'Delete Category', confirmText: 'Delete', danger: true,
            })) return;
            try {
              const res = await api(`/api/pomodoro/categories/${encodeURIComponent(cat.id)}`, { method: 'DELETE' });
              categories = res.categories;
              if (res.types) types = res.types;
              if (formCat === cat.id) formCat = '';
              if (editingCatId === cat.id) loadCatIntoForm(null);
              else renderCatList();
              renderTopicCatPills();
              renderTypeList();
              renderEmojiGrid();
              renderAll();
              Reader.toast(`Deleted category “${cat.label}”.`);
            } catch (err) { Reader.toast(err.message || 'Could not delete category.'); }
          },
        }))));
    }

    const catForm = h('form', {
      class: 'pomo-tm-form',
      onsubmit: async (e) => {
        e.preventDefault();
        const label = catNameInput.value.trim();
        if (!label) { Reader.toast('Enter a category name first.'); catNameInput.focus(); return; }
        const cleanIcon = catIconInput.value.trim() || catEmojis[0] || '🏷️';
        const emojis = catEmojis.length ? catEmojis : [cleanIcon];
        const payload = { label, icon: cleanIcon, emojis };
        catSaveBtn.disabled = true;
        try {
          if (editingCatId) {
            const res = await api(`/api/pomodoro/categories/${encodeURIComponent(editingCatId)}`, {
              method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(payload),
            });
            categories = res.categories;
            Reader.toast(`Updated category “${label}”.`);
            loadCatIntoForm(null);
          } else {
            const res = await api('/api/pomodoro/categories', {
              method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(payload),
            });
            categories = res.categories;
            formCat = res.category.id;
            Reader.toast(`Created category ${cleanIcon} “${label}”.`);
            loadCatIntoForm(null);
          }
          renderTopicCatPills();
          renderEmojiGrid();
          renderTypeList();
          renderAll();
        } catch (err) {
          Reader.toast(err.message || 'Could not save category.');
        } finally {
          catSaveBtn.disabled = false;
        }
      },
    },
      h('div', { class: 'pomo-card-head' }, catFormTitle, catResetBtn),
      h('label', { class: 'doc-note-field' },
        h('span', { class: 'doc-note-label', text: 'Category name' }),
        catNameInput),
      h('div', { class: 'doc-note-field' },
        h('span', { class: 'doc-note-label', text: 'Category icon' }),
        h('div', { class: 'pomo-tm-emoji-custom' }, catIconInput, catPickIconBtn)),
      h('div', { class: 'doc-note-field' },
        h('span', { class: 'doc-note-label', text: 'Emoji tray for this category (click an icon to remove)' }),
        catTrayEl,
        h('div', { class: 'pomo-cat-add-row' }, catAddEmojiInput, catAddEmojiBtn, catBrowseEmojiBtn)),
      h('div', { class: 'popup-actions' }, catSaveBtn));

    const catsPane = h('div', { class: 'pomo-tm-body' }, catLeftCol, catForm);

    function switchModalTab(next) {
      modalTab = next;
      tabTopicsBtn.setAttribute('aria-selected', String(next === 'topics'));
      tabCatsBtn.setAttribute('aria-selected', String(next === 'categories'));
      topicsPane.hidden = next !== 'topics';
      catsPane.hidden = next !== 'categories';
      if (next === 'categories') renderCatList();
      else { renderTopicCatPills(); renderTypeList(); renderEmojiGrid(); }
    }

    const closeModal = () => {
      window.EmojiPicker?.close();
      if (dlg.open) dlg.close();
      dlg.remove();
    };
    const closeBtn = h('button', {
      class: 'icon-btn', type: 'button', title: 'Close', 'aria-label': 'Close', onclick: closeModal,
    }, icon('x'));

    const dlg = h('dialog', { class: 'modal popup-dialog pomo-tm-modal', 'aria-label': 'Manage Pomo Types and Categories' },
      h('header', { class: 'modal-head' }, h('h2', { text: 'Pomo Types & Categories' }), closeBtn),
      h('div', { class: 'modal-body pomo-tm-shell' }, tabBar, topicsPane, catsPane));

    dlg.addEventListener('cancel', (e) => { e.preventDefault(); closeModal(); });
    dlg.addEventListener('click', (e) => { if (e.target === dlg) closeModal(); });
    document.body.append(dlg);
    loadTopicIntoForm(initialEditId ? types.find((t) => t.id === initialEditId) : null);
    loadCatIntoForm(null);
    switchModalTab(modalTab);
    dlg.showModal();
  }

  // ---------------------------------------------------------------- Manual Session Modal
  function openManualSessionModal() {
    const t = activeType();
    const typeSel = h('select', { 'aria-label': 'Pomo Type' },
      ...types.map((item) => h('option', { value: item.id, text: `${item.emoji} ${item.name} (${item.defaultMinutes}m)` })));
    typeSel.value = t.id;

    const minsInput = h('input', { type: 'number', min: '1', max: '360', value: String(t.defaultMinutes || 25), 'aria-label': 'Duration in minutes' });
    typeSel.addEventListener('change', () => {
      const picked = types.find((x) => x.id === typeSel.value);
      if (picked) minsInput.value = String(picked.defaultMinutes);
    });

    const dateInput = h('input', { type: 'date', value: selectedDay || localDateKey(), 'aria-label': 'Date' });
    const docInput = h('input', {
      type: 'text', value: state.doc?.filename || '', placeholder: 'Optional document name…', 'aria-label': 'Document name',
    });
    const noteInput = h('textarea', {
      class: 'doc-note-textarea pomo-manual-note', rows: '3', dir: 'auto', placeholder: 'Optional reading note…', 'aria-label': 'Note',
    });

    const closeModal = () => { if (dlg.open) dlg.close(); dlg.remove(); };
    const closeBtn = h('button', { class: 'icon-btn', type: 'button', title: 'Close', 'aria-label': 'Close', onclick: closeModal }, icon('x'));

    const form = h('form', {
      class: 'modal-body doc-note-form',
      onsubmit: async (e) => {
        e.preventDefault();
        const picked = types.find((x) => x.id === typeSel.value) || activeType();
        const mins = clamp(Number(minsInput.value) || 25, 1, 360);
        const docNameVal = docInput.value.trim();
        const matchesOpen = state.doc && docNameVal === state.doc.filename;
        await recordSession({
          durationSec: mins * 60,
          status: 'manual',
          note: noteInput.value.trim(),
          typeOverride: picked,
          docOverride: { hash: matchesOpen ? state.doc.hash : '', name: docNameVal },
          dateOverride: dateInput.value || localDateKey(),
        });
        Reader.toast(`Logged ${picked.emoji} ${mins}m session.`);
        closeModal();
      },
    },
      h('label', { class: 'doc-note-field' }, h('span', { class: 'doc-note-label', text: 'Pomo Topic' }), typeSel),
      h('div', { class: 'pomo-tm-grid2' },
        h('label', { class: 'doc-note-field' }, h('span', { class: 'doc-note-label', text: 'Duration (minutes)' }), minsInput),
        h('label', { class: 'doc-note-field' }, h('span', { class: 'doc-note-label', text: 'Date' }), dateInput)),
      h('label', { class: 'doc-note-field' }, h('span', { class: 'doc-note-label', text: 'Document (optional)' }), docInput),
      h('label', { class: 'doc-note-field' }, h('span', { class: 'doc-note-label', text: 'Note (optional)' }), noteInput),
      h('div', { class: 'popup-actions' },
        h('button', { class: 'btn', type: 'button', text: 'Cancel', onclick: closeModal }),
        h('button', { class: 'btn primary', type: 'submit', text: 'Log session' })));

    const dlg = h('dialog', { class: 'modal popup-dialog', 'aria-label': 'Log Pomodoro session' },
      h('header', { class: 'modal-head' }, h('h2', { text: 'Log Pomodoro Session' }), closeBtn),
      form);
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); closeModal(); });
    dlg.addEventListener('click', (e) => { if (e.target === dlg) closeModal(); });
    document.body.append(dlg);
    dlg.showModal();
  }

  // ---------------------------------------------------------------- Settings Section
  Reader.addSettingsSection({
    id: 'pomodoro',
    title: 'Pomodoro Tracker',
    build(el) {
      setUI.goal = h('input', { type: 'number', min: '1', max: '40', value: String(prefs.dailyGoal || 4), 'aria-label': 'Daily Pomodoro goal' });
      setUI.goal.addEventListener('change', () => {
        savePrefs({ dailyGoal: clamp(Number(setUI.goal.value) || 4, 1, 40) });
        renderAll();
      });

      setUI.chime = h('input', { type: 'checkbox' });
      setUI.chime.checked = Boolean(prefs.chime);
      setUI.chime.addEventListener('change', () => { savePrefs({ chime: setUI.chime.checked }); renderAll(); });

      setUI.autoBreak = h('input', { type: 'checkbox' });
      setUI.autoBreak.checked = Boolean(prefs.autoBreak);
      setUI.autoBreak.addEventListener('change', () => { savePrefs({ autoBreak: setUI.autoBreak.checked }); });

      const testChime = h('button', { class: 'btn ghost', type: 'button', text: 'Test chime', onclick: () => { const prev = prefs.chime; prefs.chime = true; playChime(false); prefs.chime = prev; } });
      const manageBtn = h('button', { class: 'btn', type: 'button', text: 'Types & Categories', onclick: () => { $('#settings')?.close(); openTypesModal(); } });

      el.append(
        h('p', {}, 'Customize your Pomodoro daily goal, completion chime, and topic types. All Pomodoro data is stored locally in Data/pomodoro/.'),
        h('div', { class: 'pomo-set-row' },
          h('label', { class: 'pomo-set-lbl', text: 'Daily goal (pomos/day)' }),
          setUI.goal),
        h('label', { class: 'pomo-set-check' }, setUI.chime, h('span', { text: 'Play chime when a timer completes' }), testChime),
        h('label', { class: 'pomo-set-check' }, setUI.autoBreak, h('span', { text: 'Automatically start break timer after a completed focus session' })),
        h('div', { class: 'set-actions' }, manageBtn));
    },
    onOpen() {
      if (setUI.goal) setUI.goal.value = String(prefs.dailyGoal || 4);
      if (setUI.chime) setUI.chime.checked = Boolean(prefs.chime);
      if (setUI.autoBreak) setUI.autoBreak.checked = Boolean(prefs.autoBreak);
    },
  });

  // ---------------------------------------------------------------- Render & Events
  function renderAll() {
    renderTimerDisplays();
    renderSidebar();
    if (dashOpen) renderDashboard();
  }

  Reader.on('doc:open', (info) => {
    // Remember last Pomo Type per document when idle
    if (!timer.running && !timer.startedAt && info?.hash) {
      const remembered = prefs.docTypes?.[info.hash];
      if (remembered && types.some((t) => t.id === remembered)) {
        selectType(remembered, { applyDuration: true, persist: false });
      }
    } else if (timer.running && !timer.docHash && info) {
      timer.docHash = info.hash;
      timer.docName = info.filename;
      timer.startPage = state.page;
      timer.endPage = state.page;
    }
    syncDocumentTitle();
    renderAll();
  });

  Reader.on('doc:close', () => {
    syncDocumentTitle();
    renderAll();
  });

  Reader.on('page:change', (pageNum) => {
    if (timer.startedAt && state.doc && (!timer.docHash || timer.docHash === state.doc.hash)) {
      if (!timer.startPage) timer.startPage = pageNum;
      timer.endPage = pageNum;
      renderSidebar();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !dashOpen) return;
    if (document.querySelector('.ctx-menu') || document.querySelector('dialog[open]')) return;
    e.preventDefault();
    closeDashboard();
  });

  Reader.pomodoro = {
    openDashboard,
    closeDashboard,
    toggleDashboard,
    isDashboardOpen: () => dashOpen,
    openTypesModal,
  };

  // ---------------------------------------------------------------- Boot
  async function boot() {
    buildToolbarPill();
    buildSidebarTab();
    buildDashboard();
    try {
      const data = await api('/api/pomodoro/state');
      categories = data.categories || [];
      types = data.types || [];
      sessions = data.sessions || [];
      prefs = { ...prefs, ...(data.prefs || {}) };

      const docPref = state.doc?.hash ? prefs.docTypes?.[state.doc.hash] : '';
      const initialId = [docPref, prefs.lastTypeId, types[0]?.id].find((id) => id && types.some((t) => t.id === id));
      selectedTypeId = initialId || types[0]?.id || '';
      const t = activeType();
      setTimerDuration(t.defaultMinutes || 25);
    } catch {
      Reader.toast('Could not load Pomodoro tracker data.');
    }
    renderAll();
  }

  boot();
})();
