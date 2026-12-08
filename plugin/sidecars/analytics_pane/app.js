(() => {
  const THEME_PREF_KEY = 'agy-token-analytics-theme-v1';
  const SPEED_PREF_KEY = 'agy-token-analytics-speed-mode-v1';
  const SCOPE_PREF_KEY = 'agy-token-analytics-scope-v1';
  const SOURCE_PREF_KEY = 'agy-token-analytics-source-v2';
  const BREAKDOWN_OPEN_KEY = 'agy-token-analytics-bd-open-v2';
  const DETAILS_OPEN_KEY = 'agy-token-analytics-dt-open-v2';
  const DETAIL_MODE_KEY = 'agy-token-analytics-dt-mode-v2';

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

  const validPresets = new Set([...Object.keys(PRESET_LABELS), 'custom']);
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

  const savedScope = params.get('scope') || loadPref(SCOPE_PREF_KEY, 'all');
  const savedSpeed = params.get('speedMode') || loadPref(SPEED_PREF_KEY, 'step');
  const savedSource = params.get('source') || loadPref(SOURCE_PREF_KEY, 'all');
  const savedSummaryTab = params.get('summaryTab') || 'model';
  const savedDetailMode = params.get('detailMode') || loadPref(DETAIL_MODE_KEY, 'session');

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
    model: params.get('model') || '',
    thinkingLevel: params.get('thinkingLevel') || '',
    workspace: params.get('workspace') || '',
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
      sel.innerHTML = list.map((v) => `<option value="${v}">${v}</option>`).join('');
      sel.value = current;
    };
    build($('time-start-hhmm'), state.startHhmm);
    build($('time-end-hhmm'), state.endHhmm);
  }
  populateTimeSelects();

  function renderCalendarPopover() {
    const label = $('cal-month-label');
    const grid = $('cal-grid');
    if (!label || !grid) return;
    const y = state.calYear;
    const m = state.calMonth;
    label.textContent = `${y} 年 ${pad2(m + 1)} 月`;

    const firstDay = new Date(y, m, 1).getDay();
    const offset = (firstDay + 6) % 7;
    const daysInMonth = new Date(y, m + 1, 0).getDate();
    const todayIso = toYmd(Date.now());
    const cells = [];
    for (let i = 0; i < offset; i += 1) cells.push('<div></div>');
    for (let d = 1; d <= daysInMonth; d += 1) {
      const iso = `${y}-${pad2(m + 1)}-${pad2(d)}`;
      const isStart = iso === state.rangeStart;
      const isEnd = iso === state.rangeEnd;
      const inRange = state.rangeStart && state.rangeEnd && iso > state.rangeStart && iso < state.rangeEnd;
      const isToday = iso === todayIso;
      const cls = ['cal-day'];
      if (isStart || isEnd) cls.push('is-edge');
      else if (inRange) cls.push('in-range');
      if (isToday) cls.push('is-today');
      cells.push(`<button type="button" class="${cls.join(' ')}" data-cal-day="${iso}">${d}</button>`);
    }
    grid.innerHTML = cells.join('');

    if ($('cal-start-display')) $('cal-start-display').textContent = state.rangeStart || '未选';
    if ($('cal-end-display')) $('cal-end-display').textContent = state.rangeEnd || state.rangeStart || '未选';
    if ($('cal-hint')) {
      $('cal-hint').textContent = state.pickingSecond
        ? '请再点选结束日期…'
        : `已选区间：${state.rangeStart || '—'} ~ ${state.rangeEnd || state.rangeStart || '—'}`;
    }
    populateTimeSelects();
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

  function buildQueryString({ forExport = false, includePage = true, forBrowser = false, overrideConvId = undefined } = {}) {
    const usp = new URLSearchParams();
    if (!forExport && state.preset) usp.set('preset', state.preset);
    if (Number.isFinite(state.fromMs)) usp.set('fromMs', String(state.fromMs));
    if (Number.isFinite(state.toMs)) usp.set('toMs', String(state.toMs));
    usp.set('scope', state.scope);
    usp.set('source', state.source);
    usp.set('speedMode', state.speedMode);
    if (state.model) usp.set('model', state.model);
    if (state.thinkingLevel) usp.set('thinkingLevel', state.thinkingLevel);
    if (state.workspace) usp.set('workspace', state.workspace);
    const cid = overrideConvId !== undefined ? overrideConvId : state.conversationId;
    if (cid) usp.set(forBrowser ? 'filterConv' : 'conversationId', cid);
    if (state.q && overrideConvId === undefined) usp.set('q', state.q);
    usp.set('sortBy', state.sortBy);
    usp.set('sortDir', state.sortDir);
    if (forBrowser) {
      usp.set('summaryTab', state.summaryTab);
      usp.set('detailMode', state.detailMode);
      usp.set('currency', state.pricing?.currency || 'USD');
    }
    if (includePage && !forExport) {
      usp.set('page', String(state.page));
      usp.set('pageSize', String(state.pageSize));
    } else if (!forExport) {
      usp.set('pageSize', String(state.pageSize));
    }
    return usp.toString();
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
    if (state.timePopoverOpen) renderCalendarPopover();

    const cur = state.pricing?.currency === 'CNY' ? 'CNY' : 'USD';
    if ($('pricing-trigger-label')) $('pricing-trigger-label').textContent = `${cur === 'CNY' ? '¥ CNY' : '$ USD'} · 费率`;
    if ($('kpi-cost-label')) $('kpi-cost-label').textContent = `参考 API 消耗 (${cur})`;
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
    $('btn-toggle-details')?.setAttribute('aria-expanded', state.detailsOpen ? 'true' : 'false');
    $('details-collapse')?.classList.toggle('is-open', state.detailsOpen);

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
      state.model ||
      state.thinkingLevel ||
      state.workspace ||
      state.conversationId ||
      state.q
    );
    $('btn-reset')?.classList.toggle('has-active-filters', hasActiveFilters);

    syncAllCustomSelects();
    syncSlidingPills();
    requestAnimationFrame(syncSlidingPills);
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

    const rec = { wrapper, trigger, menu, sync };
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

  function populateSelect(el, items, currentValue, defaultLabel) {
    if (!el) return;
    const opts = [`<option value="">${esc(defaultLabel)}</option>`];
    for (const it of items || []) {
      opts.push(`<option value="${esc(it.value)}">${esc(it.value)} (${it.count})</option>`);
    }
    el.innerHTML = opts.join('');
    el.value = currentValue || '';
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
          const selected = state.model === g.modelDisplay && state.thinkingLevel === g.thinkingLevel;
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
          const selected = state.workspace === p.workspaceName;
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

  async function runQuery({ force = false, resetPage = false, scrollTop = false } = {}) {
    if (resetPage) state.page = 1;
    state.sessionStepsCache.clear();
    const seq = ++querySeq;
    syncControlsFromState();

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

      populateSelect($('model-select'), json.facets?.models, state.model, '全部模型');
      populateSelect($('level-select'), json.facets?.thinkingLevels, state.thinkingLevel, '全部思考等级');
      populateSelect($('workspace-select'), json.facets?.workspaces, state.workspace, '全部项目');
      populateSelect($('detail-project-select'), json.facets?.workspaces, state.workspace, '全部项目');
      populateSessionSelect(json.facets?.conversations);

      syncControlsFromState();
      renderKpis(json.summary, json.indexStats);
      renderBreakdown(json);
      renderSteps(json.rows, json.pagination, json.allMatchedCount);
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

  // Event Listeners
  $('btn-time-trigger')?.addEventListener('click', (e) => {
    e.stopPropagation();
    state.timePopoverOpen = !state.timePopoverOpen;
    syncControlsFromState();
  });
  $('btn-close-time')?.addEventListener('click', () => {
    state.timePopoverOpen = false;
    syncControlsFromState();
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

  $('model-select')?.addEventListener('change', (e) => {
    state.model = e.target.value;
    runQuery({ resetPage: true });
  });
  $('level-select')?.addEventListener('change', (e) => {
    state.thinkingLevel = e.target.value;
    runQuery({ resetPage: true });
  });
  $('workspace-select')?.addEventListener('change', (e) => {
    state.workspace = e.target.value;
    state.conversationId = '';
    runQuery({ resetPage: true });
  });
  $('detail-project-select')?.addEventListener('change', (e) => {
    state.workspace = e.target.value;
    state.conversationId = '';
    runQuery({ resetPage: true });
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
    state.model = '';
    state.thinkingLevel = '';
    state.workspace = '';
    state.conversationId = '';
    state.q = '';
    state.sortBy = 'time';
    state.sortDir = 'desc';
    savePref(SCOPE_PREF_KEY, 'all');
    savePref(SOURCE_PREF_KEY, 'all');
    runQuery({ resetPage: true });
  });

  $('btn-clear-conv')?.addEventListener('click', () => {
    state.conversationId = '';
    runQuery({ resetPage: true });
  });

  $('btn-refresh')?.addEventListener('click', () => runQuery({ force: true }));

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
    if (state.model === m && state.thinkingLevel === lvl) {
      state.model = '';
      state.thinkingLevel = '';
    } else {
      state.model = m;
      state.thinkingLevel = lvl;
    }
    runQuery({ resetPage: true });
  });

  $('project-rank-tbody')?.addEventListener('click', (e) => {
    const tr = e.target?.closest?.('tr[data-bd-project]');
    if (!tr) return;
    const p = tr.dataset.bdProject || '';
    state.workspace = state.workspace === p ? '' : p;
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
    if (openDdRec && !openDdRec.wrapper.contains(e.target) && !openDdRec.menu.contains(e.target)) {
      closeActiveDropdown();
    }
    if (state.timePopoverOpen) {
      const pop = $('time-popover');
      const trig = $('btn-time-trigger');
      if (pop && !pop.contains(e.target) && trig && !trig.contains(e.target)) {
        state.timePopoverOpen = false;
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
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (openDdRec) closeActiveDropdown();
      if (state.timePopoverOpen) {
        state.timePopoverOpen = false;
        syncControlsFromState();
      }
      if (!$('pricing-modal')?.classList.contains('hidden')) {
        closePricingModal();
      }
      if (!$('update-modal')?.classList.contains('hidden')) {
        closeUpdateModal();
      }
    }
  });

  document.addEventListener('pointermove', (e) => {
    if (!openDdRec) return;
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
  });
  window.addEventListener('scroll', () => {
    if (openDdRec) closeActiveDropdown();
  }, { passive: true });

  enhanceCustomSelect($('model-select'), '');
  enhanceCustomSelect($('level-select'), '');
  enhanceCustomSelect($('workspace-select'), '');
  enhanceCustomSelect($('detail-project-select'), '');
  enhanceCustomSelect($('detail-session-select'), '');
  enhanceCustomSelect($('narrow-sort-select'), 'time:desc');
  enhanceCustomSelect($('pagesize-select'), '20');

  runQuery();
  setTimeout(() => {
    fetchUpdateStatus({ force: false, silent: true });
  }, 1200);
})();
