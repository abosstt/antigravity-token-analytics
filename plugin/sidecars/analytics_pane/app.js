(() => {
  const THEME_PREF_KEY = 'agy-token-analytics-theme-v1';
  const SPEED_PREF_KEY = 'agy-token-analytics-speed-mode-v1';
  const SCOPE_PREF_KEY = 'agy-token-analytics-scope-v1';
  const SOURCE_PREF_KEY = 'agy-token-analytics-source-v2';
  const BREAKDOWN_OPEN_KEY = 'agy-token-analytics-bd-open-v2';
  const DETAILS_OPEN_KEY = 'agy-token-analytics-dt-open-v2';
  const DETAIL_MODE_KEY = 'agy-token-analytics-dt-mode-v2';
  const QUOTA_OPEN_KEY = 'agy-token-analytics-quota-open-v1';
  const QUOTA_WIN_KEY = 'agy-token-analytics-quota-win-v1';
  const QUOTA_POOL_KEY = 'agy-token-analytics-quota-pool-v1';

  const PRESET_LABELS = {
    '1h': '近 1 小时',
    '6h': '近 6 小时',
    '24h': '近 24 小时',
    today: '今天',
    yesterday: '昨天',
    '7d': '近 7 天',
    week: '本周一至今',
    month: '本月至今',
    '30d': '近 30 天',
    all: '全部历史',
  };

  const $ = (id) => document.getElementById(id);
  const inHostIframe = Boolean(window.parent && window.parent !== window);
  const params = new URLSearchParams(location.search);
  const hostConvId = inHostIframe ? (window.sidecar?.conversationId || params.get('conversationId') || '') : '';
  const reducedMotionMq = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;

  function loadPref(key, fallback) {
    try {
      const v = localStorage.getItem(key);
      return v === null || v === '' ? fallback : v;
    } catch {
      return fallback;
    }
  }

  function savePref(key, val) {
    try {
      localStorage.setItem(key, String(val));
    } catch {}
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function toYmd(ms) {
    const d = new Date(ms);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  function computePresetRange(preset) {
    const now = new Date();
    const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0).getTime();
    if (preset === '1h') return { fromMs: Date.now() - 3_600_000, toMs: null };
    if (preset === '6h') return { fromMs: Date.now() - 6 * 3_600_000, toMs: null };
    if (preset === '24h') return { fromMs: Date.now() - 24 * 3_600_000, toMs: null };
    if (preset === 'today') return { fromMs: startToday, toMs: null };
    if (preset === 'yesterday') {
      const startYesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 0, 0, 0, 0).getTime();
      return { fromMs: startYesterday, toMs: startToday - 1 };
    }
    if (preset === '7d') return { fromMs: Date.now() - 7 * 86_400_000, toMs: null };
    if (preset === 'week') {
      const daysBack = (now.getDay() + 6) % 7;
      const mon = new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysBack, 0, 0, 0, 0).getTime();
      return { fromMs: mon, toMs: null };
    }
    if (preset === 'month') {
      const first = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0).getTime();
      return { fromMs: first, toMs: null };
    }
    if (preset === '30d') return { fromMs: Date.now() - 30 * 86_400_000, toMs: null };
    return { fromMs: null, toMs: null };
  }

  function parseParamList(raw, { allowComma = false } = {}) {
    if (!raw) return [];
    const text = String(raw).trim();
    if (!text) return [];
    if (text.startsWith('[')) {
      try {
        const parsed = JSON.parse(text);
        if (Array.isArray(parsed)) {
          return [...new Set(parsed.map((v) => String(v ?? '').trim()).filter(Boolean))];
        }
      } catch {
        // Fallback to literal string.
      }
    }
    if (allowComma && text.includes(',')) {
      return [...new Set(text.split(',').map((s) => s.trim()).filter(Boolean))];
    }
    return [text];
  }

  function encodeParamList(arr) {
    const clean = [...new Set((arr || []).map((v) => String(v ?? '').trim()).filter(Boolean))];
    if (!clean.length) return '';
    if (clean.length === 1) return clean[0];
    return JSON.stringify(clean);
  }

  const validPresets = new Set([...Object.keys(PRESET_LABELS), 'custom']);
  const validComparePresets = new Set(['prev_period', 'prev_week', 'yesterday', '7d', '30d', 'custom']);
  const initPreset = validPresets.has(params.get('preset')) ? params.get('preset') : '7d';
  const initRange = initPreset === 'custom'
    ? {
        fromMs: params.get('fromMs') ? Number(params.get('fromMs')) : null,
        toMs: params.get('toMs') ? Number(params.get('toMs')) : null,
      }
    : computePresetRange(initPreset);

  const nowDate = new Date();
  const initStartYmd = Number.isFinite(initRange.fromMs) ? toYmd(initRange.fromMs) : toYmd(Date.now() - 7 * 86_400_000);
  const initEndYmd = Number.isFinite(initRange.toMs) ? toYmd(initRange.toMs) : toYmd(Date.now());

  const initCmpFrom = params.get('compareFromMs') ? Number(params.get('compareFromMs')) : null;
  const initCmpTo = params.get('compareToMs') ? Number(params.get('compareToMs')) : null;
  const initCmpStartYmd = Number.isFinite(initCmpFrom) ? toYmd(initCmpFrom) : toYmd(Date.now() - 14 * 86_400_000);
  const initCmpEndYmd = Number.isFinite(initCmpTo) ? toYmd(initCmpTo) : toYmd(Date.now() - 8 * 86_400_000);

  const savedScope = params.get('scope') || loadPref(SCOPE_PREF_KEY, 'all');
  const savedSpeed = params.get('speedMode') || loadPref(SPEED_PREF_KEY, 'step');
  const savedSource = params.get('source') || loadPref(SOURCE_PREF_KEY, 'all');
  const savedSummaryTab = params.get('summaryTab') || 'model';
  const savedDetailMode = params.get('detailMode') || loadPref(DETAIL_MODE_KEY, 'session');
  const savedQuotaWin = params.get('quotaWindow') || loadPref(QUOTA_WIN_KEY, 'weekly');
  const savedQuotaPool = loadPref(QUOTA_POOL_KEY, 'gemini');

  const state = {
    preset: initPreset,
    fromMs: Number.isFinite(initRange.fromMs) ? initRange.fromMs : null,
    toMs: Number.isFinite(initRange.toMs) ? initRange.toMs : null,
    calYear: nowDate.getFullYear(),
    calMonth: nowDate.getMonth(),
    rangeStart: initStartYmd,
    rangeEnd: initEndYmd,
    pickingSecond: false,
    startHhmm: '00:00',
    endHhmm: '23:59',
    exactEndNowMs: null,
    timePopoverOpen: false,

    source: ['all', 'desktop', 'cli'].includes(savedSource) ? savedSource : 'all',
    scope: ['all', 'main', 'subagent'].includes(savedScope) ? savedScope : 'all',
    speedMode: savedSpeed === 'stream' ? 'stream' : 'step',
    families: parseParamList(params.get('family'), { allowComma: true }),
    models: parseParamList(params.get('model')),
    thinkingLevels: parseParamList(params.get('thinkingLevel'), { allowComma: true }),
    workspaces: parseParamList(params.get('workspace')),
    conversationId: params.get('filterConv') || '',
    q: params.get('q') || '',
    sortBy: params.get('sortBy') || 'time',
    sortDir: params.get('sortDir') === 'asc' ? 'asc' : 'desc',
    page: Math.max(1, Number(params.get('page') || 1) || 1),
    pageSize: [20, 50, 100, 200].includes(Number(params.get('pageSize'))) ? Number(params.get('pageSize')) : 20,

    summaryTab: ['model', 'project', 'session'].includes(savedSummaryTab) ? savedSummaryTab : 'model',
    detailMode: ['project', 'session', 'flat'].includes(savedDetailMode) ? savedDetailMode : 'session',
    breakdownOpen: loadPref(BREAKDOWN_OPEN_KEY, 'true') !== 'false',
    detailsOpen: loadPref(DETAILS_OPEN_KEY, 'true') !== 'false',

    compare: {
      active: params.get('compareActive') === '1',
      popoverOpen: false,
      preset: validComparePresets.has(params.get('comparePreset')) ? params.get('comparePreset') : 'prev_period',
      fromMs: Number.isFinite(initCmpFrom) ? initCmpFrom : null,
      toMs: Number.isFinite(initCmpTo) ? initCmpTo : null,
      rangeStart: initCmpStartYmd,
      rangeEnd: initCmpEndYmd,
      pickingSecond: false,
      startHhmm: '00:00',
      endHhmm: '23:59',
      calYear: nowDate.getFullYear(),
      calMonth: nowDate.getMonth(),
      tab: ['family', 'model', 'project'].includes(params.get('compareTab')) ? params.get('compareTab') : 'family',
      data: null,
      loading: false,
    },

    quota: {
      open: loadPref(QUOTA_OPEN_KEY, 'true') !== 'false',
      window: savedQuotaWin === '5h' ? '5h' : 'weekly',
      poolKey: savedQuotaPool === 'claude_gpt' ? 'claude_gpt' : 'gemini',
      loading: false,
      savingManual: false,
      data: null,
      error: '',
    },

    expandedIds: new Set(),
    expandedProjects: new Set(),
    expandedSessions: new Set(),
    sessionStepsCache: new Map(),
    sessionLoadingIds: new Set(),

    pricing: { currency: params.get('currency') === 'CNY' ? 'CNY' : 'USD', fxRate: 7.25, enableLongContextTier: true, models: [] },
    draftPricing: null,
    data: null,
    loading: false,
    exporting: false,
    openingBrowser: false,
    syncingPricing: false,
    updateInfo: null,
    checkingUpdate: false,
    applyingUpdate: false,
  };

  let querySeq = 0;
  let compareSeq = 0;
  let toastTimer = 0;
  let searchTimer = 0;
  const kpiAnimState = new Map();

  if (!inHostIframe || params.get('view') === 'wide') {
    document.body.classList.add('is-wide');
  }

  function syncTheme() {
    if (inHostIframe) {
      const probe = document.createElement('span');
      probe.style.cssText = 'position:absolute;visibility:hidden;color:var(--background, #f7f7f8)';
      document.documentElement.appendChild(probe);
      const c = getComputedStyle(probe).color;
      probe.remove();
      const nums = (c.match(/[\d.]+/g) || []).map(Number);
      if (nums.length >= 3) {
        const scale = c.startsWith('color(') ? 1 : 255;
        const [r, g, b] = nums.slice(0, 3).map((v) => v / scale);
        const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        document.documentElement.dataset.theme = lum < 0.5 ? 'dark' : 'light';
        return;
      }
    }
    const manual = loadPref(THEME_PREF_KEY, '');
    if (manual === 'dark' || manual === 'light') {
      document.documentElement.dataset.theme = manual;
      return;
    }
    const darkMq = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches;
    document.documentElement.dataset.theme = darkMq ? 'dark' : 'light';
  }
  syncTheme();
  if (inHostIframe && typeof MutationObserver === 'function') {
    new MutationObserver(syncTheme).observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['style'],
    });
  }

  if (!inHostIframe) {
    $('btn-open-browser')?.classList.add('hidden');
    $('btn-theme-toggle')?.classList.remove('hidden');
  }
  if (hostConvId) {
    $('btn-current-conv')?.classList.remove('hidden');
  }

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[c]));
  }

  function fmtTokens(n) {
    if (!Number.isFinite(n)) return '—';
    if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
    if (n >= 10_000) return `${(n / 1_000).toFixed(1)}k`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(2)}k`;
    return String(Math.round(n));
  }

  function fmtMoney(usd) {
    if (!Number.isFinite(usd)) return '—';
    const isCny = state.pricing?.currency === 'CNY';
    const fx = Number(state.pricing?.fxRate) || 7.25;
    const val = isCny ? usd * fx : usd;
    const sym = isCny ? '¥' : '$';
    if (val >= 100) return `${sym}${val.toFixed(1)}`;
    if (val >= 1) return `${sym}${val.toFixed(2)}`;
    if (val >= 0.01) return `${sym}${val.toFixed(3)}`;
    if (val > 0) return `${sym}${val.toFixed(4)}`;
    return `${sym}0.00`;
  }

  function fmtSec(ms) {
    if (!Number.isFinite(ms) || ms < 0) return '—';
    if (ms < 1000) return `${(ms / 1000).toFixed(2)}s`;
    return `${(ms / 1000).toFixed(1)}s`;
  }

  function fmtTurnDur(ms) {
    if (!Number.isFinite(ms) || ms <= 0) return '0s';
    const sec = ms / 1000;
    if (sec < 60) return `${sec.toFixed(1)}s`;
    const totalSec = Math.round(sec);
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    if (h > 0) return `${h}h ${m}m`;
    return s > 0 ? `${m}m ${s}s` : `${m}m`;
  }

  function fmtSpeed(tps) {
    if (!Number.isFinite(tps)) return '—';
    return `${tps.toFixed(1)} tok/s`;
  }

  function fmtTime(ms) {
    if (!Number.isFinite(ms) || ms <= 0) return '—';
    const d = new Date(ms);
    return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  }

  function sourceBadge(src) {
    return src === 'cli' ? '<span class="badge badge-cli">CLI</span>' : '';
  }

  function renderHitBadge(ratio, prefix = '', decimals = 0) {
    const pct = Math.max(0, Math.min(100, (Number(ratio) || 0) * 100));
    const cls = pct >= 85 ? 'hit-high' : (pct >= 60 ? 'hit-mid' : (pct >= 30 ? 'hit-low' : 'hit-poor'));
    return `<span class="hit-badge ${cls}">${esc(prefix)}${pct.toFixed(decimals)}%</span>`;
  }

  function levelBadgeClass(level) {
    if (level === 'XHigh') return 'lvl-xhigh';
    if (level === 'High') return 'lvl-high';
    if (level === 'Medium') return 'lvl-medium';
    if (level === 'Low' || level === 'Minimal') return 'lvl-low';
    if (level === '编排自动') return 'lvl-orchestrator';
    return 'lvl-default';
  }

  function showToast(msg, { warn = false, duration = 2600 } = {}) {
    const el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.className = warn ? 'toast warn' : 'toast';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), duration);
  }

  function setAnimatedKpi(id, targetNum, fmtFn) {
    const el = $(id);
    if (!el) return;
    if (!Number.isFinite(targetNum)) {
      el.textContent = '—';
      return;
    }
    const prev = kpiAnimState.get(id);
    if (prev?.raf) cancelAnimationFrame(prev.raf);
    if (reducedMotionMq?.matches || !prev || !Number.isFinite(prev.val) || Math.abs(prev.val - targetNum) < 1e-6) {
      el.textContent = fmtFn(targetNum);
      kpiAnimState.set(id, { val: targetNum, raf: 0 });
      return;
    }
    const fromVal = prev.val;
    const t0 = performance.now();
    const dur = 260;
    const tick = (now) => {
      const p = Math.min(1, (now - t0) / dur);
      const eased = 1 - Math.pow(1 - p, 3);
      const cur = fromVal + (targetNum - fromVal) * eased;
      el.textContent = fmtFn(cur);
      if (p < 1) {
        const raf = requestAnimationFrame(tick);
        kpiAnimState.set(id, { val: cur, raf });
      } else {
        el.textContent = fmtFn(targetNum);
        kpiAnimState.set(id, { val: targetNum, raf: 0 });
      }
    };
    const raf = requestAnimationFrame(tick);
    kpiAnimState.set(id, { val: fromVal, raf });
  }

  // Beatframe-inspired cursor-tracking glass spotlight
  document.addEventListener('pointermove', (e) => {
    const card = e.target?.closest?.('.glass-card');
    if (!card) return;
    const rect = card.getBoundingClientRect();
    card.style.setProperty('--mx', `${(e.clientX - rect.left).toFixed(1)}px`);
    card.style.setProperty('--my', `${(e.clientY - rect.top).toFixed(1)}px`);
  }, { passive: true });

  // Liquid sliding pill indicator sync
  function syncSlidingPills() {
    document.querySelectorAll('.seg-animated').forEach((seg) => {
      const slider = seg.querySelector('.seg-slider');
      const active = seg.querySelector('.seg-btn.active');
      if (!slider || !active || active.offsetWidth <= 0) {
        seg.classList.remove('has-slider');
        if (slider) slider.style.opacity = '0';
        return;
      }
      seg.classList.add('has-slider');
      slider.style.width = `${active.offsetWidth}px`;
      slider.style.transform = `translateX(${active.offsetLeft}px)`;
      slider.style.opacity = '1';
    });
  }

  if (typeof ResizeObserver === 'function') {
    const shell = document.querySelector('.shell');
    if (shell) new ResizeObserver(() => requestAnimationFrame(syncSlidingPills)).observe(shell);
  }

  function populateTimeSelects() {
    const opts = [];
    for (let h = 0; h < 24; h += 1) {
      opts.push(`${pad2(h)}:00`);
      opts.push(`${pad2(h)}:30`);
    }
    opts.push('23:59');
    const build = (sel, current) => {
      if (!sel) return;
      const list = opts.includes(current) ? opts : [...opts, current].sort();
      const hasCurrent = Array.from(sel.options || []).some((o) => o.value === current);
      if (!sel.options || sel.options.length === 0 || !hasCurrent) {
        sel.innerHTML = list.map((v) => `<option value="${v}">${v}</option>`).join('');
      }
      if (sel.value !== current) sel.value = current;
    };
    build($('time-start-hhmm'), state.startHhmm);
    build($('time-end-hhmm'), state.endHhmm);
    build($('cmp-time-start-hhmm'), state.compare.startHhmm);
    build($('cmp-time-end-hhmm'), state.compare.endHhmm);
  }
  populateTimeSelects();

  function renderCalendarGrid({ labelId, gridId, startDisplayId, endDisplayId, hintId, calYear, calMonth, rangeStart, rangeEnd, pickingSecond }) {
    const label = $(labelId);
    const grid = $(gridId);
    if (!label || !grid) return;
    label.textContent = `${calYear} 年 ${pad2(calMonth + 1)} 月`;

    const firstDay = new Date(calYear, calMonth, 1).getDay();
    const offset = (firstDay + 6) % 7;
    const daysInMonth = new Date(calYear, calMonth + 1, 0).getDate();
    const todayIso = toYmd(Date.now());
    const cells = [];
    for (let i = 0; i < offset; i += 1) cells.push('<div></div>');
    for (let d = 1; d <= daysInMonth; d += 1) {
      const iso = `${calYear}-${pad2(calMonth + 1)}-${pad2(d)}`;
      const isStart = iso === rangeStart;
      const isEnd = iso === rangeEnd;
      const inRange = rangeStart && rangeEnd && iso > rangeStart && iso < rangeEnd;
      const isToday = iso === todayIso;
      const cls = ['cal-day'];
      if (isStart || isEnd) cls.push('is-edge');
      else if (inRange) cls.push('in-range');
      if (isToday) cls.push('is-today');
      cells.push(`<button type="button" class="${cls.join(' ')}" data-cal-day="${iso}">${d}</button>`);
    }
    grid.innerHTML = cells.join('');

    if ($(startDisplayId)) $(startDisplayId).textContent = rangeStart || '未选';
    if ($(endDisplayId)) $(endDisplayId).textContent = rangeEnd || rangeStart || '未选';
    if ($(hintId)) {
      $(hintId).textContent = pickingSecond
        ? '请再点选结束日期…'
        : `已选区间：${rangeStart || '—'} ~ ${rangeEnd || rangeStart || '—'}`;
    }
    populateTimeSelects();
  }

  function renderCalendarPopover() {
    renderCalendarGrid({
      labelId: 'cal-month-label',
      gridId: 'cal-grid',
      startDisplayId: 'cal-start-display',
      endDisplayId: 'cal-end-display',
      hintId: 'cal-hint',
      calYear: state.calYear,
      calMonth: state.calMonth,
      rangeStart: state.rangeStart,
      rangeEnd: state.rangeEnd,
      pickingSecond: state.pickingSecond,
    });
  }

  function renderCompareCalendarPopover() {
    if ($('compare-current-a-badge')) {
      $('compare-current-a-badge').textContent = `当前 A：${formatPeriodALabel()}`;
    }
    renderCalendarGrid({
      labelId: 'cmp-cal-month-label',
      gridId: 'cmp-cal-grid',
      startDisplayId: 'cmp-cal-start-display',
      endDisplayId: 'cmp-cal-end-display',
      hintId: 'cmp-cal-hint',
      calYear: state.compare.calYear,
      calMonth: state.compare.calMonth,
      rangeStart: state.compare.rangeStart,
      rangeEnd: state.compare.rangeEnd,
      pickingSecond: state.compare.pickingSecond,
    });
  }

  function formatTimeTriggerLabel() {
    if (state.preset === 'custom') {
      const s = state.rangeStart ? `${state.rangeStart.slice(5)} ${state.startHhmm}` : '最早';
      const e = state.rangeEnd ? `${state.rangeEnd.slice(5)} ${state.endHhmm}` : '此刻';
      return `${s} ~ ${e}`;
    }
    if (['1h', '6h', '24h', 'week', 'month'].includes(state.preset)) {
      return PRESET_LABELS[state.preset];
    }
    return '自定义 / 月历';
  }

  function formatPeriodALabel() {
    if (state.preset !== 'custom' && PRESET_LABELS[state.preset]) {
      return PRESET_LABELS[state.preset];
    }
    if (Number.isFinite(state.fromMs) || Number.isFinite(state.toMs)) {
      const s = Number.isFinite(state.fromMs) ? fmtTime(state.fromMs).slice(0, 11) : '最早';
      const e = Number.isFinite(state.toMs) ? fmtTime(state.toMs).slice(0, 11) : '此刻';
      return `${s} ~ ${e}`;
    }
    return '全部历史';
  }

  function getPeriodABoundsForCompare() {
    if (state.preset !== 'custom' && state.preset !== 'all') {
      const r = computePresetRange(state.preset);
      const aTo = Number.isFinite(r.toMs) ? r.toMs : Date.now();
      const aFrom = Number.isFinite(r.fromMs) ? r.fromMs : aTo - 7 * 86_400_000;
      return { fromMs: aFrom, toMs: aTo, usedAllFallback: false };
    }
    if (Number.isFinite(state.fromMs) || Number.isFinite(state.toMs)) {
      const aTo = Number.isFinite(state.toMs) ? state.toMs : Date.now();
      const aFrom = Number.isFinite(state.fromMs) ? state.fromMs : aTo - 7 * 86_400_000;
      return { fromMs: aFrom, toMs: aTo, usedAllFallback: false };
    }
    const nowMs = Date.now();
    return { fromMs: nowMs - 7 * 86_400_000, toMs: nowMs, usedAllFallback: true };
  }

  function computeCompareRange(preset) {
    let fromMs = null;
    let toMs = null;
    let fallbackNote = '';
    if (preset === 'prev_period') {
      const a = getPeriodABoundsForCompare();
      const dur = Math.max(60_000, a.toMs - a.fromMs);
      toMs = a.fromMs - 1;
      fromMs = toMs - dur;
      if (a.usedAllFallback) {
        fallbackNote = '当前期为「全部历史」无起止边界，已取近 7 天上一周期作为基准期 B';
      }
    } else if (preset === 'prev_week') {
      const a = getPeriodABoundsForCompare();
      fromMs = a.fromMs - 7 * 86_400_000;
      toMs = a.toMs - 7 * 86_400_000;
    } else {
      const r = computePresetRange(preset);
      fromMs = r.fromMs;
      toMs = Number.isFinite(r.toMs) ? r.toMs : Date.now();
    }
    return { fromMs, toMs, fallbackNote };
  }

  function applyCompareBoundsToState(fromMs, toMs, preset) {
    state.compare.preset = preset;
    state.compare.fromMs = Number.isFinite(fromMs) ? fromMs : null;
    state.compare.toMs = Number.isFinite(toMs) ? toMs : null;
    if (Number.isFinite(fromMs)) {
      const d = new Date(fromMs);
      state.compare.rangeStart = toYmd(fromMs);
      state.compare.startHhmm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
      state.compare.calYear = d.getFullYear();
      state.compare.calMonth = d.getMonth();
    }
    if (Number.isFinite(toMs)) {
      const d = new Date(toMs);
      state.compare.rangeEnd = toYmd(toMs);
      state.compare.endHhmm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    }
    state.compare.pickingSecond = false;
  }

  function buildSharedFilterParams(usp, { overrideConvId = undefined } = {}) {
    usp.set('scope', state.scope);
    usp.set('source', state.source);
    usp.set('speedMode', state.speedMode);
    const fStr = encodeParamList(state.families);
    const mStr = encodeParamList(state.models);
    const lStr = encodeParamList(state.thinkingLevels);
    const wStr = encodeParamList(state.workspaces);
    if (fStr) usp.set('family', fStr);
    if (mStr) usp.set('model', mStr);
    if (lStr) usp.set('thinkingLevel', lStr);
    if (wStr) usp.set('workspace', wStr);
    const cid = overrideConvId !== undefined ? overrideConvId : state.conversationId;
    if (cid) usp.set('conversationId', cid);
    if (state.q && overrideConvId === undefined) usp.set('q', state.q);
  }

  function buildQueryString({ forExport = false, includePage = true, forBrowser = false, overrideConvId = undefined } = {}) {
    const usp = new URLSearchParams();
    if (!forExport && state.preset) usp.set('preset', state.preset);
    if (Number.isFinite(state.fromMs)) usp.set('fromMs', String(state.fromMs));
    if (Number.isFinite(state.toMs)) usp.set('toMs', String(state.toMs));
    buildSharedFilterParams(usp, { overrideConvId });
    if (forBrowser && usp.has('conversationId')) {
      const cid = usp.get('conversationId');
      usp.delete('conversationId');
      usp.set('filterConv', cid);
    }
    usp.set('sortBy', state.sortBy);
    usp.set('sortDir', state.sortDir);
    if (forBrowser) {
      usp.set('summaryTab', state.summaryTab);
      usp.set('detailMode', state.detailMode);
      usp.set('currency', state.pricing?.currency || 'USD');
      if (state.compare.active) {
        usp.set('compareActive', '1');
        if (state.compare.preset) usp.set('comparePreset', state.compare.preset);
        if (Number.isFinite(state.compare.fromMs)) usp.set('compareFromMs', String(state.compare.fromMs));
        if (Number.isFinite(state.compare.toMs)) usp.set('compareToMs', String(state.compare.toMs));
        usp.set('compareTab', state.compare.tab);
      }
      usp.set('quotaWindow', state.quota.window);
    }
    if (includePage && !forExport) {
      usp.set('page', String(state.page));
      usp.set('pageSize', String(state.pageSize));
    } else if (!forExport) {
      usp.set('pageSize', String(state.pageSize));
    }
    return usp.toString();
  }

  function buildCompareQueryString() {
    const usp = new URLSearchParams();
    const aBounds = state.preset === 'all' && !Number.isFinite(state.fromMs) && !Number.isFinite(state.toMs) && state.compare.preset === 'prev_period'
      ? getPeriodABoundsForCompare()
      : { fromMs: state.fromMs, toMs: Number.isFinite(state.toMs) ? state.toMs : (Number.isFinite(state.fromMs) ? Date.now() : null) };
    if (Number.isFinite(aBounds.fromMs)) usp.set('fromMs', String(aBounds.fromMs));
    if (Number.isFinite(aBounds.toMs)) usp.set('toMs', String(aBounds.toMs));
    if (Number.isFinite(state.compare.fromMs)) usp.set('compareFromMs', String(state.compare.fromMs));
    if (Number.isFinite(state.compare.toMs)) usp.set('compareToMs', String(state.compare.toMs));
    buildSharedFilterParams(usp);
    return usp.toString();
  }

  function positionPopover(popEl) {
    if (!popEl || popEl.classList.contains('hidden')) return;
    const chromeRect = $('sticky-chrome')?.getBoundingClientRect();
    const belowTop = chromeRect ? Math.round(chromeRect.bottom + 6) : 72;
    const availBelow = window.innerHeight - belowTop - 10;
    const top = availBelow >= 340
      ? belowTop
      : Math.max(10, Math.min(belowTop, 56));
    const maxHeight = Math.max(240, window.innerHeight - top - 10);
    popEl.style.top = `${top}px`;
    popEl.style.maxHeight = `${maxHeight}px`;
  }

  function syncControlsFromState() {
    document.querySelectorAll('#source-seg [data-source]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.source === state.source);
    });
    document.querySelectorAll('#quick-preset-group [data-preset], #preset-group [data-preset]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.preset === state.preset);
    });
    const isExtendedTime = state.preset === 'custom' || ['1h', '6h', '24h', 'week', 'month'].includes(state.preset);
    $('btn-time-trigger')?.classList.toggle('is-custom-active', isExtendedTime);
    document.querySelectorAll('#scope-seg [data-scope]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.scope === state.scope);
    });
    document.querySelectorAll('#speed-seg [data-speed]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.speed === state.speedMode);
    });
    document.querySelectorAll('#summary-tab-seg [data-summary-tab]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.summaryTab === state.summaryTab);
    });
    document.querySelectorAll('#detail-mode-seg [data-detail-mode]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.detailMode === state.detailMode);
    });

    if ($('time-trigger-label')) $('time-trigger-label').textContent = formatTimeTriggerLabel();
    $('btn-time-trigger')?.setAttribute('aria-expanded', state.timePopoverOpen ? 'true' : 'false');
    $('time-popover')?.classList.toggle('hidden', !state.timePopoverOpen);
    if (state.timePopoverOpen) {
      renderCalendarPopover();
      positionPopover($('time-popover'));
    }

    const cmpTrig = $('btn-compare-trigger');
    if (cmpTrig) {
      cmpTrig.classList.toggle('is-compare-active', state.compare.active || state.compare.popoverOpen);
      cmpTrig.setAttribute('aria-expanded', state.compare.popoverOpen ? 'true' : 'false');
    }
    if ($('compare-trigger-label')) {
      if (state.compare.active && (Number.isFinite(state.compare.fromMs) || Number.isFinite(state.compare.toMs))) {
        const bs = Number.isFinite(state.compare.fromMs) ? toYmd(state.compare.fromMs).slice(5) : '最早';
        const be = Number.isFinite(state.compare.toMs) ? toYmd(state.compare.toMs).slice(5) : '此刻';
        $('compare-trigger-label').textContent = `vs ${bs}~${be}`;
      } else {
        $('compare-trigger-label').textContent = '对比';
      }
    }
    $('compare-popover')?.classList.toggle('hidden', !state.compare.popoverOpen);
    $('btn-exit-compare-pop')?.classList.toggle('hidden', !state.compare.active);
    if (state.compare.popoverOpen) {
      renderCompareCalendarPopover();
      positionPopover($('compare-popover'));
    }

    document.querySelectorAll('#compare-preset-group [data-compare-preset]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.comparePreset === state.compare.preset);
    });
    document.querySelectorAll('#compare-tab-seg [data-compare-tab]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.compareTab === state.compare.tab);
    });
    renderFamilyPills();

    const cur = state.pricing?.currency === 'CNY' ? 'CNY' : 'USD';
    if ($('pricing-trigger-label')) $('pricing-trigger-label').textContent = `${cur === 'CNY' ? '¥ CNY' : '$ USD'} · 费率`;
    if ($('kpi-cost-label')) $('kpi-cost-label').textContent = `参考 API 消耗 (${cur})`;
    if ($('quota-th-full-cost')) $('quota-th-full-cost').textContent = `推算满池金额 (${cur})`;
    if ($('bd-cost-th')) $('bd-cost-th').textContent = `费用 (${cur})`;
    if ($('proj-cost-th')) $('proj-cost-th').textContent = `费用 (${cur})`;
    if ($('sess-cost-th')) $('sess-cost-th').textContent = `费用 (${cur})`;
    if ($('steps-cost-th')) {
      const ind = state.sortBy === 'cost' ? (state.sortDir === 'asc' ? '↑' : '↓') : '';
      $('steps-cost-th').innerHTML = `费用 (${cur}) <span class="sort-ind">${esc(ind)}</span>`;
    }

    if ($('search-input') && $('search-input').value !== state.q) $('search-input').value = state.q;
    if ($('pagesize-select')) $('pagesize-select').value = String(state.pageSize);
    if ($('narrow-sort-select')) {
      const targetVal = `${state.sortBy}:${state.sortDir}`;
      const sel = $('narrow-sort-select');
      if ([...sel.options].some((o) => o.value === targetVal)) sel.value = targetVal;
    }

    if ($('btn-current-conv') && hostConvId) {
      $('btn-current-conv').classList.toggle('active', state.conversationId === hostConvId);
    }

    const convBar = $('active-conv-bar');
    if (convBar) {
      if (state.conversationId) {
        const matchConv = state.data?.facets?.conversations?.find((c) => c.conversationId === state.conversationId);
        const label = matchConv ? `${matchConv.convTitle} (${state.conversationId.slice(0, 8)})` : state.conversationId;
        $('active-conv-label').textContent = `已限定会话：${label}`;
        convBar.classList.remove('hidden');
      } else {
        convBar.classList.add('hidden');
      }
    }

    $('btn-toggle-breakdown')?.setAttribute('aria-expanded', state.breakdownOpen ? 'true' : 'false');
    $('breakdown-collapse')?.classList.toggle('is-open', state.breakdownOpen);
    $('btn-toggle-quota-est')?.setAttribute('aria-expanded', state.quota.open ? 'true' : 'false');
    $('quota-est-collapse')?.classList.toggle('is-open', state.quota.open);
    $('btn-toggle-details')?.setAttribute('aria-expanded', state.detailsOpen ? 'true' : 'false');
    $('details-collapse')?.classList.toggle('is-open', state.detailsOpen);

    document.querySelectorAll('#quota-window-seg [data-quota-win]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.quotaWin === state.quota.window);
    });
    document.querySelectorAll('#quota-pool-seg [data-quota-pool]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.quotaPool === state.quota.poolKey);
    });

    $('summary-model-view')?.classList.toggle('hidden', state.summaryTab !== 'model');
    $('summary-project-view')?.classList.toggle('hidden', state.summaryTab !== 'project');
    $('summary-session-view')?.classList.toggle('hidden', state.summaryTab !== 'session');

    $('project-groups-wrap')?.classList.toggle('hidden', state.detailMode !== 'project');
    $('session-groups-wrap')?.classList.toggle('hidden', state.detailMode !== 'session');
    $('flat-steps-wrap')?.classList.toggle('hidden', state.detailMode !== 'flat');
    $('flat-controls')?.classList.toggle('hidden', state.detailMode !== 'flat');

    document.querySelectorAll('.steps-table th.sortable').forEach((th) => {
      const col = th.dataset.sort;
      const active = col === state.sortBy;
      th.classList.toggle('sort-active', active);
      const ind = th.querySelector('.sort-ind');
      if (ind) ind.textContent = active ? (state.sortDir === 'asc' ? '↑' : '↓') : '';
    });

    const isStream = state.speedMode === 'stream';
    if ($('kpi-speed-label')) $('kpi-speed-label').textContent = isStream ? '加权流式 tok/s' : '加权步均 tok/s';
    if ($('bd-speed-th')) $('bd-speed-th').textContent = isStream ? '流式 tok/s' : '步均 tok/s';
    if ($('proj-speed-th')) $('proj-speed-th').textContent = isStream ? '流式 tok/s' : '步均 tok/s';
    if ($('steps-speed-th')) {
      const ind = state.sortBy === 'tokPerSec' ? (state.sortDir === 'asc' ? '↑' : '↓') : '';
      $('steps-speed-th').innerHTML = `${isStream ? '流式' : '步均'} tok/s <span class="sort-ind">${esc(ind)}</span>`;
    }

    const hasActiveFilters = Boolean(
      state.preset !== '7d' ||
      state.scope !== 'all' ||
      state.source !== 'all' ||
      state.families.length > 0 ||
      state.models.length > 0 ||
      state.thinkingLevels.length > 0 ||
      state.workspaces.length > 0 ||
      state.conversationId ||
      state.compare.active ||
      state.q
    );
    $('btn-reset')?.classList.toggle('has-active-filters', hasActiveFilters);

    syncAllCustomSelects();
    syncSlidingPills();
    requestAnimationFrame(syncSlidingPills);
  }

  function renderFamilyPills() {
    const group = $('family-filter-group');
    if (!group) return;
    const rawFacets = Array.isArray(state.data?.facets?.families) && state.data.facets.families.length
      ? state.data.facets.families
      : [{ value: 'Gemini', count: null }, { value: 'Claude', count: null }];
    const countMap = new Map(rawFacets.map((it) => [it.value, it.count]));
    const keys = [];
    for (const base of ['Gemini', 'Claude', 'GPT', '其他']) {
      if (base === 'Gemini' || base === 'Claude' || (countMap.get(base) || 0) > 0 || state.families.includes(base)) {
        keys.push(base);
      }
    }
    for (const [k] of countMap) {
      if (!keys.includes(k)) keys.push(k);
    }

    const toneFor = (fam) => (fam === 'Gemini' ? 'gemini' : (fam === 'Claude' ? 'claude' : (fam === 'GPT' ? 'gpt' : 'other')));
    group.innerHTML = keys.map((fam) => {
      const cnt = countMap.get(fam);
      const cntTxt = cnt === null || cnt === undefined ? '—' : String(cnt);
      const active = state.families.includes(fam);
      return `
        <button type="button" class="family-pill${active ? ' active' : ''}" data-family="${esc(fam)}" data-tone="${toneFor(fam)}" aria-pressed="${active ? 'true' : 'false'}">
          <span class="family-dot" aria-hidden="true"></span>
          <span class="family-name">${esc(fam)}</span>
          <span class="family-cnt">${esc(cntTxt)}</span>
        </button>
      `;
    }).join('');

    const hintEl = $('family-strip-hint');
    if (hintEl) {
      hintEl.textContent = state.families.length > 0
        ? `已选 ${state.families.length} 项：${state.families.join(' + ')}`
        : '可多选 · 未选即全部';
    }
  }

  const customSelectMap = new Map();
  let openDdRec = null;
  let ddAutoCloseTimer = null;

  function dotToneForOption(selectId, val) {
    if (!val) return 'cyan';
    if (selectId === 'model-select') return 'violet';
    if (selectId === 'level-select') return 'warn';
    if (selectId === 'workspace-select' || selectId === 'detail-project-select') return 'cache';
    if (selectId === 'detail-session-select') return 'primary';
    if (selectId === 'narrow-sort-select') return val === 'time:desc' ? 'cyan' : 'violet';
    if (selectId === 'pagesize-select') return val === '20' ? 'cyan' : 'primary';
    return 'cyan';
  }

  function cancelDdAutoClose() {
    if (ddAutoCloseTimer) {
      clearTimeout(ddAutoCloseTimer);
      ddAutoCloseTimer = null;
    }
  }

  function closeActiveDropdown() {
    cancelDdAutoClose();
    const rec = openDdRec;
    if (!rec) return;
    openDdRec = null;
    rec.wrapper.classList.remove('is-open');
    rec.menu.classList.remove('is-open');
    rec.trigger.setAttribute('aria-expanded', 'false');
  }

  function scheduleDdAutoClose(delayMs = 180) {
    if (!openDdRec || ddAutoCloseTimer) return;
    ddAutoCloseTimer = setTimeout(() => {
      ddAutoCloseTimer = null;
      closeActiveDropdown();
    }, delayMs);
  }

  function syncCustomSelect(el) {
    const rec = customSelectMap.get(el);
    if (rec) rec.sync();
  }

  function syncAllCustomSelects() {
    customSelectMap.forEach((rec) => rec.sync());
  }

  function trapScrollBoundary(el) {
    if (!el || el.dataset.scrollTrapped) return;
    el.dataset.scrollTrapped = '1';
    el.addEventListener('wheel', (e) => {
      const dy = e.deltaY;
      const dx = e.deltaX;
      const maxTop = el.scrollHeight - el.clientHeight;
      if (maxTop <= 0) {
        if (Math.abs(dy) >= Math.abs(dx)) e.preventDefault();
        e.stopPropagation();
        return;
      }
      if ((dy < 0 && el.scrollTop <= 0) || (dy > 0 && el.scrollTop >= maxTop - 1)) {
        e.preventDefault();
      }
      e.stopPropagation();
    }, { passive: false });
  }

  function enhanceCustomSelect(selectEl, defaultVal = '') {
    if (!selectEl || customSelectMap.has(selectEl)) return;
    selectEl.classList.add('ta-native-select-hidden');
    selectEl.tabIndex = -1;

    const wrapper = document.createElement('div');
    wrapper.className = 'ta-dd';

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'ta-dd-trigger';
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    if (selectEl.getAttribute('aria-label')) {
      trigger.setAttribute('aria-label', selectEl.getAttribute('aria-label'));
    }
    trigger.innerHTML =
      '<span class="ta-dd-val"></span>' +
      '<svg class="ta-dd-chevron" viewBox="0 0 16 16" fill="none" aria-hidden="true">' +
      '<path d="M4 6l4 4 4-4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';

    wrapper.appendChild(trigger);
    selectEl.insertAdjacentElement('afterend', wrapper);

    const menu = document.createElement('div');
    menu.className = 'ta-dd-menu';
    menu.setAttribute('role', 'listbox');
    const inner = document.createElement('div');
    inner.className = 'ta-dd-menu-inner';
    menu.appendChild(inner);
    trapScrollBoundary(menu);
    document.body.appendChild(menu);

    const valSpan = trigger.querySelector('.ta-dd-val');

    function moveTrack(item) {
      const track = inner.querySelector('.ta-dd-track');
      if (!track || !item) return;
      track.style.height = `${item.offsetHeight}px`;
      track.style.transform = `translateY(${item.offsetTop}px)`;
      track.style.opacity = '1';
    }

    function sync() {
      const opts = Array.from(selectEl.options || []);
      const curVal = selectEl.value;
      const selectedOpt = opts.find((o) => o.value === curVal) || opts[0];
      const text = selectedOpt ? selectedOpt.textContent : '';
      if (valSpan) valSpan.textContent = text;
      trigger.title = text;
      wrapper.classList.toggle('is-filtered', curVal !== defaultVal);

      inner.innerHTML = '<div class="ta-dd-track" aria-hidden="true"></div>';
      opts.forEach((opt, idx) => {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'ta-dd-item' + (opt.value === curVal ? ' is-selected' : '');
        item.setAttribute('role', 'option');
        item.setAttribute('aria-selected', String(opt.value === curVal));
        item.dataset.val = opt.value;
        item.title = opt.textContent;
        item.style.setProperty('--dd-d', `${Math.min(idx, 10) * 24}ms`);
        const tone = dotToneForOption(selectEl.id, opt.value);
        item.innerHTML =
          `<span class="ta-dd-dot ${tone}"></span>` +
          `<span class="ta-dd-item-txt">${esc(opt.textContent)}</span>`;

        item.addEventListener('mouseenter', () => moveTrack(item));
        item.addEventListener('click', (e) => {
          e.stopPropagation();
          const chosenVal = opt.value;
          closeActiveDropdown();
          if (selectEl.value !== chosenVal) {
            selectEl.value = chosenVal;
            sync();
            selectEl.dispatchEvent(new Event('change', { bubbles: true }));
          }
        });
        inner.appendChild(item);
      });
    }

    const rec = { wrapper, trigger, menu, sync, isMulti: false };
    customSelectMap.set(selectEl, rec);
    sync();

    trigger.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = openDdRec !== rec;
      closeActiveDropdown();
      if (!willOpen) return;

      sync();
      menu.style.visibility = 'hidden';
      menu.classList.add('is-open');
      const trigRect = trigger.getBoundingClientRect();
      const menuW = Math.max(menu.offsetWidth, trigRect.width, 164);
      const menuH = Math.min(menu.scrollHeight || 160, 260);
      const fitsBelow = trigRect.bottom + 6 + menuH <= window.innerHeight - 8;
      const top = fitsBelow
        ? trigRect.bottom + 6
        : Math.max(8, trigRect.top - 6 - menuH);
      const left = Math.max(8, Math.min(window.innerWidth - menuW - 8, trigRect.left));
      menu.classList.toggle('is-above', !fitsBelow);
      menu.style.minWidth = `${Math.round(menuW)}px`;
      menu.style.top = `${Math.round(top)}px`;
      menu.style.left = `${Math.round(left)}px`;
      menu.style.visibility = '';

      openDdRec = rec;
      wrapper.classList.add('is-open');
      trigger.setAttribute('aria-expanded', 'true');
      const selectedItem = inner.querySelector('.ta-dd-item.is-selected') || inner.querySelector('.ta-dd-item');
      if (selectedItem && typeof selectedItem.scrollIntoView === 'function') {
        selectedItem.scrollIntoView({ block: 'nearest' });
      }
      requestAnimationFrame(() => moveTrack(selectedItem));
    });
  }

  function enhanceMultiSelect(selectEl, { getSelected, setSelected, defaultLabel, shortName, onChange }) {
    if (!selectEl || customSelectMap.has(selectEl)) return;
    selectEl.classList.add('ta-native-select-hidden');
    selectEl.tabIndex = -1;

    const wrapper = document.createElement('div');
    wrapper.className = 'ta-dd';

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'ta-dd-trigger';
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    if (selectEl.getAttribute('aria-label')) {
      trigger.setAttribute('aria-label', selectEl.getAttribute('aria-label'));
    }
    trigger.innerHTML =
      '<span class="ta-dd-val"></span>' +
      '<svg class="ta-dd-chevron" viewBox="0 0 16 16" fill="none" aria-hidden="true">' +
      '<path d="M4 6l4 4 4-4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';

    wrapper.appendChild(trigger);
    selectEl.insertAdjacentElement('afterend', wrapper);

    const menu = document.createElement('div');
    menu.className = 'ta-dd-menu ta-dd-multi';
    menu.setAttribute('role', 'listbox');
    menu.setAttribute('aria-multiselectable', 'true');
    const inner = document.createElement('div');
    inner.className = 'ta-dd-menu-inner';
    menu.appendChild(inner);
    trapScrollBoundary(menu);
    document.body.appendChild(menu);

    const valSpan = trigger.querySelector('.ta-dd-val');

    function moveTrack(item) {
      const track = inner.querySelector('.ta-dd-track');
      if (!track || !item) return;
      track.style.height = `${item.offsetHeight}px`;
      track.style.transform = `translateY(${item.offsetTop}px)`;
      track.style.opacity = '1';
    }

    function sync() {
      const selected = Array.isArray(getSelected()) ? getSelected() : [];
      const selectedSet = new Set(selected);
      const opts = Array.from(selectEl.options || []).filter((o) => o.value !== '');
      const validValues = opts.map((o) => o.value);

      let trigText = defaultLabel;
      if (selected.length === 1) {
        const hit = opts.find((o) => o.value === selected[0]);
        trigText = hit ? (hit.dataset.label || hit.value) : selected[0];
      } else if (selected.length > 1) {
        trigText = `${shortName} · ${selected.length} 项`;
      }
      if (valSpan) valSpan.textContent = trigText;
      trigger.title = selected.length > 0 ? selected.join(' / ') : defaultLabel;
      wrapper.classList.toggle('is-filtered', selected.length > 0);

      inner.innerHTML = '';

      const head = document.createElement('div');
      head.className = 'ta-dd-menu-head';
      head.innerHTML =
        `<span class="ta-dd-multi-stat">${selected.length > 0 ? `已选 ${selected.length} 项` : `全部${shortName}`}</span>` +
        '<span class="ta-dd-multi-actions">' +
        (validValues.length > 1 ? '<button type="button" class="ta-dd-mini-btn" data-dd-action="all">全选</button>' : '') +
        (selected.length > 0 ? '<button type="button" class="ta-dd-mini-btn" data-dd-action="clear">清空</button>' : '') +
        '<button type="button" class="ta-dd-mini-btn is-done" data-dd-action="done">完成</button>' +
        '</span>';
      head.addEventListener('click', (e) => {
        e.stopPropagation();
        const actBtn = e.target?.closest?.('[data-dd-action]');
        if (!actBtn) return;
        const act = actBtn.dataset.ddAction;
        if (act === 'done') {
          closeActiveDropdown();
          return;
        }
        if (act === 'clear') {
          setSelected([]);
          sync();
          onChange([]);
          return;
        }
        if (act === 'all') {
          const allNext = [...new Set([...selected, ...validValues])];
          setSelected(allNext);
          sync();
          onChange(allNext);
        }
      });
      inner.appendChild(head);

      const track = document.createElement('div');
      track.className = 'ta-dd-track';
      track.setAttribute('aria-hidden', 'true');
      inner.appendChild(track);

      if (!opts.length) {
        const empty = document.createElement('div');
        empty.className = 'empty-cell';
        empty.style.padding = '10px 8px';
        empty.textContent = '暂无可选项';
        inner.appendChild(empty);
        return;
      }

      opts.forEach((opt, idx) => {
        const isSel = selectedSet.has(opt.value);
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'ta-dd-item' + (isSel ? ' is-selected' : '');
        item.setAttribute('role', 'option');
        item.setAttribute('aria-selected', String(isSel));
        item.dataset.val = opt.value;
        item.title = opt.textContent;
        item.style.setProperty('--dd-d', `${Math.min(idx, 10) * 20}ms`);
        const tone = dotToneForOption(selectEl.id, opt.value);
        const rawLabel = opt.dataset.label || opt.value;
        const rawCount = opt.dataset.count;
        item.innerHTML =
          `<span class="ta-dd-check" aria-hidden="true">${isSel ? '✓' : ''}</span>` +
          `<span class="ta-dd-dot ${tone}"></span>` +
          `<span class="ta-dd-item-txt">${esc(rawLabel)}</span>` +
          (rawCount !== undefined ? `<span class="ta-dd-count-tag">${esc(rawCount)}</span>` : '');

        item.addEventListener('mouseenter', () => moveTrack(item));
        item.addEventListener('click', (e) => {
          e.stopPropagation();
          const cur = Array.isArray(getSelected()) ? [...getSelected()] : [];
          const i = cur.indexOf(opt.value);
          if (i >= 0) cur.splice(i, 1);
          else cur.push(opt.value);
          setSelected(cur);
          sync();
          onChange(cur);
        });
        inner.appendChild(item);
      });
    }

    const rec = { wrapper, trigger, menu, sync, isMulti: true };
    customSelectMap.set(selectEl, rec);
    sync();

    trigger.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = openDdRec !== rec;
      closeActiveDropdown();
      if (!willOpen) return;

      sync();
      menu.style.visibility = 'hidden';
      menu.classList.add('is-open');
      const trigRect = trigger.getBoundingClientRect();
      const menuW = Math.max(menu.offsetWidth, trigRect.width, 200);
      const menuH = Math.min(menu.scrollHeight || 180, 280);
      const fitsBelow = trigRect.bottom + 6 + menuH <= window.innerHeight - 8;
      const top = fitsBelow
        ? trigRect.bottom + 6
        : Math.max(8, trigRect.top - 6 - menuH);
      const left = Math.max(8, Math.min(window.innerWidth - menuW - 8, trigRect.left));
      menu.classList.toggle('is-above', !fitsBelow);
      menu.style.minWidth = `${Math.round(menuW)}px`;
      menu.style.top = `${Math.round(top)}px`;
      menu.style.left = `${Math.round(left)}px`;
      menu.style.visibility = '';

      openDdRec = rec;
      wrapper.classList.add('is-open');
      trigger.setAttribute('aria-expanded', 'true');
      const firstSel = inner.querySelector('.ta-dd-item.is-selected') || inner.querySelector('.ta-dd-item');
      requestAnimationFrame(() => moveTrack(firstSel));
    });
  }

  function populateSelect(el, items, currentValues, defaultLabel) {
    if (!el) return;
    const selectedArr = Array.isArray(currentValues) ? currentValues : (currentValues ? [currentValues] : []);
    const opts = [`<option value="">${esc(defaultLabel)}</option>`];
    const seen = new Set();
    for (const it of items || []) {
      seen.add(it.value);
      opts.push(`<option value="${esc(it.value)}" data-label="${esc(it.value)}" data-count="${it.count}">${esc(it.value)} (${it.count})</option>`);
    }
    for (const val of selectedArr) {
      if (val && !seen.has(val)) {
        opts.push(`<option value="${esc(val)}" data-label="${esc(val)}" data-count="0">${esc(val)} (0)</option>`);
      }
    }
    el.innerHTML = opts.join('');
    el.value = selectedArr[0] || '';
    syncCustomSelect(el);
  }

  function populateSessionSelect(conversations) {
    const el = $('detail-session-select');
    if (!el) return;
    const opts = ['<option value="">全部会话</option>'];
    for (const c of conversations || []) {
      const tag = c.source === 'cli' ? '[CLI] ' : '';
      opts.push(`<option value="${esc(c.conversationId)}">${esc(tag + c.convTitle)} (${c.count}步 · ${fmtMoney(c.totalCostUsd)})</option>`);
    }
    if (state.conversationId && !(conversations || []).some((c) => c.conversationId === state.conversationId)) {
      opts.push(`<option value="${esc(state.conversationId)}">${esc(state.conversationId.slice(0, 8))}</option>`);
    }
    el.innerHTML = opts.join('');
    el.value = state.conversationId || '';
    syncCustomSelect(el);
  }

  function renderKpis(sum, indexStats) {
    if (!sum) return;
    setAnimatedKpi('kpi-cost-val', sum.totalCostUsd || 0, fmtMoney);
    if ($('kpi-cost-saved')) $('kpi-cost-saved').textContent = `缓存已省 ${fmtMoney(sum.savedCostUsd || 0)}`;
    if ($('kpi-cost-sub')) {
      $('kpi-cost-sub').textContent = `输入 ${fmtMoney(sum.inputCostUsd || 0)} · 缓存 ${fmtMoney(sum.cacheCostUsd || 0)} · 输出 ${fmtMoney(sum.outputCostUsd || 0)}`;
    }

    setAnimatedKpi('kpi-total-tokens', sum.totalTokens || 0, fmtTokens);
    $('kpi-total-sub').innerHTML = `净 ${fmtTokens(sum.totalNetTokens)} · ${sum.stepCount} 步 · ${sum.conversationCount} 会话 · 命中 ${renderHitBadge(sum.cacheHitRatio, '', 1)}`;

    if ($('kpi-dedup-badge')) {
      const dd = indexStats?.dedupedSteps || 0;
      $('kpi-dedup-badge').textContent = dd > 0 ? `全局已去重 ${dd} 步` : '';
    }

    setAnimatedKpi('kpi-cache-tokens', sum.totalCacheReadTokens || 0, fmtTokens);
    $('kpi-cache-sub').innerHTML = `命中 ${renderHitBadge(sum.cacheHitRatio, '', 1)} · 新增 ${fmtTokens(sum.totalUncachedInputTokens)}`;

    setAnimatedKpi('kpi-output-tokens', sum.totalOutputTokens || 0, fmtTokens);
    $('kpi-output-sub').textContent = sum.thinkingStepsCount > 0
      ? `思考 ${fmtTokens(sum.totalThinkingTokens)} (${sum.thinkingStepsCount}步拆分)`
      : '所选步未拆出思考 Token';

    const isStream = state.speedMode === 'stream';
    const primarySpeed = isStream ? sum.weightedStreamTokPerSec : sum.weightedStepTokPerSec;
    const otherSpeed = isStream ? sum.weightedStepTokPerSec : sum.weightedStreamTokPerSec;
    $('kpi-avg-speed').textContent = fmtSpeed(primarySpeed);
    $('kpi-avg-speed-sub').textContent = `${isStream ? '步均' : '流式'} ${fmtSpeed(otherSpeed)} · 均TTFT ${fmtSec(sum.avgTtftMs)}`;

    $('kpi-total-dur').textContent = fmtTurnDur(sum.totalDurationMs);
    $('kpi-total-dur-sub').textContent = `均耗时 ${fmtSec(sum.avgDurationMs)} · 流式累计 ${fmtTurnDur(sum.totalStreamMs)}`;
  }

  function renderBreakdown(data) {
    const groups = Array.isArray(data?.byModelLevel) ? data.byModelLevel : [];
    const projects = Array.isArray(data?.byProject) ? data.byProject : [];
    const sessions = Array.isArray(data?.bySession) ? data.bySession : [];
    const isStream = state.speedMode === 'stream';

    if ($('breakdown-title')) {
      if (state.summaryTab === 'project') $('breakdown-title').textContent = `按项目排行 (${projects.length})`;
      else if (state.summaryTab === 'session') $('breakdown-title').textContent = `按会话排行 (${data?.totalSessionsMatched ?? sessions.length})`;
      else $('breakdown-title').textContent = `按模型汇总 (${groups.length})`;
    }

    const tbody = $('breakdown-tbody');
    if (tbody) {
      if (!groups.length) {
        tbody.innerHTML = '<tr><td colspan="9" class="empty-cell">当前筛选条件下暂无模型记录</td></tr>';
      } else {
        tbody.innerHTML = groups.map((g) => {
          const selected = state.models.includes(g.modelDisplay) && (state.thinkingLevels.length === 0 || state.thinkingLevels.includes(g.thinkingLevel));
          const spd = isStream ? g.weightedStreamTokPerSec : g.weightedStepTokPerSec;
          const otherSpd = isStream ? g.weightedStepTokPerSec : g.weightedStreamTokPerSec;
          const thinkHint = g.thinkingStepsCount > 0 ? ` (${fmtTokens(g.totalThinkingTokens)})` : '';
          const spdTip = `步均 ${fmtSpeed(g.weightedStepTokPerSec)} | 流式 ${fmtSpeed(g.weightedStreamTokPerSec)} | 缓存已省 ${fmtMoney(g.savedCostUsd || 0)}`;
          return `
            <tr class="${selected ? 'row-selected' : ''}" data-bd-model="${esc(g.modelDisplay)}" data-bd-level="${esc(g.thinkingLevel)}" title="点击筛选此模型与思考等级；${esc(spdTip)}">
              <td>${esc(g.modelDisplay)}</td>
              <td><span class="badge ${levelBadgeClass(g.thinkingLevel)}">${esc(g.thinkingLevel)}</span></td>
              <td class="num">${g.stepCount}</td>
              <td class="num">${fmtTokens(g.totalTokens)}</td>
              <td class="num accent-cache"><strong>${fmtMoney(g.totalCostUsd || 0)}</strong></td>
              <td class="num">${fmtTokens(g.totalCacheReadTokens)} ${renderHitBadge(g.cacheHitRatio, '', 0)}</td>
              <td class="num">${fmtTokens(g.totalOutputTokens)}${thinkHint ? `<span class="muted-meta">${esc(thinkHint)}</span>` : ''}</td>
              <td class="num" title="${esc(spdTip)}"><strong>${fmtSpeed(spd)}</strong> <span class="muted-meta">/ ${fmtSpeed(otherSpd)}</span></td>
              <td class="num">${fmtSec(g.avgTtftMs)}</td>
            </tr>
          `;
        }).join('');
      }
    }

    const projTbody = $('project-rank-tbody');
    if (projTbody) {
      if (!projects.length) {
        projTbody.innerHTML = '<tr><td colspan="7" class="empty-cell">当前筛选条件下暂无项目记录</td></tr>';
      } else {
        projTbody.innerHTML = projects.map((p) => {
          const selected = state.workspaces.includes(p.workspaceName);
          const spd = isStream ? p.weightedStreamTokPerSec : p.weightedStepTokPerSec;
          return `
            <tr class="${selected ? 'row-selected' : ''}" data-bd-project="${esc(p.workspaceName)}" title="点击筛选此项目">
              <td>📁 <strong>${esc(p.workspaceName)}</strong></td>
              <td class="num">${p.conversationCount}</td>
              <td class="num">${p.stepCount}</td>
              <td class="num">${fmtTokens(p.totalTokens)}</td>
              <td class="num accent-cache"><strong>${fmtMoney(p.totalCostUsd || 0)}</strong></td>
              <td class="num">${renderHitBadge(p.cacheHitRatio, '', 1)}</td>
              <td class="num">${fmtSpeed(spd)}</td>
            </tr>
          `;
        }).join('');
      }
    }

    const sessTbody = $('session-rank-tbody');
    if (sessTbody) {
      if (!sessions.length) {
        sessTbody.innerHTML = '<tr><td colspan="6" class="empty-cell">当前筛选条件下暂无会话记录</td></tr>';
      } else {
        sessTbody.innerHTML = [...sessions].sort((a, b) => (b.totalCostUsd - a.totalCostUsd) || (b.totalTokens - a.totalTokens)).slice(0, 80).map((s) => {
          const selected = state.conversationId === s.conversationId;
          return `
            <tr class="${selected ? 'row-selected' : ''}" data-bd-session="${esc(s.conversationId)}" title="点击仅看此会话">
              <td class="conv-cell">
                <div class="conv-link-row">
                  ${sourceBadge(s.source)}
                  ${s.isSubagent ? '<span class="badge badge-sub">子代理</span>' : ''}
                  <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600;">${esc(s.convTitle)}</span>
                </div>
                <div class="sub-line">📁 ${esc(s.workspaceName)} · ${esc(s.conversationId.slice(0, 8))}</div>
              </td>
              <td class="num">${s.stepCount}</td>
              <td class="num">${fmtTokens(s.totalTokens)}</td>
              <td class="num accent-cache"><strong>${fmtMoney(s.totalCostUsd || 0)}</strong></td>
              <td class="num">${renderHitBadge(s.cacheHitRatio, '', 0)}</td>
              <td class="num">${esc(fmtTime(s.lastMs))}</td>
            </tr>
          `;
        }).join('');
      }
    }
  }

  function renderStepRowsHtml(list, isStream) {
    if (!list.length) return '<div class="empty-cell">暂无步骤明细</div>';
    return list.map((r) => {
      const rate = isStream ? r.streamTokPerSec : r.stepTokPerSec;
      const thinkLine = Number.isFinite(r.thinkingTokens) ? ` (思 ${fmtTokens(r.thinkingTokens)})` : '';
      return `
        <div class="sub-step-row">
          <div class="sub-step-left">
            <span class="muted-meta" style="font-family:var(--ta-mono)">#${r.stepIndex} ${esc(fmtTime(r.startedAtMs))}</span>
            <span>${esc(r.modelDisplay)}</span>
            <span class="badge ${levelBadgeClass(r.thinkingLevel)}">${esc(r.thinkingLevel)}</span>
            ${sourceBadge(r.source)}
          </div>
          <div class="sub-step-right">
            <span>总 <strong>${fmtTokens(r.totalTokens)}</strong></span>
            <span class="accent-cache"><strong>${fmtMoney(r.costUsd || 0)}</strong></span>
            <span>${renderHitBadge(r.cacheHitRatio, '缓 ', 0)}</span>
            <span class="muted-meta">出 ${fmtTokens(r.outputTokens)}${esc(thinkLine)}</span>
            <span class="muted-meta">${fmtSec(r.totalDurationMs)} / TTFT ${fmtSec(r.ttftMs)}</span>
            <span class="accent-primary"><strong>${fmtSpeed(rate)}</strong></span>
          </div>
        </div>
      `;
    }).join('');
  }

  function renderGroupedDetails(data) {
    const projects = Array.isArray(data?.byProject) ? data.byProject : [];
    const sessions = Array.isArray(data?.bySession) ? data.bySession : [];
    const isStream = state.speedMode === 'stream';

    const projWrap = $('project-groups-wrap');
    if (projWrap && state.detailMode === 'project') {
      if (!projects.length) {
        projWrap.innerHTML = '<div class="empty-cell">当前筛选条件下暂无项目记录</div>';
      } else {
        const sessByProj = new Map();
        for (const s of sessions) {
          if (!sessByProj.has(s.workspaceName)) sessByProj.set(s.workspaceName, []);
          sessByProj.get(s.workspaceName).push(s);
        }
        projWrap.innerHTML = projects.map((p) => {
          const open = state.expandedProjects.has(p.workspaceName);
          const list = sessByProj.get(p.workspaceName) || [];
          const spd = isStream ? p.weightedStreamTokPerSec : p.weightedStepTokPerSec;
          return `
            <article class="group-card">
              <button type="button" class="group-head" data-toggle-proj="${esc(p.workspaceName)}">
                <span class="group-left">
                  <span class="muted-meta">${open ? '▾' : '▸'}</span>
                  <span class="group-title">📁 ${esc(p.workspaceName)}</span>
                  <span class="muted-meta">${p.conversationCount} 会话 · ${p.stepCount} 步</span>
                </span>
                <span class="group-metrics">
                  <span>${fmtTokens(p.totalTokens)}</span>
                  <span class="accent-cache"><strong>${fmtMoney(p.totalCostUsd || 0)}</strong></span>
                  <span>${renderHitBadge(p.cacheHitRatio, '缓 ', 0)}</span>
                  <span class="accent-primary">${fmtSpeed(spd)}</span>
                </span>
              </button>
              ${open ? `
                <div class="group-body bf-reveal">
                  ${list.length ? list.map((s) => `
                    <div class="sub-session-row">
                      <div class="group-left">
                        ${sourceBadge(s.source)}
                        ${s.isSubagent ? '<span class="badge badge-sub">子代理</span>' : ''}
                        <span class="group-title">${esc(s.convTitle)}</span>
                        <span class="muted-meta">${esc(s.conversationId.slice(0, 8))}</span>
                      </div>
                      <div class="group-metrics">
                        <span class="muted-meta">${s.stepCount} 步</span>
                        <span>${fmtTokens(s.totalTokens)}</span>
                        <span class="accent-cache"><strong>${fmtMoney(s.totalCostUsd || 0)}</strong></span>
                        <button type="button" class="btn sm" data-drill-session="${esc(s.conversationId)}">看每步</button>
                      </div>
                    </div>
                  `).join('') : '<div class="empty-cell">该工作区下无匹配会话</div>'}
                </div>
              ` : ''}
            </article>
          `;
        }).join('');
      }
    }

    const sessWrap = $('session-groups-wrap');
    if (sessWrap && state.detailMode === 'session') {
      if (!sessions.length) {
        sessWrap.innerHTML = '<div class="empty-cell">当前筛选条件下暂无会话记录</div>';
      } else {
        sessWrap.innerHTML = sessions.map((s) => {
          const open = state.expandedSessions.has(s.conversationId);
          const spd = isStream ? s.weightedStreamTokPerSec : s.weightedStepTokPerSec;
          const jumpBtn = inHostIframe
            ? `<button type="button" class="conv-jump-btn" data-jump-conv="${esc(s.conversationId)}" title="在 Antigravity 中跳转到该会话">↗</button>`
            : '';
          let bodyContent = '';
          if (open) {
            if (state.sessionLoadingIds.has(s.conversationId)) {
              bodyContent = '<div class="empty-cell">正在加载每步明细…</div>';
            } else if (state.sessionStepsCache.has(s.conversationId)) {
              bodyContent = renderStepRowsHtml(state.sessionStepsCache.get(s.conversationId), isStream);
            } else {
              bodyContent = '<div class="empty-cell">准备加载…</div>';
            }
          }
          return `
            <article class="group-card">
              <div class="group-head" data-toggle-sess="${esc(s.conversationId)}" role="button" tabindex="0">
                <span class="group-left">
                  <span class="muted-meta">${open ? '▾' : '▸'}</span>
                  ${sourceBadge(s.source)}
                  ${s.isSubagent ? '<span class="badge badge-sub">子代理</span>' : ''}
                  <span class="badge badge-proj">📁 ${esc(s.workspaceName)}</span>
                  <span class="group-title" title="${esc(s.convTitle)}">${esc(s.convTitle)}</span>
                  ${jumpBtn}
                </span>
                <span class="group-metrics">
                  <span class="muted-meta">${s.stepCount}步</span>
                  <span>${fmtTokens(s.totalTokens)}</span>
                  <span class="accent-cache"><strong>${fmtMoney(s.totalCostUsd || 0)}</strong></span>
                  <span>${renderHitBadge(s.cacheHitRatio, '缓 ', 0)}</span>
                  <span class="accent-primary">${fmtSpeed(spd)}</span>
                </span>
              </div>
              ${open ? `<div class="group-body bf-reveal">${bodyContent}</div>` : ''}
            </article>
          `;
        }).join('');
      }
    }
  }

  function renderSteps(rows, pagination, totalMatched) {
    const list = Array.isArray(rows) ? rows : [];
    const totalRows = pagination?.totalRows ?? totalMatched ?? list.length;
    const sessTotal = state.data?.totalSessionsMatched ?? state.data?.bySession?.length ?? 0;
    $('matched-count').textContent = `${sessTotal} 会话 · ${totalRows} 步`;
    $('page-info').textContent = `第 ${pagination?.page || 1} / ${pagination?.totalPages || 1} 页`;
    if ($('btn-prev')) $('btn-prev').disabled = (pagination?.page || 1) <= 1;
    if ($('btn-next')) $('btn-next').disabled = (pagination?.page || 1) >= (pagination?.totalPages || 1);

    if (state.detailMode !== 'flat') {
      renderGroupedDetails(state.data);
      return;
    }

    const isStream = state.speedMode === 'stream';
    const tbody = $('steps-tbody');
    const cardsWrap = $('narrow-cards-wrap');

    if (!list.length) {
      tbody.innerHTML = '<tr><td colspan="10" class="empty-cell">当前条件下没有匹配的模型步骤，可放宽时间范围或清除筛选项</td></tr>';
      cardsWrap.innerHTML = '<div class="empty-cell">当前条件下没有匹配的模型步骤</div>';
      return;
    }

    tbody.innerHTML = list.map((r) => {
      const rate = isStream ? r.streamTokPerSec : r.stepTokPerSec;
      const altRate = isStream ? r.stepTokPerSec : r.streamTokPerSec;
      const durTip = `总耗时 ${fmtSec(r.totalDurationMs)} | TTFT ${fmtSec(r.ttftMs)} | 流式 ${fmtSec(r.streamMs)} | 步均 ${fmtSpeed(r.stepTokPerSec)} | 流式 ${fmtSpeed(r.streamTokPerSec)}`;
      const modelTip = `${r.rawDisplayName || r.modelDisplay}${r.modelCode ? `\n底层: ${r.modelCode}` : ''}`;
      const thinkText = Number.isFinite(r.thinkingTokens) ? ` (${fmtTokens(r.thinkingTokens)})` : '';
      const subBadge = r.isSubagent ? '<span class="badge badge-sub">子代理</span>' : '';
      const cliBadge = sourceBadge(r.source);
      const jumpBtn = inHostIframe
        ? `<button type="button" class="conv-jump-btn" data-jump-conv="${esc(r.conversationId)}" title="在 Antigravity 中跳转到该会话">↗</button>`
        : '';

      return `
        <tr>
          <td title="${esc(new Date(r.startedAtMs).toLocaleString())}">${esc(fmtTime(r.startedAtMs))}<div class="sub-line">#${r.stepIndex}</div></td>
          <td class="conv-cell">
            <div class="conv-link-row">
              ${cliBadge}
              <button type="button" class="conv-title-btn" data-filter-conv="${esc(r.conversationId)}" title="点击仅看此会话：${esc(r.convTitle)} (${esc(r.conversationId)})">${esc(r.convTitle)}</button>
              ${subBadge}${jumpBtn}
            </div>
            <div class="sub-line" title="${esc(r.workspaceUri || r.workspaceName)}">📁 ${esc(r.workspaceName)} · ${esc(r.conversationId.slice(0, 8))}</div>
          </td>
          <td title="${esc(modelTip)}">
            <div>${esc(r.modelDisplay)}</div>
            <div class="sub-line"><span class="badge ${levelBadgeClass(r.thinkingLevel)}">${esc(r.thinkingLevel)}</span>${r.modelCode ? ` <span>${esc(r.modelCode)}</span>` : ''}</div>
          </td>
          <td class="num"><strong>${fmtTokens(r.totalTokens)}</strong></td>
          <td class="num accent-cache" title="缓存已省 ${esc(fmtMoney(r.savedCostUsd || 0))}"><strong>${fmtMoney(r.costUsd || 0)}</strong></td>
          <td class="num">${fmtTokens(r.inputTokens)}</td>
          <td class="num accent-cache">${fmtTokens(r.cacheReadTokens)} ${renderHitBadge(r.cacheHitRatio, '', 0)}</td>
          <td class="num">${fmtTokens(r.outputTokens)}${thinkText ? `<span class="muted-meta">${esc(thinkText)}</span>` : ''}</td>
          <td class="num" title="${esc(durTip)}">${fmtSec(r.totalDurationMs)} <span class="muted-meta">/ ${fmtSec(r.ttftMs)}</span></td>
          <td class="num" title="${esc(durTip)}"><strong>${fmtSpeed(rate)}</strong><div class="sub-line">${isStream ? '步均' : '流式'} ${fmtSpeed(altRate)}</div></td>
        </tr>
      `;
    }).join('');

    cardsWrap.innerHTML = list.map((r) => {
      const open = state.expandedIds.has(r.id);
      const rate = isStream ? r.streamTokPerSec : r.stepTokPerSec;
      const subBadge = r.isSubagent ? '<span class="badge badge-sub">子代理</span>' : '';
      const thinkLine = Number.isFinite(r.thinkingTokens) ? `思考 ${fmtTokens(r.thinkingTokens)} · ` : '';
      const jumpBtn = inHostIframe
        ? `<button type="button" class="btn sm" data-jump-conv="${esc(r.conversationId)}">↗ 打开会话</button>`
        : '';

      return `
        <article class="step-card ${open ? 'is-open' : ''}" data-step-id="${esc(r.id)}">
          <div class="step-card-head" data-toggle-step="${esc(r.id)}">
            <div class="step-card-title">
              ${sourceBadge(r.source)}
              <span>${esc(r.modelDisplay)}</span>
              <span class="badge ${levelBadgeClass(r.thinkingLevel)}">${esc(r.thinkingLevel)}</span>
              ${subBadge}
            </div>
            <span class="step-card-time">${esc(fmtTime(r.startedAtMs))}</span>
          </div>
          <div class="step-card-context">📁 ${esc(r.workspaceName)} · 💬 ${esc(r.convTitle)}</div>
          <div class="step-card-metrics">
            <span>总 <strong>${fmtTokens(r.totalTokens)}</strong></span>
            <span class="accent-cache"><strong>${fmtMoney(r.costUsd || 0)}</strong></span>
            <span>缓 ${fmtTokens(r.cacheReadTokens)} ${renderHitBadge(r.cacheHitRatio, '', 0)}</span>
            <span>出 ${fmtTokens(r.outputTokens)}</span>
            <span>${fmtSec(r.totalDurationMs)}</span>
            <span class="speed-val">${fmtSpeed(rate)}</span>
          </div>
          ${open ? `
            <div class="step-card-detail bf-reveal">
              <div>会话：<strong>${esc(r.convTitle)}</strong> (${esc(r.conversationId.slice(0, 8))} · #${r.stepIndex} · ${esc(r.workspaceName)})</div>
              <div>底层模型：${esc(r.modelCode || r.rawDisplayName || '—')}</div>
              <div>拆分：新增输入 ${fmtTokens(r.inputTokens)} · 缓存 ${fmtTokens(r.cacheReadTokens)} · 输出 ${fmtTokens(r.outputTokens)} · ${thinkLine}TTFT ${fmtSec(r.ttftMs)} · 流式 ${fmtSec(r.streamMs)}</div>
              <div>速率：步均 ${fmtSpeed(r.stepTokPerSec)} · 流式 ${fmtSpeed(r.streamTokPerSec)} · 缓存节省 ${fmtMoney(r.savedCostUsd || 0)}</div>
              <div class="step-card-actions">
                <button type="button" class="btn sm" data-filter-conv="${esc(r.conversationId)}">仅看此会话</button>
                ${jumpBtn}
              </div>
            </div>
          ` : ''}
        </article>
      `;
    }).join('');
  }

  async function fetchSessionSteps(convId) {
    if (!convId || state.sessionLoadingIds.has(convId)) return;
    state.sessionLoadingIds.add(convId);
    renderGroupedDetails(state.data);
    try {
      const qs = buildQueryString({ includePage: false, overrideConvId: convId });
      const fetchFn = window.sidecar?.fetch || fetch;
      const res = await fetchFn(`/api/query?${qs}&page=1&pageSize=200`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      state.sessionStepsCache.set(convId, Array.isArray(json.rows) ? json.rows : []);
    } catch (err) {
      showToast(`加载会话明细失败：${err?.message || err}`, { warn: true });
      state.sessionStepsCache.set(convId, []);
    } finally {
      state.sessionLoadingIds.delete(convId);
      if (state.detailMode === 'session' && state.data) renderGroupedDetails(state.data);
    }
  }

  function resetDetailScroll() {
    ['wide-table-wrap', 'narrow-cards-wrap', 'project-groups-wrap', 'session-groups-wrap'].forEach((id) => {
      const el = $(id);
      if (el) el.scrollTop = 0;
    });
  }

  function fmtSignedDeltaPct(deltaObj, { isPp = false, higherBetter = null } = {}) {
    if (!deltaObj) return { text: '—', cls: 'is-neutral' };
    if (deltaObj.status === 'new') {
      return { text: '本期新增', cls: higherBetter === false ? 'is-warn' : 'is-good' };
    }
    if (deltaObj.status === 'gone') {
      return { text: '对比期有/本期 0', cls: 'is-neutral' };
    }
    if (isPp) {
      const pp = Number(deltaObj.diff) || 0;
      const sign = pp > 0 ? '+' : '';
      const cls = Math.abs(pp) < 0.05 ? 'is-neutral' : ((pp > 0) === Boolean(higherBetter) ? 'is-good' : 'is-warn');
      return { text: `${sign}${pp.toFixed(1)} pp`, cls };
    }
    if (deltaObj.pct === null || deltaObj.pct === undefined || !Number.isFinite(deltaObj.pct)) {
      if (deltaObj.diff === null || !Number.isFinite(deltaObj.diff) || Math.abs(deltaObj.diff) < 1e-6) {
        return { text: '持平', cls: 'is-neutral' };
      }
      return { text: deltaObj.diff > 0 ? '新增' : '下降', cls: 'is-neutral' };
    }
    const pctNum = deltaObj.pct * 100;
    if (Math.abs(pctNum) < 0.05) return { text: '0.0% 持平', cls: 'is-neutral' };
    const sign = pctNum > 0 ? '+' : '';
    let cls = 'is-neutral';
    if (higherBetter === true) cls = pctNum > 0 ? 'is-good' : 'is-warn';
    else if (higherBetter === false) cls = pctNum > 0 ? 'is-warn' : 'is-good';
    return { text: `${sign}${pctNum.toFixed(1)}%`, cls };
  }

  function renderComparePanel() {
    const panel = $('compare-panel');
    if (!panel) return;
    if (!state.compare.active) {
      panel.classList.add('hidden');
      return;
    }
    panel.classList.remove('hidden');

    const fmtRangeLabel = (fromMs, toMs, fallbackText = '全部历史') => {
      if (!Number.isFinite(fromMs) && !Number.isFinite(toMs)) return fallbackText;
      const s = Number.isFinite(fromMs) ? fmtTime(fromMs).slice(0, 11) : '最早';
      const e = Number.isFinite(toMs) ? fmtTime(toMs).slice(0, 11) : '此刻';
      return `${s} ~ ${e}`;
    };

    const cmpData = state.compare.data;
    const pAFrom = cmpData?.periodA?.fromMs ?? state.fromMs;
    const pATo = cmpData?.periodA?.toMs ?? state.toMs;
    const pBFrom = cmpData?.periodB?.fromMs ?? state.compare.fromMs;
    const pBTo = cmpData?.periodB?.toMs ?? state.compare.toMs;

    if ($('cmp-range-a')) $('cmp-range-a').textContent = fmtRangeLabel(pAFrom, pATo, formatPeriodALabel());
    if ($('cmp-range-b')) $('cmp-range-b').textContent = fmtRangeLabel(pBFrom, pBTo, '未选择');

    const chipsEl = $('compare-cond-chips');
    if (chipsEl) {
      const chips = [];
      if (state.source !== 'all') chips.push(`<span class="cmp-cond-chip is-active">来源：${esc(state.source.toUpperCase())}</span>`);
      if (state.scope !== 'all') chips.push(`<span class="cmp-cond-chip is-active">范围：${state.scope === 'main' ? '仅主会话' : '仅子代理'}</span>`);
      if (state.families.length) chips.push(`<span class="cmp-cond-chip is-active">系列：${esc(state.families.join(' + '))}</span>`);
      if (state.models.length) chips.push(`<span class="cmp-cond-chip is-active">模型：${esc(state.models.join(' / '))}</span>`);
      if (state.thinkingLevels.length) chips.push(`<span class="cmp-cond-chip is-active">等级：${esc(state.thinkingLevels.join(' / '))}</span>`);
      if (state.workspaces.length) chips.push(`<span class="cmp-cond-chip is-active">项目：${esc(state.workspaces.join(' / '))}</span>`);
      if (state.conversationId) chips.push(`<span class="cmp-cond-chip is-active">会话：${esc(state.conversationId.slice(0, 8))}</span>`);
      if (state.q) chips.push(`<span class="cmp-cond-chip is-active">搜索：${esc(state.q)}</span>`);
      if (!chips.length) chips.push('<span class="cmp-cond-chip">同条件全量（未限特定模型/项目）</span>');
      chipsEl.innerHTML = chips.join('');
    }

    const gridEl = $('compare-kpi-grid');
    const cur = state.pricing?.currency === 'CNY' ? 'CNY' : 'USD';
    const isStream = state.speedMode === 'stream';
    if ($('cmp-th-cost')) $('cmp-th-cost').textContent = `费用 (${cur} A / B)`;

    if (!cmpData || !cmpData.delta) {
      if (gridEl) gridEl.innerHTML = '<div class="empty-cell" style="grid-column:1/-1">正在对比计算中…</div>';
      if ($('compare-table-body')) $('compare-table-body').innerHTML = '<tr><td colspan="7" class="empty-cell">加载中…</td></tr>';
      return;
    }

    const d = cmpData.delta;
    const spdMetric = isStream ? d.weightedStreamTokPerSec : d.weightedStepTokPerSec;

    const kpiCards = [
      {
        label: `参考费用 (${cur})`,
        valA: fmtMoney(d.totalCostUsd.a),
        valB: `B: ${fmtMoney(d.totalCostUsd.b)}`,
        numA: d.totalCostUsd.a,
        numB: d.totalCostUsd.b,
        badge: fmtSignedDeltaPct(d.totalCostUsd, { higherBetter: false }),
        foot: `缓存已省 A ${fmtMoney(d.savedCostUsd.a)} · B ${fmtMoney(d.savedCostUsd.b)}`,
      },
      {
        label: '总 Token（已去重）',
        valA: fmtTokens(d.totalTokens.a),
        valB: `B: ${fmtTokens(d.totalTokens.b)}`,
        numA: d.totalTokens.a,
        numB: d.totalTokens.b,
        badge: fmtSignedDeltaPct(d.totalTokens),
        foot: `净输入+输出 A ${fmtTokens(d.netTokens.a)} · B ${fmtTokens(d.netTokens.b)}`,
      },
      {
        label: '缓存命中率',
        valA: `${((d.cacheHitRatio.a || 0) * 100).toFixed(1)}%`,
        valB: `B: ${((d.cacheHitRatio.b || 0) * 100).toFixed(1)}%`,
        numA: (d.cacheHitRatio.a || 0) * 100,
        numB: (d.cacheHitRatio.b || 0) * 100,
        badge: fmtSignedDeltaPct(d.cacheHitRatio, { isPp: true, higherBetter: true }),
        foot: `读取 A ${fmtTokens(d.cacheReadTokens.a)} · B ${fmtTokens(d.cacheReadTokens.b)}`,
      },
      {
        label: '有效步数 / 会话',
        valA: `${d.stepCount.a} 步`,
        valB: `B: ${d.stepCount.b} 步`,
        numA: d.stepCount.a,
        numB: d.stepCount.b,
        badge: fmtSignedDeltaPct(d.stepCount),
        foot: `会话 A ${d.conversationCount.a} 个 · B ${d.conversationCount.b} 个`,
      },
      {
        label: '总输出 / 思考',
        valA: fmtTokens(d.outputTokens.a),
        valB: `B: ${fmtTokens(d.outputTokens.b)}`,
        numA: d.outputTokens.a,
        numB: d.outputTokens.b,
        badge: fmtSignedDeltaPct(d.outputTokens),
        foot: `思考 A ${fmtTokens(d.thinkingTokens.a)} · B ${fmtTokens(d.thinkingTokens.b)}`,
      },
      {
        label: `${isStream ? '流式' : '步均'} tok/s`,
        valA: fmtSpeed(spdMetric.a),
        valB: `B: ${fmtSpeed(spdMetric.b)}`,
        numA: spdMetric.a || 0,
        numB: spdMetric.b || 0,
        badge: fmtSignedDeltaPct(spdMetric, { higherBetter: true }),
        foot: `均 TTFT A ${fmtSec(d.avgTtftMs.a)} · B ${fmtSec(d.avgTtftMs.b)}`,
      },
    ];

    if (gridEl) {
      gridEl.innerHTML = kpiCards.map((c) => {
        const maxV = Math.max(c.numA || 0, c.numB || 0, 1e-6);
        const wA = c.numA > 0 ? Math.max(4, Math.min(100, (c.numA / maxV) * 100)) : 0;
        const wB = c.numB > 0 ? Math.max(4, Math.min(100, (c.numB / maxV) * 100)) : 0;
        return `
          <div class="cmp-kpi-card">
            <div class="cmp-kpi-top">
              <span class="cmp-kpi-label">${esc(c.label)}</span>
              <span class="cmp-delta-badge ${esc(c.badge.cls)}">${esc(c.badge.text)}</span>
            </div>
            <div class="cmp-kpi-vals">
              <span class="cmp-val-a">${esc(c.valA)}</span>
              <span class="cmp-val-b">${esc(c.valB)}</span>
            </div>
            <div class="cmp-bars" aria-hidden="true">
              <div class="cmp-bar-track"><div class="cmp-bar-fill is-a" style="width:${wA.toFixed(1)}%"></div></div>
              <div class="cmp-bar-track"><div class="cmp-bar-fill is-b" style="width:${wB.toFixed(1)}%"></div></div>
            </div>
            <div class="cmp-kpi-foot">${esc(c.foot)}</div>
          </div>
        `;
      }).join('');
    }

    const tbody = $('compare-table-body');
    if (tbody) {
      const list = state.compare.tab === 'model'
        ? (cmpData.tables?.byModelLevel || [])
        : (state.compare.tab === 'project' ? (cmpData.tables?.byProject || []) : (cmpData.tables?.byFamily || []));
      if (!list.length) {
        tbody.innerHTML = '<tr><td colspan="7" class="empty-cell">所选两个时间范围在此条件下均无数据</td></tr>';
      } else {
        tbody.innerHTML = list.slice(0, 60).map((row) => {
          const costBadge = fmtSignedDeltaPct(row.deltaCost, { higherBetter: false });
          const tokBadge = fmtSignedDeltaPct(row.deltaTokens);
          const subBadge = row.subLabel ? ` <span class="badge ${levelBadgeClass(row.subLabel)}">${esc(row.subLabel)}</span>` : '';
          const hitA = row.a ? `${(row.a.cacheHitRatio * 100).toFixed(0)}%` : '—';
          const hitB = row.b ? `${(row.b.cacheHitRatio * 100).toFixed(0)}%` : '—';
          return `
            <tr>
              <td><strong>${esc(row.label)}</strong>${subBadge}</td>
              <td class="num"><strong class="accent-cache">${row.a ? fmtMoney(row.a.totalCostUsd) : '—'}</strong><div class="cmp-sub-val">B ${row.b ? fmtMoney(row.b.totalCostUsd) : '—'}</div></td>
              <td class="num"><span class="cmp-delta-badge ${esc(costBadge.cls)}">${esc(costBadge.text)}</span></td>
              <td class="num"><strong>${row.a ? fmtTokens(row.a.totalTokens) : '—'}</strong><div class="cmp-sub-val">B ${row.b ? fmtTokens(row.b.totalTokens) : '—'}</div></td>
              <td class="num"><span class="cmp-delta-badge ${esc(tokBadge.cls)}">${esc(tokBadge.text)}</span></td>
              <td class="num">${row.a ? row.a.stepCount : 0} / <span class="muted-meta">${row.b ? row.b.stepCount : 0}</span></td>
              <td class="num">${esc(hitA)} / <span class="muted-meta">${esc(hitB)}</span></td>
            </tr>
          `;
        }).join('');
      }
    }
  }

  async function runCompareQuery({ force = false } = {}) {
    if (!state.compare.active) {
      renderComparePanel();
      return;
    }
    const seq = ++compareSeq;
    state.compare.loading = true;
    renderComparePanel();
    try {
      const qs = buildCompareQueryString();
      const url = `/api/compare?${qs}${force ? '&force=1' : ''}`;
      const fetchFn = window.sidecar?.fetch || fetch;
      const res = await fetchFn(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (seq !== compareSeq) return;
      state.compare.data = json;
      if (json.pricing) state.pricing = json.pricing;
      syncControlsFromState();
      renderComparePanel();
    } catch (err) {
      if (seq !== compareSeq) return;
      showToast(`对比查询失败：${err?.message || err}`, { warn: true });
    } finally {
      if (seq === compareSeq) state.compare.loading = false;
    }
  }

  let quotaSeq = 0;

  function fmtQuotaResetText(resetAtMs, is5h = false) {
    if (!Number.isFinite(resetAtMs) || resetAtMs <= 0) return '未使用 / 满额待触发';
    const diff = resetAtMs - Date.now();
    const dtStr = fmtTime(resetAtMs).slice(0, 11);
    if (diff <= 0) return `${dtStr} 已重置`;
    const totalMin = Math.floor(diff / 60_000);
    const d = Math.floor(totalMin / 1440);
    const h = Math.floor((totalMin % 1440) / 60);
    const m = totalMin % 60;
    const countdown = d > 0 ? `${d}d ${h}h 后重置` : (h > 0 ? `${h}h ${m}m 后重置` : `${m}m 后重置`);
    return is5h ? `${fmtTime(resetAtMs).slice(6, 11)} · ${countdown}` : `${dtStr} · ${countdown}`;
  }

  function confBadgeInfo(conf) {
    if (conf === 'high') return { text: '高置信 (≥30%)', cls: 'is-high' };
    if (conf === 'medium') return { text: '中置信 (10~30%)', cls: 'is-medium' };
    if (conf === 'low') return { text: '初步 (1~10%)', cls: 'is-low' };
    return { text: '待采样', cls: 'is-none' };
  }

  function fmtSignedPctNum(val) {
    if (!Number.isFinite(val)) return '';
    if (Math.abs(val) < 0.05) return '较上轮持平';
    return `较上轮 ${val > 0 ? '+' : ''}${val.toFixed(1)}%`;
  }

  function fmtCycleDuration(ms) {
    if (!Number.isFinite(ms) || ms <= 0) return '—';
    const totalHours = Math.round(ms / 3_600_000);
    if (totalHours >= 24) {
      const days = Math.floor(totalHours / 24);
      const remHours = totalHours % 24;
      return remHours > 0 ? `${days}天${remHours}h` : `${days}天`;
    }
    if (totalHours >= 1) return `${totalHours}h`;
    const mins = Math.max(1, Math.round(ms / 60_000));
    return `${mins}m`;
  }

  function renderQuotaEstimate() {
    const qData = state.quota.data;
    const planBadge = $('quota-plan-badge');
    const ledgerBadge = $('quota-ledger-badge');
    const banner = $('quota-status-banner');
    const grid = $('quota-pool-grid');
    const tbody = $('quota-cycles-tbody');
    const cardsEl = $('quota-cycles-cards');
    if (!grid || !tbody) return;

    const winKey = state.quota.window === '5h' ? '5h' : 'weekly';
    const curPoolKey = state.quota.poolKey === 'claude_gpt' ? 'claude_gpt' : 'gemini';

    if (!qData) {
      if (planBadge) planBadge.classList.add('hidden');
      if (ledgerBadge) ledgerBadge.textContent = state.quota.loading ? '同步中…' : '等待同步';
      if (state.quota.error && banner) {
        banner.textContent = `暂未获取到官方配额：${state.quota.error}`;
        banner.classList.remove('hidden');
      } else if (banner) {
        banner.classList.add('hidden');
      }
      grid.innerHTML = `<div class="empty-cell">${state.quota.loading ? '正在同步本机官方配额并按重置周期推算…' : '暂无配额推算数据，可点击右上角「刷新」或「+ 补录」'}</div>`;
      const emptyMsg = state.quota.loading ? '加载中…' : '暂无周期记录';
      tbody.innerHTML = `<tr><td colspan="6" class="empty-cell">${emptyMsg}</td></tr>`;
      if (cardsEl) cardsEl.innerHTML = `<div class="empty-cell">${emptyMsg}</div>`;
      return;
    }

    if (planBadge) {
      if (qData.planLabel) {
        planBadge.textContent = qData.planLabel;
        planBadge.classList.remove('hidden');
      } else {
        planBadge.classList.add('hidden');
      }
    }
    if (ledgerBadge) {
      const rec = qData.recordedCycleCount || 0;
      const est = qData.estimatedCycleCount || 0;
      ledgerBadge.textContent = `本地留档 ${rec} 周期 · 可推算 ${est} 条`;
      ledgerBadge.title = qData.ledgerPath ? `台账文件：${qData.ledgerPath}` : '自动持久化到本地 quota-history.json';
    }

    if (banner) {
      if (!qData.liveAvailable || qData.liveStale) {
        const prefix = !qData.liveAvailable ? '未检测到在线 Antigravity Language Server，' : '官方 RPC 暂不可用，展示缓存与';
        banner.textContent = `${prefix}当前展示本地留档与历史对齐周期推算（${qData.liveError || '启动或打开任意会话后刷新可自动同步实时百分比'}）`;
        banner.classList.remove('hidden');
      } else {
        banner.classList.add('hidden');
      }
    }

    const pools = Array.isArray(qData.pools) ? qData.pools : [];
    grid.innerHTML = pools.map((p) => {
      const winObj = p.windows?.[winKey] || {};
      const liveB = winObj.liveBucket || null;
      const activeC = winObj.activeCycle || null;
      const latestEstC = winObj.latestEstimableCycle || null;
      const displayCycle = activeC || latestEstC;
      const estSourceCycle = (activeC && activeC.canEstimate) ? activeC : latestEstC;

      const remPct = liveB ? liveB.remainingPct : (displayCycle?.remainingPct ?? null);
      const usedPct = liveB ? liveB.usedPct : (displayCycle?.usedPct ?? null);
      const resetAtMs = liveB?.resetAtMs ?? displayCycle?.resetAtMs ?? null;
      const barWidth = remPct !== null ? Math.max(0, Math.min(100, remPct)) : 0;
      const lowQuota = remPct !== null && remPct <= 20;

      let confInfo = { text: '未使用 / 满额', cls: 'is-none' };
      if (estSourceCycle?.canEstimate) {
        confInfo = confBadgeInfo(estSourceCycle.confidence);
      } else if (activeC && !activeC.canEstimate) {
        confInfo = { text: '采样积累中', cls: 'is-low' };
      } else if (p.poolKey === 'claude_gpt' && remPct === 100 && !latestEstC) {
        confInfo = { text: '未触发计数', cls: 'is-none' };
      }

      const estUsdText = estSourceCycle?.canEstimate ? fmtMoney(estSourceCycle.estFullUsd) : '—';
      const estTokText = estSourceCycle?.canEstimate ? fmtTokens(estSourceCycle.estFullTotalTokens) : '—';
      const estNetText = estSourceCycle?.canEstimate ? fmtTokens(estSourceCycle.estFullNetTokens) : '—';

      let usdSub = '需至少 1% 已用样本';
      let tokSub = p.windows?.[winKey]?.referenceFullUsd ? `近 7d 5h 峰值 ${fmtMoney(p.peak5h7d?.usd || 0)}` : '暂无消耗样本';
      let netSub = '去缓存真实处理量';

      if (estSourceCycle?.canEstimate) {
        const isCurrentCycle = activeC && estSourceCycle.cycleId === activeC.cycleId;
        const prefixTag = isCurrentCycle ? '' : '最近可推算周期 · ';
        usdSub = isCurrentCycle
          ? `已烧 ${fmtMoney(estSourceCycle.burnedFullCycle.usd)} · 估余 ${fmtMoney(estSourceCycle.estRemainingUsd)}`
          : `${prefixTag}实烧 ${fmtMoney(estSourceCycle.burnedFullCycle.usd)} (${estSourceCycle.usedPct}%)`;
        tokSub = isCurrentCycle
          ? `已用 ${fmtTokens(estSourceCycle.burnedFullCycle.totalTokens)} · 估余 ${fmtTokens(estSourceCycle.estRemainingTotalTokens)}`
          : `${prefixTag}总 ${fmtTokens(estSourceCycle.burnedFullCycle.totalTokens)}`;
        netSub = isCurrentCycle
          ? `已用净 ${fmtTokens(estSourceCycle.burnedFullCycle.netTokens)} · 输出池 ~${fmtTokens(estSourceCycle.estFullOutputTokens)}`
          : `净 ${fmtTokens(estSourceCycle.burnedFullCycle.netTokens)} · 输出 ~${fmtTokens(estSourceCycle.estFullOutputTokens)}`;
      } else if (activeC && activeC.estimateReason) {
        usdSub = activeC.estimateReason;
      }

      const deltaTxt = estSourceCycle?.canEstimate ? fmtSignedPctNum(estSourceCycle.deltaPrevFullUsdPct) : '';
      const deltaPointTxt = estSourceCycle?.deltaEstFullUsd ? `双点增量校验 ~${fmtMoney(estSourceCycle.deltaEstFullUsd)}` : '';
      const footLeft = p.peak5h7d?.usd > 0
        ? `近 7 天 5h 峰值：${fmtMoney(p.peak5h7d.usd)} (${fmtTokens(p.peak5h7d.totalTokens)})`
        : `历史累计 ${p.totalStepsInHistory || 0} 步`;
      const footRight = [deltaTxt, deltaPointTxt].filter(Boolean).join(' · ') || (estSourceCycle ? `${estSourceCycle.snapshotCount} 个采样点` : '每 10 分钟自动留档');

      return `
        <article class="quota-pool-card is-${esc(p.tone === 'claude' ? 'claude' : 'gemini')}" data-quota-select-pool="${esc(p.poolKey)}">
          <div class="quota-pool-top">
            <div class="quota-pool-name-wrap">
              <span class="quota-pool-dot" aria-hidden="true"></span>
              <span class="quota-pool-title">${esc(p.displayName)}</span>
            </div>
            <div class="quota-pool-badges">
              <span class="quota-conf-pill ${esc(confInfo.cls)}">${esc(confInfo.text)}</span>
            </div>
          </div>

          <div class="quota-bar-block">
            <div class="quota-bar-row">
              <span class="quota-bar-pct">${remPct !== null ? `剩余 ${remPct.toFixed(1)}% · 已用 ${usedPct.toFixed(1)}%` : '暂无实时快照'}</span>
              <span class="quota-reset-meta">${esc(fmtQuotaResetText(resetAtMs, winKey === '5h'))}</span>
            </div>
            <div class="quota-bar-track" aria-hidden="true">
              <div class="quota-bar-fill${lowQuota ? ' is-low' : ''}" style="width:${barWidth.toFixed(1)}%"></div>
            </div>
          </div>

          <div class="quota-metrics-grid">
            <div class="quota-metric-box" title="按周期内实际参考 API 费用 ÷ 已用官方比例推算">
              <span class="quota-metric-label">推算满池金额</span>
              <span class="quota-metric-val is-money">${esc(estUsdText)}</span>
              <span class="quota-metric-sub">${esc(usdSub)}</span>
            </div>
            <div class="quota-metric-box" title="按周期内总 Token（含缓存读取）÷ 已用官方比例推算">
              <span class="quota-metric-label">推算满池总 Token</span>
              <span class="quota-metric-val is-tok">${esc(estTokText)}</span>
              <span class="quota-metric-sub">${esc(tokSub)}</span>
            </div>
            <div class="quota-metric-box" title="按周期内净 Token（新增输入 + 输出）÷ 已用官方比例推算">
              <span class="quota-metric-label">推算满池净 Token</span>
              <span class="quota-metric-val">${esc(estNetText)}</span>
              <span class="quota-metric-sub">${esc(netSub)}</span>
            </div>
          </div>

          <div class="quota-pool-foot">
            <span>${esc(footLeft)}</span>
            <span>${esc(footRight)}</span>
          </div>
        </article>
      `;
    }).join('');

    const targetPool = pools.find((p) => p.poolKey === curPoolKey) || pools[0];
    const cycles = targetPool?.windows?.[winKey]?.cycles || [];
    if (!cycles.length) {
      const hint = winKey === '5h'
        ? '5h 周期暂无历史留档：运行期间会每 10 分钟自动采集一次实时 RPC 并写入本地台账'
        : '该模型池在此周期模式下暂无记录，可点击右上角「+ 补录」补充历史快照';
      tbody.innerHTML = `<tr><td colspan="6" class="empty-cell">${esc(hint)}</td></tr>`;
      if (cardsEl) cardsEl.innerHTML = `<div class="empty-cell">${esc(hint)}</div>`;
      return;
    }

    const cycleViewModels = cycles.map((c) => {
      const effectiveEndMs = c.actualEndMs || c.resetAtMs;
      const startStr = fmtTime(c.windowStartMs).slice(0, 11);
      const endStr = fmtTime(effectiveEndMs).slice(0, 11);
      const durText = fmtCycleDuration(c.actualDurationMs || (effectiveEndMs - c.windowStartMs));

      let tagBadge = '<span class="quota-cycle-badge is-recorded">本地留档</span>';
      let cardTone = 'is-recorded';
      if (c.status === 'active') {
        tagBadge = '<span class="quota-cycle-badge is-active">本轮进行中</span>';
        cardTone = 'is-active';
      } else if (c.source === 'manual') {
        tagBadge = '<span class="quota-cycle-badge is-manual">手动补录</span>';
        cardTone = 'is-manual';
      } else if (c.source === 'db_usage_only') {
        tagBadge = '<span class="quota-cycle-badge is-db-only">对齐库用量</span>';
        cardTone = 'is-db-only';
      }

      const earlyLabel = c.closedReason === 'mid_cycle_refill' ? '中途补满' : '提前重置';
      const earlyBadge = c.earlyReset
        ? `<span class="quota-cycle-badge is-early" title="原定重置：${esc(fmtTime(c.plannedResetAtMs).slice(0, 11))}">${earlyLabel}</span>`
        : '';
      if (c.earlyReset && c.status !== 'active') cardTone = 'is-early';

      const burned = c.burnedFullCycle || {};
      const applyEndMs = Math.min(Date.now(), effectiveEndMs);
      const manualObs = c.manualSnapshotCount > 0 ? c.anchorSnapshot?.observedAtMs : null;
      const canDeleteManual = c.source === 'manual' && Number.isFinite(manualObs);

      let subCostLine = '';
      if (c.canEstimate) {
        if (Number.isFinite(c.deltaPrevFullUsdPct)) {
          const sign = c.deltaPrevFullUsdPct > 0 ? '+' : '';
          subCostLine = Math.abs(c.deltaPrevFullUsdPct) < 0.05 ? '较上轮持平' : `较上轮 ${sign}${c.deltaPrevFullUsdPct.toFixed(1)}%`;
        } else if (c.deltaEstFullUsd) {
          subCostLine = `双点增量 ${fmtMoney(c.deltaEstFullUsd)}`;
        } else {
          subCostLine = c.status === 'active' ? `估余 ${fmtMoney(c.estRemainingUsd)}` : '基期存档';
        }
      }

      const plannedHint = c.earlyReset && Number.isFinite(c.plannedResetAtMs)
        ? `原定 ${fmtTime(c.plannedResetAtMs).slice(0, 11)}`
        : '';

      return {
        c,
        effectiveEndMs,
        startStr,
        endStr,
        durText,
        tagBadge,
        earlyBadge,
        cardTone,
        burned,
        applyEndMs,
        manualObs,
        canDeleteManual,
        subCostLine,
        plannedHint,
      };
    });

    tbody.innerHTML = cycleViewModels.map((vm) => {
      const { c, startStr, endStr, durText, tagBadge, earlyBadge, burned, applyEndMs, manualObs, canDeleteManual, subCostLine, plannedHint } = vm;
      const pctCell = c.hasQuotaSnapshot
        ? `<strong>${c.remainingPct.toFixed(1)}%</strong><div class="cmp-sub-val">已用 ${c.usedPct.toFixed(1)}% · ${c.snapshotCount}点</div>`
        : `<span class="muted-meta">—</span><div class="cmp-sub-val">${c.shareOfRefPoolPct !== null ? `约占参考池 ${c.shareOfRefPoolPct}%` : '无比例快照'}</div>`;

      const burnCell = `<strong class="accent-cache">${fmtMoney(burned.usd || 0)}</strong><div class="cmp-sub-val">${fmtTokens(burned.totalTokens || 0)} · ${burned.stepCount || 0}步</div>`;

      let estCostCell = '<span class="muted-meta">—</span>';
      let estTokCell = '<span class="muted-meta">—</span>';
      if (c.canEstimate) {
        estCostCell = `<strong class="accent-cache">${fmtMoney(c.estFullUsd)}</strong><div class="cmp-sub-val">${esc(subCostLine)}</div>`;
        estTokCell = `<strong>${fmtTokens(c.estFullTotalTokens)}</strong><div class="cmp-sub-val">净 ${fmtTokens(c.estFullNetTokens)} · 出 ${fmtTokens(c.estFullOutputTokens)}</div>`;
      } else if (c.hasQuotaSnapshot) {
        estCostCell = `<span class="muted-meta" title="${esc(c.estimateReason || '')}">样本不足</span>`;
        estTokCell = '<span class="muted-meta">—</span>';
      }

      const metaSubParts = [];
      if (c.anchorSnapshot) metaSubParts.push(`快照 ${fmtTime(c.anchorSnapshot.observedAtMs).slice(0, 11)}`);
      metaSubParts.push(`命中 ${((burned.cacheHitRatio || 0) * 100).toFixed(0)}%`);
      if (plannedHint) metaSubParts.push(plannedHint);

      return `
        <tr>
          <td>
            <div class="quota-range-row">${tagBadge}${earlyBadge}<span class="quota-range-text">${esc(startStr)} ~ ${esc(endStr)}</span><span class="quota-dur-pill">${esc(durText)}</span></div>
            <div class="cmp-sub-val">${esc(metaSubParts.join(' · '))}</div>
          </td>
          <td class="num">${pctCell}</td>
          <td class="num">${burnCell}</td>
          <td class="num">${estCostCell}</td>
          <td class="num">${estTokCell}</td>
          <td class="num">
            <div class="quota-row-actions">
              <button type="button" class="btn sm" data-quota-apply-start="${c.windowStartMs}" data-quota-apply-end="${applyEndMs}" data-quota-apply-pool="${esc(c.poolKey)}" title="将主看板筛选到此实际重置周期与对应模型系列">看明细</button>
              <button type="button" class="btn sm" data-quota-backfill-pool="${esc(c.poolKey)}" data-quota-backfill-win="${esc(c.window)}" data-quota-backfill-reset="${vm.effectiveEndMs}" title="为这个周期填入或修正当时剩余额度 %">补录</button>
              ${canDeleteManual ? `<button type="button" class="btn sm" data-quota-del-cycle="${esc(c.cycleId)}" data-quota-del-obs="${manualObs}" title="删除此条手动补录">删</button>` : ''}
            </div>
          </td>
        </tr>
      `;
    }).join('');

    if (cardsEl) {
      cardsEl.innerHTML = cycleViewModels.map((vm) => {
        const { c, startStr, endStr, durText, tagBadge, earlyBadge, cardTone, burned, applyEndMs, manualObs, canDeleteManual, subCostLine, plannedHint } = vm;
        const barLeft = c.hasQuotaSnapshot
          ? `剩余 ${c.remainingPct.toFixed(1)}% · 已用 ${c.usedPct.toFixed(1)}% (${c.snapshotCount}点)`
          : (c.shareOfRefPoolPct !== null ? `无官方% · 约占参考满池 ${c.shareOfRefPoolPct}%` : '无官方剩余%快照（仅统计本地消耗）');
        const barPct = c.hasQuotaSnapshot
          ? Math.max(0, Math.min(100, c.remainingPct))
          : (c.shareOfRefPoolPct !== null ? Math.max(2, Math.min(100, c.shareOfRefPoolPct)) : 0);
        const barFillCls = c.hasQuotaSnapshot
          ? (c.remainingPct <= 20 ? ' is-low' : '')
          : ' is-used-share';

        const estUsdMain = c.canEstimate ? fmtMoney(c.estFullUsd) : (c.hasQuotaSnapshot ? '样本不足' : '—');
        const estUsdSub = c.canEstimate ? subCostLine : (c.hasQuotaSnapshot ? '已用不足 1%' : (c.shareOfRefPoolPct !== null ? `占参考池 ${c.shareOfRefPoolPct}%` : '可点补录推算'));
        const estTokMain = c.canEstimate ? fmtTokens(c.estFullTotalTokens) : '—';
        const estTokSub = c.canEstimate ? `净 ${fmtTokens(c.estFullNetTokens)} · 出 ${fmtTokens(c.estFullOutputTokens)}` : '总 / 净满池';

        const footParts = [];
        if (c.anchorSnapshot) footParts.push(`快照 ${fmtTime(c.anchorSnapshot.observedAtMs).slice(0, 11)}`);
        footParts.push(`缓存命中 ${((burned.cacheHitRatio || 0) * 100).toFixed(0)}%`);
        if (burned.topModels?.length) {
          footParts.push(`主力 ${burned.topModels[0].model}`);
        }

        return `
          <article class="quota-cycle-card ${esc(cardTone)}">
            <div class="qcc-top">
              <div class="qcc-badges">${tagBadge}${earlyBadge}<span class="quota-dur-pill">${esc(durText)}</span></div>
              <div class="qcc-actions">
                <button type="button" class="btn xs" data-quota-apply-start="${c.windowStartMs}" data-quota-apply-end="${applyEndMs}" data-quota-apply-pool="${esc(c.poolKey)}">看明细</button>
                <button type="button" class="btn xs" data-quota-backfill-pool="${esc(c.poolKey)}" data-quota-backfill-win="${esc(c.window)}" data-quota-backfill-reset="${vm.effectiveEndMs}">补录</button>
                ${canDeleteManual ? `<button type="button" class="btn xs" data-quota-del-cycle="${esc(c.cycleId)}" data-quota-del-obs="${manualObs}">删</button>` : ''}
              </div>
            </div>
            <div class="qcc-range">
              <span>${esc(startStr)} → ${esc(endStr)}</span>
              ${plannedHint ? `<span class="qcc-planned-note">${esc(plannedHint)}</span>` : ''}
            </div>
            <div class="qcc-bar-row">
              <span>${esc(barLeft)}</span>
            </div>
            <div class="qcc-bar-track" aria-hidden="true">
              <div class="qcc-bar-fill${barFillCls}" style="width:${barPct.toFixed(1)}%"></div>
            </div>
            <div class="qcc-metrics">
              <div class="qcc-m">
                <span class="qcc-m-label">周期实耗</span>
                <span class="qcc-m-val is-money">${esc(fmtMoney(burned.usd || 0))}</span>
                <span class="qcc-m-sub">${esc(fmtTokens(burned.totalTokens || 0))} · ${burned.stepCount || 0}步</span>
              </div>
              <div class="qcc-m">
                <span class="qcc-m-label">推算满池金额</span>
                <span class="qcc-m-val is-money">${esc(estUsdMain)}</span>
                <span class="qcc-m-sub">${esc(estUsdSub)}</span>
              </div>
              <div class="qcc-m">
                <span class="qcc-m-label">推算满池 Token</span>
                <span class="qcc-m-val is-tok">${esc(estTokMain)}</span>
                <span class="qcc-m-sub">${esc(estTokSub)}</span>
              </div>
            </div>
            <div class="qcc-foot">${esc(footParts.join(' · '))}</div>
          </article>
        `;
      }).join('');
    }
  }

  async function fetchQuotaEstimate({ force = false, silent = false } = {}) {
    const seq = ++quotaSeq;
    state.quota.loading = true;
    const refBtn = $('btn-quota-refresh');
    if (refBtn && force) refBtn.disabled = true;
    if (!state.quota.data) renderQuotaEstimate();
    try {
      const fetchFn = window.sidecar?.fetch || fetch;
      const res = await fetchFn(`/api/quota-estimate${force ? '?force=1' : ''}`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) throw new Error(json.error || `HTTP ${res.status}`);
      if (seq !== quotaSeq) return json;
      state.quota.data = json;
      state.quota.error = '';
      if (json.pricing) state.pricing = json.pricing;
      renderQuotaEstimate();
      if (!silent) showToast('已同步实时官方配额并更新推算');
      return json;
    } catch (err) {
      if (seq !== quotaSeq) return null;
      state.quota.error = err?.message || String(err);
      renderQuotaEstimate();
      if (!silent) showToast(`配额推算刷新失败：${state.quota.error}`, { warn: true });
      return null;
    } finally {
      if (seq === quotaSeq) {
        state.quota.loading = false;
        if (refBtn) refBtn.disabled = false;
      }
    }
  }

  function toLocalDateStr(ms) {
    const d = new Date(ms);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }
  function toLocalTimeStr(ms) {
    const d = new Date(ms);
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  function openQuotaManualModal(prefill = {}) {
    const pool = prefill.poolKey === 'claude_gpt' ? 'claude_gpt' : (state.quota.poolKey || 'gemini');
    const win = prefill.window === '5h' ? '5h' : (state.quota.window || 'weekly');
    const defaultReset = Number.isFinite(prefill.resetAtMs) && prefill.resetAtMs > 0
      ? prefill.resetAtMs
      : (Date.now() + (win === '5h' ? 5 * 3_600_000 : 3 * 86_400_000));
    const defaultObs = Number.isFinite(prefill.observedAtMs) && prefill.observedAtMs > 0
      ? prefill.observedAtMs
      : Math.min(Date.now(), defaultReset - 3_600_000);

    if ($('qm-pool')) $('qm-pool').value = pool;
    if ($('qm-window')) $('qm-window').value = win;
    if ($('qm-reset-date')) $('qm-reset-date').value = toLocalDateStr(defaultReset);
    if ($('qm-reset-time')) $('qm-reset-time').value = toLocalTimeStr(defaultReset);
    if ($('qm-obs-date')) $('qm-obs-date').value = toLocalDateStr(defaultObs);
    if ($('qm-obs-time')) $('qm-obs-time').value = toLocalTimeStr(defaultObs);
    if ($('qm-rem-pct') && Number.isFinite(prefill.remainingPct)) {
      $('qm-rem-pct').value = String(prefill.remainingPct);
    }
    $('quota-manual-modal')?.classList.remove('hidden');
  }

  function closeQuotaManualModal() {
    $('quota-manual-modal')?.classList.add('hidden');
  }

  async function runQuery({ force = false, resetPage = false, scrollTop = false } = {}) {
    if (resetPage) state.page = 1;
    state.sessionStepsCache.clear();
    const seq = ++querySeq;
    syncControlsFromState();

    if (state.compare.active) {
      void runCompareQuery({ force });
    }

    const pill = $('index-pill');
    if (pill) {
      pill.textContent = force ? '重新扫描…' : '查询中…';
      pill.className = 'pill loading';
    }
    state.loading = true;
    if ($('btn-refresh')) $('btn-refresh').disabled = true;

    try {
      const qs = buildQueryString();
      const url = `/api/query?${qs}${force ? '&force=1' : ''}`;
      const fetchFn = window.sidecar?.fetch || fetch;
      const res = await fetchFn(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (seq !== querySeq) return;

      state.data = json;
      if (json.pricing) state.pricing = json.pricing;
      if (json.pagination?.page) state.page = json.pagination.page;

      populateSelect($('model-select'), json.facets?.models, state.models, '全部模型');
      populateSelect($('level-select'), json.facets?.thinkingLevels, state.thinkingLevels, '全部思考等级');
      populateSelect($('workspace-select'), json.facets?.workspaces, state.workspaces, '全部项目');
      populateSelect($('detail-project-select'), json.facets?.workspaces, state.workspaces, '全部项目');
      populateSessionSelect(json.facets?.conversations);

      syncControlsFromState();
      renderKpis(json.summary, json.indexStats);
      renderBreakdown(json);
      renderSteps(json.rows, json.pagination, json.allMatchedCount);
      if (state.compare.active && state.compare.data) renderComparePanel();
      if (resetPage || scrollTop) resetDetailScroll();

      // Re-fetch any expanded session in session mode
      if (state.detailMode === 'session') {
        for (const cid of state.expandedSessions) {
          if (json.bySession?.some((s) => s.conversationId === cid)) {
            fetchSessionSteps(cid);
          }
        }
      }

      const st = json.indexStats || {};
      if (pill) {
        pill.textContent = `已索引 ${st.dbCount || 0} 库 · ${st.totalIndexedSteps || 0} 步`;
        pill.className = 'pill ok';
        pill.title = `Desktop ${st.desktopDbCount || 0} 库 / CLI ${st.cliDbCount || 0} 库；已全局去重 ${st.dedupedSteps || 0} 步（过滤重复 ${fmtTokens(st.dedupedTokens || 0)}）；扫描耗时 ${st.scanDurationMs ?? 0}ms`;
      }
    } catch (err) {
      if (seq !== querySeq) return;
      if (pill) {
        pill.textContent = '查询失败';
        pill.className = 'pill';
      }
      showToast(`查询失败：${err?.message || err}`, { warn: true });
    } finally {
      if (seq === querySeq) {
        state.loading = false;
        if ($('btn-refresh')) $('btn-refresh').disabled = false;
      }
    }
  }

  function applyPreset(preset) {
    state.preset = preset;
    state.exactEndNowMs = null;
    const r = computePresetRange(preset);
    state.fromMs = r.fromMs;
    state.toMs = r.toMs;
    if (Number.isFinite(r.fromMs)) state.rangeStart = toYmd(r.fromMs);
    if (Number.isFinite(r.toMs)) state.rangeEnd = toYmd(r.toMs);
    else state.rangeEnd = toYmd(Date.now());
    state.timePopoverOpen = false;
    runQuery({ resetPage: true });
  }

  function parseLocalDateTimeMs(ymd, hhmm, isEnd) {
    if (!ymd) return null;
    const [y, m, d] = ymd.split('-').map(Number);
    const [hh, mm] = String(hhmm || (isEnd ? '23:59' : '00:00')).split(':').map(Number);
    if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return null;
    return new Date(y, m - 1, d, hh || 0, mm || 0, isEnd ? 59 : 0, isEnd ? 999 : 0).getTime();
  }

  $('time-popover')?.addEventListener('click', (e) => {
    e.stopPropagation();
  });
  $('compare-popover')?.addEventListener('click', (e) => {
    e.stopPropagation();
  });

  // Event Listeners
  $('btn-time-trigger')?.addEventListener('click', (e) => {
    e.stopPropagation();
    state.compare.popoverOpen = false;
    state.timePopoverOpen = !state.timePopoverOpen;
    syncControlsFromState();
  });
  $('btn-close-time')?.addEventListener('click', () => {
    state.timePopoverOpen = false;
    syncControlsFromState();
  });

  $('btn-compare-trigger')?.addEventListener('click', (e) => {
    e.stopPropagation();
    state.timePopoverOpen = false;
    if (!state.compare.active && !Number.isFinite(state.compare.fromMs)) {
      const initCmp = computeCompareRange(state.compare.preset || 'prev_period');
      applyCompareBoundsToState(initCmp.fromMs, initCmp.toMs, state.compare.preset || 'prev_period');
    }
    state.compare.popoverOpen = !state.compare.popoverOpen;
    syncControlsFromState();
  });
  $('btn-close-compare')?.addEventListener('click', () => {
    state.compare.popoverOpen = false;
    syncControlsFromState();
  });
  $('btn-exit-compare-pop')?.addEventListener('click', () => {
    state.compare.active = false;
    state.compare.popoverOpen = false;
    renderComparePanel();
    syncControlsFromState();
  });
  $('btn-close-compare-panel')?.addEventListener('click', () => {
    state.compare.active = false;
    state.compare.popoverOpen = false;
    renderComparePanel();
    syncControlsFromState();
  });
  $('btn-edit-compare')?.addEventListener('click', (e) => {
    e.stopPropagation();
    state.timePopoverOpen = false;
    state.compare.popoverOpen = true;
    syncControlsFromState();
  });
  $('btn-swap-compare')?.addEventListener('click', () => {
    if (!state.compare.active) return;
    const curA = getPeriodABoundsForCompare();
    const curBFrom = state.compare.fromMs;
    const curBTo = state.compare.toMs;
    if (!Number.isFinite(curBFrom) && !Number.isFinite(curBTo)) return;
    state.preset = 'custom';
    state.fromMs = Number.isFinite(curBFrom) ? curBFrom : null;
    state.toMs = Number.isFinite(curBTo) ? curBTo : null;
    if (Number.isFinite(curBFrom)) {
      const d = new Date(curBFrom);
      state.rangeStart = toYmd(curBFrom);
      state.startHhmm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
      state.calYear = d.getFullYear();
      state.calMonth = d.getMonth();
    }
    if (Number.isFinite(curBTo)) {
      const d = new Date(curBTo);
      state.rangeEnd = toYmd(curBTo);
      state.endHhmm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    }
    applyCompareBoundsToState(curA.fromMs, curA.toMs, 'custom');
    state.compare.active = true;
    runQuery({ resetPage: true });
  });

  $('compare-preset-group')?.addEventListener('click', (e) => {
    const btn = e.target?.closest?.('[data-compare-preset]');
    if (!btn) return;
    const preset = btn.dataset.comparePreset;
    const r = computeCompareRange(preset);
    if (r.fallbackNote) showToast(r.fallbackNote, { duration: 3200 });
    applyCompareBoundsToState(r.fromMs, r.toMs, preset);
    state.compare.active = true;
    state.compare.popoverOpen = false;
    syncControlsFromState();
    void runCompareQuery();
  });
  $('cmp-cal-prev')?.addEventListener('click', () => {
    state.compare.calMonth -= 1;
    if (state.compare.calMonth < 0) {
      state.compare.calMonth = 11;
      state.compare.calYear -= 1;
    }
    renderCompareCalendarPopover();
  });
  $('cmp-cal-next')?.addEventListener('click', () => {
    state.compare.calMonth += 1;
    if (state.compare.calMonth > 11) {
      state.compare.calMonth = 0;
      state.compare.calYear += 1;
    }
    renderCompareCalendarPopover();
  });
  $('cmp-cal-grid')?.addEventListener('click', (e) => {
    const btn = e.target?.closest?.('[data-cal-day]');
    if (!btn) return;
    const iso = btn.dataset.calDay;
    if (!state.compare.pickingSecond) {
      state.compare.rangeStart = iso;
      state.compare.rangeEnd = '';
      state.compare.pickingSecond = true;
    } else {
      if (iso < state.compare.rangeStart) {
        state.compare.rangeEnd = state.compare.rangeStart;
        state.compare.rangeStart = iso;
      } else {
        state.compare.rangeEnd = iso;
      }
      state.compare.pickingSecond = false;
    }
    renderCompareCalendarPopover();
  });
  $('cmp-time-start-hhmm')?.addEventListener('change', (e) => {
    state.compare.startHhmm = e.target.value || '00:00';
  });
  $('cmp-time-end-hhmm')?.addEventListener('change', (e) => {
    state.compare.endHhmm = e.target.value || '23:59';
  });
  $('btn-cmp-fullday')?.addEventListener('click', () => {
    state.compare.startHhmm = '00:00';
    state.compare.endHhmm = '23:59';
    populateTimeSelects();
  });
  $('btn-apply-compare')?.addEventListener('click', () => {
    const sDate = state.compare.rangeStart || toYmd(Date.now() - 86_400_000);
    const eDate = state.compare.rangeEnd || sDate;
    const fMs = parseLocalDateTimeMs(sDate, state.compare.startHhmm, false);
    const tMs = parseLocalDateTimeMs(eDate, state.compare.endHhmm, true);
    if (Number.isFinite(fMs) && Number.isFinite(tMs) && fMs > tMs) {
      showToast('对比开始时间不能晚于结束时间', { warn: true });
      return;
    }
    state.compare.preset = 'custom';
    state.compare.rangeStart = sDate;
    state.compare.rangeEnd = eDate;
    state.compare.fromMs = fMs;
    state.compare.toMs = tMs;
    state.compare.active = true;
    state.compare.popoverOpen = false;
    syncControlsFromState();
    void runCompareQuery();
  });
  $('compare-tab-seg')?.addEventListener('click', (e) => {
    const btn = e.target?.closest?.('[data-compare-tab]');
    if (!btn) return;
    const next = btn.dataset.compareTab;
    if (!next || next === state.compare.tab) return;
    state.compare.tab = next;
    syncControlsFromState();
    renderComparePanel();
  });

  $('family-filter-group')?.addEventListener('click', (e) => {
    const btn = e.target?.closest?.('[data-family]');
    if (!btn) return;
    const fam = btn.dataset.family;
    if (!fam) return;
    const idx = state.families.indexOf(fam);
    if (idx >= 0) state.families.splice(idx, 1);
    else state.families.push(fam);
    runQuery({ resetPage: true });
  });

  $('quick-preset-group')?.addEventListener('click', (e) => {
    const btn = e.target?.closest?.('[data-preset]');
    if (!btn) return;
    applyPreset(btn.dataset.preset);
  });

  $('preset-group')?.addEventListener('click', (e) => {
    const btn = e.target?.closest?.('[data-preset]');
    if (!btn) return;
    applyPreset(btn.dataset.preset);
  });

  $('cal-prev')?.addEventListener('click', () => {
    state.calMonth -= 1;
    if (state.calMonth < 0) {
      state.calMonth = 11;
      state.calYear -= 1;
    }
    renderCalendarPopover();
  });
  $('cal-next')?.addEventListener('click', () => {
    state.calMonth += 1;
    if (state.calMonth > 11) {
      state.calMonth = 0;
      state.calYear += 1;
    }
    renderCalendarPopover();
  });
  $('cal-grid')?.addEventListener('click', (e) => {
    const btn = e.target?.closest?.('[data-cal-day]');
    if (!btn) return;
    const iso = btn.dataset.calDay;
    state.exactEndNowMs = null;
    if (!state.pickingSecond) {
      state.rangeStart = iso;
      state.rangeEnd = '';
      state.pickingSecond = true;
    } else {
      if (iso < state.rangeStart) {
        state.rangeEnd = state.rangeStart;
        state.rangeStart = iso;
      } else {
        state.rangeEnd = iso;
      }
      state.pickingSecond = false;
    }
    renderCalendarPopover();
  });

  $('time-start-hhmm')?.addEventListener('change', (e) => {
    state.startHhmm = e.target.value || '00:00';
  });
  $('time-end-hhmm')?.addEventListener('change', (e) => {
    state.endHhmm = e.target.value || '23:59';
    state.exactEndNowMs = null;
  });
  $('btn-time-fullday')?.addEventListener('click', () => {
    state.startHhmm = '00:00';
    state.endHhmm = '23:59';
    state.exactEndNowMs = null;
    populateTimeSelects();
  });
  $('btn-time-now')?.addEventListener('click', () => {
    const now = new Date();
    state.rangeEnd = toYmd(now.getTime());
    if (!state.rangeStart || state.rangeStart > state.rangeEnd) state.rangeStart = state.rangeEnd;
    state.endHhmm = `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
    state.exactEndNowMs = now.getTime();
    state.pickingSecond = false;
    renderCalendarPopover();
  });
  $('btn-apply-custom')?.addEventListener('click', () => {
    const sDate = state.rangeStart || toYmd(Date.now());
    const eDate = state.rangeEnd || sDate;
    const fMs = parseLocalDateTimeMs(sDate, state.startHhmm, false);
    const tMs = state.exactEndNowMs || parseLocalDateTimeMs(eDate, state.endHhmm, true);
    if (Number.isFinite(fMs) && Number.isFinite(tMs) && fMs > tMs) {
      showToast('开始时间不能晚于结束时间', { warn: true });
      return;
    }
    state.preset = 'custom';
    state.rangeStart = sDate;
    state.rangeEnd = eDate;
    state.fromMs = fMs;
    state.toMs = tMs;
    state.timePopoverOpen = false;
    runQuery({ resetPage: true });
  });

  $('source-seg')?.addEventListener('click', (e) => {
    const btn = e.target?.closest?.('[data-source]');
    if (!btn) return;
    const next = btn.dataset.source;
    if (next === state.source) return;
    state.source = next;
    savePref(SOURCE_PREF_KEY, next);
    runQuery({ resetPage: true });
  });

  $('btn-current-conv')?.addEventListener('click', () => {
    if (!hostConvId) return;
    state.conversationId = state.conversationId === hostConvId ? '' : hostConvId;
    runQuery({ resetPage: true });
  });

  $('scope-seg')?.addEventListener('click', (e) => {
    const btn = e.target?.closest?.('[data-scope]');
    if (!btn) return;
    const next = btn.dataset.scope;
    if (next === state.scope) return;
    state.scope = next;
    savePref(SCOPE_PREF_KEY, next);
    runQuery({ resetPage: true });
  });

  $('speed-seg')?.addEventListener('click', (e) => {
    const btn = e.target?.closest?.('[data-speed]');
    if (!btn) return;
    const next = btn.dataset.speed;
    if (next === state.speedMode) return;
    state.speedMode = next;
    savePref(SPEED_PREF_KEY, next);
    if (state.sortBy === 'tokPerSec' || state.sortBy === 'duration') {
      runQuery();
    } else if (state.data) {
      syncControlsFromState();
      renderKpis(state.data.summary, state.data.indexStats);
      renderBreakdown(state.data);
      renderSteps(state.data.rows, state.data.pagination, state.data.allMatchedCount);
      if (state.compare.active && state.compare.data) renderComparePanel();
    }
  });

  $('summary-tab-seg')?.addEventListener('click', (e) => {
    const btn = e.target?.closest?.('[data-summary-tab]');
    if (!btn) return;
    const next = btn.dataset.summaryTab;
    if (next === state.summaryTab) return;
    state.summaryTab = next;
    syncControlsFromState();
    const viewEl = $(`summary-${next}-view`);
    if (viewEl) {
      viewEl.classList.remove('bf-reveal');
      void viewEl.offsetWidth;
      viewEl.classList.add('bf-reveal');
    }
    if (state.data) renderBreakdown(state.data);
  });

  $('detail-mode-seg')?.addEventListener('click', (e) => {
    const btn = e.target?.closest?.('[data-detail-mode]');
    if (!btn) return;
    const next = btn.dataset.detailMode;
    if (next === state.detailMode) return;
    state.detailMode = next;
    savePref(DETAIL_MODE_KEY, next);
    if (!state.detailsOpen) {
      state.detailsOpen = true;
      savePref(DETAILS_OPEN_KEY, 'true');
    }
    syncControlsFromState();
    const targetId = next === 'project' ? 'project-groups-wrap' : (next === 'session' ? 'session-groups-wrap' : 'flat-steps-wrap');
    const targetEl = $(targetId);
    if (targetEl) {
      targetEl.classList.remove('bf-reveal');
      void targetEl.offsetWidth;
      targetEl.classList.add('bf-reveal');
    }
    if (state.data) renderSteps(state.data.rows, state.data.pagination, state.data.allMatchedCount);
  });

  $('detail-session-select')?.addEventListener('change', (e) => {
    state.conversationId = e.target.value;
    if (state.conversationId && state.detailMode === 'session') {
      state.expandedSessions.add(state.conversationId);
    }
    runQuery({ resetPage: true });
  });
  $('pagesize-select')?.addEventListener('change', (e) => {
    state.pageSize = Number(e.target.value) || 20;
    runQuery({ resetPage: true });
  });

  $('search-input')?.addEventListener('input', (e) => {
    state.q = e.target.value.trim();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => runQuery({ resetPage: true }), 220);
  });

  $('btn-reset')?.addEventListener('click', () => {
    const resetBtn = $('btn-reset');
    if (resetBtn) {
      resetBtn.classList.remove('is-spinning');
      void resetBtn.offsetWidth;
      resetBtn.classList.add('is-spinning');
      setTimeout(() => resetBtn.classList.remove('is-spinning'), 460);
    }
    state.preset = '7d';
    const r = computePresetRange('7d');
    state.fromMs = r.fromMs;
    state.toMs = r.toMs;
    state.rangeStart = toYmd(r.fromMs);
    state.rangeEnd = toYmd(Date.now());
    state.exactEndNowMs = null;
    state.scope = 'all';
    state.source = 'all';
    state.families = [];
    state.models = [];
    state.thinkingLevels = [];
    state.workspaces = [];
    state.conversationId = '';
    state.q = '';
    state.sortBy = 'time';
    state.sortDir = 'desc';
    state.compare.active = false;
    state.compare.popoverOpen = false;
    state.compare.data = null;
    savePref(SCOPE_PREF_KEY, 'all');
    savePref(SOURCE_PREF_KEY, 'all');
    renderComparePanel();
    runQuery({ resetPage: true });
  });

  $('btn-clear-conv')?.addEventListener('click', () => {
    state.conversationId = '';
    runQuery({ resetPage: true });
  });

  $('btn-refresh')?.addEventListener('click', () => {
    runQuery({ force: true });
    void fetchQuotaEstimate({ force: true, silent: true });
  });

  $('btn-toggle-quota-est')?.addEventListener('click', () => {
    state.quota.open = !state.quota.open;
    savePref(QUOTA_OPEN_KEY, state.quota.open ? 'true' : 'false');
    syncControlsFromState();
  });

  $('quota-window-seg')?.addEventListener('click', (e) => {
    const btn = e.target?.closest?.('[data-quota-win]');
    if (!btn) return;
    const next = btn.dataset.quotaWin === '5h' ? '5h' : 'weekly';
    if (next === state.quota.window) return;
    state.quota.window = next;
    savePref(QUOTA_WIN_KEY, next);
    syncControlsFromState();
    renderQuotaEstimate();
  });

  $('quota-pool-seg')?.addEventListener('click', (e) => {
    const btn = e.target?.closest?.('[data-quota-pool]');
    if (!btn) return;
    const next = btn.dataset.quotaPool === 'claude_gpt' ? 'claude_gpt' : 'gemini';
    if (next === state.quota.poolKey) return;
    state.quota.poolKey = next;
    savePref(QUOTA_POOL_KEY, next);
    syncControlsFromState();
    renderQuotaEstimate();
  });

  $('quota-pool-grid')?.addEventListener('click', (e) => {
    const card = e.target?.closest?.('[data-quota-select-pool]');
    if (!card) return;
    const next = card.dataset.quotaSelectPool === 'claude_gpt' ? 'claude_gpt' : 'gemini';
    if (next !== state.quota.poolKey) {
      state.quota.poolKey = next;
      savePref(QUOTA_POOL_KEY, next);
      syncControlsFromState();
      renderQuotaEstimate();
    }
  });

  $('btn-quota-refresh')?.addEventListener('click', () => {
    void fetchQuotaEstimate({ force: true, silent: false });
  });

  $('btn-quota-manual')?.addEventListener('click', () => {
    openQuotaManualModal({ poolKey: state.quota.poolKey, window: state.quota.window });
  });

  $('btn-qm-close')?.addEventListener('click', closeQuotaManualModal);
  $('btn-qm-cancel')?.addEventListener('click', closeQuotaManualModal);

  $('btn-qm-save')?.addEventListener('click', async () => {
    if (state.quota.savingManual) return;
    const poolKey = $('qm-pool')?.value || 'gemini';
    const windowKey = $('qm-window')?.value || 'weekly';
    const rDate = $('qm-reset-date')?.value || '';
    const rTime = $('qm-reset-time')?.value || '22:19';
    const oDate = $('qm-obs-date')?.value || '';
    const oTime = $('qm-obs-time')?.value || '10:16';
    const remPct = Number($('qm-rem-pct')?.value);
    const resetAtMs = parseLocalDateTimeMs(rDate, rTime, false);
    const observedAtMs = parseLocalDateTimeMs(oDate, oTime, false);

    if (!Number.isFinite(resetAtMs) || !Number.isFinite(observedAtMs)) {
      showToast('请填写完整的重置时间与观测时间', { warn: true });
      return;
    }
    if (!Number.isFinite(remPct) || remPct < 0 || remPct > 100) {
      showToast('剩余额度百分比需在 0 ~ 100 之间', { warn: true });
      return;
    }

    state.quota.savingManual = true;
    const saveBtn = $('btn-qm-save');
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = '推算中…';
    }
    try {
      const fetchFn = window.sidecar?.fetch || fetch;
      const res = await fetchFn('/api/quota-estimate/snapshot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          poolKey,
          window: windowKey,
          resetAtMs,
          observedAtMs,
          remainingPct: remPct,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) throw new Error(json.error || `HTTP ${res.status}`);
      state.quota.data = json;
      state.quota.poolKey = poolKey === 'claude_gpt' ? 'claude_gpt' : 'gemini';
      state.quota.window = windowKey === '5h' ? '5h' : 'weekly';
      savePref(QUOTA_POOL_KEY, state.quota.poolKey);
      savePref(QUOTA_WIN_KEY, state.quota.window);
      closeQuotaManualModal();
      syncControlsFromState();
      renderQuotaEstimate();
      showToast('已保存快照并完成该重置周期推算');
    } catch (err) {
      showToast(`补录失败：${err?.message || err}`, { warn: true, duration: 3600 });
    } finally {
      state.quota.savingManual = false;
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = '保存并推算';
      }
    }
  });

  async function handleQuotaCycleActionClick(e) {
    const applyBtn = e.target?.closest?.('[data-quota-apply-start]');
    if (applyBtn) {
      const sMs = Number(applyBtn.dataset.quotaApplyStart);
      const eMs = Number(applyBtn.dataset.quotaApplyEnd);
      const pk = applyBtn.dataset.quotaApplyPool;
      if (Number.isFinite(sMs) && Number.isFinite(eMs)) {
        state.preset = 'custom';
        state.fromMs = sMs;
        state.toMs = eMs;
        state.rangeStart = toYmd(sMs);
        state.rangeEnd = toYmd(eMs);
        const sd = new Date(sMs);
        const ed = new Date(eMs);
        state.startHhmm = `${pad2(sd.getHours())}:${pad2(sd.getMinutes())}`;
        state.endHhmm = `${pad2(ed.getHours())}:${pad2(ed.getMinutes())}`;
        state.exactEndNowMs = eMs;
        state.families = pk === 'claude_gpt' ? ['Claude', 'GPT'] : ['Gemini'];
        state.models = [];
        state.thinkingLevels = [];
        state.workspaces = [];
        state.conversationId = '';
        runQuery({ resetPage: true });
        showToast('已将该重置周期及对应模型系列同步到上方总览与明细');
      }
      return;
    }

    const bfBtn = e.target?.closest?.('[data-quota-backfill-reset]');
    if (bfBtn) {
      openQuotaManualModal({
        poolKey: bfBtn.dataset.quotaBackfillPool,
        window: bfBtn.dataset.quotaBackfillWin,
        resetAtMs: Number(bfBtn.dataset.quotaBackfillReset),
      });
      return;
    }

    const delBtn = e.target?.closest?.('[data-quota-del-cycle]');
    if (delBtn) {
      const cycleId = delBtn.dataset.quotaDelCycle;
      const observedAtMs = Number(delBtn.dataset.quotaDelObs);
      try {
        const fetchFn = window.sidecar?.fetch || fetch;
        const res = await fetchFn('/api/quota-estimate/snapshot/delete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ cycleId, observedAtMs }),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok || !json.ok) throw new Error(json.error || `HTTP ${res.status}`);
        state.quota.data = json;
        renderQuotaEstimate();
        showToast('已删除该条手动补录快照');
      } catch (err) {
        showToast(`删除失败：${err?.message || err}`, { warn: true });
      }
    }
  }

  $('quota-cycles-tbody')?.addEventListener('click', handleQuotaCycleActionClick);
  $('quota-cycles-cards')?.addEventListener('click', handleQuotaCycleActionClick);

  $('btn-toggle-breakdown')?.addEventListener('click', () => {
    state.breakdownOpen = !state.breakdownOpen;
    savePref(BREAKDOWN_OPEN_KEY, state.breakdownOpen ? 'true' : 'false');
    syncControlsFromState();
  });

  $('btn-toggle-details')?.addEventListener('click', () => {
    state.detailsOpen = !state.detailsOpen;
    savePref(DETAILS_OPEN_KEY, state.detailsOpen ? 'true' : 'false');
    syncControlsFromState();
  });

  $('breakdown-tbody')?.addEventListener('click', (e) => {
    const tr = e.target?.closest?.('tr[data-bd-model]');
    if (!tr) return;
    const m = tr.dataset.bdModel || '';
    const lvl = tr.dataset.bdLevel || '';
    const sameExact =
      state.models.length === 1 &&
      state.models[0] === m &&
      state.thinkingLevels.length === 1 &&
      state.thinkingLevels[0] === lvl;
    if (sameExact) {
      state.models = [];
      state.thinkingLevels = [];
    } else {
      state.models = m ? [m] : [];
      state.thinkingLevels = lvl ? [lvl] : [];
    }
    runQuery({ resetPage: true });
  });

  $('project-rank-tbody')?.addEventListener('click', (e) => {
    const tr = e.target?.closest?.('tr[data-bd-project]');
    if (!tr) return;
    const p = tr.dataset.bdProject || '';
    if (!p) return;
    const idx = state.workspaces.indexOf(p);
    if (idx >= 0) state.workspaces.splice(idx, 1);
    else state.workspaces.push(p);
    state.conversationId = '';
    runQuery({ resetPage: true });
  });

  $('session-rank-tbody')?.addEventListener('click', (e) => {
    const tr = e.target?.closest?.('tr[data-bd-session]');
    if (!tr) return;
    const cid = tr.dataset.bdSession || '';
    state.conversationId = state.conversationId === cid ? '' : cid;
    if (state.conversationId) state.expandedSessions.add(state.conversationId);
    runQuery({ resetPage: true });
  });

  document.querySelector('.steps-table thead')?.addEventListener('click', (e) => {
    const th = e.target?.closest?.('th[data-sort]');
    if (!th) return;
    const col = th.dataset.sort;
    if (state.sortBy === col) {
      state.sortDir = state.sortDir === 'desc' ? 'asc' : 'desc';
    } else {
      state.sortBy = col;
      state.sortDir = col === 'model' ? 'asc' : 'desc';
    }
    runQuery({ resetPage: true });
  });

  $('narrow-sort-select')?.addEventListener('change', (e) => {
    const [col, dir] = String(e.target.value || 'time:desc').split(':');
    state.sortBy = col || 'time';
    state.sortDir = dir === 'asc' ? 'asc' : 'desc';
    runQuery({ resetPage: true });
  });

  function handleStepActionClick(e) {
    const jumpBtn = e.target?.closest?.('[data-jump-conv]');
    if (jumpBtn) {
      e.stopPropagation();
      const cid = jumpBtn.dataset.jumpConv;
      if (cid && window.sidecar?.ui?.toggleConversation) {
        window.sidecar.ui.toggleConversation(cid);
      }
      return;
    }
    const drillBtn = e.target?.closest?.('[data-drill-session]');
    if (drillBtn) {
      const cid = drillBtn.dataset.drillSession;
      state.detailMode = 'session';
      savePref(DETAIL_MODE_KEY, 'session');
      state.conversationId = cid;
      state.expandedSessions.add(cid);
      runQuery({ resetPage: true });
      return;
    }
    const togProj = e.target?.closest?.('[data-toggle-proj]');
    if (togProj) {
      const p = togProj.dataset.toggleProj;
      if (state.expandedProjects.has(p)) state.expandedProjects.delete(p);
      else state.expandedProjects.add(p);
      renderGroupedDetails(state.data);
      return;
    }
    const togSess = e.target?.closest?.('[data-toggle-sess]');
    if (togSess) {
      const cid = togSess.dataset.toggleSess;
      if (state.expandedSessions.has(cid)) {
        state.expandedSessions.delete(cid);
        renderGroupedDetails(state.data);
      } else {
        state.expandedSessions.add(cid);
        if (state.sessionStepsCache.has(cid)) renderGroupedDetails(state.data);
        else fetchSessionSteps(cid);
      }
      return;
    }
    const convBtn = e.target?.closest?.('[data-filter-conv]');
    if (convBtn) {
      const cid = convBtn.dataset.filterConv;
      state.conversationId = state.conversationId === cid ? '' : cid;
      runQuery({ resetPage: true });
      return;
    }
    const tog = e.target?.closest?.('[data-toggle-step]');
    if (tog) {
      const id = tog.dataset.toggleStep;
      if (state.expandedIds.has(id)) state.expandedIds.delete(id);
      else state.expandedIds.add(id);
      if (state.data) renderSteps(state.data.rows, state.data.pagination, state.data.allMatchedCount);
    }
  }

  $('project-groups-wrap')?.addEventListener('click', handleStepActionClick);
  $('session-groups-wrap')?.addEventListener('click', handleStepActionClick);
  $('steps-tbody')?.addEventListener('click', handleStepActionClick);
  $('narrow-cards-wrap')?.addEventListener('click', handleStepActionClick);

  $('btn-prev')?.addEventListener('click', () => {
    if (state.page > 1) {
      state.page -= 1;
      runQuery({ scrollTop: true });
    }
  });
  $('btn-next')?.addEventListener('click', () => {
    const totalPages = state.data?.pagination?.totalPages || 1;
    if (state.page < totalPages) {
      state.page += 1;
      runQuery({ scrollTop: true });
    }
  });

  // Pricing Modal
  function renderPricingModal() {
    const cfg = state.draftPricing;
    if (!cfg) return;
    document.querySelectorAll('#pricing-currency-seg [data-currency]').forEach((b) => {
      b.classList.toggle('active', b.dataset.currency === cfg.currency);
    });
    if ($('pricing-fx')) $('pricing-fx').value = String(cfg.fxRate || 7.25);
    if ($('pricing-long-tier')) $('pricing-long-tier').checked = Boolean(cfg.enableLongContextTier);
    const syncMetaEl = $('pricing-sync-meta');
    if (syncMetaEl) {
      const catLen = cfg.syncedCatalog ? Object.keys(cfg.syncedCatalog).length : 0;
      if (cfg.syncedAtMs) {
        syncMetaEl.textContent = `已同步：${fmtTime(cfg.syncedAtMs)} · ${cfg.syncSource || 'LiteLLM'} (${catLen} 条公开价目)`;
      } else {
        syncMetaEl.textContent = '未联网同步（当前使用内置离线参考价表）';
      }
    }

    const tbody = $('pricing-tbody');
    if (tbody) {
      tbody.innerHTML = (cfg.models || []).map((m) => {
        const subParts = [];
        if (m.upstreamModel) subParts.push(`映射：${esc(m.upstreamModel)}`);
        if (Number.isFinite(m.longInput)) subParts.push(`&gt;200k 阶梯：${m.longInput} / ${m.longCacheRead} / ${m.longOutput}`);
        return `
        <tr>
          <td>
            <div style="font-weight:600">${esc(m.label)}</div>
            ${subParts.length ? `<div class="sub-line">${subParts.join(' · ')}</div>` : ''}
          </td>
          <td class="num"><input type="number" step="0.01" min="0" data-pm-id="${esc(m.id)}" data-pm-key="input" value="${m.input}"></td>
          <td class="num"><input type="number" step="0.005" min="0" data-pm-id="${esc(m.id)}" data-pm-key="cacheRead" value="${m.cacheRead}"></td>
          <td class="num"><input type="number" step="0.05" min="0" data-pm-id="${esc(m.id)}" data-pm-key="output" value="${m.output}"></td>
        </tr>
      `;
      }).join('');
    }
    requestAnimationFrame(syncSlidingPills);
  }

  async function openPricingModal() {
    try {
      const fetchFn = window.sidecar?.fetch || fetch;
      const res = await fetchFn('/api/pricing');
      if (res.ok) {
        const json = await res.json();
        if (json?.pricing) state.pricing = json.pricing;
      }
    } catch {}
    state.draftPricing = JSON.parse(JSON.stringify(state.pricing));
    $('pricing-modal')?.classList.remove('hidden');
    renderPricingModal();
  }

  function closePricingModal() {
    $('pricing-modal')?.classList.add('hidden');
  }

  $('btn-pricing')?.addEventListener('click', openPricingModal);
  $('btn-hero-pricing')?.addEventListener('click', openPricingModal);
  $('btn-pricing-close')?.addEventListener('click', closePricingModal);

  $('pricing-currency-seg')?.addEventListener('click', (e) => {
    const btn = e.target?.closest?.('[data-currency]');
    if (!btn || !state.draftPricing) return;
    state.draftPricing.currency = btn.dataset.currency === 'CNY' ? 'CNY' : 'USD';
    renderPricingModal();
  });
  $('pricing-fx')?.addEventListener('input', (e) => {
    if (!state.draftPricing) return;
    const v = Number(e.target.value);
    if (Number.isFinite(v) && v > 0) state.draftPricing.fxRate = v;
  });
  $('pricing-long-tier')?.addEventListener('change', (e) => {
    if (state.draftPricing) state.draftPricing.enableLongContextTier = Boolean(e.target.checked);
  });
  $('pricing-tbody')?.addEventListener('input', (e) => {
    const id = e.target?.dataset?.pmId;
    const key = e.target?.dataset?.pmKey;
    if (!id || !key || !state.draftPricing) return;
    const row = state.draftPricing.models.find((m) => m.id === id);
    const v = Number(e.target.value);
    if (row && Number.isFinite(v) && v >= 0) row[key] = v;
  });

  $('btn-pricing-reset')?.addEventListener('click', async () => {
    try {
      const fetchFn = window.sidecar?.fetch || fetch;
      const res = await fetchFn('/api/pricing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reset: true }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || `HTTP ${res.status}`);
      state.pricing = json.pricing;
      state.draftPricing = JSON.parse(JSON.stringify(json.pricing));
      renderPricingModal();
      showToast('已恢复默认参考费率');
      runQuery();
      void fetchQuotaEstimate({ force: false, silent: true });
    } catch (err) {
      showToast(`重置失败：${err?.message || err}`, { warn: true });
    }
  });

  $('btn-pricing-sync')?.addEventListener('click', async () => {
    if (state.syncingPricing) return;
    state.syncingPricing = true;
    const btn = $('btn-pricing-sync');
    if (btn) {
      btn.disabled = true;
      btn.classList.add('is-syncing');
      btn.textContent = '同步中…';
    }
    try {
      const fetchFn = window.sidecar?.fetch || fetch;
      const res = await fetchFn('/api/pricing/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) throw new Error(json.error || `HTTP ${res.status}`);
      state.pricing = json.pricing;
      state.draftPricing = JSON.parse(JSON.stringify(json.pricing));
      renderPricingModal();
      const count = Array.isArray(json.updatedModels) ? json.updatedModels.length : 0;
      const catLen = json.catalogCount || 0;
      showToast(`已从 ${json.sourceLabel || 'LiteLLM'} 同步 ${count} 组模型 + ${catLen} 条公开价目`);
      runQuery();
      void fetchQuotaEstimate({ force: false, silent: true });
    } catch (err) {
      showToast(`联网同步失败（保留本地费率）：${err?.message || err}`, { warn: true, duration: 3600 });
    } finally {
      state.syncingPricing = false;
      if (btn) {
        btn.disabled = false;
        btn.classList.remove('is-syncing');
        btn.textContent = '↻ 联网同步公开价表';
      }
    }
  });

  $('btn-pricing-save')?.addEventListener('click', async () => {
    if (!state.draftPricing) return;
    try {
      const fetchFn = window.sidecar?.fetch || fetch;
      const res = await fetchFn('/api/pricing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(state.draftPricing),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || `HTTP ${res.status}`);
      state.pricing = json.pricing;
      closePricingModal();
      showToast('已保存费率并重新计算');
      runQuery();
      void fetchQuotaEstimate({ force: false, silent: true });
    } catch (err) {
      showToast(`保存失败：${err?.message || err}`, { warn: true });
    }
  });

  $('btn-export')?.addEventListener('click', async () => {
    if (state.exporting) return;
    state.exporting = true;
    const btn = $('btn-export');
    if (btn) btn.disabled = true;
    try {
      const url = `/api/export.csv?${buildQueryString({ forExport: true })}`;
      const fetchFn = window.sidecar?.fetch || fetch;
      const res = await fetchFn(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const d = new Date();
      const fname = `token-analytics-${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}.csv`;
      const href = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = href;
      a.download = fname;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(href), 2000);
      showToast(`已导出 ${fname}`);
    } catch (err) {
      showToast(`导出失败：${err?.message || err}`, { warn: true });
    } finally {
      state.exporting = false;
      if (btn) btn.disabled = false;
    }
  });

  $('btn-open-browser')?.addEventListener('click', async () => {
    if (state.openingBrowser) return;
    state.openingBrowser = true;
    const btn = $('btn-open-browser');
    if (btn) btn.disabled = true;
    try {
      const fetchFn = window.sidecar?.fetch || fetch;
      const res = await fetchFn('/api/open-browser', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          origin: location.origin,
          queryString: buildQueryString({ includePage: false, forBrowser: true }),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) throw new Error(json.error || `HTTP ${res.status}`);
      showToast('已在系统浏览器打开宽屏视图');
    } catch (err) {
      showToast(`打开失败：${err?.message || err}`, { warn: true });
    } finally {
      state.openingBrowser = false;
      if (btn) btn.disabled = false;
    }
  });

  $('btn-theme-toggle')?.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    savePref(THEME_PREF_KEY, next);
    document.documentElement.dataset.theme = next;
  });

  // Update Modal & Silent 24h Auto-Check
  function fmtVersion(v) {
    const clean = String(v || '').trim().replace(/^v/i, '');
    return clean ? `v${clean}` : '—';
  }

  function renderUpdateUI() {
    const info = state.updateInfo || {
      currentVersion: '0.3.0',
      latestVersion: '0.3.0',
      hasUpdate: false,
      isVersionIgnored: false,
      autoCheck: true,
      showBadge: false,
      checkedAtMs: 0,
      releaseUrl: 'https://github.com/abosstt/antigravity-token-analytics/releases',
      releaseNotes: '',
      source: '',
      lastBackup: null,
    };

    const btn = $('btn-update');
    const dot = $('update-dot');
    const btnLabel = $('update-btn-label');
    if (btn) btn.classList.toggle('has-update', Boolean(info.showBadge));
    if (dot) dot.classList.toggle('hidden', !info.showBadge);
    if (btnLabel) {
      btnLabel.textContent = info.showBadge ? `⬆ ${fmtVersion(info.latestVersion)}` : fmtVersion(info.currentVersion);
    }

    if ($('update-current-ver')) $('update-current-ver').textContent = fmtVersion(info.currentVersion);
    if ($('update-latest-ver')) $('update-latest-ver').textContent = fmtVersion(info.latestVersion || info.currentVersion);

    const statusPill = $('update-status-pill');
    if (statusPill) {
      statusPill.className = 'update-status-pill';
      if (info.hasUpdate && info.isVersionIgnored) {
        statusPill.classList.add('is-skipped');
        statusPill.textContent = '已跳过此版本';
      } else if (info.hasUpdate) {
        statusPill.classList.add('is-available');
        statusPill.textContent = '发现新版本';
      } else if (!info.autoCheck && !info.checkedAtMs) {
        statusPill.classList.add('is-muted');
        statusPill.textContent = '已关闭自动检查';
      } else {
        statusPill.classList.add('is-latest');
        statusPill.textContent = '已是最新版本';
      }
    }

    const metaEl = $('update-meta');
    if (metaEl) {
      if (info.checkedAtMs) {
        const src = info.source ? ` · ${info.source}` : '';
        const cacheTag = info.cached ? ' · 24h 缓存' : '';
        metaEl.textContent = `上次检查：${fmtTime(info.checkedAtMs)}${src}${cacheTag}`;
      } else if (!info.autoCheck) {
        metaEl.textContent = '已关闭自动检查（可随时点击下方「检查更新」手动拉取）';
      } else {
        metaEl.textContent = '尚未检查远端版本';
      }
    }

    if ($('update-auto-check')) $('update-auto-check').checked = info.autoCheck !== false;
    $('update-disabled-note')?.classList.toggle('hidden', info.autoCheck !== false);

    $('btn-update-skip')?.classList.toggle('hidden', !(info.hasUpdate && !info.isVersionIgnored));
    $('btn-update-unskip')?.classList.toggle('hidden', !(info.hasUpdate && info.isVersionIgnored));
    $('btn-update-disable-auto')?.classList.toggle('hidden', !(info.autoCheck !== false && info.hasUpdate));

    const notesEl = $('update-notes');
    if (notesEl) {
      if (info.releaseNotes) {
        notesEl.textContent = info.releaseNotes;
      } else if (info.hasUpdate) {
        notesEl.textContent = `发现新版本 ${fmtVersion(info.latestVersion)}，可点击下方「一键热更新」或前往 GitHub Releases 查看。`;
      } else {
        notesEl.textContent = '当前已是最新同步版本（点击「检查更新」可立即联网确认）。';
      }
    }

    const linkEl = $('update-release-link');
    if (linkEl && info.releaseUrl) {
      linkEl.href = info.releaseUrl;
    }

    const backupBar = $('update-backup-bar');
    const backupMeta = $('update-backup-meta');
    if (backupBar && backupMeta) {
      const hasBackup = Boolean(info.lastBackup?.dir);
      backupBar.classList.toggle('hidden', !hasBackup);
      if (hasBackup) {
        const bVer = fmtVersion(info.lastBackup.version);
        const bTime = info.lastBackup.createdAtMs ? fmtTime(info.lastBackup.createdAtMs) : '';
        backupMeta.textContent = `已自动备份 ${bVer}${bTime ? `（${bTime}）` : ''}`;
      }
    }

    const applyBtn = $('btn-update-apply');
    if (applyBtn) {
      applyBtn.disabled = !info.hasUpdate || state.applyingUpdate;
      applyBtn.textContent = state.applyingUpdate
        ? '正在热更新…'
        : (info.hasUpdate ? `⬇ 更新到 ${fmtVersion(info.latestVersion)}` : '⬇ 一键热更新');
    }
  }

  async function fetchUpdateStatus({ force = false, silent = false } = {}) {
    if (state.checkingUpdate) return state.updateInfo;
    state.checkingUpdate = true;
    const checkBtn = $('btn-update-check');
    if (checkBtn && !silent) {
      checkBtn.disabled = true;
      checkBtn.textContent = '检查中…';
    }
    try {
      const fetchFn = window.sidecar?.fetch || fetch;
      const qs = force ? 'force=1' : 'silent=1';
      const res = await fetchFn(`/api/update/check?${qs}`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) throw new Error(json.error || `HTTP ${res.status}`);
      state.updateInfo = json;
      renderUpdateUI();
      if (!silent) {
        if (json.hasUpdate) {
          showToast(`发现新版本 ${fmtVersion(json.latestVersion)}`);
        } else {
          showToast(`当前已是最新版本 ${fmtVersion(json.currentVersion)}`);
        }
      }
      return json;
    } catch (err) {
      if (!silent) {
        showToast(`检查更新失败：${err?.message || err}`, { warn: true, duration: 3600 });
      }
      return null;
    } finally {
      state.checkingUpdate = false;
      if (checkBtn) {
        checkBtn.disabled = false;
        checkBtn.textContent = '↻ 检查更新';
      }
    }
  }

  async function saveUpdatePrefs(patch, toastMsg) {
    try {
      const fetchFn = window.sidecar?.fetch || fetch;
      const res = await fetchFn('/api/update/prefs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) throw new Error(json.error || `HTTP ${res.status}`);
      state.updateInfo = json;
      renderUpdateUI();
      if (toastMsg) showToast(toastMsg);
    } catch (err) {
      showToast(`保存更新偏好失败：${err?.message || err}`, { warn: true });
    }
  }

  async function waitForSidecarReload(prevBoot, prevVersion) {
    const fetchFn = window.sidecar?.fetch || fetch;
    for (let i = 0; i < 12; i += 1) {
      await new Promise((r) => setTimeout(r, 650));
      try {
        const res = await fetchFn(`/api/health?t=${Date.now()}`);
        if (!res.ok) continue;
        const health = await res.json().catch(() => null);
        if (health?.ok && ((prevBoot && health.boot !== prevBoot) || (prevVersion && health.version !== prevVersion))) {
          location.reload();
          return;
        }
      } catch {
        // Sidecar is restarting; keep polling.
      }
    }
    showToast('文件已切换，请手动刷新或重开插件完成加载', { duration: 4500 });
    await fetchUpdateStatus({ force: false, silent: true });
  }

  async function getHealthSnapshot() {
    try {
      const fetchFn = window.sidecar?.fetch || fetch;
      const res = await fetchFn('/api/health');
      if (res.ok) return await res.json();
    } catch {}
    return null;
  }

  function openUpdateModal() {
    $('update-modal')?.classList.remove('hidden');
    renderUpdateUI();
    if (!state.updateInfo) {
      fetchUpdateStatus({ force: false, silent: true });
    }
  }

  function closeUpdateModal() {
    $('update-modal')?.classList.add('hidden');
  }

  $('btn-update')?.addEventListener('click', openUpdateModal);
  $('btn-update-close')?.addEventListener('click', closeUpdateModal);
  $('btn-update-check')?.addEventListener('click', () => fetchUpdateStatus({ force: true, silent: false }));

  $('update-auto-check')?.addEventListener('change', (e) => {
    const enabled = Boolean(e.target.checked);
    saveUpdatePrefs(
      { autoCheck: enabled },
      enabled ? '已恢复 24 小时自动检查更新' : '已永久关闭自动更新提示（仍可手动检查与更新）',
    );
  });

  $('btn-update-skip')?.addEventListener('click', () => {
    const latest = state.updateInfo?.latestVersion;
    if (!latest) return;
    saveUpdatePrefs({ ignoredVersion: latest }, `已跳过 ${fmtVersion(latest)}，有更新版本时再提示`);
  });

  $('btn-update-unskip')?.addEventListener('click', () => {
    saveUpdatePrefs({ ignoredVersion: '' }, '已取消跳过此版本');
  });

  $('btn-update-disable-auto')?.addEventListener('click', () => {
    saveUpdatePrefs({ autoCheck: false }, '已关闭自动检查更新（可随时在版本弹窗中重新开启或手动更新）');
  });

  $('btn-update-apply')?.addEventListener('click', async () => {
    if (state.applyingUpdate || !state.updateInfo?.hasUpdate) return;
    state.applyingUpdate = true;
    renderUpdateUI();
    const baseline = await getHealthSnapshot();
    try {
      const fetchFn = window.sidecar?.fetch || fetch;
      const res = await fetchFn('/api/update/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ downloadUrl: state.updateInfo?.downloadUrl || '' }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) throw new Error(json.error || `HTTP ${res.status}`);
      showToast(`已更新到 ${fmtVersion(json.toVersion)}，正在等待 Sidecar 重载…`, { duration: 4000 });
      await waitForSidecarReload(baseline?.boot || '', baseline?.version || '');
    } catch (err) {
      showToast(`热更新失败（当前版本未受影响）：${err?.message || err}`, { warn: true, duration: 4200 });
    } finally {
      state.applyingUpdate = false;
      renderUpdateUI();
    }
  });

  $('btn-update-rollback')?.addEventListener('click', async () => {
    if (state.applyingUpdate) return;
    state.applyingUpdate = true;
    renderUpdateUI();
    const baseline = await getHealthSnapshot();
    try {
      const fetchFn = window.sidecar?.fetch || fetch;
      const res = await fetchFn('/api/update/rollback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) throw new Error(json.error || `HTTP ${res.status}`);
      showToast(`已回滚到 ${fmtVersion(json.restoredVersion)}，正在等待 Sidecar 重载…`, { duration: 4000 });
      await waitForSidecarReload(baseline?.boot || '', baseline?.version || '');
    } catch (err) {
      showToast(`回滚失败：${err?.message || err}`, { warn: true, duration: 4000 });
    } finally {
      state.applyingUpdate = false;
      renderUpdateUI();
    }
  });

  document.addEventListener('click', (e) => {
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    const targetDisconnected = Boolean(e.target && e.target.isConnected === false && path.length === 0);

    if (openDdRec && !openDdRec.wrapper.contains(e.target) && !openDdRec.menu.contains(e.target) && !path.includes(openDdRec.menu)) {
      closeActiveDropdown();
    }
    if (state.timePopoverOpen && !targetDisconnected) {
      const pop = $('time-popover');
      const trig = $('btn-time-trigger');
      const insidePop = pop && (path.includes(pop) || pop.contains(e.target));
      const insideTrig = trig && (path.includes(trig) || trig.contains(e.target));
      if (pop && !insidePop && !insideTrig) {
        state.timePopoverOpen = false;
        syncControlsFromState();
      }
    }
    if (state.compare.popoverOpen && !targetDisconnected) {
      const cmpPop = $('compare-popover');
      const cmpTrig = $('btn-compare-trigger');
      const editBtn = $('btn-edit-compare');
      const insidePop = cmpPop && (path.includes(cmpPop) || cmpPop.contains(e.target));
      const insideTrig = cmpTrig && (path.includes(cmpTrig) || cmpTrig.contains(e.target));
      const insideEdit = editBtn && (path.includes(editBtn) || editBtn.contains(e.target));
      if (cmpPop && !insidePop && !insideTrig && !insideEdit) {
        state.compare.popoverOpen = false;
        syncControlsFromState();
      }
    }
    const modal = $('pricing-modal');
    if (modal && !modal.classList.contains('hidden') && e.target === modal) {
      closePricingModal();
    }
    const updateModal = $('update-modal');
    if (updateModal && !updateModal.classList.contains('hidden') && e.target === updateModal) {
      closeUpdateModal();
    }
    const qmModal = $('quota-manual-modal');
    if (qmModal && !qmModal.classList.contains('hidden') && e.target === qmModal) {
      closeQuotaManualModal();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (openDdRec) closeActiveDropdown();
      if (state.timePopoverOpen) {
        state.timePopoverOpen = false;
        syncControlsFromState();
      }
      if (state.compare.popoverOpen) {
        state.compare.popoverOpen = false;
        syncControlsFromState();
      }
      if (!$('pricing-modal')?.classList.contains('hidden')) {
        closePricingModal();
      }
      if (!$('update-modal')?.classList.contains('hidden')) {
        closeUpdateModal();
      }
      if (!$('quota-manual-modal')?.classList.contains('hidden')) {
        closeQuotaManualModal();
      }
    }
  });

  document.addEventListener('pointermove', (e) => {
    if (!openDdRec || openDdRec.isMulti) return;
    const tRect = openDdRec.trigger.getBoundingClientRect();
    const mRect = openDdRec.menu.getBoundingClientRect();
    const pad = 16;
    const inTrigger =
      e.clientX >= tRect.left - pad &&
      e.clientX <= tRect.right + pad &&
      e.clientY >= tRect.top - pad &&
      e.clientY <= tRect.bottom + pad;
    const inMenu =
      e.clientX >= mRect.left - pad &&
      e.clientX <= mRect.right + pad &&
      e.clientY >= mRect.top - pad &&
      e.clientY <= mRect.bottom + pad;
    if (inTrigger || inMenu) cancelDdAutoClose();
    else scheduleDdAutoClose(180);
  });

  window.addEventListener('resize', () => {
    if (openDdRec) closeActiveDropdown();
    if (state.timePopoverOpen) positionPopover($('time-popover'));
    if (state.compare.popoverOpen) positionPopover($('compare-popover'));
  });
  window.addEventListener('scroll', () => {
    if (openDdRec) closeActiveDropdown();
    if (state.timePopoverOpen) positionPopover($('time-popover'));
    if (state.compare.popoverOpen) positionPopover($('compare-popover'));
  }, { passive: true });

  enhanceMultiSelect($('model-select'), {
    getSelected: () => state.models,
    setSelected: (next) => { state.models = next; },
    defaultLabel: '全部模型',
    shortName: '模型',
    onChange: () => runQuery({ resetPage: true }),
  });
  enhanceMultiSelect($('level-select'), {
    getSelected: () => state.thinkingLevels,
    setSelected: (next) => { state.thinkingLevels = next; },
    defaultLabel: '全部思考等级',
    shortName: '等级',
    onChange: () => runQuery({ resetPage: true }),
  });
  enhanceMultiSelect($('workspace-select'), {
    getSelected: () => state.workspaces,
    setSelected: (next) => { state.workspaces = next; },
    defaultLabel: '全部项目',
    shortName: '项目',
    onChange: () => {
      state.conversationId = '';
      runQuery({ resetPage: true });
    },
  });
  enhanceMultiSelect($('detail-project-select'), {
    getSelected: () => state.workspaces,
    setSelected: (next) => { state.workspaces = next; },
    defaultLabel: '全部项目',
    shortName: '项目',
    onChange: () => {
      state.conversationId = '';
      runQuery({ resetPage: true });
    },
  });
  enhanceCustomSelect($('detail-session-select'), '');
  enhanceCustomSelect($('narrow-sort-select'), 'time:desc');
  enhanceCustomSelect($('pagesize-select'), '20');
  trapScrollBoundary($('time-popover-body'));
  trapScrollBoundary($('compare-popover-body'));
  trapScrollBoundary($('quota-cycles-scroll'));
  trapScrollBoundary($('quota-cycles-cards'));
  for (const popEl of [$('time-popover'), $('compare-popover')]) {
    popEl?.addEventListener('wheel', (e) => {
      if (!e.target?.closest?.('.popover-body')) {
        e.preventDefault();
        e.stopPropagation();
      }
    }, { passive: false });
  }

  if (state.compare.active && !Number.isFinite(state.compare.fromMs)) {
    const r = computeCompareRange(state.compare.preset || 'prev_period');
    applyCompareBoundsToState(r.fromMs, r.toMs, state.compare.preset || 'prev_period');
  }

  runQuery();
  void fetchQuotaEstimate({ force: false, silent: true });
  setInterval(() => {
    if (document.visibilityState === 'visible' && !state.quota.loading) {
      void fetchQuotaEstimate({ force: false, silent: true });
    }
  }, 5 * 60 * 1000);
  setTimeout(() => {
    fetchUpdateStatus({ force: false, silent: true });
  }, 1200);
})();
