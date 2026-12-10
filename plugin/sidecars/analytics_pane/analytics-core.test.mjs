import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import {
  buildStepsCsv,
  classifyModelFamily,
  compareAnalytics,
  deduplicateSteps,
  extractConversationFromDb,
  parseModelAndThinking,
  parseMultiFilter,
  queryAnalytics,
  resolveUnknownModelEnums,
} from './analytics-core.mjs';
import {
  computeStepCost,
  DEFAULT_PRICING_CONFIG,
  normalizePricingConfig,
  resolveModelRate,
  syncPricingFromLitellm,
} from './pricing.mjs';
import {
  applyUpdate,
  checkForUpdates,
  compareSemver,
  extractZipBuffer,
  rollbackUpdate,
  setUpdatePrefs,
  validateDownloadUrl,
} from './updater.mjs';

function encodeVarint(n) {
  const bytes = [];
  let v = BigInt(n);
  while (v >= 0x80n) {
    bytes.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  bytes.push(Number(v));
  return Buffer.from(bytes);
}

function pbVarint(fn, v) {
  return Buffer.concat([encodeVarint((fn << 3) | 0), encodeVarint(v)]);
}

function pbBytes(fn, buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf), 'utf8');
  return Buffer.concat([encodeVarint((fn << 3) | 2), encodeVarint(b.length), b]);
}

test('parseModelAndThinking & resolveUnknownModelEnums', () => {
  const parsed = parseModelAndThinking('Gemini 4 Neon (XHigh)', 'gemini-4-neon', 1535);
  assert.equal(parsed.modelDisplay, 'Gemini 4 Neon');
  assert.equal(parsed.thinkingLevel, 'XHigh');

  const steps = [
    { modelDisplay: 'model#1532', modelCode: '', rawDisplayName: '', thinkingLevel: '默认/未知', thinkingKind: 'unknown', reqModelEnum: 1532 },
  ];
  const hints = new Map([[1532, { displayName: 'Gemini 4 Neon (High)', modelCode: 'gemini-4-neon' }]]);
  resolveUnknownModelEnums(steps, hints);
  assert.equal(steps[0].modelDisplay, 'Gemini 4 Neon');
  assert.equal(steps[0].thinkingLevel, 'High');
  assert.equal(steps[0].modelCode, 'gemini-4-neon');
});

test('extractConversationFromDb resolves proto3 omitted genIdx=0 and CLI trajectory_source', () => {
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const tmpDir = mkdtempSync(join(tmpdir(), 'ta-test-'));
  const dbPath = join(tmpDir, 'conv-cli-01.db');
  try {
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE trajectory_metadata_blob (data BLOB);
      CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
      CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, metadata BLOB, step_payload BLOB);
    `);

    const wsMsg = pbBytes(1, pbBytes(1, 'file:///d%3A/tools'));
    db.prepare('INSERT INTO trajectory_metadata_blob (data) VALUES (?)').run(wsMsg);

    const f1 = Buffer.concat([
      pbVarint(3, 1532),
      pbBytes(19, 'gemini-4-neon'),
      pbBytes(20, 'trajectory_source:CORTEX_TRAJECTORY_SOURCE_CLI'),
      pbBytes(21, 'Gemini 4 Neon (High)'),
    ]);
    db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(0, pbBytes(1, f1));

    const tsStart = Buffer.concat([pbVarint(1, 1796600000), pbVarint(2, 0)]);
    const tsDone = Buffer.concat([pbVarint(1, 1796600010), pbVarint(2, 0)]);
    const usage = Buffer.concat([
      pbVarint(1, 1532),
      pbVarint(2, 5000),
      pbVarint(3, 1000),
      pbVarint(5, 20000),
      pbBytes(11, 'req_test_001'),
    ]);
    // f20 has field 2 (step idx) but omits field 3 (genIdx = 0) as proto3 does!
    const f20 = pbVarint(2, 1);
    const meta = Buffer.concat([
      pbBytes(1, tsStart),
      pbBytes(7, tsDone),
      pbBytes(9, usage),
      pbVarint(11, 1532),
      pbBytes(20, f20),
    ]);
    db.prepare('INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, 15, 3, ?, NULL)').run(1, meta);
    db.close();

    const extracted = extractConversationFromDb(dbPath, 'conv-cli-01', null, {
      summaryMeta: { title: '官方中文标题', workspaceUri: '', parentConversationId: '' },
      defaultSource: 'desktop',
      dbBirthtimeMs: 1000,
    });

    assert.equal(extracted.steps.length, 1);
    const st = extracted.steps[0];
    assert.equal(st.convTitle, '官方中文标题');
    assert.equal(st.workspaceName, 'tools');
    assert.equal(st.modelDisplay, 'Gemini 4 Neon');
    assert.equal(st.thinkingLevel, 'High');
    assert.equal(st.source, 'cli');
    assert.equal(st.requestId, 'req_test_001');
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('extractConversationFromDb keeps CASCADE_CLIENT as desktop (not false-positive CLI)', () => {
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const tmpDir = mkdtempSync(join(tmpdir(), 'ta-desk-'));
  const dbPath = join(tmpDir, 'conv-desk-01.db');
  try {
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE trajectory_metadata_blob (data BLOB);
      CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
      CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, metadata BLOB, step_payload BLOB);
    `);

    const f1 = Buffer.concat([
      pbVarint(3, 1532),
      pbBytes(19, 'gemini-4-neon'),
      pbBytes(20, 'trajectory_source:CORTEX_TRAJECTORY_SOURCE_CASCADE_CLIENT'),
      pbBytes(21, 'Gemini 4 Neon (High)'),
    ]);
    db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(0, pbBytes(1, f1));

    const tsStart = Buffer.concat([pbVarint(1, 1796600000), pbVarint(2, 0)]);
    const tsDone = Buffer.concat([pbVarint(1, 1796600010), pbVarint(2, 0)]);
    const usage = Buffer.concat([pbVarint(1, 1532), pbVarint(2, 2000), pbVarint(3, 500)]);
    const meta = Buffer.concat([pbBytes(1, tsStart), pbBytes(7, tsDone), pbBytes(9, usage), pbBytes(20, pbVarint(2, 1))]);
    db.prepare('INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, 15, 3, ?, NULL)').run(1, meta);
    db.close();

    const extracted = extractConversationFromDb(dbPath, 'conv-desk-01', null, { defaultSource: 'desktop' });
    assert.equal(extracted.steps.length, 1);
    assert.equal(extracted.steps[0].source, 'desktop');
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('deduplicateSteps prefers main session and earliest dbBirthtimeMs', () => {
  const res = deduplicateSteps([
    { id: 'sub:1', conversationId: 'sub-conv', isSubagent: true, dbBirthtimeMs: 100, stepIndex: 1, requestId: 'req-A', totalTokens: 1000 },
    { id: 'fork:1', conversationId: 'fork-conv', isSubagent: false, dbBirthtimeMs: 5000, stepIndex: 1, requestId: 'req-A', totalTokens: 1000 },
    { id: 'orig:1', conversationId: 'orig-conv', isSubagent: false, dbBirthtimeMs: 1000, stepIndex: 1, requestId: 'req-A', totalTokens: 1000 },
    { id: 'uniq:2', conversationId: 'orig-conv', isSubagent: false, dbBirthtimeMs: 1000, stepIndex: 2, requestId: 'req-B', totalTokens: 500 },
  ]);

  assert.equal(res.steps.length, 2);
  assert.equal(res.dedupedCount, 2);
  assert.equal(res.dedupedTokens, 2000);
  assert.equal(res.steps[0].conversationId, 'orig-conv');
  assert.equal(res.steps[1].requestId, 'req-B');
});

test('pricing engine handles base rates, >200k long-context tier, and overrides', () => {
  const baseRate = resolveModelRate('Gemini 4 Neon', 'gemini-4-neon', 100_000, DEFAULT_PRICING_CONFIG);
  assert.equal(baseRate.input, 3.0);
  assert.equal(baseRate.cacheRead, 0.15);
  assert.equal(baseRate.output, 15.0);
  assert.equal(baseRate.isLongContext, false);

  const cost = computeStepCost({
    modelDisplay: 'Gemini 4 Hydrogen',
    modelCode: 'gemini-4-hydrogen',
    inputTokens: 1_000_000,
    cacheReadTokens: 1_000_000,
    outputTokens: 1_000_000,
  }, DEFAULT_PRICING_CONFIG);
  // 1.50 + 0.075 + 7.50 = 9.075; saved = 1.50 - 0.075 = 1.425
  assert.ok(Math.abs(cost.totalUsd - 9.075) < 1e-9);
  assert.ok(Math.abs(cost.savedUsd - 1.425) < 1e-9);

  const customCfg = normalizePricingConfig({
    currency: 'CNY',
    fxRate: 7.5,
    models: [{ id: 'gemini-4-hydrogen', input: 1.0, cacheRead: 0.1, output: 4.0, longInput: 2.0, longCacheRead: 0.2, longOutput: 8.0 }],
  });
  assert.equal(customCfg.currency, 'CNY');
  assert.equal(customCfg.fxRate, 7.5);
  const customRate = resolveModelRate('Gemini 4 Hydrogen', '', 50_000, customCfg);
  assert.equal(customRate.input, 1.0);
  assert.equal(customRate.isLongContext, false);
  const longCustomRate = resolveModelRate('Gemini 4 Hydrogen', '', 250_000, customCfg);
  assert.equal(longCustomRate.input, 2.0);
  assert.equal(longCustomRate.isLongContext, true);
});

test('queryAnalytics computes cost, byProject, bySession, source filter, and CSV export', () => {
  const sampleSteps = [
    {
      id: 'c1:1', conversationId: 'c1', convTitle: '项目A会话', isSubagent: false, source: 'desktop',
      workspaceName: 'projA', workspaceUri: 'file:///d:/projA', stepIndex: 1, startedAtMs: 1_700_000_000_000,
      modelDisplay: 'Gemini 4 Hydrogen', modelCode: 'gemini-4-hydrogen', thinkingLevel: 'High', thinkingKind: 'level',
      totalTokens: 1_100_000, totalInputTokens: 1_000_000, inputTokens: 100_000, cacheReadTokens: 900_000,
      cacheHitRatio: 0.9, outputTokens: 100_000, thinkingTokens: 20_000, textOutputTokens: 80_000, netTokens: 200_000,
      totalDurationMs: 5000, ttftMs: 1000, streamMs: 4000, stepTokPerSec: 20_000, streamTokPerSec: 25_000,
    },
    {
      id: 'c2:1', conversationId: 'c2', convTitle: '=CMD|calc', isSubagent: false, source: 'cli',
      workspaceName: 'projB', workspaceUri: 'file:///d:/projB', stepIndex: 1, startedAtMs: 1_700_000_050_000,
      modelDisplay: 'Claude Opus 5.5', modelCode: 'claude-opus-5-5', thinkingLevel: 'High', thinkingKind: 'level',
      totalTokens: 200_000, totalInputTokens: 180_000, inputTokens: 80_000, cacheReadTokens: 100_000,
      cacheHitRatio: 0.5556, outputTokens: 20_000, thinkingTokens: null, textOutputTokens: 20_000, netTokens: 100_000,
      totalDurationMs: 2000, ttftMs: 500, streamMs: 1500, stepTokPerSec: 10_000, streamTokPerSec: 13_333.33,
    },
  ];

  const allRes = queryAnalytics(sampleSteps, { sortBy: 'cost', sortDir: 'desc' }, DEFAULT_PRICING_CONFIG);
  assert.equal(allRes.facets.sources.desktop, 1);
  assert.equal(allRes.facets.sources.cli, 1);
  assert.equal(allRes.byProject.length, 2);
  assert.equal(allRes.bySession.length, 2);
  assert.ok(allRes.summary.totalCostUsd > 0);
  // c1 uses Gemini 4 Hydrogen ($1.5/$0.075/$7.5 -> 0.15 + 0.0675 + 0.75 = $0.9675) > c2 ($0.74)
  assert.equal(allRes.rows[0].conversationId, 'c1');

  const cliOnly = queryAnalytics(sampleSteps, { source: 'cli' }, DEFAULT_PRICING_CONFIG);
  assert.equal(cliOnly.allMatchedCount, 1);
  assert.equal(cliOnly.rows[0].workspaceName, 'projB');

  const scopedFacet = queryAnalytics(sampleSteps, { workspace: 'projA' }, DEFAULT_PRICING_CONFIG);
  assert.equal(scopedFacet.facets.conversations.length, 1);
  assert.equal(scopedFacet.facets.conversations[0].conversationId, 'c1');

  const csv = buildStepsCsv(allRes.rows, DEFAULT_PRICING_CONFIG);
  assert.ok(csv.startsWith('\uFEFF'));
  assert.ok(csv.includes('预估费用(USD)'));
  assert.ok(csv.includes('Antigravity CLI'));
  assert.ok(csv.includes("'=CMD|calc"));
});

test('syncPricingFromLitellm selects exact Gemini 4 / Claude 5.5 prices, clears stale tiers, and builds syncedCatalog', () => {
  const mockLitellm = {
    'claude-opus-4-5': { input_cost_per_token: 5e-6, cache_read_input_token_cost: 0.5e-6, output_cost_per_token: 25e-6 },
    'claude-opus-5-5': { input_cost_per_token: 4e-6, cache_read_input_token_cost: 0.2e-6, output_cost_per_token: 20e-6 },
    'claude-sonnet-5-5': { input_cost_per_token: 2e-6, cache_read_input_token_cost: 0.1e-6, output_cost_per_token: 10e-6 },
    'gemini-3.1-pro-preview': {
      input_cost_per_token: 2e-6, cache_read_input_token_cost: 0.2e-6, output_cost_per_token: 12e-6,
      input_cost_per_token_above_200k_tokens: 4e-6, cache_read_input_token_cost_above_200k_tokens: 0.4e-6, output_cost_per_token_above_200k_tokens: 18e-6,
    },
    'gemini/gemini-4-neon': { input_cost_per_token: 3e-6, cache_read_input_token_cost: 0.15e-6, output_cost_per_token: 15e-6 },
    'gemini/gemini-4-carbon': { input_cost_per_token: 4e-6, cache_read_input_token_cost: 0.2e-6, output_cost_per_token: 20e-6 },
    'gemini/gemini-4-hydrogen': { input_cost_per_token: 1.5e-6, cache_read_input_token_cost: 0.075e-6, output_cost_per_token: 7.5e-6 },
    'fireworks_ai/gpt-oss-120b': { input_cost_per_token: 0.15e-6, cache_read_input_token_cost: 0.015e-6, output_cost_per_token: 0.6e-6 },
    'gpt-5.2': { input_cost_per_token: 1.75e-6, cache_read_input_token_cost: 0.175e-6, output_cost_per_token: 14e-6 },
  };

  // Seed a stale >200k tier on gemini-4-neon to confirm flat upstream rates clear it.
  const current = normalizePricingConfig({
    currency: 'CNY',
    fxRate: 7.3,
    enableLongContextTier: true,
    models: [{ id: 'gemini-4-neon', input: 2, cacheRead: 0.2, output: 12, longInput: 4, longCacheRead: 0.4, longOutput: 18 }],
  });
  const { pricing, updatedModels, catalogCount } = syncPricingFromLitellm(mockLitellm, current, 'LiteLLM (GitHub)');

  assert.equal(pricing.currency, 'CNY');
  assert.equal(pricing.fxRate, 7.3);
  assert.equal(pricing.syncSource, 'LiteLLM (GitHub)');
  assert.ok(pricing.syncedAtMs > 0);
  assert.equal(updatedModels.length, 6);
  assert.ok(catalogCount >= 8);

  const opus = pricing.models.find((m) => m.id === 'claude-opus');
  assert.equal(opus.upstreamModel, 'claude-opus-5-5');
  assert.equal(opus.input, 4);
  assert.equal(opus.cacheRead, 0.2);
  assert.equal(opus.output, 20);

  const neon = pricing.models.find((m) => m.id === 'gemini-4-neon');
  assert.equal(neon.upstreamModel, 'gemini/gemini-4-neon');
  assert.equal(neon.input, 3);
  assert.equal(neon.cacheRead, 0.15);
  assert.equal(neon.output, 15);
  assert.equal(neon.longInput, undefined);

  const carbon = pricing.models.find((m) => m.id === 'gemini-4-carbon');
  assert.equal(carbon.upstreamModel, 'gemini/gemini-4-carbon');
  assert.equal(carbon.input, 4);

  const hydrogen = pricing.models.find((m) => m.id === 'gemini-4-hydrogen');
  assert.equal(hydrogen.upstreamModel, 'gemini/gemini-4-hydrogen');
  assert.equal(hydrogen.input, 1.5);

  const gptOss = pricing.models.find((m) => m.id === 'gpt-oss');
  assert.equal(gptOss.upstreamModel, 'fireworks_ai/gpt-oss-120b');
  assert.equal(gptOss.input, 0.15);

  const unseen = resolveModelRate('GPT 5.2', 'gpt-5.2-high', 50_000, pricing);
  assert.equal(unseen.isFallback, false);
  assert.equal(unseen.ruleId, 'synced:gpt-5.2');
  assert.equal(unseen.input, 1.75);
  assert.equal(unseen.output, 14);
});

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j += 1) {
      crc = (crc & 1) ? ((crc >>> 1) ^ 0xedb88320) : (crc >>> 1);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildTestZip(entries, { deflate = false } = {}) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;

  for (const [rawName, rawData] of Object.entries(entries)) {
    const nameBuf = Buffer.from(rawName, 'utf8');
    const plainBuf = Buffer.isBuffer(rawData) ? rawData : Buffer.from(String(rawData), 'utf8');
    const compBuf = deflate ? deflateRawSync(plainBuf) : plainBuf;
    const method = deflate ? 8 : 0;
    const crc = crc32(plainBuf);

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compBuf.length, 18);
    local.writeUInt32LE(plainBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);

    localParts.push(local, compBuf);

    const cd = Buffer.alloc(46 + nameBuf.length);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(compBuf.length, 20);
    cd.writeUInt32LE(plainBuf.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    nameBuf.copy(cd, 46);
    cdParts.push(cd);

    offset += local.length + compBuf.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(entries).length, 8);
  eocd.writeUInt16LE(Object.keys(entries).length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

test('updater compareSemver, validateDownloadUrl, and extractZipBuffer (incl. Zip-Slip guard)', () => {
  assert.equal(compareSemver('0.2.4', '0.3.0'), -1);
  assert.equal(compareSemver('v0.3.0', '0.3.0'), 0);
  assert.equal(compareSemver('1.0.0', '0.9.9'), 1);

  assert.equal(validateDownloadUrl('https://github.com/abosstt/antigravity-token-analytics/releases/download/v0.4.0/token-analytics-v0.4.0.zip').ok, true);
  assert.equal(validateDownloadUrl('https://codeload.github.com/abosstt/antigravity-token-analytics/zip/refs/tags/v0.4.0').ok, true);
  assert.equal(validateDownloadUrl('https://objects.githubusercontent.com/github-production-release-asset/123').ok, true);
  assert.equal(validateDownloadUrl('http://github.com/abosstt/antigravity-token-analytics/releases/download/v0.4.0/a.zip').ok, false);
  assert.equal(validateDownloadUrl('https://github.com/otheruser/evil/archive/main.zip').ok, false);
  assert.equal(validateDownloadUrl('https://evil.example.com/plugin.zip').ok, false);

  const stored = buildTestZip({ 'plugin/plugin.json': '{"name":"token-analytics","version":"0.4.0"}' }, { deflate: false });
  const deflated = buildTestZip({ 'plugin/plugin.json': '{"name":"token-analytics","version":"0.4.0"}' }, { deflate: true });
  assert.equal(extractZipBuffer(stored).get('plugin/plugin.json').toString('utf8').includes('0.4.0'), true);
  assert.equal(extractZipBuffer(deflated).get('plugin/plugin.json').toString('utf8').includes('0.4.0'), true);

  const evilZip = buildTestZip({ '../evil.txt': 'pwned' });
  assert.throws(() => extractZipBuffer(evilZip), /Zip-Slip|不安全/);
});

test('updater checkForUpdates supports 24h cache, fallback, skip-version, and permanent mute with manual override', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ta-upd-chk-'));
  try {
    let calls = 0;
    const mockFetch = async (url) => {
      calls += 1;
      if (url.includes('/releases/latest')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            tag_name: 'v0.4.0',
            html_url: 'https://github.com/abosstt/antigravity-token-analytics/releases/tag/v0.4.0',
            body: 'Release v0.4.0 notes',
            published_at: '2026-12-08T12:00:00Z',
            assets: [{ name: 'token-analytics-v0.4.0.zip', browser_download_url: 'https://github.com/abosstt/antigravity-token-analytics/releases/download/v0.4.0/token-analytics-v0.4.0.zip' }],
          }),
        };
      }
      throw new Error(`Unexpected URL ${url}`);
    };

    const first = await checkForUpdates({ currentVersion: '0.3.0', dataDir, fetchFn: mockFetch });
    assert.equal(first.hasUpdate, true);
    assert.equal(first.showBadge, true);
    assert.equal(first.cached, false);
    assert.equal(calls, 1);

    // Within 24h window -> returns cached without network call
    const cached = await checkForUpdates({ currentVersion: '0.3.0', dataDir, fetchFn: mockFetch });
    assert.equal(cached.cached, true);
    assert.equal(calls, 1);

    // Skip current version (不更新本次) -> hides badge but keeps hasUpdate=true
    const skipped = setUpdatePrefs({ dataDir, currentVersion: '0.3.0', ignoredVersion: '0.4.0' });
    assert.equal(skipped.hasUpdate, true);
    assert.equal(skipped.isVersionIgnored, true);
    assert.equal(skipped.showBadge, false);

    // Permanently disable auto-check (永久不更新/不再提示) -> 0 network calls on silent check
    const muted = setUpdatePrefs({ dataDir, currentVersion: '0.3.0', autoCheck: false });
    assert.equal(muted.autoCheck, false);
    assert.equal(muted.showBadge, false);
    const silentAfterMute = await checkForUpdates({ currentVersion: '0.3.0', dataDir, force: false, silent: true, fetchFn: mockFetch });
    assert.equal(silentAfterMute.skippedByPref, true);
    assert.equal(calls, 1);

    // Manual force check still works even while autoCheck is false (fallback to raw.githubusercontent.com when 404)
    let fallbackCalls = 0;
    const fallbackFetch = async (url) => {
      fallbackCalls += 1;
      if (url.includes('/releases/latest')) return { ok: false, status: 404 };
      if (url.includes('raw.githubusercontent.com')) {
        return { ok: true, status: 200, json: async () => ({ name: 'token-analytics', version: '0.4.1' }) };
      }
      return { ok: false, status: 500 };
    };
    const manual = await checkForUpdates({ currentVersion: '0.3.0', dataDir, force: true, silent: false, fetchFn: fallbackFetch });
    assert.equal(fallbackCalls, 2);
    assert.equal(manual.latestVersion, '0.4.1');
    assert.equal(manual.hasUpdate, true);
    assert.equal(manual.isVersionIgnored, false);
    assert.equal(manual.showBadge, false); // still muted so topbar badge stays hidden!

    // Re-enable autoCheck -> badge shows again since 0.4.1 != ignoredVersion 0.4.0
    const unmuted = setUpdatePrefs({ dataDir, currentVersion: '0.3.0', autoCheck: true });
    assert.equal(unmuted.showBadge, true);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('updater applyUpdate preserves pricing.json and rollbackUpdate restores previous version', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ta-upd-apply-'));
  const pluginRoot = join(root, 'plugin');
  const dataDir = join(root, 'data');
  try {
    mkdirSync(join(pluginRoot, 'sidecars', 'analytics_pane'), { recursive: true });
    mkdirSync(join(pluginRoot, 'assets'), { recursive: true });
    mkdirSync(dataDir, { recursive: true });

    writeFileSync(join(pluginRoot, 'plugin.json'), JSON.stringify({ name: 'token-analytics', version: '0.3.0' }), 'utf8');
    writeFileSync(join(pluginRoot, 'README.md'), 'old readme', 'utf8');
    writeFileSync(join(pluginRoot, 'assets', 'logo.svg'), '<svg>old</svg>', 'utf8');
    writeFileSync(join(pluginRoot, 'sidecars', 'analytics_pane', 'main.mjs'), '// old v0.3.0\n', 'utf8');

    const userPricing = '{"currency":"CNY","fxRate":7.3}\n';
    writeFileSync(join(dataDir, 'pricing.json'), userPricing, 'utf8');

    const pkgZip = buildTestZip({
      'antigravity-token-analytics-0.4.0/README.md': 'repo root readme',
      'antigravity-token-analytics-0.4.0/plugin/plugin.json': JSON.stringify({ name: 'token-analytics', version: '0.4.0' }),
      'antigravity-token-analytics-0.4.0/plugin/README.md': 'new plugin readme',
      'antigravity-token-analytics-0.4.0/plugin/assets/logo.svg': '<svg>new</svg>',
      'antigravity-token-analytics-0.4.0/plugin/sidecars/analytics_pane/main.mjs': '// new v0.4.0\n',
    }, { deflate: true });

    const downloadUrl = 'https://codeload.github.com/abosstt/antigravity-token-analytics/zip/refs/tags/v0.4.0';
    const applyRes = await applyUpdate({
      pluginRoot,
      dataDir,
      downloadUrl,
      currentVersion: '0.3.0',
      fetchFn: async () => ({
        ok: true,
        status: 200,
        url: downloadUrl,
        headers: { get: () => String(pkgZip.length) },
        arrayBuffer: async () => pkgZip.buffer.slice(pkgZip.byteOffset, pkgZip.byteOffset + pkgZip.byteLength),
      }),
    });

    assert.equal(applyRes.ok, true);
    assert.equal(applyRes.fromVersion, '0.3.0');
    assert.equal(applyRes.toVersion, '0.4.0');
    assert.equal(existsSync(applyRes.backupDir), true);

    const updatedManifest = JSON.parse(readFileSync(join(pluginRoot, 'plugin.json'), 'utf8'));
    assert.equal(updatedManifest.version, '0.4.0');
    assert.equal(readFileSync(join(pluginRoot, 'sidecars', 'analytics_pane', 'main.mjs'), 'utf8'), '// new v0.4.0\n');
    // User's pricing.json must stay 100% untouched!
    assert.equal(readFileSync(join(dataDir, 'pricing.json'), 'utf8'), userPricing);

    const rollRes = rollbackUpdate({ pluginRoot, dataDir });
    assert.equal(rollRes.ok, true);
    assert.equal(rollRes.restoredVersion, '0.3.0');
    const restoredManifest = JSON.parse(readFileSync(join(pluginRoot, 'plugin.json'), 'utf8'));
    assert.equal(restoredManifest.version, '0.3.0');
    assert.equal(readFileSync(join(pluginRoot, 'sidecars', 'analytics_pane', 'main.mjs'), 'utf8'), '// old v0.3.0\n');
    assert.equal(readFileSync(join(dataDir, 'pricing.json'), 'utf8'), userPricing);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('classifyModelFamily & parseMultiFilter handle single, comma, JSON array, and bracket edge cases', () => {
  assert.equal(classifyModelFamily('Gemini 4 Neon', 'MODEL_PLACEHOLDER_M37'), 'Gemini');
  assert.equal(classifyModelFamily('Claude Opus 5.5', 'claude-opus-5-5'), 'Claude');
  assert.equal(classifyModelFamily('GPT-OSS 120B', 'gpt-oss-120b'), 'GPT');
  assert.equal(classifyModelFamily('model#9999', ''), '其他');

  assert.deepEqual([...parseMultiFilter('')], []);
  assert.deepEqual([...parseMultiFilter('Gemini', { allowComma: true })], ['Gemini']);
  assert.deepEqual([...parseMultiFilter('Gemini,Claude', { allowComma: true })], ['Gemini', 'Claude']);
  assert.deepEqual([...parseMultiFilter('["Gemini 4 Neon","Claude Opus 5.5"]')], ['Gemini 4 Neon', 'Claude Opus 5.5']);
  assert.deepEqual([...parseMultiFilter('[special-workspace]')], ['[special-workspace]']);
});

test('queryAnalytics & compareAnalytics support multi-select filters and Period A vs B deltas', () => {
  const day1 = 1_700_000_000_000;
  const day2 = day1 + 86_400_000;
  const steps = [
    {
      requestId: 'cmp-b-1',
      stepIndex: 1,
      conversationId: 'conv-b1',
      convTitle: 'Day1 Gemini',
      workspaceName: 'projA',
      workspaceUri: 'file:///d:/projA',
      modelDisplay: 'Gemini 4 Neon',
      modelCode: 'gemini-4-neon',
      thinkingLevel: 'High',
      thinkingKind: 'level',
      source: 'desktop',
      isSubagent: false,
      startedAtMs: day1 + 1000,
      totalInputTokens: 100_000,
      cacheReadTokens: 80_000,
      inputTokens: 20_000,
      outputTokens: 10_000,
      thinkingTokens: 2_000,
      totalTokens: 110_000,
      netTokens: 30_000,
      cacheHitRatio: 0.8,
      totalDurationMs: 5_000,
      ttftMs: 1_000,
      streamMs: 4_000,
      stepTokPerSec: 2_000,
      streamTokPerSec: 2_500,
    },
    {
      requestId: 'cmp-b-2',
      stepIndex: 2,
      conversationId: 'conv-b2',
      convTitle: 'Day1 Claude',
      workspaceName: 'projB',
      workspaceUri: 'file:///d:/projB',
      modelDisplay: 'Claude Opus 5.5',
      modelCode: 'claude-opus-5-5',
      thinkingLevel: 'XHigh',
      thinkingKind: 'level',
      source: 'desktop',
      isSubagent: false,
      startedAtMs: day1 + 2000,
      totalInputTokens: 50_000,
      cacheReadTokens: 25_000,
      inputTokens: 25_000,
      outputTokens: 5_000,
      thinkingTokens: 1_000,
      totalTokens: 55_000,
      netTokens: 30_000,
      cacheHitRatio: 0.5,
      totalDurationMs: 5_000,
      ttftMs: 1_000,
      streamMs: 4_000,
      stepTokPerSec: 1_000,
      streamTokPerSec: 1_250,
    },
    {
      requestId: 'cmp-a-1',
      stepIndex: 1,
      conversationId: 'conv-a1',
      convTitle: 'Day2 Gemini A',
      workspaceName: 'projA',
      workspaceUri: 'file:///d:/projA',
      modelDisplay: 'Gemini 4 Neon',
      modelCode: 'gemini-4-neon',
      thinkingLevel: 'High',
      thinkingKind: 'level',
      source: 'desktop',
      isSubagent: false,
      startedAtMs: day2 + 1000,
      totalInputTokens: 200_000,
      cacheReadTokens: 180_000,
      inputTokens: 20_000,
      outputTokens: 20_000,
      thinkingTokens: 5_000,
      totalTokens: 220_000,
      netTokens: 40_000,
      cacheHitRatio: 0.9,
      totalDurationMs: 8_000,
      ttftMs: 800,
      streamMs: 7_200,
      stepTokPerSec: 2_500,
      streamTokPerSec: 2_777.8,
    },
    {
      requestId: 'cmp-a-2',
      stepIndex: 2,
      conversationId: 'conv-a2',
      convTitle: 'Day2 Claude C',
      workspaceName: 'projC',
      workspaceUri: 'file:///d:/projC',
      modelDisplay: 'Claude Sonnet 5.5',
      modelCode: 'claude-sonnet-5-5',
      thinkingLevel: 'Medium',
      thinkingKind: 'level',
      source: 'desktop',
      isSubagent: false,
      startedAtMs: day2 + 2000,
      totalInputTokens: 40_000,
      cacheReadTokens: 20_000,
      inputTokens: 20_000,
      outputTokens: 4_000,
      thinkingTokens: null,
      totalTokens: 44_000,
      netTokens: 24_000,
      cacheHitRatio: 0.5,
      totalDurationMs: 4_000,
      ttftMs: 500,
      streamMs: 3_500,
      stepTokPerSec: 1_000,
      streamTokPerSec: 1_142.9,
    },
  ];

  // Multi-select family=Gemini,Claude & workspace JSON array
  const multiQ = queryAnalytics(steps, {
    family: 'Gemini,Claude',
    workspace: JSON.stringify(['projA', 'projC']),
  });
  assert.equal(multiQ.summary.stepCount, 3);
  assert.equal(multiQ.byFamily.length, 2);
  assert.ok(multiQ.facets.families.some((f) => f.value === 'Gemini' && f.count === 2));
  assert.ok(multiQ.facets.families.some((f) => f.value === 'Claude' && f.count === 2));

  // Selecting only Gemini keeps Claude in facets.families & narrows facets.models
  const gemOnly = queryAnalytics(steps, {
    family: 'Gemini',
    model: JSON.stringify(['Gemini 4 Neon', 'Claude Opus 5.5']),
  });
  assert.equal(gemOnly.summary.stepCount, 2);
  assert.ok(gemOnly.facets.models.some((m) => m.value === 'Claude Opus 5.5' && m.count === 0));
  assert.ok(gemOnly.facets.models.some((m) => m.value === 'Gemini 4 Neon' && m.count === 2));

  // Period A (day2) vs Period B (day1) under multi-select family=Gemini,Claude
  const cmp = compareAnalytics(steps, {
    fromMs: day2,
    toMs: day2 + 10_000,
    compareFromMs: day1,
    compareToMs: day1 + 10_000,
    family: '["Gemini","Claude"]',
  });
  assert.equal(cmp.periodA.summary.stepCount, 2);
  assert.equal(cmp.periodB.summary.stepCount, 2);
  assert.equal(cmp.periodA.summary.totalTokens, 264_000);
  assert.equal(cmp.periodB.summary.totalTokens, 165_000);
  assert.equal(cmp.delta.totalTokens.diff, 99_000);
  assert.equal(cmp.delta.totalTokens.pct, 0.6);
  // Cache hit ratio A = 200k/240k = 0.8333, B = 105k/150k = 0.7 -> +13.33 pp
  assert.equal(cmp.delta.cacheHitRatio.diff, 13.33);

  const projC = cmp.tables.byProject.find((r) => r.label === 'projC');
  assert.equal(projC.status, 'new');
  const projB = cmp.tables.byProject.find((r) => r.label === 'projB');
  assert.equal(projB.status, 'gone');
  const famGem = cmp.tables.byFamily.find((r) => r.label === 'Gemini');
  assert.equal(famGem.deltaTokens.pct, 1.0);
});
