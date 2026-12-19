/**
 * portfolio.js (V6.0): /portfolio D05 40 BRK-B 30 BTC 30, an allocation on the Decision Radar.
 *
 * The weights go through the site's own portfolio engine (src/engines/portfolioRadarEngine.js,
 * V5.2), fed with each holding's radar from bot_context.json, so the tier mix, the dividend-trap
 * share and the stop sum are the figures the Portfolio tab shows for the same weights. Beta is
 * listed per holding against its own benchmark, and summed only across holdings that share one:
 * a beta to the STI and a beta to the S&P 500 do not add up.
 *
 * /portfolio alone reads the bot's private list (the Worker secret QUANTLENS_HOLDINGS, same
 * format), and only in a private chat with the bot, so a group never sees it. Weights only:
 * never an amount of money.
 */

import { analyzePortfolioRadar } from '../../src/engines/portfolioRadarEngine.js';
import { parseHoldings, MAX_HOLDINGS } from '../../src/core/holdings.js';
import { bold, pct, fixed } from './format.js';
import { resolveTicker, watchlistLines } from './tickers.js';
import { benchmarkName, tierLabel } from './plain.js';
import { siteLink } from './buttons.js';

const number = (value) => typeof value === 'number' && Number.isFinite(value);
const share = (fraction) => pct(fraction, 1);
const TRAP = (radar) => {
  if (radar.dividendTrap) return 'Dividend trap';
  return number(radar.dividendYield) && radar.dividendYield >= 0.03 ? 'No trap' : 'Not applicable';
};

/** A holding's bot_context radar in the shape the portfolio engine reads from the site's analysis. */
export function radarMetrics(asset, context) {
  const radar = asset && asset.radar && asset.radar.tier ? asset.radar : null;
  if (!radar) return null;
  const ok = (value, meta = {}) => ({ status: 'ok', value, meta });
  const stop = radar.stops && radar.stops.medium && number(radar.stops.medium.init) ? radar.stops.medium.init : null;
  return {
    metrics: {
      healthTier: ok(radar.tier, { held: Boolean(radar.held) }),
      healthScore: ok(radar.score),
      dividendTrap: ok(TRAP(radar)),
      stopMedium: stop === null ? { status: 'na', value: null, meta: {} } : ok(stop, { multiplier: context.stress ? context.stress.multiplier : null }),
    },
  };
}

const usage = (context) => [
  'Give tickers and weights, for example /portfolio D05 40 BRK-B 30 BTC 30 (weights are scaled to 100%; leave them out for equal weights).',
  `Up to ${MAX_HOLDINGS} holdings.`,
  '',
  ...watchlistLines(context.assets),
];

/** Beta per holding, and a weighted beta for each benchmark two or more holdings share. */
function betaLines(holdings, byTicker) {
  const listed = [];
  const groups = new Map();
  for (const holding of holdings) {
    const asset = byTicker.get(holding.ticker);
    const beta = asset && asset.beta && number(asset.beta.v) ? asset.beta.v : null;
    const versus = asset && asset.rs1m ? asset.rs1m.vs : null;
    if (beta === null || !versus) continue;
    listed.push(`${holding.ticker} ${fixed(beta, 2)} vs ${benchmarkName(versus).replace(/^the /, '')}`);
    const group = groups.get(versus) ?? { weight: 0, sum: 0, count: 0 };
    groups.set(versus, { weight: group.weight + holding.weight, sum: group.sum + holding.weight * beta, count: group.count + 1 });
  }
  if (!listed.length) return [];
  const lines = [`Beta, each against its own benchmark: ${listed.join(' · ')}`];
  for (const [versus, group] of groups) {
    if (group.count >= 2) lines.push(`Weighted beta to ${benchmarkName(versus)}: ${fixed(group.sum / group.weight, 2)}, across ${share(group.weight)} of the weight`);
  }
  return lines;
}

/**
 * @param {string} args what followed /portfolio
 * @param {{ privateChat?: boolean }} [where] whether the message came from a private chat
 */
export function portfolioLines(args, context, env = {}, footer = () => '', { privateChat = false } = {}) {
  let raw = String(args ?? '').trim();
  let heading = 'Portfolio';
  if (!raw) {
    const saved = String(env.QUANTLENS_HOLDINGS ?? '').trim();
    if (!saved) return usage(context);
    if (!privateChat) return ['Your saved holdings are shown only in a private chat with the bot. Here, type them: /portfolio D05 40 BRK-B 30'];
    raw = saved;
    heading = 'Your holdings (the bot\'s private list)';
  }
  const resolve = (text) => {
    const found = resolveTicker(text, context.assets);
    return found.asset ? found.asset.ticker : null;
  };
  const { holdings: parsed, errors } = parseHoldings(raw, { resolve });
  if (!parsed.length) return [...errors.map((error) => `⚠ ${error}`), '', ...usage(context)];
  const byTicker = new Map(context.assets.map((asset) => [asset.ticker, asset]));
  const radars = Object.fromEntries(parsed.map((holding) => [holding.ticker, radarMetrics(byTicker.get(holding.ticker), context)]));
  const result = analyzePortfolioRadar({ weights: parsed.map(({ ticker, weight }) => ({ ticker, weight })), radars });
  const lines = [[bold(`${heading} · ${parsed.length} holding${parsed.length === 1 ? '' : 's'}`)]];
  for (const error of errors) lines.push(`⚠ ${error}`);
  for (const holding of result.holdings) {
    const label = holding.tier ? tierLabel(holding.tier) : null;
    const tier = holding.tier ? `${label ? `${label.mark} ${label.name}` : holding.tier} (${holding.score}/4${holding.held ? ', held' : ''})` : 'no Decision Radar (an index)';
    const stop = number(holding.stop) ? ` · medium stop ${pct(holding.stop, 1, { signed: true })}` : '';
    lines.push(`• ${holding.ticker} ${share(holding.weight)} · ${tier}${stop}${holding.trap === 'Dividend trap' ? ' · ⚠ possible dividend trap' : ''}`);
  }
  const { portfolioTrapShare: traps, portfolioStopLoss: stops } = result.metrics;
  const mix = result.tiers.filter((entry) => entry.weight > 0).map((entry) => `${entry.tier} ${share(entry.weight)}`);
  lines.push('', `Health mix: ${mix.join(' · ')}`);
  lines.push(traps.value > 0 ? `Possible dividend traps: ${share(traps.value)} of the weight (${traps.meta.tickers.join(', ')})` : 'Possible dividend traps: none');
  if (stops.status === 'ok') {
    const regime = context.stress && context.stress.state ? ` (regime ${context.stress.state} ×${fixed(context.stress.multiplier, 2)})` : '';
    const left = stops.meta.leftOut.length ? `, with ${stops.meta.leftOut.join(', ')} counted as unchanged` : '';
    lines.push(`If every medium stop were hit on the same day: ${pct(stops.value, 1, { signed: true })} from today's closes${regime}${left}`);
  }
  lines.push(...betaLines(result.holdings, byTicker));
  lines.push('', 'Where the holdings stand, not a forecast or advice: the radar\'s tiers did not predict the next three months.', footer(context));
  const weights = result.holdings.map((holding) => `${encodeURIComponent(holding.ticker)}:${Number((holding.weight * 100).toFixed(1))}`).join(',');
  const link = siteLink(env, `?view=portfolio&p=${weights}`);
  if (link) lines.push(link);
  return lines;
}
