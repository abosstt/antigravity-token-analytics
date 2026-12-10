import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  addManualQuotaSnapshot,
  computeQuotaLedgerReport,
  createEmptyLedger,
  deleteManualQuotaSnapshot,
  loadQuotaLedger,
  parseQuotaPayload,
  saveQuotaLedger,
  upsertQuotaLedger,
} from './quota-ledger.mjs';
import { DEFAULT_PRICING_CONFIG } from './pricing.mjs';

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

test('parseQuotaPayload strips PII, parses planLabel, and normalizes windows', () => {
  const summary = {
    response: {
      groups: [
        {
          displayName: 'Gemini Models',
          description: 'Gemini pool',
          buckets: [
            {
              bucketId: 'gemini-weekly',
              displayName: 'Weekly Limit Remaining',
              window: 'weekly',
              remainingFraction: 0.25,
              resetTime: '2026-12-13T14:00:00Z',
            },
            {
              bucketId: 'gemini-5h',
              displayName: 'Five Hour Limit Remaining',
              window: '5h',
              remainingFraction: 0.9,
              resetTime: '2026-12-10T11:00:00Z',
            },
          ],
        },
        {
          displayName: 'Claude and GPT models',
          buckets: [
            {
              bucketId: '3p-weekly',
              window: 'weekly',
              remainingFraction: 1,
              resetTime: null,
            },
          ],
        },
      ],
    },
  };
  const status = {
    userStatus: {
      name: 'Sensitive Name',
      email: 'user@example.com',
      userTier: { id: 'g1-ultra-lite-tier', name: 'Google AI Ultra' },
    },
  };

  const out = parseQuotaPayload(summary, status);
  assert.equal(out.available, true);
  assert.equal(out.planLabel, 'Google AI Ultra (5x)');
  assert.equal(out.groups.length, 2);
  assert.equal(out.groups[0].poolKey, 'gemini');
  assert.equal(out.groups[0].buckets[0].window, '5h');
  assert.equal(out.groups[0].buckets[1].window, 'weekly');
  assert.equal(out.groups[0].buckets[1].remainingPct, 25);
  assert.equal(out.groups[1].poolKey, 'claude_gpt');
  assert.equal(out.groups[1].buckets[0].resetAtMs, null);
  assert.equal(JSON.stringify(out).includes('user@example.com'), false);
});

test('upsertQuotaLedger merges jitter within 2m, deduplicates <0.2% deltas, and splits new cycles', () => {
  const baseReset = Date.parse('2026-12-13T14:00:00Z');
  const t0 = baseReset - 3 * DAY_MS;

  const snap1 = {
    available: true,
    updatedAtMs: t0,
    planLabel: 'Google AI Ultra (5x)',
    groups: [
      {
        poolKey: 'gemini',
        displayName: 'Gemini Models',
        buckets: [
          {
            bucketId: 'gemini-weekly',
            window: 'weekly',
            remainingFraction: 0.7,
            resetAtMs: baseReset,
          },
        ],
      },
    ],
  };

  let res = upsertQuotaLedger(createEmptyLedger(), snap1, { nowMs: t0 });
  assert.equal(res.changed, true);
  assert.equal(res.ledger.cycles.length, 1);
  assert.equal(res.ledger.cycles[0].snapshots.length, 1);

  // Small delta (<0.2%) within 30m and 45s resetTime jitter -> should merge into same cycle and skip duplicate snapshot
  const snap2 = {
    ...snap1,
    updatedAtMs: t0 + 60_000,
    groups: [
      {
        poolKey: 'gemini',
        displayName: 'Gemini Models',
        buckets: [
          {
            bucketId: 'gemini-weekly',
            window: 'weekly',
            remainingFraction: 0.6992,
            resetAtMs: baseReset + 45_000,
          },
        ],
      },
    ],
  };
  res = upsertQuotaLedger(res.ledger, snap2, { nowMs: t0 + 60_000 });
  assert.equal(res.ledger.cycles.length, 1);
  assert.equal(res.ledger.cycles[0].snapshots.length, 1);

  // Meaningful delta (>=0.2%) -> appends second snapshot to same cycle
  const snap3 = {
    ...snap1,
    updatedAtMs: t0 + HOUR_MS,
    groups: [
      {
        poolKey: 'gemini',
        displayName: 'Gemini Models',
        buckets: [
          {
            bucketId: 'gemini-weekly',
            window: 'weekly',
            remainingFraction: 0.5,
            resetAtMs: baseReset,
          },
        ],
      },
    ],
  };
  res = upsertQuotaLedger(res.ledger, snap3, { nowMs: t0 + HOUR_MS });
  assert.equal(res.ledger.cycles.length, 1);
  assert.equal(res.ledger.cycles[0].snapshots.length, 2);

  // Next weekly reset (> 2m away) -> creates second cycle record
  const nextReset = baseReset + 7 * DAY_MS;
  const snap4 = {
    ...snap1,
    updatedAtMs: baseReset + HOUR_MS,
    groups: [
      {
        poolKey: 'gemini',
        displayName: 'Gemini Models',
        buckets: [
          {
            bucketId: 'gemini-weekly',
            window: 'weekly',
            remainingFraction: 0.8,
            resetAtMs: nextReset,
          },
        ],
      },
    ],
  };
  res = upsertQuotaLedger(res.ledger, snap4, { nowMs: baseReset + HOUR_MS });
  assert.equal(res.ledger.cycles.length, 2);
});

test('computeQuotaLedgerReport estimates full USD and tokens accurately, guards <1%, compares cycles, and aligns DB history', () => {
  // Using Gemini 4 Neon rates in DEFAULT_PRICING_CONFIG: input=$3/M, cache=$0.15/M, output=$15/M
  // Build one clean step costing exactly $30.00 (1M uncached input = $3, 1.8M output = $27)
  const reset2 = Date.parse('2026-12-13T14:00:00Z');
  const start2 = reset2 - 7 * DAY_MS;
  const reset1 = start2;
  const start1 = reset1 - 7 * DAY_MS;
  const reset0 = start1;
  const start0 = reset0 - 7 * DAY_MS;

  const makeStep = (ts, inputTok, outputTok, cacheTok = 0, model = 'Gemini 4 Neon') => ({
    startedAtMs: ts,
    modelDisplay: model,
    modelCode: '',
    inputTokens: inputTok,
    outputTokens: outputTok,
    cacheReadTokens: cacheTok,
    thinkingTokens: 0,
    totalTokens: inputTok + outputTok + cacheTok,
  });

  // Cycle 2 (active, 50% used by now): burn $30 * 5 steps = $150 -> estFullUsd = $300
  // Cycle 1 (archived, 80% used at snapshot): burn $30 * 8 steps = $240 -> estFullUsd = $300
  // Cycle 0 (DB only, no quota snapshot): burn $30 * 4 steps = $120 -> shareOfRefPoolPct = 40.0%
  const steps = [
    makeStep(start0 + DAY_MS, 1_000_000, 1_800_000),
    makeStep(start0 + 2 * DAY_MS, 1_000_000, 1_800_000),
    makeStep(start0 + 3 * DAY_MS, 1_000_000, 1_800_000),
    makeStep(start0 + 4 * DAY_MS, 1_000_000, 1_800_000),

    makeStep(start1 + DAY_MS, 1_000_000, 1_800_000),
    makeStep(start1 + DAY_MS + 1000, 1_000_000, 1_800_000),
    makeStep(start1 + DAY_MS + 2000, 1_000_000, 1_800_000),
    makeStep(start1 + DAY_MS + 3000, 1_000_000, 1_800_000),
    makeStep(start1 + 2 * DAY_MS, 1_000_000, 1_800_000),
    makeStep(start1 + 2 * DAY_MS + 1000, 1_000_000, 1_800_000),
    makeStep(start1 + 2 * DAY_MS + 2000, 1_000_000, 1_800_000),
    makeStep(start1 + 2 * DAY_MS + 3000, 1_000_000, 1_800_000),

    makeStep(start2 + DAY_MS, 1_000_000, 1_800_000),
    makeStep(start2 + DAY_MS + 1000, 1_000_000, 1_800_000),
    makeStep(start2 + DAY_MS + 2000, 1_000_000, 1_800_000),
    makeStep(start2 + DAY_MS + 3000, 1_000_000, 1_800_000),
    makeStep(start2 + DAY_MS + 4000, 1_000_000, 1_800_000),
    // Claude step within active range to confirm pool isolation
    makeStep(start2 + DAY_MS + 5000, 1_000_000, 500_000, 0, 'Claude Opus 5.5'),
  ];

  let ledger = upsertQuotaLedger(createEmptyLedger(), {
    available: true,
    updatedAtMs: start1 + 3 * DAY_MS,
    planLabel: 'Google AI Ultra (5x)',
    groups: [
      {
        poolKey: 'gemini',
        displayName: 'Gemini Models',
        buckets: [{ bucketId: 'gemini-weekly', window: 'weekly', remainingFraction: 0.2, resetAtMs: reset1 }],
      },
    ],
  }).ledger;

  const nowMs = start2 + 3 * DAY_MS;
  const liveSnapshot = {
    available: true,
    updatedAtMs: nowMs,
    planLabel: 'Google AI Ultra (5x)',
    groups: [
      {
        poolKey: 'gemini',
        displayName: 'Gemini Models',
        buckets: [
          { bucketId: 'gemini-weekly', window: 'weekly', remainingFraction: 0.5, resetAtMs: reset2 },
          // Tiny 5h usage (< 1%) must trigger estimation guard
          { bucketId: 'gemini-5h', window: '5h', remainingFraction: 0.995, resetAtMs: nowMs + 4 * HOUR_MS },
        ],
      },
      {
        poolKey: 'claude_gpt',
        displayName: 'Claude and GPT models',
        buckets: [{ bucketId: '3p-weekly', window: 'weekly', remainingFraction: 1, resetAtMs: null }],
      },
    ],
  };
  ledger = upsertQuotaLedger(ledger, liveSnapshot, { nowMs }).ledger;

  const report = computeQuotaLedgerReport({
    ledger,
    liveSnapshot,
    steps,
    pricingConfig: DEFAULT_PRICING_CONFIG,
    nowMs,
  });

  const gem = report.pools.find((p) => p.poolKey === 'gemini');
  assert.ok(gem);
  const weekly = gem.windows.weekly;
  assert.equal(weekly.cycles.length, 3);

  const [cActive, cArchived, cDbOnly] = weekly.cycles;
  assert.equal(cActive.status, 'active');
  assert.equal(cActive.canEstimate, true);
  assert.equal(cActive.confidence, 'high');
  assert.equal(cActive.burnedFullCycle.usd, 150);
  assert.equal(cActive.estFullUsd, 300);
  assert.equal(cActive.estRemainingUsd, 150);
  assert.equal(cActive.estFullTotalTokens, 28_000_000);
  assert.equal(cActive.estFullNetTokens, 28_000_000);
  assert.equal(cActive.deltaPrevFullUsdPct, 0);

  assert.equal(cArchived.status, 'archived');
  assert.equal(cArchived.estFullUsd, 300);

  assert.equal(cDbOnly.source, 'db_usage_only');
  assert.equal(cDbOnly.canEstimate, false);
  assert.equal(cDbOnly.burnedFullCycle.usd, 120);
  assert.equal(cDbOnly.shareOfRefPoolPct, 40);

  // < 1% 5h guard
  const c5h = gem.windows['5h'].activeCycle;
  assert.ok(c5h);
  assert.equal(c5h.canEstimate, false);
  assert.equal(c5h.confidence, 'none');
});

test('manual snapshot add, atomic file persistence, and delete lifecycle', () => {
  const dir = mkdtempSync(join(tmpdir(), 'quota-ledger-test-'));
  try {
    const fp = join(dir, 'quota-history.json');
    const resetAtMs = Date.parse('2026-12-01T01:24:12Z');
    const observedAtMs = Date.parse('2026-11-25T06:46:00Z');

    let ledger = loadQuotaLedger(fp);
    assert.equal(ledger.cycles.length, 0);

    ledger = addManualQuotaSnapshot(ledger, {
      poolKey: 'gemini',
      window: 'weekly',
      resetAtMs,
      observedAtMs,
      remainingPct: 71.8,
    });
    saveQuotaLedger(fp, ledger);

    const reloaded = loadQuotaLedger(fp);
    assert.equal(reloaded.cycles.length, 1);
    assert.equal(reloaded.cycles[0].source, 'manual');
    assert.equal(reloaded.cycles[0].snapshots[0].remainingFraction, 0.718);

    const afterDel = deleteManualQuotaSnapshot(reloaded, {
      cycleId: reloaded.cycles[0].cycleId,
      observedAtMs,
    });
    assert.equal(afterDel.cycles.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('early official reset, idle reset to 100%, and mid-cycle refill split non-overlapping cycles', () => {
  const startA = Date.parse('2026-12-01T00:00:00Z');
  const plannedEndA = startA + 7 * DAY_MS; // Dec 8
  const earlyObs = startA + 2 * DAY_MS; // Dec 3 (official resets early 2 days in!)
  const endB = earlyObs + 7 * DAY_MS; // Dec 10

  const makeStep = (ts) => ({
    startedAtMs: ts,
    modelDisplay: 'Gemini 4 Neon',
    modelCode: '',
    inputTokens: 1_000_000,
    outputTokens: 1_800_000,
    cacheReadTokens: 0,
    thinkingTokens: 0,
    totalTokens: 2_800_000,
  }); // $30/step

  // Burn $90 in first 2 days (Dec 1..3), then $150 in new cycle (Dec 3..5)
  const steps = [
    makeStep(startA + HOUR_MS),
    makeStep(startA + 6 * HOUR_MS),
    makeStep(startA + DAY_MS),
    makeStep(earlyObs + HOUR_MS),
    makeStep(earlyObs + 6 * HOUR_MS),
    makeStep(earlyObs + DAY_MS),
    makeStep(earlyObs + DAY_MS + HOUR_MS),
    makeStep(earlyObs + 2 * DAY_MS),
  ];

  // Observation 1: Day 1 inside cycle A -> 70% remaining (30% used = $90 -> full $300)
  let ledger = upsertQuotaLedger(createEmptyLedger(), {
    available: true,
    updatedAtMs: earlyObs - 6 * HOUR_MS,
    planLabel: 'Google AI Ultra (5x)',
    groups: [{
      poolKey: 'gemini',
      displayName: 'Gemini Models',
      buckets: [{ bucketId: 'gemini-weekly', window: 'weekly', remainingFraction: 0.7, resetAtMs: plannedEndA }],
    }],
  }, { nowMs: earlyObs - 6 * HOUR_MS }).ledger;

  // Observation 2: Official resets early -> new resetAtMs = endB (starts at earlyObs), remaining = 50%
  const tObs2 = earlyObs + 2 * DAY_MS + HOUR_MS;
  const live2 = {
    available: true,
    updatedAtMs: tObs2,
    planLabel: 'Google AI Ultra (5x)',
    groups: [{
      poolKey: 'gemini',
      displayName: 'Gemini Models',
      buckets: [{ bucketId: 'gemini-weekly', window: 'weekly', remainingFraction: 0.5, resetAtMs: endB }],
    }],
  };
  ledger = upsertQuotaLedger(ledger, live2, { nowMs: tObs2 }).ledger;

  assert.equal(ledger.cycles.length, 2);
  const cycB = ledger.cycles.find((c) => c.resetAtMs === endB);
  const cycA = ledger.cycles.find((c) => c.plannedResetAtMs === plannedEndA);
  assert.ok(cycA && cycB);
  assert.equal(cycA.closedEarly, true);
  assert.equal(cycA.actualEndMs, earlyObs);

  const report1 = computeQuotaLedgerReport({
    ledger,
    liveSnapshot: live2,
    steps,
    pricingConfig: DEFAULT_PRICING_CONFIG,
    nowMs: tObs2,
  });
  const wCycles1 = report1.pools.find((p) => p.poolKey === 'gemini').windows.weekly.cycles;
  assert.equal(wCycles1.length, 2);
  assert.equal(wCycles1[0].burnedFullCycle.usd, 150);
  assert.equal(wCycles1[0].estFullUsd, 300);
  assert.equal(wCycles1[1].earlyReset, true);
  assert.equal(wCycles1[1].burnedFullCycle.usd, 90);
  assert.equal(wCycles1[1].estFullUsd, 300);

  // Case 2: Mid-cycle refill at tObs3 (same planned endB, remaining jumps 0.5 -> 0.90)
  const tObs3 = tObs2 + HOUR_MS;
  steps.push(makeStep(tObs3 + 60_000)); // +$30 after refill
  const liveRefill = {
    available: true,
    updatedAtMs: tObs3,
    planLabel: 'Google AI Ultra (5x)',
    groups: [{
      poolKey: 'gemini',
      displayName: 'Gemini Models',
      buckets: [{ bucketId: 'gemini-weekly', window: 'weekly', remainingFraction: 0.9, resetAtMs: endB }],
    }],
  };
  ledger = upsertQuotaLedger(ledger, liveRefill, { nowMs: tObs3 }).ledger;
  assert.equal(ledger.cycles.length, 3);
  const preRefill = ledger.cycles.find((c) => c.cycleId === cycB.cycleId);
  assert.equal(preRefill.closedEarly, true);
  assert.equal(preRefill.closedReason, 'mid_cycle_refill');
  assert.equal(preRefill.actualEndMs, tObs3);

  // Case 3: Reset back to 100% idle (resetAtMs = null, remaining = 1.0)
  const tObs4 = tObs3 + 2 * HOUR_MS;
  ledger = upsertQuotaLedger(ledger, {
    available: true,
    updatedAtMs: tObs4,
    planLabel: 'Google AI Ultra (5x)',
    groups: [{
      poolKey: 'gemini',
      displayName: 'Gemini Models',
      buckets: [{ bucketId: 'gemini-weekly', window: 'weekly', remainingFraction: 1, resetAtMs: null }],
    }],
  }, { nowMs: tObs4 }).ledger;
  const closedSub = ledger.cycles.find((c) => c.closedReason === 'early_reset_to_full');
  assert.ok(closedSub);
  assert.equal(closedSub.actualEndMs, tObs4);
});

test('non-overlapping shortened gap cycle emitted between shifted weekly reset anchors', () => {
  // Cycle 1: Nov 24 09:24 -> Dec 1 09:24
  // Cycle 2: Dec 6 22:19 -> Dec 13 22:19
  // Gap [Dec 1 09:24 -> Dec 6 22:19] is ~5d 13h -> must emit ONE earlyReset gap DB cycle with zero overlap
  const c1End = Date.parse('2026-12-01T01:24:12Z');
  const c2End = Date.parse('2026-12-13T14:19:51Z');
  const c2Start = c2End - 7 * DAY_MS; // Dec 6 14:19:51Z

  let ledger = addManualQuotaSnapshot(createEmptyLedger(), {
    poolKey: 'gemini',
    window: 'weekly',
    resetAtMs: c1End,
    observedAtMs: c1End - 2 * DAY_MS,
    remainingPct: 70,
  });
  ledger = addManualQuotaSnapshot(ledger, {
    poolKey: 'gemini',
    window: 'weekly',
    resetAtMs: c2End,
    observedAtMs: c2Start + 2 * DAY_MS,
    remainingPct: 50,
  });

  const makeStep = (ts) => ({
    startedAtMs: ts,
    modelDisplay: 'Gemini 4 Neon',
    modelCode: '',
    inputTokens: 1_000_000,
    outputTokens: 1_800_000,
    cacheReadTokens: 0,
    thinkingTokens: 0,
    totalTokens: 2_800_000,
  });
  const steps = [
    makeStep(c1End - 3 * DAY_MS), // inside Cycle 1
    makeStep(c1End + DAY_MS),     // inside Dec 1..6 gap
    makeStep(c2Start + DAY_MS),   // inside Cycle 2
  ];

  const report = computeQuotaLedgerReport({
    ledger,
    steps,
    pricingConfig: DEFAULT_PRICING_CONFIG,
    nowMs: c2Start + 3 * DAY_MS,
  });
  const cycles = report.pools.find((p) => p.poolKey === 'gemini').windows.weekly.cycles;
  assert.equal(cycles.length, 3);
  const gap = cycles[1];
  assert.equal(gap.source, 'db_usage_only');
  assert.equal(gap.windowStartMs, c1End);
  assert.equal(gap.actualEndMs, c2Start);
  assert.equal(gap.earlyReset, true);
  assert.equal(gap.burnedFullCycle.usd, 30);
});
