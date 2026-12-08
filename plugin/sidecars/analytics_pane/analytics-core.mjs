/**
 * Pure SQLite + Protobuf parser, query/filter engine, aggregator, and CSV builder
 * for Token Analytics. Kept free of sidecar_sdk imports for standalone testing.
 */

import { computeStepCost, normalizePricingConfig } from './pricing.mjs';

const MAX_REASONABLE_DUR_MS = 30 * 60 * 1000;
const MIN_RATE_DUR_MS = 100;

const LEVEL_MAP = {
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'XHigh',
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX_ID_RE = /^[0-9a-f]{24,}$/i;

function getSqliteMod() {
  return typeof process.getBuiltinModule === 'function' ? process.getBuiltinModule('node:sqlite') : null;
}

/**
 * Decode flat Protobuf wire-format fields from a Buffer/Uint8Array without schema.
 * Returns array of [fieldNumber, wireType, value]:
 * - wt 0: varint as Number
 * - wt 1: fixed64 placeholder (8 bytes skipped)
 * - wt 2: Buffer subarray (length-delimited)
 * - wt 5: fixed32 placeholder (4 bytes skipped)
 */
export function decodeProtoFields(rawBuf) {
  if (!rawBuf || !rawBuf.length) return [];
  const buf = Buffer.isBuffer(rawBuf) ? rawBuf : Buffer.from(rawBuf);
  const fields = [];
  let i = 0;

  const readVarint = () => {
    let val = 0n;
    let shift = 0n;
    while (i < buf.length) {
      const b = buf[i++];
      val |= BigInt(b & 0x7f) << shift;
      if ((b & 0x80) === 0) {
        return Number(val <= BigInt(Number.MAX_SAFE_INTEGER) ? val : BigInt.asUintN(53, val));
      }
      shift += 7n;
      if (shift > 63n) return null;
    }
    return null;
  };

  while (i < buf.length) {
    const tag = readVarint();
    if (tag === null || tag <= 0) break;
    const fnum = tag >>> 3;
    const wt = tag & 7;
    if (fnum <= 0 || fnum > 100000) break;

    if (wt === 0) {
      const v = readVarint();
      if (v === null) break;
      fields.push([fnum, 0, v]);
    } else if (wt === 1) {
      if (i + 8 > buf.length) break;
      i += 8;
      fields.push([fnum, 1, null]);
    } else if (wt === 2) {
      const len = readVarint();
      if (len === null || len < 0 || i + len > buf.length) break;
      fields.push([fnum, 2, buf.subarray(i, i + len)]);
      i += len;
    } else if (wt === 5) {
      if (i + 4 > buf.length) break;
      i += 4;
      fields.push([fnum, 5, null]);
    } else {
      break;
    }
  }
  return fields;
}

function getField(fields, num, wt = null) {
  for (let i = 0; i < fields.length; i += 1) {
    if (fields[i][0] === num && (wt === null || fields[i][1] === wt)) {
      return fields[i][2];
    }
  }
  return undefined;
}

function hasField(fields, num) {
  for (let i = 0; i < fields.length; i += 1) {
    if (fields[i][0] === num) return true;
  }
  return false;
}

/**
 * Decode protobuf Timestamp { seconds: 1, nanos: 2 } into epoch ms.
 */
export function parseTimestampMs(subBuf) {
  if (!subBuf || !subBuf.length) return null;
  const fields = decodeProtoFields(subBuf);
  const sec = getField(fields, 1, 0);
  const nanos = getField(fields, 2, 0) || 0;
  if (!Number.isFinite(sec) || sec <= 0) return null;
  return sec * 1000 + Math.round(nanos / 1e6);
}

/**
 * Decode protobuf Duration { seconds: 1, nanos: 2 } into ms.
 */
export function parseDurationMs(subBuf) {
  if (!subBuf || !subBuf.length) return null;
  const fields = decodeProtoFields(subBuf);
  const hasSec = hasField(fields, 1);
  const hasNanos = hasField(fields, 2);
  if (!hasSec && !hasNanos) return null;
  const sec = getField(fields, 1, 0) || 0;
  const nanos = getField(fields, 2, 0) || 0;
  const ms = sec * 1000 + Math.round(nanos / 1e6);
  if (!Number.isFinite(ms) || ms < 0) return null;
  return ms;
}

/**
 * Normalize official model display string & fallback model code into model + thinking level.
 */
export function parseModelAndThinking(displayName, modelCode, modelEnum = null) {
  const rawDisplay = String(displayName || '').trim();
  const code = String(modelCode || '').trim();

  if (rawDisplay) {
    const m = rawDisplay.match(/^(.+?)\s*\(([^)]+)\)\s*$/);
    if (m) {
      const inner = m[2].trim();
      const norm = LEVEL_MAP[inner.toLowerCase()];
      if (norm) {
        return {
          modelDisplay: m[1].trim(),
          thinkingLevel: norm,
          thinkingKind: 'level',
          rawDisplayName: rawDisplay,
          modelCode: code,
        };
      }
      return {
        modelDisplay: rawDisplay,
        thinkingLevel: '编排自动',
        thinkingKind: 'orchestrator',
        rawDisplayName: rawDisplay,
        modelCode: code,
      };
    }
    return {
      modelDisplay: rawDisplay,
      thinkingLevel: '默认/无',
      thinkingKind: 'default',
      rawDisplayName: rawDisplay,
      modelCode: code,
    };
  }

  if (code) {
    const suffixMatch = code.match(/-(minimal|low|medium|high|xhigh)$/i);
    if (suffixMatch) {
      const norm = LEVEL_MAP[suffixMatch[1].toLowerCase()];
      return {
        modelDisplay: code.slice(0, suffixMatch.index).trim() || code,
        thinkingLevel: norm,
        thinkingKind: 'level',
        rawDisplayName: '',
        modelCode: code,
      };
    }
    return {
      modelDisplay: code,
      thinkingLevel: '默认/未知',
      thinkingKind: 'unknown',
      rawDisplayName: '',
      modelCode: code,
    };
  }

  return {
    modelDisplay: modelEnum ? `model#${modelEnum}` : '未知模型',
    thinkingLevel: '默认/未知',
    thinkingKind: 'unknown',
    rawDisplayName: '',
    modelCode: '',
  };
}

function cleanPromptText(rawText, maxLen = 44) {
  const text = String(rawText || '');
  if (!text.trim()) return '';
  const userReq = text.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  const body = (
    userReq
      ? userReq[1]
      : text
          .replace(/<CONTEXT_SUMMARY>[\s\S]*?<\/CONTEXT_SUMMARY>/gi, ' ')
          .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, ' ')
          .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/gi, ' ')
          .replace(/<[^>]+>/g, ' ')
  )
    .replace(/\s+/g, ' ')
    .trim();
  if (!body) return '';
  return body.length > maxLen ? `${body.slice(0, maxLen)}…` : body;
}

function looksLikeIdOrNoise(str) {
  const s = str.trim();
  if (!s) return true;
  if (UUID_RE.test(s) || HEX_ID_RE.test(s)) return true;
  if (/^\$[0-9a-f-]{8,}/i.test(s) || /^file:\/\//i.test(s)) return true;
  return false;
}

function extractUserTitleFromPayload(payloadBuf, fallbackId) {
  if (!payloadBuf || !payloadBuf.length) return fallbackId.slice(0, 8);
  const candidates = [];

  const scan = (buf, depth) => {
    if (depth > 3 || !buf || !buf.length) return;
    const fields = decodeProtoFields(buf);
    for (const [fn, wt, val] of fields) {
      if (wt !== 2 || !val || !val.length) continue;
      if (fn === 1 && val.length <= 8192) {
        const str = val.toString('utf8');
        if (!/[\x00-\x08\x0e-\x1f\ufffd]/.test(str) && !looksLikeIdOrNoise(str)) {
          const cleaned = cleanPromptText(str, 44);
          if (cleaned) candidates.push({ depth, fn, text: cleaned });
        }
      }
      if (val.length >= 2) {
        scan(val, depth + 1);
      }
    }
  };

  scan(Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(payloadBuf), 0);
  if (!candidates.length) return fallbackId.slice(0, 8);
  candidates.sort((a, b) => a.depth - b.depth);
  return candidates[0].text;
}

function parseWorkspaceUri(rawUri) {
  const uri = String(rawUri || '').trim();
  if (!uri) return { workspaceUri: '', workspaceName: '无工作区' };
  let fsPath = uri;
  try {
    if (uri.startsWith('file:///')) {
      fsPath = decodeURIComponent(uri.slice(8));
    }
  } catch {
    // Keep raw URI fallback if percent-decoding fails.
  }
  const clean = fsPath.replace(/[\\/]+$/, '');
  const parts = clean.split(/[\\/]/).filter(Boolean);
  const name = parts[parts.length - 1] || clean || '无工作区';
  return { workspaceUri: uri, workspaceName: name };
}

function extractWorkspaceInfo(blobData) {
  if (!blobData || !blobData.length) return { workspaceUri: '', workspaceName: '无工作区' };
  const top = decodeProtoFields(blobData);
  const wsBuf = getField(top, 1, 2);
  if (!wsBuf) return { workspaceUri: '', workspaceName: '无工作区' };
  const wsFields = decodeProtoFields(wsBuf);
  const uriBuf = getField(wsFields, 1, 2);
  return parseWorkspaceUri(uriBuf ? uriBuf.toString('utf8').trim() : '');
}

function detectTrajectorySource(f1Fields, defaultSource = 'desktop') {
  for (let i = 0; i < f1Fields.length; i += 1) {
    const [fn, wt, val] = f1Fields[i];
    if (fn === 20 && wt === 2 && val && val.length) {
      const s = val.toString('utf8');
      if (
        s.includes('trajectory_source')
        && !/CASCADE_CLIENT/i.test(s)
        && /(?:^|_)CLI(?:$|_)|HEADLESS/i.test(s)
      ) {
        return 'cli';
      }
    }
  }
  return defaultSource === 'cli' ? 'cli' : 'desktop';
}

function parseUsageFields(usageBuf) {
  if (!usageBuf || !usageBuf.length) return null;
  const fields = decodeProtoFields(usageBuf);
  if (!fields.length) return null;
  const hasThinking = hasField(fields, 9);
  const inputTokens = getField(fields, 2, 0) || 0;
  const outputTokens = getField(fields, 3, 0) || 0;
  const cacheReadTokens = getField(fields, 5, 0) || 0;
  const thinkingTokens = hasThinking ? (getField(fields, 9, 0) || 0) : null;
  const textOutputTokens = hasField(fields, 10)
    ? (getField(fields, 10, 0) || 0)
    : Math.max(0, outputTokens - (thinkingTokens || 0));
  const botIdBuf = getField(fields, 7, 2);
  const requestIdBuf = getField(fields, 11, 2);
  return {
    usageModelEnum: getField(fields, 1, 0) ?? null,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    thinkingTokens,
    textOutputTokens,
    botId: botIdBuf ? botIdBuf.toString('utf8').trim() : '',
    requestId: requestIdBuf ? requestIdBuf.toString('utf8').trim() : '',
  };
}

/**
 * Extract all step_type=15 planner response records and metadata from a conversation SQLite DB.
 */
export function extractConversationFromDb(dbPath, convId, subMeta = null, opts = {}) {
  const sqliteMod = getSqliteMod();
  const DatabaseSync = sqliteMod?.DatabaseSync;
  if (!DatabaseSync) {
    throw new Error('当前 Node 运行时不支持内置 node:sqlite');
  }

  const summaryMeta = opts?.summaryMeta || null;
  const defaultSource = opts?.defaultSource === 'cli' ? 'cli' : 'desktop';
  const dbBirthtimeMs = Number.isFinite(opts?.dbBirthtimeMs) ? opts.dbBirthtimeMs : 0;

  let db = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    try { db.exec('PRAGMA busy_timeout = 150'); } catch {}

    const trajRow = db.prepare('SELECT data FROM trajectory_metadata_blob LIMIT 1').get();
    let { workspaceUri, workspaceName } = extractWorkspaceInfo(trajRow?.data);
    if (workspaceName === '无工作区' && summaryMeta?.workspaceUri) {
      ({ workspaceUri, workspaceName } = parseWorkspaceUri(summaryMeta.workspaceUri));
    }

    const isSubagent = Boolean(subMeta || summaryMeta?.parentConversationId);
    const parentConversationId = subMeta?.parentId || summaryMeta?.parentConversationId || '';
    let convTitle = '';
    if (subMeta) {
      convTitle = String(subMeta.role || subMeta.typeName || summaryMeta?.title || `子代理 ${convId.slice(0, 8)}`).trim();
    } else if (summaryMeta?.title && String(summaryMeta.title).trim()) {
      convTitle = String(summaryMeta.title).trim();
    } else {
      const firstUser = db.prepare('SELECT step_payload FROM steps WHERE step_type = 14 ORDER BY idx ASC LIMIT 1').get();
      convTitle = extractUserTitleFromPayload(firstUser?.step_payload, convId);
    }

    const genMap = new Map();
    const enumHints = new Map();
    for (const gr of db.prepare('SELECT idx, data FROM gen_metadata').all()) {
      if (!gr?.data) continue;
      const top = decodeProtoFields(gr.data);
      const f1Buf = getField(top, 1, 2);
      if (!f1Buf) continue;
      const f1 = decodeProtoFields(f1Buf);
      const genModelEnum = getField(f1, 3, 0) ?? null;
      const modelCodeBuf = getField(f1, 19, 2);
      const displayBuf = getField(f1, 21, 2);
      const ttftBuf = getField(f1, 11, 2);
      const streamBuf = getField(f1, 12, 2);
      const fallbackUsageBuf = getField(f1, 4, 2) || null;
      const modelCode = modelCodeBuf ? modelCodeBuf.toString('utf8').trim() : '';
      const displayName = displayBuf ? displayBuf.toString('utf8').trim() : '';

      if (Number.isFinite(genModelEnum) && (displayName || modelCode)) {
        enumHints.set(genModelEnum, { displayName, modelCode });
      }

      const ttftMs = parseDurationMs(ttftBuf);
      const streamMs = parseDurationMs(streamBuf);
      genMap.set(gr.idx, {
        genModelEnum,
        modelCode,
        displayName,
        source: detectTrajectorySource(f1, defaultSource),
        ttftMs: ttftMs !== null && ttftMs <= MAX_REASONABLE_DUR_MS ? ttftMs : null,
        streamMs: streamMs !== null && streamMs <= MAX_REASONABLE_DUR_MS ? streamMs : null,
        fallbackUsageBuf,
      });
    }

    const steps = [];
    const rows = db.prepare('SELECT idx, status, metadata FROM steps WHERE step_type = 15 ORDER BY idx ASC').all();
    for (const r of rows) {
      if (!r?.metadata) continue;
      const sf = decodeProtoFields(r.metadata);
      const startedAtMs = parseTimestampMs(getField(sf, 1, 2));
      const firstTokenAtMs = parseTimestampMs(getField(sf, 6, 2));
      const completedAtMs = parseTimestampMs(getField(sf, 7, 2))
        || parseTimestampMs(getField(sf, 8, 2))
        || parseTimestampMs(getField(sf, 32, 2));

      const f20Buf = getField(sf, 20, 2);
      const f20 = f20Buf ? decodeProtoFields(f20Buf) : [];
      // Proto3 omits field 3 when genIdx === 0; default to 0 whenever f20 exists.
      const rawGenIdx = getField(f20, 3, 0);
      const genIdx = Number.isFinite(rawGenIdx) ? rawGenIdx : (f20Buf ? 0 : null);
      const gm = genIdx !== null ? (genMap.get(genIdx) || null) : null;

      const usage = parseUsageFields(getField(sf, 9, 2)) || parseUsageFields(gm?.fallbackUsageBuf);
      if (!usage) continue;

      const {
        inputTokens,
        outputTokens,
        cacheReadTokens,
        thinkingTokens,
        textOutputTokens,
        usageModelEnum,
        requestId,
        botId,
      } = usage;
      if (!startedAtMs && inputTokens === 0 && outputTokens === 0 && cacheReadTokens === 0) {
        continue;
      }

      const reqModelEnum = getField(sf, 11, 0) ?? usageModelEnum ?? gm?.genModelEnum ?? null;
      const modelMeta = parseModelAndThinking(gm?.displayName || '', gm?.modelCode || '', reqModelEnum);

      let ttftMs = gm?.ttftMs ?? null;
      if (ttftMs === null && startedAtMs && firstTokenAtMs && firstTokenAtMs >= startedAtMs) {
        const diff = firstTokenAtMs - startedAtMs;
        if (diff <= MAX_REASONABLE_DUR_MS) ttftMs = diff;
      }

      let streamMs = gm?.streamMs ?? null;
      if (streamMs === null && firstTokenAtMs && completedAtMs && completedAtMs >= firstTokenAtMs) {
        const diff = completedAtMs - firstTokenAtMs;
        if (diff <= MAX_REASONABLE_DUR_MS) streamMs = diff;
      }

      let totalDurationMs = null;
      if (startedAtMs && completedAtMs && completedAtMs > startedAtMs) {
        const diff = completedAtMs - startedAtMs;
        if (diff <= MAX_REASONABLE_DUR_MS) totalDurationMs = diff;
      }
      if (totalDurationMs === null && ttftMs !== null && streamMs !== null) {
        const sumDur = ttftMs + streamMs;
        if (sumDur > 0 && sumDur <= MAX_REASONABLE_DUR_MS) totalDurationMs = sumDur;
      }

      const totalInputTokens = inputTokens + cacheReadTokens;
      const totalTokens = inputTokens + cacheReadTokens + outputTokens;
      const netTokens = inputTokens + outputTokens;
      const cacheHitRatio = totalInputTokens > 0 ? Number((cacheReadTokens / totalInputTokens).toFixed(4)) : 0;

      const stepTokPerSec = totalDurationMs !== null && totalDurationMs >= MIN_RATE_DUR_MS && outputTokens > 0
        ? Number((outputTokens / (totalDurationMs / 1000)).toFixed(2))
        : null;
      const streamTokPerSec = streamMs !== null && streamMs >= MIN_RATE_DUR_MS && outputTokens > 0
        ? Number((outputTokens / (streamMs / 1000)).toFixed(2))
        : null;

      steps.push({
        id: `${convId}:${r.idx}`,
        conversationId: convId,
        convTitle,
        isSubagent,
        parentConversationId,
        source: gm?.source || defaultSource,
        workspaceUri,
        workspaceName,
        stepIndex: r.idx,
        status: r.status,
        startedAtMs: startedAtMs || completedAtMs || 0,
        completedAtMs: completedAtMs || startedAtMs || 0,
        requestId,
        botId,
        reqModelEnum,
        dbBirthtimeMs,
        modelDisplay: modelMeta.modelDisplay,
        modelCode: modelMeta.modelCode,
        rawDisplayName: modelMeta.rawDisplayName,
        thinkingLevel: modelMeta.thinkingLevel,
        thinkingKind: modelMeta.thinkingKind,
        totalTokens,
        totalInputTokens,
        inputTokens,
        cacheReadTokens,
        cacheHitRatio,
        outputTokens,
        thinkingTokens,
        textOutputTokens,
        netTokens,
        totalDurationMs,
        ttftMs,
        streamMs,
        stepTokPerSec,
        streamTokPerSec,
      });
    }

    return {
      convId,
      convTitle,
      isSubagent,
      workspaceName,
      stepCount: steps.length,
      steps,
      enumHints,
    };
  } finally {
    if (db) {
      try { db.close(); } catch {}
    }
  }
}

/**
 * Fill in any remaining model#xxxx entries using observed modelEnum -> displayName hints from other DBs.
 */
export function resolveUnknownModelEnums(steps, globalEnumMap) {
  if (!Array.isArray(steps) || !globalEnumMap || globalEnumMap.size === 0) return steps;
  for (let i = 0; i < steps.length; i += 1) {
    const s = steps[i];
    if (!s || !Number.isFinite(s.reqModelEnum)) continue;
    if (!String(s.modelDisplay || '').startsWith('model#') && s.modelDisplay !== '未知模型') continue;
    const hint = globalEnumMap.get(s.reqModelEnum);
    if (!hint) continue;
    const resolved = parseModelAndThinking(hint.displayName, hint.modelCode, s.reqModelEnum);
    s.modelDisplay = resolved.modelDisplay;
    s.modelCode = resolved.modelCode;
    s.rawDisplayName = resolved.rawDisplayName;
    s.thinkingLevel = resolved.thinkingLevel;
    s.thinkingKind = resolved.thinkingKind;
  }
  return steps;
}

function isBetterOwner(cand, cur) {
  if (!cand.isSubagent && cur.isSubagent) return true;
  if (cand.isSubagent && !cur.isSubagent) return false;
  if (cand.dbBirthtimeMs > 0 && cur.dbBirthtimeMs > 0 && Math.abs(cand.dbBirthtimeMs - cur.dbBirthtimeMs) > 1000) {
    return cand.dbBirthtimeMs < cur.dbBirthtimeMs;
  }
  if (cand.stepIndex !== cur.stepIndex) return cand.stepIndex < cur.stepIndex;
  return String(cand.conversationId || '').localeCompare(String(cur.conversationId || '')) < 0;
}

/**
 * Deduplicate forked conversation/Swarm steps that share an identical backend requestId/botId.
 */
export function deduplicateSteps(allSteps) {
  const list = Array.isArray(allSteps) ? allSteps : [];
  const winnerByKey = new Map();

  for (let i = 0; i < list.length; i += 1) {
    const s = list[i];
    const key = s?.requestId || s?.botId || '';
    if (!key) continue;
    const prevIdx = winnerByKey.get(key);
    if (prevIdx === undefined || isBetterOwner(s, list[prevIdx])) {
      winnerByKey.set(key, i);
    }
  }

  const deduped = [];
  let dedupedCount = 0;
  let dedupedTokens = 0;

  for (let i = 0; i < list.length; i += 1) {
    const s = list[i];
    const key = s?.requestId || s?.botId || '';
    if (!key || winnerByKey.get(key) === i) {
      deduped.push(s);
    } else {
      dedupedCount += 1;
      dedupedTokens += s.totalTokens || 0;
    }
  }

  return { steps: deduped, dedupedCount, dedupedTokens };
}

function createAcc() {
  return {
    stepCount: 0,
    convs: new Set(),
    totalTokens: 0,
    totalInputTokens: 0,
    totalUncachedInputTokens: 0,
    totalCacheReadTokens: 0,
    totalOutputTokens: 0,
    totalNetTokens: 0,
    totalThinkingTokens: 0,
    thinkingStepsCount: 0,
    totalDurationMs: 0,
    timedStepCount: 0,
    stepTimedOut: 0,
    stepTimedDurMs: 0,
    totalStreamMs: 0,
    streamTimedOut: 0,
    streamTimedDurMs: 0,
    totalTtftMs: 0,
    ttftStepCount: 0,
    totalCostUsd: 0,
    inputCostUsd: 0,
    cacheCostUsd: 0,
    outputCostUsd: 0,
    savedCostUsd: 0,
  };
}

function accumulateStep(acc, s, cost = null) {
  acc.stepCount += 1;
  acc.convs.add(s.conversationId);
  acc.totalTokens += s.totalTokens;
  acc.totalInputTokens += s.totalInputTokens;
  acc.totalUncachedInputTokens += s.inputTokens;
  acc.totalCacheReadTokens += s.cacheReadTokens;
  acc.totalOutputTokens += s.outputTokens;
  acc.totalNetTokens += s.netTokens;

  if (cost) {
    acc.totalCostUsd += cost.totalUsd || 0;
    acc.inputCostUsd += cost.inputUsd || 0;
    acc.cacheCostUsd += cost.cacheUsd || 0;
    acc.outputCostUsd += cost.outputUsd || 0;
    acc.savedCostUsd += cost.savedUsd || 0;
  }

  if (Number.isFinite(s.thinkingTokens)) {
    acc.totalThinkingTokens += s.thinkingTokens;
    acc.thinkingStepsCount += 1;
  }
  if (Number.isFinite(s.totalDurationMs) && s.totalDurationMs > 0) {
    acc.totalDurationMs += s.totalDurationMs;
    acc.timedStepCount += 1;
    if (s.totalDurationMs >= MIN_RATE_DUR_MS && s.outputTokens > 0) {
      acc.stepTimedOut += s.outputTokens;
      acc.stepTimedDurMs += s.totalDurationMs;
    }
  }
  if (Number.isFinite(s.streamMs) && s.streamMs >= MIN_RATE_DUR_MS) {
    acc.totalStreamMs += s.streamMs;
    if (s.outputTokens > 0) {
      acc.streamTimedOut += s.outputTokens;
      acc.streamTimedDurMs += s.streamMs;
    }
  }
  if (Number.isFinite(s.ttftMs) && s.ttftMs >= 0) {
    acc.totalTtftMs += s.ttftMs;
    acc.ttftStepCount += 1;
  }
}

function roundCost(n) {
  return Number((Number.isFinite(n) ? n : 0).toFixed(6));
}

function finalizeAcc(acc) {
  const cacheHitRatio = acc.totalInputTokens > 0
    ? Number((acc.totalCacheReadTokens / acc.totalInputTokens).toFixed(4))
    : 0;
  const weightedStepTokPerSec = acc.stepTimedDurMs > 0
    ? Number((acc.stepTimedOut / (acc.stepTimedDurMs / 1000)).toFixed(1))
    : null;
  const weightedStreamTokPerSec = acc.streamTimedDurMs > 0
    ? Number((acc.streamTimedOut / (acc.streamTimedDurMs / 1000)).toFixed(1))
    : null;

  return {
    stepCount: acc.stepCount,
    conversationCount: acc.convs.size,
    totalTokens: acc.totalTokens,
    totalInputTokens: acc.totalInputTokens,
    totalUncachedInputTokens: acc.totalUncachedInputTokens,
    totalCacheReadTokens: acc.totalCacheReadTokens,
    totalOutputTokens: acc.totalOutputTokens,
    totalNetTokens: acc.totalNetTokens,
    totalThinkingTokens: acc.totalThinkingTokens,
    thinkingStepsCount: acc.thinkingStepsCount,
    cacheHitRatio,
    avgTokensPerStep: acc.stepCount > 0 ? Math.round(acc.totalTokens / acc.stepCount) : 0,
    avgOutputPerStep: acc.stepCount > 0 ? Math.round(acc.totalOutputTokens / acc.stepCount) : 0,
    totalDurationMs: acc.totalDurationMs,
    totalStreamMs: acc.totalStreamMs,
    timedStepCount: acc.timedStepCount,
    avgDurationMs: acc.timedStepCount > 0 ? Math.round(acc.totalDurationMs / acc.timedStepCount) : null,
    avgTtftMs: acc.ttftStepCount > 0 ? Math.round(acc.totalTtftMs / acc.ttftStepCount) : null,
    ttftStepCount: acc.ttftStepCount,
    weightedStepTokPerSec,
    weightedStreamTokPerSec,
    totalCostUsd: roundCost(acc.totalCostUsd),
    inputCostUsd: roundCost(acc.inputCostUsd),
    cacheCostUsd: roundCost(acc.cacheCostUsd),
    outputCostUsd: roundCost(acc.outputCostUsd),
    savedCostUsd: roundCost(acc.savedCostUsd),
  };
}

function sortedCountList(map, currentSelected = '') {
  const list = [...map.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
  if (currentSelected && !map.has(currentSelected)) {
    list.unshift({ value: currentSelected, count: 0 });
  }
  return list;
}

/**
 * Filter, summarize, group (model/project/session), sort, and paginate extracted step rows.
 */
export function queryAnalytics(allSteps, query = {}, pricingConfigInput = null) {
  const rows = Array.isArray(allSteps) ? allSteps : [];
  const pricingConfig = normalizePricingConfig(pricingConfigInput);

  const fromMs = query.fromMs !== undefined && query.fromMs !== '' && query.fromMs !== null ? Number(query.fromMs) : null;
  const toMs = query.toMs !== undefined && query.toMs !== '' && query.toMs !== null ? Number(query.toMs) : null;
  const scope = query.scope === 'main' || query.scope === 'subagent' ? query.scope : 'all';
  const sourceFilter = query.source === 'desktop' || query.source === 'cli' ? query.source : 'all';
  const modelFilter = String(query.model || '').trim();
  const thinkingFilter = String(query.thinkingLevel || '').trim();
  const workspaceFilter = String(query.workspace || '').trim();
  const convFilter = String(query.conversationId || '').trim();
  const search = String(query.q || '').trim().toLowerCase();
  const speedMode = query.speedMode === 'stream' ? 'stream' : 'step';
  const sortBy = String(query.sortBy || 'time').trim();
  const sortDir = query.sortDir === 'asc' ? 'asc' : 'desc';
  const skipPagination = Boolean(query.skipPagination);

  let rawPage = Number(query.page || 1);
  if (!Number.isFinite(rawPage) || rawPage < 1) rawPage = 1;
  let pageSize = Number(query.pageSize || 20);
  if (!Number.isFinite(pageSize)) pageSize = 20;
  pageSize = Math.max(20, Math.min(500, Math.round(pageSize)));

  let minTimeMs = null;
  let maxTimeMs = null;
  for (const s of rows) {
    if (s.startedAtMs > 0) {
      if (minTimeMs === null || s.startedAtMs < minTimeMs) minTimeMs = s.startedAtMs;
      if (maxTimeMs === null || s.startedAtMs > maxTimeMs) maxTimeMs = s.startedAtMs;
    }
  }

  const sourceCounts = { desktop: 0, cli: 0 };
  const modelCounts = new Map();
  const levelCounts = new Map();
  const workspaceCounts = new Map();
  const convFacetMap = new Map();
  const matched = [];
  const summaryAcc = createAcc();
  const groupAccMap = new Map();
  const projectAccMap = new Map();
  const sessionAccMap = new Map();

  for (const s of rows) {
    if (Number.isFinite(fromMs) && s.startedAtMs < fromMs) continue;
    if (Number.isFinite(toMs) && s.startedAtMs > toMs) continue;
    if (scope === 'main' && s.isSubagent) continue;
    if (scope === 'subagent' && !s.isSubagent) continue;

    const srcKey = s.source === 'cli' ? 'cli' : 'desktop';
    sourceCounts[srcKey] += 1;
    if (sourceFilter !== 'all' && srcKey !== sourceFilter) continue;

    modelCounts.set(s.modelDisplay, (modelCounts.get(s.modelDisplay) || 0) + 1);
    levelCounts.set(s.thinkingLevel, (levelCounts.get(s.thinkingLevel) || 0) + 1);
    workspaceCounts.set(s.workspaceName, (workspaceCounts.get(s.workspaceName) || 0) + 1);

    const stepCost = computeStepCost(s, pricingConfig);

    if (!workspaceFilter || s.workspaceName === workspaceFilter) {
      let cf = convFacetMap.get(s.conversationId);
      if (!cf) {
        cf = {
          conversationId: s.conversationId,
          convTitle: s.convTitle,
          workspaceName: s.workspaceName,
          isSubagent: s.isSubagent,
          source: srcKey,
          count: 0,
          totalTokens: 0,
          totalCostUsd: 0,
          lastMs: 0,
        };
        convFacetMap.set(s.conversationId, cf);
      }
      cf.count += 1;
      cf.totalTokens += s.totalTokens;
      cf.totalCostUsd = roundCost(cf.totalCostUsd + stepCost.totalUsd);
      if (s.startedAtMs > cf.lastMs) cf.lastMs = s.startedAtMs;
    }

    if (modelFilter && s.modelDisplay !== modelFilter) continue;
    if (thinkingFilter && s.thinkingLevel !== thinkingFilter) continue;
    if (workspaceFilter && s.workspaceName !== workspaceFilter) continue;
    if (convFilter && s.conversationId !== convFilter) continue;
    if (search) {
      const hay = `${s.convTitle} ${s.conversationId} ${s.modelDisplay} ${s.modelCode} ${s.workspaceName} ${srcKey}`.toLowerCase();
      if (!hay.includes(search)) continue;
    }

    const enriched = {
      ...s,
      source: srcKey,
      costUsd: roundCost(stepCost.totalUsd),
      inputCostUsd: roundCost(stepCost.inputUsd),
      cacheCostUsd: roundCost(stepCost.cacheUsd),
      outputCostUsd: roundCost(stepCost.outputUsd),
      savedCostUsd: roundCost(stepCost.savedUsd),
      isLongContext: stepCost.isLongContext,
    };

    matched.push(enriched);
    accumulateStep(summaryAcc, enriched, stepCost);

    const gk = `${s.modelDisplay}\0${s.thinkingLevel}`;
    let g = groupAccMap.get(gk);
    if (!g) {
      g = {
        modelDisplay: s.modelDisplay,
        thinkingLevel: s.thinkingLevel,
        thinkingKind: s.thinkingKind,
        modelCodes: new Set(),
        acc: createAcc(),
      };
      groupAccMap.set(gk, g);
    }
    if (s.modelCode) g.modelCodes.add(s.modelCode);
    accumulateStep(g.acc, enriched, stepCost);

    let pg = projectAccMap.get(s.workspaceName);
    if (!pg) {
      pg = {
        workspaceName: s.workspaceName,
        workspaceUri: s.workspaceUri,
        sources: new Set(),
        lastMs: 0,
        acc: createAcc(),
      };
      projectAccMap.set(s.workspaceName, pg);
    }
    pg.sources.add(srcKey);
    if (!pg.workspaceUri && s.workspaceUri) pg.workspaceUri = s.workspaceUri;
    if (s.startedAtMs > pg.lastMs) pg.lastMs = s.startedAtMs;
    accumulateStep(pg.acc, enriched, stepCost);

    let sg = sessionAccMap.get(s.conversationId);
    if (!sg) {
      sg = {
        conversationId: s.conversationId,
        convTitle: s.convTitle,
        workspaceName: s.workspaceName,
        workspaceUri: s.workspaceUri,
        isSubagent: s.isSubagent,
        source: srcKey,
        models: new Set(),
        firstMs: s.startedAtMs || 0,
        lastMs: s.startedAtMs || 0,
        acc: createAcc(),
      };
      sessionAccMap.set(s.conversationId, sg);
    }
    if (s.modelDisplay) sg.models.add(s.modelDisplay);
    if (s.startedAtMs > 0 && (sg.firstMs === 0 || s.startedAtMs < sg.firstMs)) sg.firstMs = s.startedAtMs;
    if (s.startedAtMs > sg.lastMs) sg.lastMs = s.startedAtMs;
    accumulateStep(sg.acc, enriched, stepCost);
  }

  const byModelLevel = [...groupAccMap.values()]
    .map((g) => ({
      modelDisplay: g.modelDisplay,
      thinkingLevel: g.thinkingLevel,
      thinkingKind: g.thinkingKind,
      modelCodes: [...g.modelCodes],
      ...finalizeAcc(g.acc),
    }))
    .sort((a, b) => b.totalTokens - a.totalTokens || b.stepCount - a.stepCount);

  const byProject = [...projectAccMap.values()]
    .map((pg) => ({
      workspaceName: pg.workspaceName,
      workspaceUri: pg.workspaceUri,
      sources: [...pg.sources],
      lastMs: pg.lastMs,
      ...finalizeAcc(pg.acc),
    }))
    .sort((a, b) => b.totalCostUsd - a.totalCostUsd || b.totalTokens - a.totalTokens);

  const bySessionAll = [...sessionAccMap.values()]
    .map((sg) => ({
      conversationId: sg.conversationId,
      convTitle: sg.convTitle,
      workspaceName: sg.workspaceName,
      workspaceUri: sg.workspaceUri,
      isSubagent: sg.isSubagent,
      source: sg.source,
      models: [...sg.models],
      firstMs: sg.firstMs,
      lastMs: sg.lastMs,
      ...finalizeAcc(sg.acc),
    }))
    .sort((a, b) => b.lastMs - a.lastMs || b.totalCostUsd - a.totalCostUsd);

  const dirMul = sortDir === 'asc' ? 1 : -1;
  const pickSortVal = (s) => {
    switch (sortBy) {
      case 'totalTokens': return s.totalTokens;
      case 'cost': return s.costUsd;
      case 'inputTokens': return s.inputTokens;
      case 'cacheReadTokens': return s.cacheReadTokens;
      case 'cacheHitRatio': return s.cacheHitRatio;
      case 'outputTokens': return s.outputTokens;
      case 'thinkingTokens': return s.thinkingTokens;
      case 'duration': return speedMode === 'stream' ? s.streamMs : s.totalDurationMs;
      case 'ttft': return s.ttftMs;
      case 'tokPerSec': return speedMode === 'stream' ? s.streamTokPerSec : s.stepTokPerSec;
      case 'model': return `${s.modelDisplay} ${s.thinkingLevel}`;
      case 'time':
      default:
        return s.startedAtMs;
    }
  };

  matched.sort((a, b) => {
    const va = pickSortVal(a);
    const vb = pickSortVal(b);
    const aNull = va === null || va === undefined || (typeof va === 'number' && !Number.isFinite(va));
    const bNull = vb === null || vb === undefined || (typeof vb === 'number' && !Number.isFinite(vb));
    if (aNull && bNull) return (b.startedAtMs - a.startedAtMs) || (b.stepIndex - a.stepIndex);
    if (aNull) return 1;
    if (bNull) return -1;
    if (typeof va === 'string' && typeof vb === 'string') {
      const cmp = va.localeCompare(vb);
      return cmp !== 0 ? cmp * dirMul : (b.startedAtMs - a.startedAtMs);
    }
    const diff = va - vb;
    if (diff !== 0) return diff * dirMul;
    return (b.startedAtMs - a.startedAtMs) || (b.stepIndex - a.stepIndex);
  });

  const totalRows = matched.length;
  const totalPages = Math.max(1, Math.ceil(totalRows / pageSize));
  const page = Math.min(rawPage, totalPages);
  const start = (page - 1) * pageSize;
  const pageRows = skipPagination ? matched : matched.slice(start, start + pageSize);

  const conversations = [...convFacetMap.values()]
    .sort((a, b) => b.lastMs - a.lastMs)
    .slice(0, 300);

  return {
    summary: finalizeAcc(summaryAcc),
    byModelLevel,
    byProject,
    bySession: bySessionAll.slice(0, 250),
    totalSessionsMatched: bySessionAll.length,
    facets: {
      minTimeMs,
      maxTimeMs,
      sources: sourceCounts,
      models: sortedCountList(modelCounts, modelFilter),
      thinkingLevels: sortedCountList(levelCounts, thinkingFilter),
      workspaces: sortedCountList(workspaceCounts, workspaceFilter),
      conversations,
    },
    pagination: {
      page,
      pageSize,
      totalRows,
      totalPages,
    },
    rows: pageRows,
    allMatchedCount: totalRows,
  };
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function fmtLocalIsoDateTime(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function csvCell(val) {
  if (val === null || val === undefined) return '';
  let str = String(val);
  if (/^[=+\-@]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Serialize matched steps into UTF-8 BOM RFC-4180 CSV with Excel formula-injection protection.
 */
export function buildStepsCsv(rows, pricingConfigInput = null) {
  const pricingConfig = normalizePricingConfig(pricingConfigInput);
  const header = [
    '时间',
    '来源',
    '会话ID',
    '会话标题',
    '会话类型',
    '工作区',
    '步骤#',
    '使用模型',
    '底层模型',
    '思考等级',
    '总Token',
    '新增输入',
    '缓存读取',
    '缓存命中率(%)',
    '总输出',
    '思考Token',
    '预估费用(USD)',
    '缓存节省(USD)',
    '总耗时(s)',
    '首字延迟TTFT(s)',
    '流式耗时(s)',
    '步均tok/s',
    '流式tok/s',
  ].join(',');

  const lines = [header];
  for (const r of Array.isArray(rows) ? rows : []) {
    const cost = Number.isFinite(r.costUsd)
      ? { totalUsd: r.costUsd, savedUsd: r.savedCostUsd || 0 }
      : computeStepCost(r, pricingConfig);
    const line = [
      csvCell(fmtLocalIsoDateTime(r.startedAtMs)),
      csvCell(r.source === 'cli' ? 'Antigravity CLI' : 'Antigravity Desktop'),
      csvCell(r.conversationId),
      csvCell(r.convTitle),
      csvCell(r.isSubagent ? '子代理/Swarm' : '主会话'),
      csvCell(r.workspaceName),
      csvCell(r.stepIndex),
      csvCell(r.modelDisplay),
      csvCell(r.modelCode),
      csvCell(r.thinkingLevel),
      csvCell(r.totalTokens),
      csvCell(r.inputTokens),
      csvCell(r.cacheReadTokens),
      csvCell((r.cacheHitRatio * 100).toFixed(1)),
      csvCell(r.outputTokens),
      csvCell(Number.isFinite(r.thinkingTokens) ? r.thinkingTokens : ''),
      csvCell(cost.totalUsd.toFixed(6)),
      csvCell(cost.savedUsd.toFixed(6)),
      csvCell(Number.isFinite(r.totalDurationMs) ? (r.totalDurationMs / 1000).toFixed(2) : ''),
      csvCell(Number.isFinite(r.ttftMs) ? (r.ttftMs / 1000).toFixed(2) : ''),
      csvCell(Number.isFinite(r.streamMs) ? (r.streamMs / 1000).toFixed(2) : ''),
      csvCell(Number.isFinite(r.stepTokPerSec) ? r.stepTokPerSec.toFixed(1) : ''),
      csvCell(Number.isFinite(r.streamTokPerSec) ? r.streamTokPerSec.toFixed(1) : ''),
    ].join(',');
    lines.push(line);
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}
