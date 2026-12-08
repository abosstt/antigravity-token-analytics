/**
 * Pure API pricing, currency conversion, and public price-table sync engine
 * for Token Analytics. Supports per-model base rates, >200k long-context
 * tiering, cache savings calculation, and manual LiteLLM catalog sync.
 */

export const LONG_CONTEXT_THRESHOLD = 200_000;

export const LITELLM_PRICING_URLS = [
  {
    label: 'LiteLLM (GitHub)',
    url: 'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json',
  },
  {
    label: 'LiteLLM (jsDelivr)',
    url: 'https://cdn.jsdelivr.net/gh/BerriAI/litellm@main/model_prices_and_context_window.json',
  },
];

export const DEFAULT_MODEL_RATES = [
  {
    id: 'gemini-4-neon',
    label: 'Gemini 4 Neon / Pro',
    matchPattern: 'gemini[-_\\s]?4[-_\\s]?neon|orchestrator\\s*\\(neon\\)|gemini[-_\\s]?pro|m532|m535|m537',
    input: 3.0,
    cacheRead: 0.15,
    output: 15.0,
  },
  {
    id: 'gemini-4-carbon',
    label: 'Gemini 4 Carbon / Argon',
    matchPattern: 'gemini[-_\\s]?4[-_\\s]?(carbon|argon)|orchestrator\\s*\\(carbon\\)|m667|m670|m668|m681|m427|m419|m438',
    input: 4.0,
    cacheRead: 0.20,
    output: 20.0,
  },
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen / Flash',
    matchPattern: 'gemini[-_\\s]?4[-_\\s]?hydrogen|gemini[-_\\s]?3\\.8[-_\\s]?flash|gemini[-_\\s]?flash|m525|m528|m530|m669|m318|m320',
    input: 1.5,
    cacheRead: 0.075,
    output: 7.5,
  },
  {
    id: 'claude-opus',
    label: 'Claude Opus',
    matchPattern: 'claude[-_\\s]?opus|m402|m403|m400',
    input: 4.0,
    cacheRead: 0.20,
    output: 20.0,
  },
  {
    id: 'claude-sonnet',
    label: 'Claude Sonnet',
    matchPattern: 'claude[-_\\s]?sonnet',
    input: 2.0,
    cacheRead: 0.10,
    output: 10.0,
  },
  {
    id: 'gpt-oss',
    label: 'GPT-OSS 120B',
    matchPattern: 'gpt[-_\\s]?oss|m342',
    input: 0.15,
    cacheRead: 0.015,
    output: 0.60,
  },
  {
    id: 'default',
    label: '其他模型 (兜底默认)',
    matchPattern: '.*',
    input: 1.00,
    cacheRead: 0.10,
    output: 6.00,
    isFallback: true,
  },
];

export const DEFAULT_PRICING_CONFIG = {
  currency: 'USD',
  fxRate: 7.25,
  enableLongContextTier: true,
  syncedAtMs: null,
  syncSource: '',
  models: DEFAULT_MODEL_RATES.map((m) => ({ ...m })),
  syncedCatalog: {},
};

function toNonNegNum(val, fallback) {
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

const regexCache = new Map();
function compileRuleRegex(pattern) {
  const key = String(pattern || '.*');
  if (regexCache.has(key)) return regexCache.get(key);
  let re;
  try {
    re = new RegExp(key, 'i');
  } catch {
    re = /.*/i;
  }
  regexCache.set(key, re);
  return re;
}

function sanitizeSyncedCatalog(rawCatalog) {
  if (!rawCatalog || typeof rawCatalog !== 'object' || Array.isArray(rawCatalog)) return {};
  const out = {};
  let count = 0;
  for (const [k, v] of Object.entries(rawCatalog)) {
    if (count >= 600) break;
    if (!v || typeof v !== 'object') continue;
    const key = String(k || '').trim().toLowerCase();
    if (!key) continue;
    const input = Number(v.input);
    const cacheRead = Number(v.cacheRead);
    const output = Number(v.output);
    if (!Number.isFinite(input) || input < 0 || !Number.isFinite(output) || output < 0) continue;
    const entry = {
      input,
      cacheRead: Number.isFinite(cacheRead) && cacheRead >= 0 ? cacheRead : Number((input * 0.1).toFixed(4)),
      output,
      upstreamKey: String(v.upstreamKey || key).trim(),
    };
    if (Number.isFinite(Number(v.longInput)) && Number(v.longInput) >= 0 && Number.isFinite(Number(v.longOutput))) {
      entry.longInput = Number(v.longInput);
      entry.longCacheRead = Number.isFinite(Number(v.longCacheRead)) && Number(v.longCacheRead) >= 0
        ? Number(v.longCacheRead)
        : Number((entry.longInput * 0.1).toFixed(4));
      entry.longOutput = Number(v.longOutput);
    }
    out[key] = entry;
    count += 1;
  }
  return out;
}

/**
 * Normalize raw/persisted pricing config against defaults safely.
 */
export function normalizePricingConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const currency = src.currency === 'CNY' ? 'CNY' : 'USD';
  const rawFx = Number(src.fxRate);
  const fxRate = Number.isFinite(rawFx) && rawFx > 0 && rawFx < 1000 ? Number(rawFx.toFixed(4)) : DEFAULT_PRICING_CONFIG.fxRate;
  const enableLongContextTier = src.enableLongContextTier !== undefined ? Boolean(src.enableLongContextTier) : true;
  const rawSyncedAt = Number(src.syncedAtMs);
  const syncedAtMs = Number.isFinite(rawSyncedAt) && rawSyncedAt > 0 ? rawSyncedAt : null;
  const syncSource = typeof src.syncSource === 'string' ? src.syncSource.trim() : '';

  const incomingById = new Map();
  if (Array.isArray(src.models)) {
    for (const item of src.models) {
      if (item && typeof item === 'object' && item.id) {
        incomingById.set(String(item.id), item);
      }
    }
  }

  const models = DEFAULT_MODEL_RATES.map((def) => {
    const custom = incomingById.get(def.id);
    const merged = {
      id: def.id,
      label: def.label,
      matchPattern: def.matchPattern,
      input: custom ? toNonNegNum(custom.input, def.input) : def.input,
      cacheRead: custom ? toNonNegNum(custom.cacheRead, def.cacheRead) : def.cacheRead,
      output: custom ? toNonNegNum(custom.output, def.output) : def.output,
    };
    if (custom?.upstreamModel) {
      merged.upstreamModel = String(custom.upstreamModel).trim();
    }
    if (Number.isFinite(def.longInput) || Number.isFinite(Number(custom?.longInput))) {
      const li = custom ? Number(custom.longInput) : def.longInput;
      const lcr = custom ? Number(custom.longCacheRead) : def.longCacheRead;
      const lo = custom ? Number(custom.longOutput) : def.longOutput;
      if (Number.isFinite(li) && li >= 0 && Number.isFinite(lo) && lo >= 0) {
        merged.longInput = li;
        merged.longCacheRead = Number.isFinite(lcr) && lcr >= 0 ? lcr : Number((li * 0.1).toFixed(4));
        merged.longOutput = lo;
      }
    }
    if (def.isFallback) merged.isFallback = true;
    return merged;
  });

  return {
    currency,
    fxRate,
    enableLongContextTier,
    syncedAtMs,
    syncSource,
    models,
    syncedCatalog: sanitizeSyncedCatalog(src.syncedCatalog),
  };
}

function perTokenToPerM(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Number((n * 1_000_000).toFixed(4));
}

function extractRateFromEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const input = perTokenToPerM(entry.input_cost_per_token);
  const output = perTokenToPerM(entry.output_cost_per_token);
  if (input === null || output === null) return null;

  const explicitCache = perTokenToPerM(entry.cache_read_input_token_cost);
  const cacheRead = explicitCache !== null ? explicitCache : Number((input * 0.1).toFixed(4));

  const longInput = perTokenToPerM(entry.input_cost_per_token_above_200k_tokens);
  const longOutput = perTokenToPerM(entry.output_cost_per_token_above_200k_tokens);
  const explicitLongCache = perTokenToPerM(entry.cache_read_input_token_cost_above_200k_tokens);

  const res = {
    input,
    cacheRead,
    output,
    hasExplicitCache: explicitCache !== null,
  };
  if (longInput !== null && longOutput !== null) {
    res.longInput = longInput;
    res.longCacheRead = explicitLongCache !== null ? explicitLongCache : Number((longInput * 0.1).toFixed(4));
    res.longOutput = longOutput;
  }
  return res;
}

function parseVersionTuple(key) {
  const clean = String(key || '').replace(/^[^/]+\//, '');
  const nums = clean.match(/\d+/g);
  if (!nums) return [0];
  return nums.map((x) => {
    const n = Number(x);
    // Ignore YYYYMMDD date stamps (> 20200000) when comparing model version numbers.
    return n >= 20200000 ? 0 : n;
  });
}

function compareVersionsDesc(a, b) {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const da = a[i] || 0;
    const db = b[i] || 0;
    if (da !== db) return db - da;
  }
  return 0;
}

function pickLatestModel(rawJson, includeRe, excludeRe = /tts|image|audio|realtime|live|lite|customtools|embedding|vision|search|transcribe/i) {
  const candidates = [];
  for (const [key, entry] of Object.entries(rawJson || {})) {
    if (!includeRe.test(key) || (excludeRe && excludeRe.test(key))) continue;
    const rate = extractRateFromEntry(entry);
    if (!rate) continue;
    candidates.push({
      key,
      rate,
      ver: parseVersionTuple(key),
      hasSlash: key.includes('/') ? 1 : 0,
      hasDate: /\d{8}/.test(key) ? 1 : 0,
    });
  }
  if (!candidates.length) return null;

  candidates.sort((a, b) => {
    const vc = compareVersionsDesc(a.ver, b.ver);
    if (vc !== 0) return vc;
    if (a.rate.hasExplicitCache !== b.rate.hasExplicitCache) {
      return a.rate.hasExplicitCache ? -1 : 1;
    }
    if (a.hasDate !== b.hasDate) return a.hasDate - b.hasDate;
    if (a.hasSlash !== b.hasSlash) return a.hasSlash - b.hasSlash;
    return a.key.length - b.key.length;
  });

  return candidates[0];
}

const FAMILY_SYNC_MATCHERS = {
  'gemini-4-neon': (raw) => pickLatestModel(raw, /^(gemini\/)?gemini-\d+(?:\.\d+)?-neon$/i)
    || pickLatestModel(raw, /^(vertex_ai\/)?gemini-\d+(?:\.\d+)?-neon$/i)
    || pickLatestModel(raw, /^(gemini\/)?gemini-\d+(?:\.\d+)?-pro(?:$|-preview)/i),
  'gemini-4-carbon': (raw) => pickLatestModel(raw, /^(gemini\/)?gemini-\d+(?:\.\d+)?-carbon$/i)
    || pickLatestModel(raw, /^(vertex_ai\/)?gemini-\d+(?:\.\d+)?-(carbon|argon)$/i)
    || pickLatestModel(raw, /^(gemini\/)?gemini-\d+(?:\.\d+)?-pro(?:$|-preview)/i),
  'gemini-4-hydrogen': (raw) => pickLatestModel(raw, /^(gemini\/)?gemini-\d+(?:\.\d+)?-hydrogen$/i)
    || pickLatestModel(raw, /^(vertex_ai\/)?gemini-\d+(?:\.\d+)?-hydrogen$/i)
    || pickLatestModel(raw, /^(gemini\/)?gemini-\d+(?:\.\d+)?-flash(?:$|-preview)/i),
  'claude-opus': (raw) => pickLatestModel(raw, /^(anthropic\/)?claude-opus-\d+(?:[.-]\d+)?$/i),
  'claude-sonnet': (raw) => pickLatestModel(raw, /^(anthropic\/)?claude-sonnet-\d+(?:[.-]\d+)?$/i),
  'gpt-oss': (raw) => pickLatestModel(raw, /^(fireworks_ai\/|openai\/)?gpt-oss-120b$/i, /embed/i)
    || pickLatestModel(raw, /(?:^|\/)gpt-oss-120b$/i, /embed/i),
};

const CATALOG_KEY_RE = /^(?:(?:gemini|anthropic|openai|deepseek)\/)?(?:gemini-|claude-|gpt-|o[134]-|deepseek-)[a-z0-9._-]+$/i;
const CATALOG_EXCLUDE_RE = /tts|image|audio|realtime|embedding|whisper|dall-e|moderation|batch|transcribe/i;

/**
 * Sync local pricing rules & public model catalog from LiteLLM's pricing JSON.
 * Preserves user's currency, fxRate, and enableLongContextTier preferences.
 */
export function syncPricingFromLitellm(rawLitellmJson, currentConfig = DEFAULT_PRICING_CONFIG, syncSource = 'LiteLLM') {
  if (!rawLitellmJson || typeof rawLitellmJson !== 'object' || Array.isArray(rawLitellmJson)) {
    throw new Error('公开价表格式无效');
  }
  const base = normalizePricingConfig(currentConfig);
  const updatedModels = [];

  const nextModels = base.models.map((rule) => {
    const picker = FAMILY_SYNC_MATCHERS[rule.id];
    if (!picker) return { ...rule };
    const picked = picker(rawLitellmJson);
    if (!picked) return { ...rule };

    const next = {
      ...rule,
      input: picked.rate.input,
      cacheRead: picked.rate.cacheRead,
      output: picked.rate.output,
      upstreamModel: picked.key,
    };
    if (Number.isFinite(picked.rate.longInput) && Number.isFinite(picked.rate.longOutput)) {
      next.longInput = picked.rate.longInput;
      next.longCacheRead = picked.rate.longCacheRead;
      next.longOutput = picked.rate.longOutput;
    } else {
      delete next.longInput;
      delete next.longCacheRead;
      delete next.longOutput;
    }
    updatedModels.push({
      id: next.id,
      label: next.label,
      upstreamModel: next.upstreamModel,
      input: next.input,
      cacheRead: next.cacheRead,
      output: next.output,
    });
    return next;
  });

  // Build compact canonical public catalog for unseen future models.
  const catalogCandidates = new Map();
  for (const [key, entry] of Object.entries(rawLitellmJson)) {
    if (!CATALOG_KEY_RE.test(key) || CATALOG_EXCLUDE_RE.test(key)) continue;
    const rate = extractRateFromEntry(entry);
    if (!rate) continue;
    const canonical = key.replace(/^[^/]+\//, '').toLowerCase();
    const isPrefixed = key.includes('/');
    const prev = catalogCandidates.get(canonical);
    const shouldReplace = !prev
      || (!prev.hasExplicitCache && rate.hasExplicitCache)
      || (prev.hasExplicitCache === rate.hasExplicitCache && prev.isPrefixed && !isPrefixed);
    if (shouldReplace) {
      catalogCandidates.set(canonical, {
        ...rate,
        isPrefixed,
        upstreamKey: key,
      });
    }
  }

  const syncedCatalog = {};
  let catCount = 0;
  for (const [canonical, val] of catalogCandidates.entries()) {
    if (catCount >= 400) break;
    const item = {
      input: val.input,
      cacheRead: val.cacheRead,
      output: val.output,
      upstreamKey: val.upstreamKey,
    };
    if (Number.isFinite(val.longInput) && Number.isFinite(val.longOutput)) {
      item.longInput = val.longInput;
      item.longCacheRead = val.longCacheRead;
      item.longOutput = val.longOutput;
    }
    syncedCatalog[canonical] = item;
    catCount += 1;
  }

  const pricing = normalizePricingConfig({
    ...base,
    syncedAtMs: Date.now(),
    syncSource: String(syncSource || 'LiteLLM').trim(),
    models: nextModels,
    syncedCatalog,
  });

  return {
    pricing,
    updatedModels,
    catalogCount: catCount,
  };
}

function lookupCatalogRate(modelDisplay, modelCode, catalog) {
  if (!catalog || typeof catalog !== 'object') return null;
  const rawCands = [];
  for (const s of [modelCode, modelDisplay]) {
    const clean = String(s || '').trim().toLowerCase();
    if (!clean) continue;
    const slug = clean.replace(/\s+/g, '-');
    rawCands.push(slug);
    rawCands.push(slug.replace(/-(minimal|low|medium|high|xhigh|tiered|exp-[a-z0-9]+)$/i, ''));
    rawCands.push(slug.replace(/-(minimal|low|medium|high|xhigh)$/i, ''));
  }
  for (const cand of rawCands) {
    if (cand && catalog[cand]) {
      return { key: cand, entry: catalog[cand] };
    }
  }
  return null;
}

/**
 * Resolve effective $/1M rates for a given step's model & total input context size.
 */
export function resolveModelRate(modelDisplay, modelCode, totalInputTokens = 0, pricingConfig = DEFAULT_PRICING_CONFIG) {
  const cfg = pricingConfig?.models ? pricingConfig : DEFAULT_PRICING_CONFIG;
  const hay = `${modelDisplay || ''} ${modelCode || ''}`.trim();
  const models = Array.isArray(cfg.models) ? cfg.models : DEFAULT_MODEL_RATES;

  let matched = null;
  for (const rule of models) {
    if (rule.isFallback) continue;
    if (compileRuleRegex(rule.matchPattern).test(hay)) {
      matched = rule;
      break;
    }
  }

  if (!matched) {
    const catHit = lookupCatalogRate(modelDisplay, modelCode, cfg.syncedCatalog);
    if (catHit) {
      const e = catHit.entry;
      const useLong = Boolean(cfg.enableLongContextTier)
        && Number.isFinite(totalInputTokens)
        && totalInputTokens > LONG_CONTEXT_THRESHOLD
        && Number.isFinite(e.longInput);
      return {
        ruleId: `synced:${catHit.key}`,
        label: e.upstreamKey || catHit.key,
        input: useLong ? e.longInput : e.input,
        cacheRead: useLong ? (e.longCacheRead ?? e.cacheRead) : e.cacheRead,
        output: useLong ? (e.longOutput ?? e.output) : e.output,
        isLongContext: useLong,
        isFallback: false,
      };
    }
    matched = models.find((r) => r.isFallback) || DEFAULT_MODEL_RATES[DEFAULT_MODEL_RATES.length - 1];
  }

  const useLong = Boolean(cfg.enableLongContextTier)
    && Number.isFinite(totalInputTokens)
    && totalInputTokens > LONG_CONTEXT_THRESHOLD
    && Number.isFinite(matched.longInput);

  return {
    ruleId: matched.id,
    label: matched.label,
    input: useLong ? matched.longInput : matched.input,
    cacheRead: useLong ? (matched.longCacheRead ?? matched.cacheRead) : matched.cacheRead,
    output: useLong ? (matched.longOutput ?? matched.output) : matched.output,
    isLongContext: useLong,
    isFallback: Boolean(matched.isFallback),
  };
}

/**
 * Compute USD breakdown & cache savings for a single planner step.
 */
export function computeStepCost(step, pricingConfig = DEFAULT_PRICING_CONFIG) {
  const inTok = Math.max(0, Number(step?.inputTokens) || 0);
  const cacheTok = Math.max(0, Number(step?.cacheReadTokens) || 0);
  const outTok = Math.max(0, Number(step?.outputTokens) || 0);
  const totalIn = Number.isFinite(step?.totalInputTokens) ? step.totalInputTokens : (inTok + cacheTok);

  const rate = resolveModelRate(step?.modelDisplay, step?.modelCode, totalIn, pricingConfig);
  const inputUsd = (inTok / 1_000_000) * rate.input;
  const cacheUsd = (cacheTok / 1_000_000) * rate.cacheRead;
  const outputUsd = (outTok / 1_000_000) * rate.output;
  const totalUsd = inputUsd + cacheUsd + outputUsd;
  const savedUsd = (cacheTok / 1_000_000) * Math.max(0, rate.input - rate.cacheRead);

  return {
    inputUsd,
    cacheUsd,
    outputUsd,
    totalUsd,
    savedUsd,
    isLongContext: rate.isLongContext,
    rateRuleId: rate.ruleId,
    isFallbackRate: Boolean(rate.isFallback),
  };
}
