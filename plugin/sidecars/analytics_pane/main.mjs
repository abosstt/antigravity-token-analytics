import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { SidecarApp, Response } from 'sidecar_sdk';
import {
  buildStepsCsv,
  compareAnalytics,
  deduplicateSteps,
  extractConversationFromDb,
  queryAnalytics,
  resolveUnknownModelEnums,
} from './analytics-core.mjs';
import {
  DEFAULT_PRICING_CONFIG,
  LITELLM_PRICING_URLS,
  normalizePricingConfig,
  syncPricingFromLitellm,
} from './pricing.mjs';
import {
  addManualQuotaSnapshot,
  computeQuotaLedgerReport,
  deleteManualQuotaSnapshot,
  fetchLiveQuotaSnapshot,
  loadQuotaLedger,
  peekCachedLiveQuotaSnapshot,
  saveQuotaLedger,
  upsertQuotaLedger,
} from './quota-ledger.mjs';
import {
  applyUpdate,
  checkForUpdates,
  rollbackUpdate,
  setUpdatePrefs,
  UPDATE_REPO,
} from './updater.mjs';

const execFileAsync = promisify(execFile);
const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = dirname(dirname(__dirname));
const ID_RE = /^[0-9a-f-]{8,}$/i;
const SERVER_BOOT = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

const STATIC_FILES = {
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'application/javascript; charset=utf-8'],
};

const OPEN_BROWSER_ALLOWED_KEYS = new Set([
  'view',
  'preset',
  'fromMs',
  'toMs',
  'scope',
  'source',
  'family',
  'model',
  'thinkingLevel',
  'workspace',
  'filterConv',
  'q',
  'speedMode',
  'sortBy',
  'sortDir',
  'pageSize',
  'summaryTab',
  'detailMode',
  'currency',
  'compareActive',
  'comparePreset',
  'compareFromMs',
  'compareToMs',
  'compareTab',
  'quotaWindow',
]);

function safeReaddir(dir) {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function statSig(filePath) {
  try {
    const s = statSync(filePath);
    return `${Math.round(s.mtimeMs)}:${s.size}`;
  } catch {
    return 'missing';
  }
}

function getBirthtimeMs(filePath) {
  try {
    const s = statSync(filePath);
    return Number.isFinite(s.birthtimeMs) && s.birthtimeMs > 0 ? s.birthtimeMs : (s.ctimeMs || 0);
  } catch {
    return 0;
  }
}

function getDataDir() {
  const execDataDir = process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR;
  return execDataDir
    ? execDataDir
    : join(homedir(), '.gemini', 'antigravity', 'sidecar_data', 'token-analytics', 'analytics_pane', 'data');
}

function getPricingFilePath() {
  return join(getDataDir(), 'pricing.json');
}

function getQuotaLedgerPath() {
  return join(getDataDir(), 'quota-history.json');
}

async function syncQuotaLedger({ force = false } = {}) {
  const appDataDirs = findAppDataSources().map((s) => s.dir);
  const live = await fetchLiveQuotaSnapshot(appDataDirs, { force });
  const ledgerPath = getQuotaLedgerPath();
  let ledger = loadQuotaLedger(ledgerPath);
  if (live.available) {
    const upserted = upsertQuotaLedger(ledger, live);
    if (upserted.changed) {
      try {
        ledger = saveQuotaLedger(ledgerPath, upserted.ledger);
      } catch {
        ledger = upserted.ledger;
      }
    }
  }
  return { ledger, live, ledgerPath };
}

function getCurrentPluginVersion() {
  try {
    const raw = JSON.parse(readFileSync(join(PLUGIN_ROOT, 'plugin.json'), 'utf-8'));
    if (raw?.version) return String(raw.version).trim();
  } catch {}
  return '0.3.0';
}

function parseBody(data) {
  if (typeof data === 'string') {
    try { return JSON.parse(data); } catch { return {}; }
  }
  return data && typeof data === 'object' ? data : {};
}

let updateInFlight = false;

let cachedPricingConfig = null;
let cachedPricingSig = '';

function loadPricingConfig() {
  const fp = getPricingFilePath();
  const sig = statSig(fp);
  if (cachedPricingConfig && cachedPricingSig === sig) return cachedPricingConfig;
  if (existsSync(fp)) {
    try {
      const parsed = JSON.parse(readFileSync(fp, 'utf-8'));
      cachedPricingConfig = normalizePricingConfig(parsed);
      cachedPricingSig = sig;
      return cachedPricingConfig;
    } catch {
      // Fall back to defaults on malformed JSON.
    }
  }
  cachedPricingConfig = normalizePricingConfig(DEFAULT_PRICING_CONFIG);
  cachedPricingSig = sig;
  return cachedPricingConfig;
}

function savePricingConfig(raw) {
  const normalized = normalizePricingConfig(raw);
  const fp = getPricingFilePath();
  try {
    mkdirSync(dirname(fp), { recursive: true });
    writeFileSync(fp, `${JSON.stringify(normalized, null, 2)}\n`, 'utf-8');
  } catch {
    // Keep updated in-memory config even if disk write is restricted.
  }
  cachedPricingConfig = normalized;
  cachedPricingSig = statSig(fp);
  return normalized;
}

function hasConvOrBrain(dir) {
  return existsSync(join(dir, 'conversations')) || existsSync(join(dir, 'brain'));
}

function findAppDataSources() {
  const sources = [];
  const seen = new Set();
  const addSource = (dir, defaultSource) => {
    if (!dir || !hasConvOrBrain(dir)) return;
    const key = dir.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    sources.push({ dir, defaultSource });
  };

  const dataDir = process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR;
  if (dataDir) {
    for (let d = dataDir; d !== dirname(d); d = dirname(d)) {
      if (basename(d) !== 'sidecar_data') continue;
      addSource(dirname(d), 'desktop');
      break;
    }
  }

  const root = join(homedir(), '.gemini');
  for (const name of safeReaddir(root).sort()) {
    const dir = join(root, name);
    const isCliDir = /^(antigravity-cli|agy(-cli)?)$/i.test(name) || /cli/i.test(name);
    if (dataDir) {
      if (isCliDir) addSource(dir, 'cli');
    } else {
      addSource(dir, isCliDir ? 'cli' : 'desktop');
    }
  }
  return sources;
}

let cachedSubagentMap = new Map();
let lastSubScanMs = 0;

function refreshSubagentMap(appDataSources, force = false) {
  const now = Date.now();
  if (!force && lastSubScanMs > 0 && now - lastSubScanMs < 5000) {
    return cachedSubagentMap;
  }

  const next = new Map();
  for (const { dir: appData } of appDataSources) {
    const brainRoot = join(appData, 'brain');
    for (const convDir of safeReaddir(brainRoot)) {
      if (!ID_RE.test(convDir)) continue;
      const sysDir = join(brainRoot, convDir, '.system_generated');

      const subDir = join(sysDir, 'subagents');
      for (const file of safeReaddir(subDir)) {
        if (!file.endsWith('.json')) continue;
        try {
          const parsed = JSON.parse(readFileSync(join(subDir, file), 'utf-8'));
          const subId = String(parsed?.conversationId || file.replace(/\.json$/i, '')).trim();
          if (!subId || !ID_RE.test(subId)) continue;
          next.set(subId, {
            parentId: convDir,
            typeName: String(parsed?.subagentDescriptor?.typeName || ''),
            role: String(parsed?.subagentDescriptor?.role || ''),
          });
        } catch {
          // Ignore malformed subagent metadata files.
        }
      }

      const membersPath = join(sysDir, 'swarm', 'members.json');
      if (existsSync(membersPath)) {
        try {
          const parsed = JSON.parse(readFileSync(membersPath, 'utf-8'));
          const members = parsed?.members && typeof parsed.members === 'object' ? parsed.members : {};
          for (const [name, info] of Object.entries(members)) {
            if (!info || name === 'coordinator') continue;
            const subId = String(info.conversation_id || '').trim();
            if (!subId || !ID_RE.test(subId) || next.has(subId)) continue;
            next.set(subId, {
              parentId: convDir,
              typeName: String(info.role || 'worker'),
              role: `Swarm Worker (${name})`,
            });
          }
        } catch {
          // Ignore malformed swarm members metadata.
        }
      }
    }
  }

  cachedSubagentMap = next;
  lastSubScanMs = now;
  return cachedSubagentMap;
}

const summaryDbCache = new Map();
let cachedSummaryMap = new Map();

function loadSummaryMap(appDataSources, force = false) {
  const sqliteMod = typeof process.getBuiltinModule === 'function' ? process.getBuiltinModule('node:sqlite') : null;
  const DatabaseSync = sqliteMod?.DatabaseSync;
  if (!DatabaseSync) return cachedSummaryMap;

  const seenPaths = new Set();
  let changed = force || cachedSummaryMap.size === 0;

  for (const { dir } of appDataSources) {
    const sumDbPath = join(dir, 'conversation_summaries.db');
    if (!existsSync(sumDbPath)) continue;
    seenPaths.add(sumDbPath);
    const sig = `${statSig(sumDbPath)}|${statSig(`${sumDbPath}-wal`)}`;
    const hit = summaryDbCache.get(sumDbPath);
    if (!force && hit && hit.sig === sig) continue;

    let db = null;
    try {
      db = new DatabaseSync(sumDbPath, { readOnly: true });
      try { db.exec('PRAGMA busy_timeout = 150'); } catch {}
      const rows = db.prepare(
        'SELECT conversation_id, title, workspace_uris, parent_conversation_id FROM conversation_summaries',
      ).all();
      const map = new Map();
      for (const r of rows) {
        const cid = String(r?.conversation_id || '').trim();
        if (!cid) continue;
        let workspaceUri = '';
        if (r.workspace_uris) {
          try {
            const arr = JSON.parse(r.workspace_uris);
            if (Array.isArray(arr) && arr[0]) workspaceUri = String(arr[0]).trim();
          } catch {}
        }
        map.set(cid, {
          title: String(r.title || '').trim(),
          workspaceUri,
          parentConversationId: String(r.parent_conversation_id || '').trim(),
        });
      }
      summaryDbCache.set(sumDbPath, { sig, map });
      changed = true;
    } catch {
      if (!hit) summaryDbCache.set(sumDbPath, { sig: 'err', map: new Map() });
    } finally {
      if (db) {
        try { db.close(); } catch {}
      }
    }
  }

  for (const p of summaryDbCache.keys()) {
    if (!seenPaths.has(p)) {
      summaryDbCache.delete(p);
      changed = true;
    }
  }

  if (changed) {
    const merged = new Map();
    for (const entry of summaryDbCache.values()) {
      for (const [k, v] of entry.map.entries()) {
        merged.set(k, v);
      }
    }
    cachedSummaryMap = merged;
  }

  return cachedSummaryMap;
}

const dbCache = new Map();
let cachedAllSteps = [];
let indexStats = {
  dbCount: 0,
  desktopDbCount: 0,
  cliDbCount: 0,
  rawIndexedSteps: 0,
  totalIndexedSteps: 0,
  dedupedSteps: 0,
  dedupedTokens: 0,
  lastScanMs: 0,
  scanDurationMs: 0,
};

function loadAllIndexedSteps({ force = false } = {}) {
  const now = Date.now();
  if (!force && indexStats.lastScanMs > 0 && now - indexStats.lastScanMs < 1500) {
    return { steps: cachedAllSteps, indexStats };
  }

  const t0 = Date.now();
  const appDataSources = findAppDataSources();
  const subMap = refreshSubagentMap(appDataSources, force);
  const summaryMap = loadSummaryMap(appDataSources, force);
  const seenDbPaths = new Set();
  let changed = force || cachedAllSteps.length === 0;
  let dbCount = 0;
  let desktopDbCount = 0;
  let cliDbCount = 0;

  for (const { dir: appData, defaultSource } of appDataSources) {
    const convDir = join(appData, 'conversations');
    for (const file of safeReaddir(convDir)) {
      if (!file.endsWith('.db')) continue;
      const convId = file.slice(0, -3);
      if (!ID_RE.test(convId)) continue;
      dbCount += 1;
      if (defaultSource === 'cli') cliDbCount += 1;
      else desktopDbCount += 1;

      const dbPath = join(convDir, file);
      seenDbPaths.add(dbPath);
      const subMeta = subMap.get(convId) || null;
      const summaryMeta = summaryMap.get(convId) || null;
      const subSig = subMeta ? `${subMeta.parentId}:${subMeta.role}:${subMeta.typeName}` : 'main';
      const sumSig = summaryMeta ? `${summaryMeta.title}:${summaryMeta.parentConversationId}` : 'nosum';
      const sig = `${statSig(dbPath)}|${statSig(`${dbPath}-wal`)}|${subSig}|${sumSig}|${defaultSource}`;

      const hit = dbCache.get(dbPath);
      if (!force && hit && hit.sig === sig) continue;

      try {
        const extracted = extractConversationFromDb(dbPath, convId, subMeta, {
          summaryMeta,
          defaultSource,
          dbBirthtimeMs: getBirthtimeMs(dbPath),
        });
        dbCache.set(dbPath, {
          sig,
          steps: extracted.steps,
          enumHints: extracted.enumHints || new Map(),
        });
        changed = true;
      } catch {
        if (!hit) {
          dbCache.set(dbPath, { sig: 'err', steps: [], enumHints: new Map() });
        }
      }
    }
  }

  for (const cachedPath of dbCache.keys()) {
    if (!seenDbPaths.has(cachedPath)) {
      dbCache.delete(cachedPath);
      changed = true;
    }
  }

  let rawIndexedSteps = indexStats.rawIndexedSteps;
  let dedupedSteps = indexStats.dedupedSteps;
  let dedupedTokens = indexStats.dedupedTokens;

  if (changed) {
    const globalEnumMap = new Map();
    const combined = [];
    for (const entry of dbCache.values()) {
      if (entry.enumHints) {
        for (const [enumNum, hint] of entry.enumHints.entries()) {
          if (!globalEnumMap.has(enumNum)) globalEnumMap.set(enumNum, hint);
        }
      }
      for (const st of entry.steps) combined.push(st);
    }

    resolveUnknownModelEnums(combined, globalEnumMap);
    const dedupRes = deduplicateSteps(combined);
    cachedAllSteps = dedupRes.steps;
    rawIndexedSteps = combined.length;
    dedupedSteps = dedupRes.dedupedCount;
    dedupedTokens = dedupRes.dedupedTokens;
  }

  indexStats = {
    dbCount,
    desktopDbCount,
    cliDbCount,
    rawIndexedSteps,
    totalIndexedSteps: cachedAllSteps.length,
    dedupedSteps,
    dedupedTokens,
    lastScanMs: Date.now(),
    scanDurationMs: Date.now() - t0,
  };
  return { steps: cachedAllSteps, indexStats };
}

function sanitizeOpenBrowserUrl(origin, queryString) {
  const cleanOrigin = String(origin || '').trim();
  if (!/^http:\/\/127\.0\.0\.1:\d{2,5}$/.test(cleanOrigin)) {
    return null;
  }
  const rawParams = new URLSearchParams(String(queryString || '').replace(/^\?/, ''));
  const safeParams = new URLSearchParams();
  for (const [k, v] of rawParams.entries()) {
    if (!OPEN_BROWSER_ALLOWED_KEYS.has(k) || !v) continue;
    safeParams.set(k, v);
  }
  safeParams.set('view', 'wide');
  return `${cleanOrigin}/?${safeParams.toString()}`;
}

const app = new SidecarApp();

app.page('/', () => readFileSync(join(__dirname, 'index.html'), 'utf-8'));

for (const [route, [file, contentType]] of Object.entries(STATIC_FILES)) {
  app.api(route, () => new Response(readFileSync(join(__dirname, file), 'utf-8'), { contentType }), 'GET');
}

app.api('/api/health', () => ({
  ok: true,
  boot: SERVER_BOOT,
  version: getCurrentPluginVersion(),
  repo: UPDATE_REPO,
}), 'GET');

app.api('/api/update/check', async (data) => {
  const force = data?.force === '1' || data?.force === 'true';
  const silent = data?.silent === '1' || data?.silent === 'true';
  try {
    return await checkForUpdates({
      currentVersion: getCurrentPluginVersion(),
      dataDir: getDataDir(),
      force,
      silent,
    });
  } catch (err) {
    const msg = String(err?.message || '检查更新失败').trim();
    return new Response(JSON.stringify({ ok: false, error: msg }), {
      status: 502,
      contentType: 'application/json',
    });
  }
}, 'GET');

app.api('/api/update/prefs', (data) => {
  const body = parseBody(data);
  return setUpdatePrefs({
    dataDir: getDataDir(),
    currentVersion: getCurrentPluginVersion(),
    autoCheck: typeof body.autoCheck === 'boolean' ? body.autoCheck : undefined,
    ignoredVersion: body.ignoredVersion !== undefined ? body.ignoredVersion : undefined,
  });
}, 'POST');

app.api('/api/update/apply', async (data) => {
  if (updateInFlight) {
    return new Response(JSON.stringify({ ok: false, error: '正在执行更新或回滚，请稍候' }), {
      status: 409,
      contentType: 'application/json',
    });
  }
  updateInFlight = true;
  try {
    const body = parseBody(data);
    const currentVersion = getCurrentPluginVersion();
    const dataDir = getDataDir();
    let downloadUrl = String(body?.downloadUrl || '').trim();
    if (!downloadUrl) {
      const checked = await checkForUpdates({ currentVersion, dataDir, force: true, silent: false });
      downloadUrl = String(checked?.downloadUrl || '').trim();
    }
    if (!downloadUrl) {
      throw new Error('未获取到有效更新包下载地址');
    }
    return await applyUpdate({
      pluginRoot: PLUGIN_ROOT,
      dataDir,
      downloadUrl,
      currentVersion,
    });
  } catch (err) {
    const msg = String(err?.message || '应用更新失败').trim();
    return new Response(JSON.stringify({ ok: false, error: msg }), {
      status: 500,
      contentType: 'application/json',
    });
  } finally {
    updateInFlight = false;
  }
}, 'POST');

app.api('/api/update/rollback', () => {
  if (updateInFlight) {
    return new Response(JSON.stringify({ ok: false, error: '正在执行更新或回滚，请稍候' }), {
      status: 409,
      contentType: 'application/json',
    });
  }
  updateInFlight = true;
  try {
    return rollbackUpdate({
      pluginRoot: PLUGIN_ROOT,
      dataDir: getDataDir(),
    });
  } catch (err) {
    const msg = String(err?.message || '回滚失败').trim();
    return new Response(JSON.stringify({ ok: false, error: msg }), {
      status: 500,
      contentType: 'application/json',
    });
  } finally {
    updateInFlight = false;
  }
}, 'POST');

app.api('/api/pricing', () => ({
  ok: true,
  pricing: loadPricingConfig(),
  defaults: DEFAULT_PRICING_CONFIG,
}), 'GET');

app.api('/api/pricing', (data) => {
  let body = data;
  if (typeof data === 'string') {
    try { body = JSON.parse(data); } catch { body = {}; }
  }
  const next = body?.reset ? savePricingConfig(DEFAULT_PRICING_CONFIG) : savePricingConfig(body || {});
  return {
    ok: true,
    pricing: next,
  };
}, 'POST');

async function fetchPublicPricingJson() {
  const errors = [];
  for (const src of LITELLM_PRICING_URLS) {
    const controller = new AbortController();
    const tid = setTimeout(() => controller.abort(), 10_000);
    try {
      const res = await fetch(src.url, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const rawJson = await res.json();
      if (!rawJson || typeof rawJson !== 'object' || Array.isArray(rawJson)) {
        throw new Error('JSON 结构异常');
      }
      return { rawJson, sourceLabel: src.label };
    } catch (err) {
      errors.push(`${src.label}: ${err?.name === 'AbortError' ? '请求超时' : (err?.message || err)}`);
    } finally {
      clearTimeout(tid);
    }
  }
  throw new Error(errors.join(' | '));
}

app.api('/api/pricing/sync', async () => {
  try {
    const { rawJson, sourceLabel } = await fetchPublicPricingJson();
    const synced = syncPricingFromLitellm(rawJson, loadPricingConfig(), sourceLabel);
    const saved = savePricingConfig(synced.pricing);
    return {
      ok: true,
      pricing: saved,
      updatedModels: synced.updatedModels,
      catalogCount: synced.catalogCount,
      sourceLabel,
    };
  } catch (err) {
    const msg = String(err?.message || '联网拉取公开价表失败').trim();
    return new Response(JSON.stringify({ ok: false, error: msg }), {
      status: 502,
      contentType: 'application/json',
    });
  }
}, 'POST');

app.api('/api/query', (data) => {
  const force = data?.force === '1' || data?.force === 'true';
  const { steps, indexStats: stats } = loadAllIndexedSteps({ force });
  const pricing = loadPricingConfig();
  const result = queryAnalytics(steps, data || {}, pricing);
  return {
    ok: true,
    indexStats: stats,
    pricing,
    ...result,
  };
}, 'GET');

app.api('/api/compare', (data) => {
  const force = data?.force === '1' || data?.force === 'true';
  const { steps, indexStats: stats } = loadAllIndexedSteps({ force });
  const pricing = loadPricingConfig();
  const comparison = compareAnalytics(steps, data || {}, pricing);
  return {
    ok: true,
    indexStats: stats,
    pricing,
    ...comparison,
  };
}, 'GET');

app.api('/api/quota-estimate', async (data) => {
  const force = data?.force === '1' || data?.force === 'true';
  const { steps } = loadAllIndexedSteps({ force });
  const pricing = loadPricingConfig();
  const { ledger, live, ledgerPath } = await syncQuotaLedger({ force });
  return {
    ok: true,
    pricing,
    ...computeQuotaLedgerReport({
      ledger,
      liveSnapshot: live,
      steps,
      pricingConfig: pricing,
      nowMs: Date.now(),
      ledgerPath,
    }),
  };
}, 'GET');

app.api('/api/quota-estimate/snapshot', (data) => {
  try {
    const body = parseBody(data);
    const ledgerPath = getQuotaLedgerPath();
    const cur = loadQuotaLedger(ledgerPath);
    const updated = addManualQuotaSnapshot(cur, body || {});
    const saved = saveQuotaLedger(ledgerPath, updated);
    const { steps } = loadAllIndexedSteps({ force: false });
    const pricing = loadPricingConfig();
    const live = peekCachedLiveQuotaSnapshot();
    return {
      ok: true,
      pricing,
      ...computeQuotaLedgerReport({
        ledger: saved,
        liveSnapshot: live,
        steps,
        pricingConfig: pricing,
        nowMs: Date.now(),
        ledgerPath,
      }),
    };
  } catch (err) {
    const msg = String(err?.message || '补录额度快照失败').trim();
    return new Response(JSON.stringify({ ok: false, error: msg }), {
      status: 400,
      contentType: 'application/json',
    });
  }
}, 'POST');

app.api('/api/quota-estimate/snapshot/delete', (data) => {
  try {
    const body = parseBody(data);
    const ledgerPath = getQuotaLedgerPath();
    const cur = loadQuotaLedger(ledgerPath);
    const updated = deleteManualQuotaSnapshot(cur, body || {});
    const saved = saveQuotaLedger(ledgerPath, updated);
    const { steps } = loadAllIndexedSteps({ force: false });
    const pricing = loadPricingConfig();
    const live = peekCachedLiveQuotaSnapshot();
    return {
      ok: true,
      pricing,
      ...computeQuotaLedgerReport({
        ledger: saved,
        liveSnapshot: live,
        steps,
        pricingConfig: pricing,
        nowMs: Date.now(),
        ledgerPath,
      }),
    };
  } catch (err) {
    const msg = String(err?.message || '删除补录快照失败').trim();
    return new Response(JSON.stringify({ ok: false, error: msg }), {
      status: 400,
      contentType: 'application/json',
    });
  }
}, 'POST');

app.api('/api/export.csv', (data) => {
  const force = data?.force === '1' || data?.force === 'true';
  const { steps } = loadAllIndexedSteps({ force });
  const pricing = loadPricingConfig();
  const result = queryAnalytics(steps, { ...(data || {}), skipPagination: true }, pricing);
  const exportRows = result.rows.slice(0, 50_000);
  const csv = buildStepsCsv(exportRows, pricing);
  return new Response(csv, {
    contentType: 'text/csv; charset=utf-8',
  });
}, 'GET');

app.api('/api/open-browser', async (data) => {
  const safeUrl = sanitizeOpenBrowserUrl(data?.origin, data?.queryString);
  if (!safeUrl) {
    return new Response(JSON.stringify({ ok: false, error: '无效的本地页面 Origin' }), {
      status: 400,
      contentType: 'application/json',
    });
  }

  const origin = new URL(safeUrl).origin;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 1500);
  try {
    const res = await fetch(`${origin}/api/health`, { signal: controller.signal });
    const health = await res.json().catch(() => null);
    if (!res.ok || !health?.ok || health?.boot !== SERVER_BOOT) {
      return new Response(JSON.stringify({ ok: false, error: '目标端口未通过当前 Sidecar 实例校验' }), {
        status: 403,
        contentType: 'application/json',
      });
    }
  } catch {
    return new Response(JSON.stringify({ ok: false, error: '无法验证本地 Sidecar 健康状态' }), {
      status: 403,
      contentType: 'application/json',
    });
  } finally {
    clearTimeout(timeoutId);
  }

  try {
    if (process.platform === 'win32') {
      await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', 'Start-Process -FilePath $env:AGY_OPEN_URL -ErrorAction Stop'],
        {
          env: { ...process.env, AGY_OPEN_URL: safeUrl },
          windowsHide: true,
        },
      );
    } else if (process.platform === 'darwin') {
      await execFileAsync('open', [safeUrl]);
    } else {
      await execFileAsync('xdg-open', [safeUrl]);
    }
    return { ok: true, url: safeUrl };
  } catch (err) {
    const msg = String(err?.stderr || err?.message || '打开系统浏览器失败').trim().split(/\r?\n/)[0];
    return new Response(JSON.stringify({ ok: false, error: msg }), {
      status: 500,
      contentType: 'application/json',
    });
  }
}, 'POST');

setTimeout(() => {
  try { loadAllIndexedSteps(); } catch {}
}, 50);

setTimeout(() => {
  syncQuotaLedger({ force: false }).catch(() => {});
}, 1500);

const quotaRecorderTimer = setInterval(() => {
  syncQuotaLedger({ force: false }).catch(() => {});
}, 10 * 60 * 1000);
quotaRecorderTimer.unref?.();

app.run();
