/**
 * portfolioRadarEngine.js: the Portfolio tab's allocation on the Decision Radar (V5.2).
 *
 * Three readouts, each a weighted sum of the holdings' own radar metrics, so nothing here is
 * new arithmetic on prices:
 *
 *   portfolioDeadMoney   the share of the weight in Dead Money assets (and, in meta, every tier)
 *   portfolioTrapShare   the share of the weight in assets the dividend-trap check flags
 *   portfolioStopLoss    Σ weight × medium-horizon stop distance: how far the allocation would be
 *                        from today's closes if every holding closed at its medium stop at once
 *
 * The weights are the Portfolio tab's own (from the URL, ?p=…, or the compared assets at equal
 * weights), normalised to total 1. Nothing is stored. Indices have no Decision Radar: their weight
 * is reported as "No radar" and left out of the stop sum, which says so.
 *
 * Like the radar itself, these describe where the holdings stand, never what to do about it, and
 * never a forecast: the radar's track record shows the tiers did not predict the next three months.
 */

import { isNum } from '../core/precisionMath.js';
import { traced, notAvailable, input, step, interpretation, fmtPct } from '../core/derivationTracer.js';
import { RADAR_TIERS } from './radarEngine.js';

export const PORTFOLIO_RADAR_IDS = Object.freeze(['portfolioDeadMoney', 'portfolioTrapShare', 'portfolioStopLoss']);
export const NO_RADAR = 'No radar';

const LABELS = Object.freeze({
  portfolioDeadMoney: 'Weight in Dead Money',
  portfolioTrapShare: 'Weight in possible dividend traps',
  portfolioStopLoss: 'If every medium stop were hit',
});
const EMPTY = 'Add at least one asset with a weight above zero.';
const NOT_A_FORECAST = 'A description of where the holdings stand, not a forecast: the radar\'s track record shows the tiers did not predict the next three months.';

const ok = (metric) => (metric && metric.status === 'ok' ? metric : null);
const share = (fraction) => fmtPct(fraction, 1);
const sum = (values) => values.reduce((total, value) => total + value, 0);

/** One holding's radar readings, at its share of the whole allocation. */
function holdingOf(entry, total, radar) {
  const metrics = radar && radar.metrics ? radar.metrics : {};
  const tier = ok(metrics.healthTier);
  const score = ok(metrics.healthScore);
  const trap = ok(metrics.dividendTrap);
  const stop = ok(metrics.stopMedium);
  return {
    ticker: entry.ticker,
    weight: entry.weight / total,
    tier: tier ? tier.value : null,
    held: tier ? Boolean(tier.meta.held) : false,
    score: score ? score.value : null,
    trap: trap ? trap.value : null,
    stop: stop ? stop.value : null,
    multiplier: stop && isNum(stop.meta.multiplier) ? stop.meta.multiplier : null,
  };
}

const weightInput = (holding) => input(holding.ticker, holding.weight, 'fraction',
  holding.tier ? `weight · ${holding.tier}${holding.held ? ' (held)' : ''}` : 'weight · no Decision Radar');
const parts = (holdings) => (holdings.length ? holdings.map((holding) => `${holding.ticker} ${share(holding.weight)}`).join(' + ') : 'none');

function deadMoneyMetric(holdings, tiers) {
  const dead = tiers.find((entry) => entry.tier === 'Dead Money');
  const none = tiers.find((entry) => entry.tier === NO_RADAR);
  return traced({
    id: 'portfolioDeadMoney', label: LABELS.portfolioDeadMoney, value: dead.weight, unit: 'pct',
    tone: dead.weight >= 0.5 ? 'caution' : 'neutral',
    meta: { tiers: tiers.map((entry) => ({ tier: entry.tier, weight: entry.weight, tickers: entry.tickers })), noRadar: none.weight },
    formula: 'Weight in a tier = Σ weight of the holdings in that tier, weights normalised to total 100%',
    rawInputs: holdings.map(weightInput),
    steps: tiers.map((entry) => step(`Weight in ${entry.tier}`, parts(holdings.filter((holding) => (holding.tier ?? NO_RADAR) === entry.tier)), share(entry.weight))),
    interpretation: interpretation(
      dead.weight > 0
        ? `${share(dead.weight)} of the allocation is in assets that passed one of the four health checks or none, for three sessions running.`
        : 'None of the allocation is in Dead Money.',
      [],
      NOT_A_FORECAST,
    ),
    dependsOn: ['healthTier'],
  });
}

function trapMetric(holdings) {
  const traps = holdings.filter((holding) => holding.trap === 'Dividend trap');
  const checked = holdings.filter((holding) => holding.trap === 'Dividend trap' || holding.trap === 'No trap');
  const value = sum(traps.map((holding) => holding.weight));
  return traced({
    id: 'portfolioTrapShare', label: LABELS.portfolioTrapShare, value, unit: 'pct',
    tone: value > 0 ? 'caution' : 'neutral',
    meta: { tickers: traps.map((holding) => holding.ticker), checked: checked.map((holding) => holding.ticker) },
    formula: 'Σ weight of the holdings the dividend-trap check flags (yield ≥ 3% with a deep drawdown or a losing year)',
    rawInputs: holdings.map((holding) => input(holding.ticker, holding.weight, 'fraction', `weight · ${holding.trap ?? 'no Decision Radar'}`)),
    steps: [
      step('Holdings with a yield of 3% or more (checked)', checked.length ? checked.map((holding) => holding.ticker).join(', ') : 'none', String(checked.length)),
      step('Flagged as a possible dividend trap', parts(traps), share(value)),
    ],
    interpretation: interpretation(
      traps.length
        ? `${share(value)} of the allocation is in ${traps.map((holding) => holding.ticker).join(', ')}: a high yield with a price far below its high or a losing year.`
        : 'No holding is flagged as a possible dividend trap.',
      [],
      'A screen for a yield inflated by a falling price, not a verdict on the payout.',
    ),
    dependsOn: ['dividendTrap'],
  });
}

function stopLossMetric(holdings) {
  const stopped = holdings.filter((holding) => isNum(holding.stop));
  const left = holdings.filter((holding) => !isNum(holding.stop));
  const spec = { id: 'portfolioStopLoss', label: LABELS.portfolioStopLoss, unit: 'pct', formula: 'Σ weight × medium-horizon stop distance, every holding at once' };
  if (!stopped.length) return notAvailable({ ...spec, reason: 'None of these holdings has a Decision Radar stop (indices have none).' });
  const value = sum(stopped.map((holding) => holding.weight * holding.stop));
  const leftWeight = sum(left.map((holding) => holding.weight));
  const multipliers = [...new Set(stopped.map((holding) => holding.multiplier).filter(isNum))];
  return traced({
    ...spec, value, tone: 'neutral',
    meta: { coveredWeight: 1 - leftWeight, leftOut: left.map((holding) => holding.ticker), multiplier: multipliers.length === 1 ? multipliers[0] : null },
    rawInputs: stopped.map((holding) => input(`${holding.ticker} medium stop`, holding.stop, 'fraction', `stopMedium · weight ${share(holding.weight)}`)),
    steps: [
      ...stopped.map((holding) => step(holding.ticker, `${share(holding.weight)} × ${fmtPct(holding.stop, 1)}`, fmtPct(holding.weight * holding.stop, 2))),
      ...(left.length ? [step('No Decision Radar stop, counted as unchanged', parts(left), '0%')] : []),
      step('Sum', `${stopped.length} holding${stopped.length === 1 ? '' : 's'}`, fmtPct(value, 2)),
    ],
    interpretation: interpretation(
      `If every holding closed at its medium-horizon stop on the same day, the allocation would be ${fmtPct(Math.abs(value), 1)} below today's closes${left.length ? `, with ${parts(left)} counted as unchanged` : ''}.`,
      [],
      'A stress case, not a forecast: stops are rarely all hit together, they trigger on closes so a gap can go through them, and they widen when the market backdrop worsens.',
    ),
    dependsOn: ['stopMedium'],
  });
}

/**
 * @param {{ weights: {ticker:string, weight:number}[], radars: Record<string, {metrics:object}|null> }} input
 *   weights in any positive units (they are normalised), radars the live radar analysis of each holding
 * @returns {{ ok:boolean, reason:string|null, holdings:object[], tiers:object[], metrics:Record<string, object> }}
 */
export function analyzePortfolioRadar({ weights, radars }) {
  const list = (Array.isArray(weights) ? weights : []).filter((entry) => entry && typeof entry.ticker === 'string' && isNum(entry.weight) && entry.weight > 0);
  const total = sum(list.map((entry) => entry.weight));
  if (!list.length || !(total > 0)) {
    const metrics = Object.fromEntries(PORTFOLIO_RADAR_IDS.map((id) => [id, notAvailable({ id, label: LABELS[id], unit: 'pct', formula: 'Decision Radar of the allocation', reason: EMPTY })]));
    return { ok: false, reason: EMPTY, holdings: [], tiers: [], metrics };
  }
  const holdings = list.map((entry) => holdingOf(entry, total, radars ? radars[entry.ticker] : null));
  const tiers = [...RADAR_TIERS, NO_RADAR].map((tier) => {
    const members = holdings.filter((holding) => (holding.tier ?? NO_RADAR) === tier);
    return { tier, weight: sum(members.map((holding) => holding.weight)), tickers: members.map((holding) => holding.ticker) };
  });
  return {
    ok: true,
    reason: null,
    holdings,
    tiers,
    metrics: { portfolioDeadMoney: deadMoneyMetric(holdings, tiers), portfolioTrapShare: trapMetric(holdings), portfolioStopLoss: stopLossMetric(holdings) },
  };
}
