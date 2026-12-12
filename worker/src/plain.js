/**
 * plain.js: the plain-English vocabulary.
 *
 * The default commands speak to someone who has never heard of beta, EWMA volatility or the
 * Amihud ratio. This module is the one place where a raw figure becomes a sentence a beginner
 * can act on: "Beta 1.35" becomes "swings about 35% harder than the market".
 *
 * Nothing here rounds, recomputes or re-derives. Every function reads a figure the snapshot
 * already published and chooses words for it, so a plain line and the exact figure behind it in
 * /details can never disagree. The bands were calibrated against the committed watchlist, which
 * holds inverse ETFs (beta below zero) and crypto (annual volatility past 100%), so every band
 * is open-ended at both ends.
 *
 * A figure that is missing returns null, and the caller leaves the line out: /check shows what
 * is known, and /details carries the snapshot's own reason for anything that is not.
 */

import { pct, fixed } from './format.js';

const number = (value) => typeof value === 'number' && Number.isFinite(value);

/** The plain value of a {v,na} cell, or null. */
export const read = (cell) => (cell && typeof cell === 'object' && number(cell.v) ? cell.v : null);

/* ------------------------------------------------------------------ */
/* Trend                                                               */
/* ------------------------------------------------------------------ */

const TREND = {
  Uptrend: ['📈', 'Heading up'],
  Extended: ['📈', 'Up fast, and stretched after a big run'],
  Pullback: ['📉', 'Dipping, inside a longer climb'],
  Recovering: ['📈', 'Climbing back after a fall'],
  Downtrend: ['📉', 'Heading down'],
};

/** "📉 Dipping, inside a longer climb", or null when the regime is unknown. */
export function trendPlain(label) {
  const found = TREND[label];
  return found ? `${found[0]} ${found[1]}` : null;
}

/* ------------------------------------------------------------------ */
/* Benchmarks                                                          */
/* ------------------------------------------------------------------ */

const BENCHMARK = {
  '^GSPC': 'the S&P 500',
  '^STI': 'the STI',
  '^FTSE': 'the FTSE 100',
  '^IXIC': 'the Nasdaq',
  'BTC-USD': 'Bitcoin',
};

/** "the S&P 500" for a benchmark ticker; unknown tickers are returned as they are. */
export const benchmarkName = (ticker) => BENCHMARK[ticker] ?? ticker;

/** "0.6% ahead of the STI over 3 months" / "2.1% behind the STI over 3 months". */
export function strengthPlain(rs, versus) {
  if (!number(rs)) return null;
  const against = versus && versus !== 'self' ? ` ${benchmarkName(versus)}` : ' its benchmark';
  if (Math.abs(rs) < 0.005) return `Keeping pace with${against} over 3 months`;
  return `${pct(Math.abs(rs), 1)} ${rs > 0 ? 'ahead of' : 'behind'}${against} over 3 months`;
}

/* ------------------------------------------------------------------ */
/* Risk                                                                */
/* ------------------------------------------------------------------ */

/**
 * Beta in words. The watchlist holds inverse ETFs, so below zero is a real case and is said
 * plainly rather than as a negative multiplier.
 */
export function betaPlain(beta) {
  if (!number(beta)) return null;
  if (beta < 0) return 'tends to move opposite the market';
  if (beta >= 1.05) return `swings about ${fixed((beta - 1) * 100, 0)}% harder than the market`;
  if (beta <= 0.95) return `swings about ${fixed((1 - beta) * 100, 0)}% less than the market`;
  return 'swings about as much as the market';
}

/** Annualised volatility in words. Bands fit the watchlist: 16% to 119% a year. */
export function volatilityPlain(vol) {
  if (!number(vol)) return null;
  if (vol < 0.20) return 'calm day to day';
  if (vol < 0.35) return 'normal day-to-day swings';
  if (vol < 0.60) return 'jumpy day to day';
  return 'very jumpy day to day';
}

/** "a rough day is about −2.7%": the 1-in-20 session loss, said without the words "value at risk". */
export function var95Plain(value) {
  if (!number(value)) return null;
  return `a rough day is about ${pct(-Math.abs(value), 1, { signed: true })}`;
}

/**
 * How hard the asset is to trade, from the Amihud impact (basis points of price move per
 * US$1M traded). The watchlist spans 0.006 (Bitcoin) to 7.0 (small listings).
 */
export function liquidityPlain(amihud) {
  if (!number(amihud)) return null;
  if (amihud < 0.1) return 'very easy to buy and sell';
  if (amihud < 1) return 'easy to buy and sell';
  if (amihud < 5) return 'costs a little to trade in size';
  return 'thinly traded, so large orders move the price';
}

/* ------------------------------------------------------------------ */
/* Scores                                                              */
/* ------------------------------------------------------------------ */

/** The 0-100 technical score in words. */
export function technicalPlain(score) {
  if (!number(score)) return null;
  if (score >= 65) return 'price action looks strong';
  if (score >= 35) return 'price action is mixed';
  return 'price action looks weak';
}

/** The 0-100 fundamental score in words. */
export function fundamentalPlain(score) {
  if (!number(score)) return null;
  if (score >= 65) return 'the business looks financially solid';
  if (score >= 35) return 'the business looks financially middling';
  return 'the business looks financially weak';
}

/* ------------------------------------------------------------------ */
/* Rotation                                                            */
/* ------------------------------------------------------------------ */

// Named explicitly, because the strength line beside it is measured against the asset's OWN
// benchmark: "Behind the market · 0.6% ahead of the STI" reads as a contradiction, while
// "Behind the S&P 500 · 0.6% ahead of the STI" is two plain facts.
const ROTATION = {
  Leading: 'Leading the S&P 500',
  Weakening: 'Was leading the S&P 500, now losing steam',
  Lagging: 'Behind the S&P 500',
  Improving: 'Behind the S&P 500, but catching up',
};

export const rotationPlain = (quadrant) => ROTATION[quadrant] ?? null;

/**
 * The earnings-gap warning in plain words: the price can jump straight past the break level
 * when results land, so the level cannot be relied on over that date.
 */
export function gapPlain(warnings) {
  const gap = (warnings ?? []).find((warning) => warning && warning.kind === 'earnings-gap');
  if (!gap || !number(gap.typicalMove)) return null;
  return `Careful around earnings: it typically moves ${pct(gap.typicalMove, 1)} on results day, which is further than the level above, so the price can jump straight past it instead of stopping there.`;
}

/* ------------------------------------------------------------------ */
/* The latest move                                                     */
/* ------------------------------------------------------------------ */

/**
 * "fell 1.8% last session, a normal-sized move for it". The size is judged against the asset's
 * own volatility (the σ of the card), so a 7% day is "normal" for crypto and extreme for a bank.
 */
export function movePlain(ret, z) {
  if (!number(ret)) return null;
  const direction = ret > 0 ? 'rose' : ret < 0 ? 'fell' : 'was flat';
  const size = ret === 0 ? '' : ` ${pct(Math.abs(ret), 1)}`;
  if (!number(z)) return `${direction}${size} last session`;
  const magnitude = Math.abs(z);
  const judgement = magnitude < 1 ? 'a normal-sized move for it'
    : magnitude < 2 ? 'a bigger move than usual for it'
      : magnitude < 3 ? 'a big move for it'
        : 'a very big move for it';
  return `${direction}${size} last session, ${judgement}`;
}

/* ------------------------------------------------------------------ */
/* The Decision Radar                                                  */
/* ------------------------------------------------------------------ */

const TIER = {
  Healthy: ['💚', 'Healthy'],
  Neutral: ['😐', 'Mixed'],
  'Dead Money': ['🥀', 'Weakest'],
};

const POINT = {
  trend: 'in an uptrend',
  strength: 'beating its benchmark',
  momentum: 'positive momentum',
  drawdown: 'close to its high',
};

export const POINT_ORDER = ['trend', 'strength', 'momentum', 'drawdown'];

/** { mark: "💚", name: "Healthy" } for a tier name, or null. */
export function tierLabel(tier) {
  const found = TIER[tier];
  return found ? { mark: found[0], name: found[1] } : null;
}

/** "💚 Healthy · passed 4 of 4 health checks", or null when the radar is absent. */
export function tierPlain(radar) {
  if (!radar || !radar.tier || !number(radar.score)) return null;
  const found = TIER[radar.tier];
  if (!found) return null;
  const held = radar.held ? ', though not yet weak for three sessions running' : '';
  return `${found[0]} ${found[1]} · passed ${radar.score} of 4 health checks${held}`;
}

/** "Passed: in an uptrend, close to its high. Failed: positive momentum." */
export function pointsPlain(radar) {
  if (!radar || !radar.points) return null;
  const passed = POINT_ORDER.filter((name) => radar.points[name]).map((name) => POINT[name]);
  const failed = POINT_ORDER.filter((name) => !radar.points[name]).map((name) => POINT[name]);
  const parts = [];
  if (passed.length) parts.push(`Passed: ${passed.join(', ')}.`);
  if (failed.length) parts.push(`Failed: ${failed.join(', ')}.`);
  return parts.length ? parts.join(' ') : null;
}

/** The dividend-trap warning, said as what it means for the buyer. */
export function trapPlain(radar) {
  if (!radar || !radar.dividendTrap) return null;
  const yieldText = number(radar.dividendYield) ? pct(radar.dividendYield, 1) : 'a high yield';
  return `⚠ Possible dividend trap: the ${yieldText} yield looks generous, but the price has fallen far enough that the payout may be at risk rather than a bargain.`;
}

/* ------------------------------------------------------------------ */
/* The market backdrop                                                 */
/* ------------------------------------------------------------------ */

const REGIME = {
  normal: ['🟢', 'Calm', 'Traders are not paying up for protection.'],
  elevated: ['🟡', 'A bit jumpy', 'Traders are starting to pay up for protection.'],
  stressed: ['🔴', 'Nervous', 'Traders are paying more to protect against the next month than the next three, which usually means they expect trouble soon.'],
};

/** The VIX-curve state as a heading and a sentence. */
export function regimePlain(state) {
  const found = REGIME[state];
  return found ? { mark: found[0], title: found[1], meaning: found[2] } : null;
}

const STRESS = {
  Calm: ['🟢', 'nothing is flashing a warning right now'],
  Cautious: ['🟡', 'one warning light is on'],
  Stressed: ['🔴', 'several warning lights are on at once'],
};

/** The three-pillar macro regime in words. */
export function stressPlain(state) {
  const found = STRESS[state];
  return found ? { mark: found[0], meaning: found[1] } : null;
}

const PILLAR_PLAIN = {
  volatility: 'how nervous the options market is',
  credit: 'how much extra lenders demand from risky borrowers',
  rates: 'what the bond market expects from growth',
};

export const pillarPlain = (name) => PILLAR_PLAIN[name] ?? name;
