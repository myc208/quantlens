#!/usr/bin/env node
/**
 * holdings.mjs (V6.0): the private holdings check of the daily run, through the site's engines.
 *
 * Reads the holdings from the environment variable QUANTLENS_HOLDINGS (a repository secret, in
 * the format of src/core/holdings.js: "D05.SI 40 @38.20 2026-03-02, BRK-B 30 @480.5, BTC-USD 30")
 * and, for each holding on the watchlist, works out with the site's own engines:
 *
 *   tier          the Decision Radar tier at the last close and the close before (a change is news)
 *   stop          with a price paid: the medium (3-to-6-month) two-stage stop anchored at that
 *                 price (radarEngine.holdingStop), whether this close crossed it, and whether it
 *                 just moved up to stage two; prices rounded down to the exchange tick
 *   trap          whether the dividend-trap check flags it
 *
 *   QUANTLENS_HOLDINGS="…" node scripts/holdings.mjs [data/market_snapshot.json]
 *
 * Prints one JSON document to stdout for fetch_fundamentals.py --notify, which sends what fired
 * to a private chat. Nothing is written to disk and nothing about the holdings goes to stderr:
 * a failure prints only its kind.
 */

import { readFile } from 'node:fs/promises';
import { normaliseSnapshot } from '../src/services/snapshotService.js';
import { analyzeEvents } from '../src/engines/eventEngine.js';
import { holidaysFor } from '../src/engines/macroCalendarEngine.js';
import { analyzeStress } from '../src/engines/stressEngine.js';
import { analyzeRadar, radarBenchmark, recentTiers, holdingStop, priceStep, roundToTick } from '../src/engines/radarEngine.js';
import { parseHoldings } from '../src/core/holdings.js';

export function checkHoldings(raw, text) {
  const now = new Date(raw.generatedAt);
  const snapshot = normaliseSnapshot(raw, now);
  const calendar = snapshot.macro ? snapshot.macro.calendar : null;
  const holidays = { US: holidaysFor(calendar, 'US'), SG: holidaysFor(calendar, 'SG') };
  const stress = analyzeStress(snapshot.macro);
  const resolve = (typed) => {
    if (snapshot.byTicker[typed]) return typed;
    const byCode = snapshot.assets.filter((asset) => asset.ticker.replace(/^\^/, '').split(/[.\-=]/)[0] === typed);
    return byCode.length === 1 ? byCode[0].ticker : null;
  };
  const { holdings, errors } = parseHoldings(text, { resolve });
  const checked = [];
  for (const holding of holdings) {
    const asset = snapshot.byTicker[holding.ticker];
    if (asset.assetClass === 'index') {
      errors.push(`${holding.ticker} is an index: it has no Decision Radar or stop`);
      continue;
    }
    const events = analyzeEvents(asset, { now, holidays: holidays[asset.market] ?? null }).metrics;
    const benchmark = radarBenchmark(asset, snapshot);
    const radar = analyzeRadar(asset, { benchmark, stress, events });
    const tiers = recentTiers(asset, benchmark, 2);
    const medium = radar.metrics.stopMedium;
    let stop = null;
    if (holding.entry !== null && medium && medium.status === 'ok') {
      const found = holdingStop(asset.longSeries, holding, medium.meta);
      if (found) {
        const { tick } = priceStep(asset, found.level);
        stop = { ...found, levelPrice: roundToTick(found.level, tick, 'down'), distance: -medium.meta.initPct, trail: -medium.meta.trailPct, breakeven: medium.meta.breakevenPct };
      }
    }
    checked.push({
      ticker: asset.ticker,
      name: asset.name,
      currency: asset.currency,
      market: asset.market,
      quoteAsOf: asset.quote.asOf,
      weight: holding.weight,
      entry: holding.entry,
      since: holding.since,
      tier: tiers.length ? tiers[tiers.length - 1].tier : null,
      tierBefore: tiers.length === 2 ? tiers[0].tier : null,
      score: tiers.length ? tiers[tiers.length - 1].score : null,
      trap: radar.metrics.dividendTrap && radar.metrics.dividendTrap.value === 'Dividend trap',
      stop,
      stopNote: holding.entry === null ? 'no price paid' : medium && medium.status === 'ok' ? null : (medium ? medium.naReason : 'no stop'),
    });
  }
  return { generatedAt: raw.generatedAt, regime: stress.state ?? null, multiplier: stress.multiplier ?? null, holdings: checked, errors };
}

async function main() {
  const path = process.argv[2] ?? 'data/market_snapshot.json';
  const raw = JSON.parse(await readFile(path, 'utf8'));
  process.stdout.write(`${JSON.stringify(checkHoldings(raw, process.env.QUANTLENS_HOLDINGS ?? ''))}\n`);
}

if (process.argv[1] && process.argv[1].endsWith('holdings.mjs')) {
  main().catch((error) => {
    process.stderr.write(`holdings: ${error && error.name ? error.name : 'Error'}\n`);
    process.exitCode = 1;
  });
}
