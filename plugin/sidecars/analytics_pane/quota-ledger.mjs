import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { classifyModelFamily } from './analytics-core.mjs';
import { computeStepCost, normalizePricingConfig } from './pricing.mjs';

const DEFAULT_QUOTA_TTL_MS = 4 * 60 * 1000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const WINDOW_DURATION_MS = {
  '5h': 5 * HOUR_MS,
  weekly: 7 * DAY_MS,
  '24h': DAY_MS,
};

const RESET_MERGE_TOLERANCE_MS = 120_000;
const EARLY_RESET_JUMP_FRAC = 0.05;
const SNAPSHOT_DEDUP_MS = 30 * 60_000;
const SNAPSHOT_MIN_DELTA_FRAC = 0.002;
const MAX_SNAPSHOTS_PER_CYCLE = 60;
const MAX_CYCLES_PER_BUCKET = 120;
const MAX_HISTORICAL_DB_WEEKLY_CYCLES = 12;
const MIN_ESTIMATE_USED_FRAC = 0.01;

const POOL_META = {
  gemini: {
    poolKey: 'gemini',
    displayName: 'Gemini Models',
    shortLabel: 'Gemini',
    tone: 'gemini',
  },
  claude_gpt: {
    poolKey: 'claude_gpt',
    displayName: 'Claude and GPT models',
    shortLabel: 'Claude & GPT',
    tone: 'claude',
  },
};

function clamp01(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

function round1(val) {
  return Math.round((Number(val) || 0) * 10) / 10;
}

function round2(val) {
  return Math.round((Number(val) || 0) * 100) / 100;
}

function round4(val) {
  return Math.round((Number(val) || 0) * 10_000) / 10_000;
}

function parseTimestampMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value > 0 ? value : null;
  if (!value || typeof value !== 'string') return null;
  const ms = Date.parse(value.trim());
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

function isPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

export function resolvePoolKey(displayName, bucketId = '') {
  const hay = `${displayName || ''} ${bucketId || ''}`.toLowerCase();
  if (/gemini/.test(hay)) return 'gemini';
  if (/claude|gpt|3p|anthropic|openai/.test(hay)) return 'claude_gpt';
  const slug = hay.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return slug || 'other';
}

/**
 * Scan `<appData>/daemon/hub_*.json` and return live hubs sorted by mtime descending.
 */
export function discoverLiveHubs(appDataDirs = [], options = {}) {
  const dirs = Array.isArray(appDataDirs) && appDataDirs.length > 0
    ? appDataDirs
    : [join(homedir(), '.gemini', 'antigravity')];
  const checkPid = typeof options.isPidAliveFn === 'function' ? options.isPidAliveFn : isPidAlive;
  const hubs = [];

  for (const dataDir of dirs) {
    if (!dataDir) continue;
    const daemonDir = join(dataDir, 'daemon');
    if (!existsSync(daemonDir)) continue;
    let files = [];
    try {
      files = readdirSync(daemonDir).filter((f) => /^hub_.*\.json$/i.test(f));
    } catch {
      continue;
    }

    for (const file of files) {
      const fp = join(daemonDir, file);
      try {
        const st = statSync(fp);
        const raw = JSON.parse(readFileSync(fp, 'utf8'));
        const pid = Number(raw?.pid);
        const csrfToken = typeof raw?.csrfToken === 'string' ? raw.csrfToken.trim() : '';
        if (!csrfToken || !checkPid(pid)) continue;

        const httpsPort = Number(raw?.httpsPort);
        const httpPort = Number(raw?.httpPort);
        const validHttps = Number.isInteger(httpsPort) && httpsPort >= 1 && httpsPort <= 65535 ? httpsPort : null;
        const validHttp = Number.isInteger(httpPort) && httpPort >= 1 && httpPort <= 65535 ? httpPort : null;
        if (!validHttps && !validHttp) continue;

        hubs.push({
          file,
          pid,
          csrfToken,
          httpsPort: validHttps,
          httpPort: validHttp,
          mtimeMs: Number(st.mtimeMs) || 0,
        });
      } catch {
        // Ignore malformed or vanished hub files.
      }
    }
  }

  hubs.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return hubs;
}

function defaultTransport({ url, method = 'POST', headers = {}, body = '{}', timeoutMs = 4000 }) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      reject(new Error('Invalid RPC URL'));
      return;
    }
    if (parsed.hostname !== '127.0.0.1') {
      reject(new Error('Refusing non-loopback RPC request'));
      return;
    }
    const lib = parsed.protocol === 'https:' ? https : http;
    const req = lib.request(
      parsed,
      {
        agent: false,
        rejectUnauthorized: false,
        method,
        headers,
      },
      (res) => {
        let text = '';
        res.on('data', (chunk) => { text += chunk; });
        res.on('end', () => resolve({ statusCode: res.statusCode || 0, text }));
      },
    );
    req.setTimeout(timeoutMs, () => req.destroy(new Error('Local RPC timeout')));
    req.on('error', reject);
    req.end(typeof body === 'string' ? body : JSON.stringify(body));
  });
}

/**
 * Call a read-only LanguageServerService Connect-RPC method over 127.0.0.1 only.
 */
export async function callLsRpc(hub, method, body = {}, { timeoutMs = 4000, transport = defaultTransport } = {}) {
  if (!hub || typeof hub !== 'object') {
    throw new Error('Missing hub descriptor');
  }
  const csrfToken = String(hub.csrfToken || '').trim();
  if (!csrfToken) {
    throw new Error('Missing CSRF token');
  }

  const origins = [];
  if (hub.origin) {
    const parsed = new URL(String(hub.origin));
    if (parsed.hostname !== '127.0.0.1') {
      throw new Error('Refusing non-loopback RPC request');
    }
    origins.push(parsed.origin);
  } else {
    if (hub.httpsPort) origins.push(`https://127.0.0.1:${hub.httpsPort}`);
    if (hub.httpPort) origins.push(`http://127.0.0.1:${hub.httpPort}`);
  }
  if (origins.length === 0) {
    throw new Error('No loopback port available');
  }

  let lastErr = null;
  for (const origin of origins) {
    const parsed = new URL(origin);
    if (parsed.hostname !== '127.0.0.1') {
      throw new Error('Refusing non-loopback RPC request');
    }
    const url = `${parsed.origin}/exa.language_server_pb.LanguageServerService/${method}`;
    try {
      const res = await transport({
        url,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Connect-Protocol-Version': '1',
          'x-codeium-csrf-token': csrfToken,
        },
        body: JSON.stringify(body || {}),
        timeoutMs,
      });
      if (res.statusCode !== 200) {
        lastErr = new Error(`HTTP ${res.statusCode}`);
        continue;
      }
      return JSON.parse(res.text || '{}');
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error(`RPC ${method} failed`);
}

function normalizeQuotaBucket(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const rawWin = String(raw.window || raw.bucketId || raw.bucket_id || '').trim().toLowerCase();
  let windowKey = 'other';
  let label = String(raw.displayName || raw.bucketId || '额度').trim();
  let sortOrder = 9;

  if (rawWin.includes('5h') || rawWin.includes('5_hour')) {
    windowKey = '5h';
    label = '5h 额度';
    sortOrder = 1;
  } else if (rawWin.includes('weekly') || rawWin.includes('7d') || rawWin.includes('week')) {
    windowKey = 'weekly';
    label = '周额度';
    sortOrder = 2;
  } else if (rawWin.includes('24h') || rawWin.includes('daily')) {
    windowKey = '24h';
    label = '24h 额度';
    sortOrder = 3;
  }

  let fraction = null;
  for (const val of [raw.remainingFraction, raw.remaining_fraction, raw.fraction]) {
    if (typeof val === 'number' && Number.isFinite(val)) {
      fraction = clamp01(val);
      break;
    }
  }
  if (fraction === null) return null;

  const resetTime = typeof (raw.resetTime || raw.reset_time) === 'string'
    ? (raw.resetTime || raw.reset_time)
    : null;
  const resetAtMs = parseTimestampMs(resetTime);
  const windowMs = WINDOW_DURATION_MS[windowKey] || null;
  const windowStartMs = resetAtMs && windowMs ? resetAtMs - windowMs : null;

  return {
    bucketId: String(raw.bucketId || raw.bucket_id || windowKey),
    window: windowKey,
    windowMs,
    windowStartMs,
    label,
    remainingFraction: fraction,
    remainingPct: round1(fraction * 100),
    resetTime,
    resetAtMs,
    description: String(raw.description || '').trim(),
    _sortOrder: sortOrder,
  };
}

function parsePlanLabel(statusJson) {
  const us = statusJson?.userStatus || {};
  const userTier = us.userTier || {};
  const planInfo = us.planStatus?.planInfo || {};

  const primaryHints = [userTier.id, userTier.name, userTier.description]
    .filter((v) => typeof v === 'string' && v.trim())
    .join(' ');
  const fallbackHints = [planInfo.planName, planInfo.plan_name, planInfo.teamsTier, planInfo.teams_tier]
    .filter((v) => typeof v === 'string' && v.trim())
    .join(' ');
  const tierSource = primaryHints || fallbackHints;
  const userTierName = String(userTier.name || '').trim();

  if (/ultra/i.test(tierSource)) {
    return /ultra[-_\s]?lite/i.test(tierSource)
      ? 'Google AI Ultra (5x)'
      : 'Google AI Ultra (20x)';
  }
  if (/pro/i.test(tierSource)) return userTierName || 'Google AI Pro';
  if (/plus/i.test(tierSource)) return userTierName || 'Google AI Plus';
  if (/free/i.test(tierSource)) return userTierName || 'Free';
  return userTierName || '';
}

/**
 * Pure parser for RetrieveUserQuotaSummary + GetUserStatus responses.
 * Deliberately excludes PII such as email or tokens.
 */
export function parseQuotaPayload(summaryJson, statusJson = null) {
  const rawGroups = Array.isArray(summaryJson?.response?.groups)
    ? summaryJson.response.groups
    : [];

  const groups = [];
  for (const g of rawGroups) {
    if (!g || typeof g !== 'object') continue;
    const buckets = (Array.isArray(g.buckets) ? g.buckets : [])
      .map(normalizeQuotaBucket)
      .filter(Boolean)
      .sort((a, b) => a._sortOrder - b._sortOrder)
      .map(({ _sortOrder, ...rest }) => rest);

    if (buckets.length === 0) continue;
    const displayName = String(g.displayName || 'Model Pool').trim();
    const poolKey = resolvePoolKey(displayName, buckets[0]?.bucketId);
    groups.push({
      poolKey,
      displayName,
      description: String(g.description || '').trim(),
      buckets,
    });
  }

  return {
    planLabel: parsePlanLabel(statusJson),
    groups,
    available: groups.length > 0,
  };
}

let quotaCache = null;
let quotaInFlight = null;

/**
 * Fetch account-wide official quota summary with 4-minute TTL cache & stale fallback.
 */
export async function fetchLiveQuotaSnapshot(appDataDirs = [], options = {}) {
  const force = options.force === true;
  const ttlMs = Number.isFinite(Number(options.ttlMs)) ? Number(options.ttlMs) : DEFAULT_QUOTA_TTL_MS;
  const nowMs = Date.now();

  if (!force && quotaCache && nowMs - quotaCache.updatedAtMs < ttlMs) {
    return { ...quotaCache, stale: false };
  }
  if (quotaInFlight) return quotaInFlight;

  quotaInFlight = (async () => {
    try {
      const hubs = discoverLiveHubs(appDataDirs);
      if (hubs.length === 0) {
        if (quotaCache) return { ...quotaCache, stale: true, error: '未检测到存活的本地 Language Server，展示本地历史推算' };
        return { ok: false, available: false, updatedAtMs: nowMs, stale: false, planLabel: '', groups: [], error: '未检测到存活的本地 Language Server' };
      }

      const rpcOpts = { timeoutMs: options.timeoutMs || 4000, transport: options.transport };
      let summaryRes = null;
      let statusRes = null;
      let lastErr = null;

      for (const hub of hubs.slice(0, 4)) {
        const [sRes, stRes] = await Promise.allSettled([
          callLsRpc(hub, 'RetrieveUserQuotaSummary', {}, rpcOpts),
          callLsRpc(hub, 'GetUserStatus', {}, rpcOpts),
        ]);
        if (sRes.status === 'fulfilled') {
          const candidate = parseQuotaPayload(
            sRes.value,
            stRes.status === 'fulfilled' ? stRes.value : null,
          );
          if (candidate.available) {
            summaryRes = sRes;
            statusRes = stRes;
            break;
          }
          if (!summaryRes) {
            summaryRes = sRes;
            statusRes = stRes;
          }
        } else {
          lastErr = sRes.reason;
        }
      }

      if (!summaryRes || summaryRes.status !== 'fulfilled') {
        throw lastErr || new Error('RetrieveUserQuotaSummary failed');
      }

      const parsed = parseQuotaPayload(
        summaryRes.value,
        statusRes && statusRes.status === 'fulfilled' ? statusRes.value : null,
      );
      const next = {
        ok: true,
        available: parsed.available,
        updatedAtMs: Date.now(),
        stale: false,
        planLabel: parsed.planLabel,
        groups: parsed.groups,
        error: null,
      };
      if (parsed.available) quotaCache = next;
      return next;
    } catch (err) {
      if (quotaCache) {
        return {
          ...quotaCache,
          stale: true,
          error: err?.message || 'RPC 请求失败',
        };
      }
      return {
        ok: false,
        available: false,
        updatedAtMs: Date.now(),
        stale: false,
        planLabel: '',
        groups: [],
        error: err?.message || 'RPC 请求失败',
      };
    } finally {
      quotaInFlight = null;
    }
  })();

  return quotaInFlight;
}

export function peekCachedLiveQuotaSnapshot() {
  return quotaCache ? { ...quotaCache } : null;
}

export function resetQuotaRpcCache() {
  quotaCache = null;
  quotaInFlight = null;
}

export function createEmptyLedger() {
  return {
    version: 1,
    updatedAtMs: 0,
    planLabel: '',
    cycles: [],
  };
}

function normalizeSnapshotRecord(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const observedAtMs = Number(raw.observedAtMs);
  const remainingFraction = Number(raw.remainingFraction);
  if (!Number.isFinite(observedAtMs) || observedAtMs <= 0 || !Number.isFinite(remainingFraction)) return null;
  return {
    observedAtMs: Math.round(observedAtMs),
    remainingFraction: round4(clamp01(remainingFraction)),
    source: raw.source === 'manual' ? 'manual' : 'live_rpc',
  };
}

function normalizeCycleRecord(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const windowKey = WINDOW_DURATION_MS[raw.window] ? raw.window : null;
  if (!windowKey) return null;
  const resetAtMs = Number(raw.resetAtMs);
  if (!Number.isFinite(resetAtMs) || resetAtMs <= 0) return null;
  const windowMs = Number(raw.windowMs) > 0 ? Math.round(Number(raw.windowMs)) : WINDOW_DURATION_MS[windowKey];
  const windowStartMs = Number.isFinite(Number(raw.windowStartMs)) && Number(raw.windowStartMs) > 0
    ? Math.round(Number(raw.windowStartMs))
    : Math.round(resetAtMs - windowMs);
  const poolKey = resolvePoolKey(raw.groupName || raw.poolKey, raw.bucketId);
  const snapshots = (Array.isArray(raw.snapshots) ? raw.snapshots : [])
    .map(normalizeSnapshotRecord)
    .filter(Boolean)
    .sort((a, b) => a.observedAtMs - b.observedAtMs);

  const plannedResetAtMs = Number(raw.plannedResetAtMs) > 0
    ? Math.round(Number(raw.plannedResetAtMs))
    : Math.round(resetAtMs);
  const actualEndMs = Number(raw.actualEndMs) > 0
    ? Math.round(Number(raw.actualEndMs))
    : Math.round(resetAtMs);
  const closedEarly = Boolean(raw.closedEarly) || (actualEndMs < plannedResetAtMs - RESET_MERGE_TOLERANCE_MS);
  const closedReason = typeof raw.closedReason === 'string' ? raw.closedReason.trim() : '';

  const cycleId = String(raw.cycleId || `${poolKey}:${windowKey}:${Math.round(resetAtMs / 1000)}`).trim();
  return {
    cycleId,
    poolKey,
    groupName: String(raw.groupName || POOL_META[poolKey]?.displayName || poolKey).trim(),
    bucketId: String(raw.bucketId || `${poolKey}-${windowKey}`).trim(),
    window: windowKey,
    windowMs,
    windowStartMs,
    resetAtMs: actualEndMs,
    plannedResetAtMs,
    actualEndMs,
    closedEarly,
    closedReason,
    planLabel: String(raw.planLabel || '').trim(),
    source: raw.source === 'manual' ? 'manual' : 'live_rpc',
    firstSeenAtMs: Number(raw.firstSeenAtMs) || snapshots[0]?.observedAtMs || windowStartMs,
    lastSeenAtMs: Number(raw.lastSeenAtMs) || snapshots[snapshots.length - 1]?.observedAtMs || windowStartMs,
    snapshots,
  };
}

function normalizeLedger(raw) {
  if (!raw || typeof raw !== 'object') return createEmptyLedger();
  const cycles = (Array.isArray(raw.cycles) ? raw.cycles : [])
    .map(normalizeCycleRecord)
    .filter(Boolean);
  return {
    version: 1,
    updatedAtMs: Number(raw.updatedAtMs) > 0 ? Math.round(Number(raw.updatedAtMs)) : 0,
    planLabel: String(raw.planLabel || '').trim(),
    cycles,
  };
}

export function loadQuotaLedger(ledgerPath) {
  if (!ledgerPath || !existsSync(ledgerPath)) return createEmptyLedger();
  try {
    const parsed = JSON.parse(readFileSync(ledgerPath, 'utf-8'));
    return normalizeLedger(parsed);
  } catch {
    return createEmptyLedger();
  }
}

export function saveQuotaLedger(ledgerPath, ledger) {
  if (!ledgerPath) return normalizeLedger(ledger);
  const normalized = normalizeLedger(ledger);
  const text = `${JSON.stringify(normalized, null, 2)}\n`;
  mkdirSync(dirname(ledgerPath), { recursive: true });
  const tmpPath = `${ledgerPath}.${process.pid}.tmp`;
  try {
    writeFileSync(tmpPath, text, 'utf-8');
    renameSync(tmpPath, ledgerPath);
  } catch {
    try { rmSync(tmpPath, { force: true }); } catch {}
    writeFileSync(ledgerPath, text, 'utf-8');
  }
  return normalized;
}

function compactSnapshots(snapshots) {
  if (!Array.isArray(snapshots) || snapshots.length <= MAX_SNAPSHOTS_PER_CYCLE) {
    return snapshots;
  }
  const keepIndices = new Set([0, snapshots.length - 1]);
  let minIdx = 0;
  let minFrac = Infinity;
  for (let i = 0; i < snapshots.length; i += 1) {
    const s = snapshots[i];
    if (s.source === 'manual') keepIndices.add(i);
    if (s.remainingFraction < minFrac) {
      minFrac = s.remainingFraction;
      minIdx = i;
    }
  }
  keepIndices.add(minIdx);

  if (keepIndices.size < MAX_SNAPSHOTS_PER_CYCLE) {
    const step = (snapshots.length - 1) / (MAX_SNAPSHOTS_PER_CYCLE - keepIndices.size);
    for (let k = 1; keepIndices.size < MAX_SNAPSHOTS_PER_CYCLE && k < snapshots.length - 1; k += Math.max(1, step)) {
      keepIndices.add(Math.min(snapshots.length - 2, Math.floor(k)));
    }
  }

  return [...keepIndices]
    .sort((a, b) => a - b)
    .map((idx) => snapshots[idx]);
}

function pruneLedgerCycles(cycles, nowMs) {
  const grouped = new Map();
  for (const c of cycles) {
    const key = `${c.poolKey}:${c.window}`;
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(c);
  }
  const kept = [];
  for (const list of grouped.values()) {
    list.sort((a, b) => (b.actualEndMs - a.actualEndMs) || (b.windowStartMs - a.windowStartMs));
    if (list.length <= MAX_CYCLES_PER_BUCKET) {
      kept.push(...list);
      continue;
    }
    const active = list.filter((c) => !c.closedEarly && c.actualEndMs > nowMs);
    const archived = list.filter((c) => c.closedEarly || c.actualEndMs <= nowMs);
    const room = Math.max(0, MAX_CYCLES_PER_BUCKET - active.length);
    kept.push(...active, ...archived.slice(0, room));
  }
  kept.sort((a, b) => (b.actualEndMs - a.actualEndMs) || (b.windowStartMs - a.windowStartMs));
  return kept;
}

/**
 * Pure helper: record live quota snapshot into local cycle ledger.
 * Detects early official resets (new resetTime, early reset to 100% idle, or mid-cycle refill >= +5%)
 * and truncates the prior cycle at the actual reset boundary to prevent overlapping double-counts.
 * Returns { ledger, changed }.
 */
export function upsertQuotaLedger(ledgerInput, liveSnapshot, { nowMs = Date.now() } = {}) {
  const base = normalizeLedger(ledgerInput);
  if (!liveSnapshot || !liveSnapshot.available || !Array.isArray(liveSnapshot.groups)) {
    return { ledger: base, changed: false };
  }

  const observedAtMs = Math.round(Number(liveSnapshot.updatedAtMs) || nowMs);
  let changed = false;
  const next = {
    ...base,
    cycles: base.cycles.map((c) => ({ ...c, snapshots: c.snapshots.map((s) => ({ ...s })) })),
  };

  if (liveSnapshot.planLabel && liveSnapshot.planLabel !== next.planLabel) {
    next.planLabel = liveSnapshot.planLabel;
    changed = true;
  }

  for (const g of liveSnapshot.groups) {
    const poolKey = g.poolKey || resolvePoolKey(g.displayName);
    for (const b of g.buckets || []) {
      const windowMs = WINDOW_DURATION_MS[b.window];
      if (!windowMs) continue;

      const frac = round4(clamp01(b.remainingFraction));
      const openCycles = next.cycles.filter(
        (c) => c.poolKey === poolKey && c.window === b.window && !c.closedEarly && c.actualEndMs > observedAtMs,
      );

      // Case A: Official bucket reset to 100% idle (no active resetAtMs)
      if (!Number.isFinite(b.resetAtMs) || b.resetAtMs <= 0) {
        if (frac >= 0.995 && openCycles.length > 0) {
          for (const oc of openCycles) {
            const lastSnap = oc.snapshots[oc.snapshots.length - 1] || null;
            if (lastSnap && (frac - lastSnap.remainingFraction) >= EARLY_RESET_JUMP_FRAC) {
              oc.actualEndMs = Math.max(oc.windowStartMs, observedAtMs);
              oc.resetAtMs = oc.actualEndMs;
              oc.closedEarly = true;
              oc.closedReason = 'early_reset_to_full';
              changed = true;
            }
          }
        }
        continue;
      }

      // Case B: Active resetAtMs present
      const resetAtMs = Math.round(b.resetAtMs);
      const rawStartMs = resetAtMs - windowMs;
      let cycle = next.cycles.find(
        (c) => c.poolKey === poolKey
          && c.window === b.window
          && !c.closedEarly
          && Math.abs(c.plannedResetAtMs - resetAtMs) <= RESET_MERGE_TOLERANCE_MS,
      );

      if (cycle) {
        const lastSnap = cycle.snapshots[cycle.snapshots.length - 1] || null;
        // Subcase B1: Same plannedResetAtMs, but remaining jumped up >= 5% -> mid-cycle official refill
        if (lastSnap && (frac - lastSnap.remainingFraction) >= EARLY_RESET_JUMP_FRAC && observedAtMs > lastSnap.observedAtMs) {
          cycle.actualEndMs = Math.max(cycle.windowStartMs, observedAtMs);
          cycle.resetAtMs = cycle.actualEndMs;
          cycle.closedEarly = true;
          cycle.closedReason = 'mid_cycle_refill';
          changed = true;

          cycle = {
            cycleId: `${poolKey}:${b.window}:${Math.round(resetAtMs / 1000)}:r${Math.round(observedAtMs / 1000)}`,
            poolKey,
            groupName: g.displayName || POOL_META[poolKey]?.displayName || poolKey,
            bucketId: b.bucketId || `${poolKey}-${b.window}`,
            window: b.window,
            windowMs,
            windowStartMs: observedAtMs,
            resetAtMs,
            plannedResetAtMs: resetAtMs,
            actualEndMs: resetAtMs,
            closedEarly: false,
            closedReason: '',
            planLabel: liveSnapshot.planLabel || next.planLabel || '',
            source: 'live_rpc',
            firstSeenAtMs: observedAtMs,
            lastSeenAtMs: observedAtMs,
            snapshots: [],
          };
          next.cycles.push(cycle);
          changed = true;
        } else {
          if (Math.abs(cycle.plannedResetAtMs - resetAtMs) > 1000 && observedAtMs >= cycle.lastSeenAtMs) {
            const delta = resetAtMs - cycle.plannedResetAtMs;
            cycle.plannedResetAtMs = resetAtMs;
            if (!cycle.closedEarly) {
              cycle.actualEndMs = resetAtMs;
              cycle.resetAtMs = resetAtMs;
            }
            if (Math.abs(delta) <= RESET_MERGE_TOLERANCE_MS && cycle.windowStartMs <= rawStartMs + RESET_MERGE_TOLERANCE_MS) {
              // Keep non-overlapping clamp if previous cycle touched it
              cycle.windowStartMs = Math.max(cycle.windowStartMs, rawStartMs);
            }
            changed = true;
          }
          if (liveSnapshot.planLabel && !cycle.planLabel) {
            cycle.planLabel = liveSnapshot.planLabel;
            changed = true;
          }
        }
      } else {
        // Subcase B2: Brand-new resetAtMs -> close/truncate any overlapping earlier cycle at actual boundary
        for (const prev of next.cycles) {
          if (prev.poolKey !== poolKey || prev.window !== b.window) continue;
          if (prev.windowStartMs < rawStartMs && prev.actualEndMs > rawStartMs) {
            prev.actualEndMs = Math.max(prev.windowStartMs, rawStartMs);
            prev.resetAtMs = prev.actualEndMs;
            if (prev.actualEndMs < prev.plannedResetAtMs - RESET_MERGE_TOLERANCE_MS) {
              prev.closedEarly = true;
              prev.closedReason = prev.closedReason || 'early_reset_new_cycle';
            }
            changed = true;
          }
        }

        // Clamp start after any previously closed cycle that already ended inside [rawStartMs, observedAtMs]
        let actualStartMs = rawStartMs;
        for (const prev of next.cycles) {
          if (prev.poolKey !== poolKey || prev.window !== b.window) continue;
          if (prev.closedEarly && prev.actualEndMs > actualStartMs && prev.actualEndMs <= observedAtMs) {
            actualStartMs = prev.actualEndMs;
          }
        }

        cycle = {
          cycleId: `${poolKey}:${b.window}:${Math.round(resetAtMs / 1000)}`,
          poolKey,
          groupName: g.displayName || POOL_META[poolKey]?.displayName || poolKey,
          bucketId: b.bucketId || `${poolKey}-${b.window}`,
          window: b.window,
          windowMs,
          windowStartMs: actualStartMs,
          resetAtMs,
          plannedResetAtMs: resetAtMs,
          actualEndMs: resetAtMs,
          closedEarly: false,
          closedReason: '',
          planLabel: liveSnapshot.planLabel || next.planLabel || '',
          source: 'live_rpc',
          firstSeenAtMs: observedAtMs,
          lastSeenAtMs: observedAtMs,
          snapshots: [],
        };
        next.cycles.push(cycle);
        changed = true;
      }

      const lastSnap = cycle.snapshots[cycle.snapshots.length - 1] || null;
      const shouldAppend = !lastSnap
        || Math.abs(lastSnap.remainingFraction - frac) >= SNAPSHOT_MIN_DELTA_FRAC
        || (observedAtMs - lastSnap.observedAtMs) >= SNAPSHOT_DEDUP_MS;

      if (shouldAppend) {
        if (observedAtMs < cycle.firstSeenAtMs) cycle.firstSeenAtMs = observedAtMs;
        if (observedAtMs > cycle.lastSeenAtMs) cycle.lastSeenAtMs = observedAtMs;
        cycle.snapshots.push({
          observedAtMs,
          remainingFraction: frac,
          source: 'live_rpc',
        });
        cycle.snapshots.sort((a, b2) => a.observedAtMs - b2.observedAtMs);
        cycle.snapshots = compactSnapshots(cycle.snapshots);
        changed = true;
      }
    }
  }

  if (changed) {
    next.updatedAtMs = observedAtMs;
    next.cycles = pruneLedgerCycles(next.cycles, nowMs);
  }
  return { ledger: next, changed };
}

/**
 * Manually add a calibration/historical quota snapshot to the ledger.
 */
export function addManualQuotaSnapshot(ledgerInput, input = {}) {
  const base = normalizeLedger(ledgerInput);
  const poolKey = input.poolKey === 'claude_gpt' ? 'claude_gpt' : (input.poolKey === 'gemini' ? 'gemini' : null);
  if (!poolKey) {
    throw new Error('无效的模型池（仅支持 gemini 或 claude_gpt）');
  }
  const windowKey = input.window === '5h' ? '5h' : (input.window === 'weekly' ? 'weekly' : null);
  if (!windowKey) {
    throw new Error('无效的周期类型（仅支持 weekly 或 5h）');
  }

  const resetAtMs = parseTimestampMs(input.resetAtMs);
  const observedAtMs = parseTimestampMs(input.observedAtMs);
  if (!resetAtMs || !observedAtMs) {
    throw new Error('请填写有效的重置时间与观测时间');
  }

  const remainingPct = Number(input.remainingPct);
  if (!Number.isFinite(remainingPct) || remainingPct < 0 || remainingPct > 100) {
    throw new Error('剩余额度百分比必须在 0 到 100 之间');
  }

  const windowMs = WINDOW_DURATION_MS[windowKey];
  const windowStartMs = resetAtMs - windowMs;
  if (observedAtMs > resetAtMs + 60_000 || observedAtMs < windowStartMs - 60_000) {
    throw new Error('观测时间必须落在该重置周期内（重置前 1 个周期至今）');
  }

  const frac = round4(clamp01(remainingPct / 100));
  const next = {
    ...base,
    updatedAtMs: Date.now(),
    cycles: base.cycles.map((c) => ({ ...c, snapshots: c.snapshots.map((s) => ({ ...s })) })),
  };

  let cycle = next.cycles.find(
    (c) => c.poolKey === poolKey && c.window === windowKey && Math.abs(c.resetAtMs - resetAtMs) <= RESET_MERGE_TOLERANCE_MS,
  );

  if (!cycle) {
    cycle = {
      cycleId: `${poolKey}:${windowKey}:${Math.round(resetAtMs / 1000)}`,
      poolKey,
      groupName: String(input.groupName || POOL_META[poolKey].displayName).trim(),
      bucketId: `${poolKey === 'gemini' ? 'gemini' : '3p'}-${windowKey}`,
      window: windowKey,
      windowMs,
      windowStartMs: Math.round(windowStartMs),
      resetAtMs: Math.round(resetAtMs),
      plannedResetAtMs: Math.round(resetAtMs),
      actualEndMs: Math.round(resetAtMs),
      closedEarly: false,
      closedReason: '',
      planLabel: String(input.planLabel || next.planLabel || '').trim(),
      source: 'manual',
      firstSeenAtMs: Math.round(observedAtMs),
      lastSeenAtMs: Math.round(observedAtMs),
      snapshots: [],
    };
    next.cycles.push(cycle);
  }

  const obsRounded = Math.round(observedAtMs);
  const existingIdx = cycle.snapshots.findIndex(
    (s) => s.source === 'manual' && Math.abs(s.observedAtMs - obsRounded) <= 60_000,
  );
  const snapRecord = {
    observedAtMs: obsRounded,
    remainingFraction: frac,
    source: 'manual',
  };
  if (existingIdx >= 0) {
    cycle.snapshots[existingIdx] = snapRecord;
  } else {
    cycle.snapshots.push(snapRecord);
  }
  cycle.snapshots.sort((a, b) => a.observedAtMs - b.observedAtMs);
  cycle.snapshots = compactSnapshots(cycle.snapshots);
  cycle.firstSeenAtMs = Math.min(cycle.firstSeenAtMs, obsRounded);
  cycle.lastSeenAtMs = Math.max(cycle.lastSeenAtMs, obsRounded);
  next.cycles = pruneLedgerCycles(next.cycles, Date.now());

  return next;
}

/**
 * Delete a manual snapshot record by cycleId and observedAtMs.
 */
export function deleteManualQuotaSnapshot(ledgerInput, { cycleId, observedAtMs } = {}) {
  const base = normalizeLedger(ledgerInput);
  const cleanId = String(cycleId || '').trim();
  const targetObs = Number(observedAtMs);
  if (!cleanId) throw new Error('缺少 cycleId');

  const next = {
    ...base,
    cycles: base.cycles.map((c) => ({ ...c, snapshots: c.snapshots.map((s) => ({ ...s })) })),
  };
  const cIdx = next.cycles.findIndex((c) => c.cycleId === cleanId);
  if (cIdx < 0) throw new Error('未找到对应的周期记录');

  const cycle = next.cycles[cIdx];
  const beforeLen = cycle.snapshots.length;
  cycle.snapshots = cycle.snapshots.filter((s) => {
    if (s.source !== 'manual') return true;
    if (Number.isFinite(targetObs) && Math.abs(s.observedAtMs - targetObs) > 1000) return true;
    return false;
  });

  if (cycle.snapshots.length === beforeLen) {
    throw new Error('未找到可删除的手动补录快照（仅支持删除手动补录条目）');
  }
  if (cycle.snapshots.length === 0 && cycle.source === 'manual') {
    next.cycles.splice(cIdx, 1);
  }
  next.updatedAtMs = Date.now();
  return next;
}

function stepMatchesPool(fam, poolKey) {
  if (poolKey === 'gemini') return fam === 'Gemini';
  if (poolKey === 'claude_gpt') return fam === 'Claude' || fam === 'GPT';
  return true;
}

function lowerBoundByTime(arr, targetMs) {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid].startedAtMs < targetMs) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function aggregateStepsInRange(sortedSteps, fromMs, toMs) {
  if (!sortedSteps.length || !Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs > toMs) {
    return {
      usd: 0,
      inputUsd: 0,
      cacheUsd: 0,
      outputUsd: 0,
      totalTokens: 0,
      netTokens: 0,
      inputTokens: 0,
      cacheReadTokens: 0,
      outputTokens: 0,
      thinkingTokens: 0,
      stepCount: 0,
      cacheHitRatio: 0,
      topModels: [],
    };
  }

  let usd = 0;
  let inputUsd = 0;
  let cacheUsd = 0;
  let outputUsd = 0;
  let totalTokens = 0;
  let netTokens = 0;
  let inputTokens = 0;
  let cacheReadTokens = 0;
  let outputTokens = 0;
  let thinkingTokens = 0;
  let stepCount = 0;
  const byModel = new Map();

  for (let i = lowerBoundByTime(sortedSteps, fromMs); i < sortedSteps.length; i += 1) {
    const s = sortedSteps[i];
    if (s.startedAtMs > toMs) break;
    usd += s.costUsd;
    inputUsd += s.inputUsd;
    cacheUsd += s.cacheUsd;
    outputUsd += s.outputUsd;
    totalTokens += s.totalTokens;
    netTokens += s.netTokens;
    inputTokens += s.inputTokens;
    cacheReadTokens += s.cacheReadTokens;
    outputTokens += s.outputTokens;
    thinkingTokens += s.thinkingTokens;
    stepCount += 1;

    let m = byModel.get(s.modelDisplay);
    if (!m) {
      m = { model: s.modelDisplay, usd: 0, totalTokens: 0, stepCount: 0 };
      byModel.set(s.modelDisplay, m);
    }
    m.usd += s.costUsd;
    m.totalTokens += s.totalTokens;
    m.stepCount += 1;
  }

  const promptDenom = inputTokens + cacheReadTokens;
  const cacheHitRatio = promptDenom > 0 ? round4(cacheReadTokens / promptDenom) : 0;
  const topModels = [...byModel.values()]
    .sort((a, b) => b.usd - a.usd || b.totalTokens - a.totalTokens)
    .slice(0, 3)
    .map((m) => ({
      model: m.model,
      usd: round2(m.usd),
      totalTokens: m.totalTokens,
      stepCount: m.stepCount,
    }));

  return {
    usd: round2(usd),
    inputUsd: round2(inputUsd),
    cacheUsd: round2(cacheUsd),
    outputUsd: round2(outputUsd),
    totalTokens,
    netTokens,
    inputTokens,
    cacheReadTokens,
    outputTokens,
    thinkingTokens,
    stepCount,
    cacheHitRatio,
    topModels,
  };
}

function computeRollingPeak5h(sortedSteps, fromMs, toMs) {
  const startIdx = lowerBoundByTime(sortedSteps, fromMs);
  let best = {
    usd: 0,
    totalTokens: 0,
    netTokens: 0,
    outputTokens: 0,
    stepCount: 0,
    fromMs: null,
    toMs: null,
  };
  let j = startIdx;
  let usd = 0;
  let totalTokens = 0;
  let netTokens = 0;
  let outputTokens = 0;

  for (let i = startIdx; i < sortedSteps.length; i += 1) {
    const s = sortedSteps[i];
    if (s.startedAtMs > toMs) break;
    usd += s.costUsd;
    totalTokens += s.totalTokens;
    netTokens += s.netTokens;
    outputTokens += s.outputTokens;

    while (j <= i && s.startedAtMs - sortedSteps[j].startedAtMs > 5 * HOUR_MS) {
      usd -= sortedSteps[j].costUsd;
      totalTokens -= sortedSteps[j].totalTokens;
      netTokens -= sortedSteps[j].netTokens;
      outputTokens -= sortedSteps[j].outputTokens;
      j += 1;
    }

    if (usd > best.usd) {
      best = {
        usd: round2(usd),
        totalTokens,
        netTokens,
        outputTokens,
        stepCount: i - j + 1,
        fromMs: sortedSteps[j].startedAtMs,
        toMs: s.startedAtMs,
      };
    }
  }
  return best;
}

function selectAnchorSnapshot(snapshots, status, resetAtMs) {
  if (!Array.isArray(snapshots) || snapshots.length === 0) return null;
  const inWindow = snapshots.filter((s) => s.observedAtMs <= resetAtMs + 600_000);
  const pool = inWindow.length > 0 ? inWindow : snapshots;

  if (status === 'active') {
    // Prefer newest snapshot overall, breaking equal-timestamp ties in favor of live_rpc.
    return [...pool].sort((a, b) => (b.observedAtMs - a.observedAtMs) || (a.source === 'live_rpc' ? -1 : 1))[0];
  }

  // Archived cycle: prefer snapshot with highest usedFrac (lowest remainingFraction).
  // If multiple snapshots reached ~0% remaining, pick the earliest one near depletion; otherwise latest at min remaining.
  const depleted = pool.filter((s) => s.remainingFraction <= 0.001);
  if (depleted.length > 0) {
    return depleted.sort((a, b) => a.observedAtMs - b.observedAtMs)[0];
  }
  return [...pool].sort((a, b) => {
    const diff = a.remainingFraction - b.remainingFraction;
    if (Math.abs(diff) > 0.0005) return diff;
    return b.observedAtMs - a.observedAtMs;
  })[0];
}

function nextMondayLocalMs(nowMs) {
  const d = new Date(nowMs);
  const dow = d.getDay(); // 0=Sun..6=Sat
  const daysToMon = (8 - dow) % 7 || 7;
  const next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + daysToMon, 0, 0, 0, 0);
  return next.getTime();
}

function evaluateCycle({ rawCycle, sortedPoolSteps, nowMs, isDbOnly = false }) {
  const { windowStartMs, window: windowKey } = rawCycle;
  const effectiveEndMs = rawCycle.actualEndMs || rawCycle.resetAtMs;
  const plannedResetAtMs = rawCycle.plannedResetAtMs || rawCycle.resetAtMs || effectiveEndMs;
  const earlyReset = Boolean(rawCycle.closedEarly) || (effectiveEndMs < plannedResetAtMs - RESET_MERGE_TOLERANCE_MS);
  const closedReason = rawCycle.closedReason || (earlyReset ? 'early_reset_new_cycle' : '');
  const actualDurationMs = Math.max(0, effectiveEndMs - windowStartMs);

  const status = (!rawCycle.closedEarly && nowMs < effectiveEndMs) ? 'active' : 'archived';
  const upperFullMs = Math.min(nowMs, effectiveEndMs);
  const burnedFullCycle = aggregateStepsInRange(sortedPoolSteps, windowStartMs, upperFullMs);

  const snapshots = Array.isArray(rawCycle.snapshots) ? rawCycle.snapshots : [];
  const anchorSnap = isDbOnly ? null : selectAnchorSnapshot(snapshots, status, effectiveEndMs);
  const hasQuotaSnapshot = Boolean(anchorSnap);

  if (!hasQuotaSnapshot) {
    return {
      cycleId: rawCycle.cycleId,
      poolKey: rawCycle.poolKey,
      groupName: rawCycle.groupName,
      window: windowKey,
      windowMs: rawCycle.windowMs,
      windowStartMs,
      resetAtMs: effectiveEndMs,
      actualEndMs: effectiveEndMs,
      plannedResetAtMs,
      earlyReset,
      closedReason,
      actualDurationMs,
      status,
      source: 'db_usage_only',
      hasQuotaSnapshot: false,
      canEstimate: false,
      confidence: 'none',
      estimateReason: '官方历史数据库未存剩余额度%，仅展示对齐周期真实消耗（可点补录填入当时剩余%）',
      planLabel: rawCycle.planLabel || '',
      snapshotCount: 0,
      manualSnapshotCount: 0,
      anchorSnapshot: null,
      remainingFraction: null,
      remainingPct: null,
      usedPct: null,
      burnedAtAnchor: null,
      burnedFullCycle,
      estFullUsd: null,
      estRemainingUsd: null,
      estFullTotalTokens: null,
      estRemainingTotalTokens: null,
      estFullNetTokens: null,
      estRemainingNetTokens: null,
      estFullOutputTokens: null,
      deltaEstFullUsd: null,
      deltaPrevFullUsdPct: null,
      deltaPrevFullTokensPct: null,
      shareOfRefPoolPct: null,
    };
  }

  const anchorUpperMs = Math.min(anchorSnap.observedAtMs, effectiveEndMs);
  const burnedAtAnchor = aggregateStepsInRange(sortedPoolSteps, windowStartMs, anchorUpperMs);
  const remainingFraction = clamp01(anchorSnap.remainingFraction);
  const usedFrac = Math.max(0, Math.min(1, 1 - remainingFraction));
  const remainingPct = round1(remainingFraction * 100);
  const usedPct = round1(usedFrac * 100);

  let canEstimate = false;
  let confidence = 'none';
  let estimateReason = '';
  let estFullUsd = null;
  let estRemainingUsd = null;
  let estFullTotalTokens = null;
  let estRemainingTotalTokens = null;
  let estFullNetTokens = null;
  let estRemainingNetTokens = null;
  let estFullOutputTokens = null;

  if (usedFrac < MIN_ESTIMATE_USED_FRAC) {
    estimateReason = '本周期已用额度不足 1%，样本过小暂不推算';
  } else if (burnedAtAnchor.stepCount === 0 || (burnedAtAnchor.usd <= 0 && burnedAtAnchor.totalTokens <= 0)) {
    estimateReason = '周期窗口内暂无本地会话用量记录';
  } else {
    canEstimate = true;
    confidence = usedFrac >= 0.30 ? 'high' : (usedFrac >= 0.10 ? 'medium' : 'low');
    estFullUsd = round2(burnedAtAnchor.usd / usedFrac);
    estRemainingUsd = round2(Math.max(0, estFullUsd - burnedFullCycle.usd));
    estFullTotalTokens = Math.round(burnedAtAnchor.totalTokens / usedFrac);
    estRemainingTotalTokens = Math.max(0, estFullTotalTokens - burnedFullCycle.totalTokens);
    estFullNetTokens = Math.round(burnedAtAnchor.netTokens / usedFrac);
    estRemainingNetTokens = Math.max(0, estFullNetTokens - burnedFullCycle.netTokens);
    estFullOutputTokens = Math.round(burnedAtAnchor.outputTokens / usedFrac);
  }

  // Multi-point delta stability check inside the same cycle when >= 2 well-separated snapshots exist
  let deltaEstFullUsd = null;
  if (canEstimate && snapshots.length >= 2) {
    const earliest = snapshots[0];
    const earliestUsed = 1 - earliest.remainingFraction;
    const dUsed = usedFrac - earliestUsed;
    if (earliestUsed >= 0.05 && dUsed >= 0.05 && earliest.observedAtMs < anchorUpperMs) {
      const burnedEarliest = aggregateStepsInRange(sortedPoolSteps, windowStartMs, earliest.observedAtMs);
      const dUsd = burnedAtAnchor.usd - burnedEarliest.usd;
      if (dUsd > 0) deltaEstFullUsd = round2(dUsd / dUsed);
    }
  }

  const manualCount = snapshots.filter((s) => s.source === 'manual').length;
  const sourceType = manualCount > 0 && manualCount === snapshots.length
    ? 'manual'
    : (manualCount > 0 ? 'mixed' : 'live_rpc');

  return {
    cycleId: rawCycle.cycleId,
    poolKey: rawCycle.poolKey,
    groupName: rawCycle.groupName,
    window: windowKey,
    windowMs: rawCycle.windowMs,
    windowStartMs,
    resetAtMs: effectiveEndMs,
    actualEndMs: effectiveEndMs,
    plannedResetAtMs,
    earlyReset,
    closedReason,
    actualDurationMs,
    status,
    source: sourceType,
    hasQuotaSnapshot: true,
    canEstimate,
    confidence,
    estimateReason,
    planLabel: rawCycle.planLabel || '',
    snapshotCount: snapshots.length,
    manualSnapshotCount: manualCount,
    anchorSnapshot: anchorSnap,
    remainingFraction,
    remainingPct,
    usedPct,
    burnedAtAnchor,
    burnedFullCycle,
    estFullUsd,
    estRemainingUsd,
    estFullTotalTokens,
    estRemainingTotalTokens,
    estFullNetTokens,
    estRemainingNetTokens,
    estFullOutputTokens,
    deltaEstFullUsd,
    deltaPrevFullUsdPct: null,
    deltaPrevFullTokensPct: null,
    shareOfRefPoolPct: null,
  };
}

/**
 * Pure computation: produce full pool estimates & per-cycle records from local steps + ledger + live RPC.
 */
export function computeQuotaLedgerReport({
  ledger = createEmptyLedger(),
  liveSnapshot = null,
  steps = [],
  pricingConfig = null,
  nowMs = Date.now(),
  ledgerPath = '',
} = {}) {
  const normLedger = normalizeLedger(ledger);
  const pricing = normalizePricingConfig(pricingConfig);
  const rawSteps = Array.isArray(steps) ? steps : [];

  // Pre-enrich all steps once (account-wide scope: Desktop + CLI, main + subagent)
  const poolStepsMap = new Map([
    ['gemini', []],
    ['claude_gpt', []],
  ]);

  for (const s of rawSteps) {
    if (!s || !Number.isFinite(s.startedAtMs) || s.startedAtMs <= 0) continue;
    const fam = classifyModelFamily(s.modelDisplay, s.modelCode);
    const cost = computeStepCost(s, pricing);
    const enriched = {
      startedAtMs: s.startedAtMs,
      modelDisplay: s.modelDisplay || '未知模型',
      totalTokens: Number(s.totalTokens) || 0,
      inputTokens: Number(s.inputTokens) || 0,
      cacheReadTokens: Number(s.cacheReadTokens) || 0,
      outputTokens: Number(s.outputTokens) || 0,
      thinkingTokens: Number(s.thinkingTokens) || 0,
      netTokens: (Number(s.inputTokens) || 0) + (Number(s.outputTokens) || 0),
      costUsd: cost.totalUsd,
      inputUsd: cost.inputUsd,
      cacheUsd: cost.cacheUsd,
      outputUsd: cost.outputUsd,
    };
    if (stepMatchesPool(fam, 'gemini')) poolStepsMap.get('gemini').push(enriched);
    if (stepMatchesPool(fam, 'claude_gpt')) poolStepsMap.get('claude_gpt').push(enriched);
  }

  for (const arr of poolStepsMap.values()) {
    arr.sort((a, b) => a.startedAtMs - b.startedAtMs);
  }

  // Determine pools to report (always include gemini & claude_gpt)
  const poolOrder = ['gemini', 'claude_gpt'];
  const liveGroupMap = new Map();
  for (const g of liveSnapshot?.groups || []) {
    const pk = g.poolKey || resolvePoolKey(g.displayName);
    liveGroupMap.set(pk, g);
    if (!poolOrder.includes(pk)) poolOrder.push(pk);
  }
  for (const c of normLedger.cycles) {
    if (!poolOrder.includes(c.poolKey)) poolOrder.push(c.poolKey);
  }

  // Global anchor reset time for aligning historical DB weekly cycles if a pool has no weekly snapshot yet
  const geminiLiveWeekly = liveGroupMap.get('gemini')?.buckets?.find((b) => b.window === 'weekly' && b.resetAtMs);
  const geminiRecordedWeekly = normLedger.cycles
    .filter((c) => c.poolKey === 'gemini' && c.window === 'weekly')
    .sort((a, b) => a.resetAtMs - b.resetAtMs)[0];
  const fallbackWeeklyAnchorMs = geminiRecordedWeekly?.resetAtMs
    || geminiLiveWeekly?.resetAtMs
    || nextMondayLocalMs(nowMs);

  const pools = [];
  let recordedCycleCount = 0;
  let estimatedCycleCount = 0;

  for (const poolKey of poolOrder) {
    const sortedPoolSteps = poolStepsMap.get(poolKey) || [];
    const liveGroup = liveGroupMap.get(poolKey) || null;
    const meta = POOL_META[poolKey] || {
      poolKey,
      displayName: liveGroup?.displayName || poolKey,
      shortLabel: liveGroup?.displayName || poolKey,
      tone: 'other',
    };

    const liveBuckets = {};
    for (const b of liveGroup?.buckets || []) {
      if (b.window === '5h' || b.window === 'weekly' || b.window === '24h') {
        liveBuckets[b.window] = {
          bucketId: b.bucketId,
          window: b.window,
          label: b.label,
          remainingFraction: b.remainingFraction,
          remainingPct: b.remainingPct,
          usedPct: round1((1 - b.remainingFraction) * 100),
          resetTime: b.resetTime,
          resetAtMs: b.resetAtMs,
          windowStartMs: b.windowStartMs,
          description: b.description,
        };
      }
    }

    const peak5h7d = computeRollingPeak5h(sortedPoolSteps, nowMs - 7 * DAY_MS, nowMs);
    const earliestStepMs = sortedPoolSteps.length > 0 ? sortedPoolSteps[0].startedAtMs : null;

    const windows = {};
    for (const windowKey of ['weekly', '5h']) {
      // Reconcile consecutive recorded cycles chronologically so actual boundaries never overlap
      const recordedAsc = normLedger.cycles
        .filter((c) => c.poolKey === poolKey && c.window === windowKey)
        .sort((a, b) => (a.windowStartMs - b.windowStartMs) || (a.actualEndMs - b.actualEndMs));
      recordedCycleCount += recordedAsc.length;

      const reconciledRecordedRaw = recordedAsc.map((c, idx) => {
        let effectiveEndMs = c.actualEndMs || c.resetAtMs;
        let closedEarly = Boolean(c.closedEarly);
        let closedReason = c.closedReason || '';
        const plannedResetAtMs = c.plannedResetAtMs || c.resetAtMs;
        if (idx + 1 < recordedAsc.length) {
          const nextStartMs = recordedAsc[idx + 1].windowStartMs;
          if (effectiveEndMs > nextStartMs) {
            effectiveEndMs = Math.max(c.windowStartMs, nextStartMs);
            if (effectiveEndMs < plannedResetAtMs - RESET_MERGE_TOLERANCE_MS) {
              closedEarly = true;
              closedReason = closedReason || 'early_reset_new_cycle';
            }
          }
        }
        return {
          ...c,
          resetAtMs: effectiveEndMs,
          actualEndMs: effectiveEndMs,
          plannedResetAtMs,
          closedEarly,
          closedReason,
        };
      });

      const evaluatedRecorded = reconciledRecordedRaw.map((c) => evaluateCycle({
        rawCycle: c,
        sortedPoolSteps,
        nowMs,
        isDbOnly: false,
      }));

      // Align non-overlapping historical weekly DB cycles: gaps between recorded cycles + before earliest + after latest
      const syntheticDbCycles = [];
      if (windowKey === 'weekly' && sortedPoolSteps.length > 0 && earliestStepMs) {
        const pushDbCycle = (cStart, cEnd, cPlanned) => {
          if (cEnd <= cStart) return;
          const upper = Math.min(nowMs, cEnd);
          if (upper <= cStart) return;
          const quickCheck = aggregateStepsInRange(sortedPoolSteps, cStart, upper);
          if (quickCheck.stepCount === 0) return;
          const early = cEnd < cPlanned - RESET_MERGE_TOLERANCE_MS;
          syntheticDbCycles.push(evaluateCycle({
            rawCycle: {
              cycleId: `${poolKey}:weekly:db:${Math.round(cStart / 1000)}_${Math.round(cEnd / 1000)}`,
              poolKey,
              groupName: meta.displayName,
              window: 'weekly',
              windowMs: 7 * DAY_MS,
              windowStartMs: cStart,
              resetAtMs: cEnd,
              actualEndMs: cEnd,
              plannedResetAtMs: cPlanned,
              closedEarly: early,
              closedReason: early ? 'early_reset_new_cycle' : '',
              planLabel: normLedger.planLabel || liveSnapshot?.planLabel || '',
              snapshots: [],
            },
            sortedPoolSteps,
            nowMs,
            isDbOnly: true,
          }));
        };

        // Phase A: Fill gaps between consecutive recorded weekly cycles without any overlap
        for (let i = 0; i + 1 < reconciledRecordedRaw.length; i += 1) {
          const prevC = reconciledRecordedRaw[i];
          const nextC = reconciledRecordedRaw[i + 1];
          let cursor = prevC.actualEndMs;
          while (nextC.windowStartMs - cursor >= HOUR_MS) {
            const cPlanned = cursor + 7 * DAY_MS;
            const cEnd = Math.min(cPlanned, nextC.windowStartMs);
            pushDbCycle(cursor, cEnd, cPlanned);
            if (cEnd <= cursor) break;
            cursor = cEnd;
          }
        }

        // Phase C: After latest archived recorded cycle up to now if no active recorded cycle covers it
        if (reconciledRecordedRaw.length > 0) {
          let afterCursor = reconciledRecordedRaw[reconciledRecordedRaw.length - 1].actualEndMs;
          for (let step = 0; step < 4 && afterCursor < nowMs - HOUR_MS; step += 1) {
            const cEnd = afterCursor + 7 * DAY_MS;
            pushDbCycle(afterCursor, cEnd, cEnd);
            afterCursor = cEnd;
          }
        }

        // Phase B: Walk backwards in exact 7-day windows before earliest recorded cycle (or fallback anchor)
        let backEnd = reconciledRecordedRaw.length > 0
          ? reconciledRecordedRaw[0].windowStartMs
          : (liveBuckets.weekly?.resetAtMs || fallbackWeeklyAnchorMs);
        if (reconciledRecordedRaw.length === 0) {
          while (backEnd < nowMs) backEnd += 7 * DAY_MS;
        }
        for (let k = 0; k < MAX_HISTORICAL_DB_WEEKLY_CYCLES + 4; k += 1) {
          const cEnd = backEnd - k * 7 * DAY_MS;
          const cStart = cEnd - 7 * DAY_MS;
          if (cEnd < earliestStepMs) break;
          pushDbCycle(cStart, cEnd, cEnd);
          if (syntheticDbCycles.length >= MAX_HISTORICAL_DB_WEEKLY_CYCLES) break;
        }
      }

      const combined = [...evaluatedRecorded, ...syntheticDbCycles]
        .sort((a, b) => ((b.actualEndMs || b.resetAtMs) - (a.actualEndMs || a.resetAtMs)) || (b.windowStartMs - a.windowStartMs));

      // Compute cycle-to-cycle change among estimable cycles (newest -> older)
      const estimableList = combined.filter((c) => c.canEstimate);
      estimatedCycleCount += estimableList.length;

      for (let i = 0; i < estimableList.length; i += 1) {
        const cur = estimableList[i];
        const prev = estimableList[i + 1];
        if (prev && prev.estFullUsd > 0) {
          cur.deltaPrevFullUsdPct = round1(((cur.estFullUsd - prev.estFullUsd) / prev.estFullUsd) * 100);
        }
        if (prev && prev.estFullTotalTokens > 0) {
          cur.deltaPrevFullTokensPct = round1(((cur.estFullTotalTokens - prev.estFullTotalTokens) / prev.estFullTotalTokens) * 100);
        }
      }

      const referenceFullUsd = estimableList[0]?.estFullUsd || null;
      if (referenceFullUsd && referenceFullUsd > 0) {
        for (const c of combined) {
          if (!c.canEstimate && c.burnedFullCycle.usd > 0) {
            c.shareOfRefPoolPct = round1((c.burnedFullCycle.usd / referenceFullUsd) * 100);
          }
        }
      }

      const activeRecorded = evaluatedRecorded.find((c) => c.status === 'active') || null;
      const latestEstimable = estimableList[0] || null;
      const liveBkt = liveBuckets[windowKey] || null;

      windows[windowKey] = {
        window: windowKey,
        liveBucket: liveBkt,
        activeCycle: activeRecorded,
        latestEstimableCycle: latestEstimable,
        referenceFullUsd,
        cycles: combined,
      };
    }

    pools.push({
      poolKey,
      displayName: liveGroup?.displayName || meta.displayName,
      shortLabel: meta.shortLabel,
      tone: meta.tone,
      description: liveGroup?.description || '',
      totalStepsInHistory: sortedPoolSteps.length,
      peak5h7d,
      liveBuckets,
      windows,
    });
  }

  return {
    generatedAtMs: nowMs,
    planLabel: liveSnapshot?.planLabel || normLedger.planLabel || '',
    liveAvailable: Boolean(liveSnapshot?.available),
    liveStale: Boolean(liveSnapshot?.stale),
    liveUpdatedAtMs: liveSnapshot?.updatedAtMs || null,
    liveError: liveSnapshot?.error || null,
    ledgerUpdatedAtMs: normLedger.updatedAtMs || null,
    ledgerPath,
    recordedCycleCount,
    estimatedCycleCount,
    pools,
  };
}
