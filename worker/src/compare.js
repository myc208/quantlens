/**
 * compare.js (V6.0): /compare AMD MU, two or three assets side by side in plain words.
 *
 * Every figure is read from bot_context.json, exactly as /check and /details read it: one row per
 * question ("which way is it heading?", "how healthy?", "how much does it swing?"), each asset's
 * answer on the row, then three plain sentences on the clearest differences. Nothing is ranked
 * as better to own: a calmer or stronger asset is described, never recommended.
 */

import { bold, pct, fixed, price, longDate, dayLabel } from './format.js';
import { resolveTicker, watchlistLines } from './tickers.js';
import { read, benchmarkName, tierLabel } from './plain.js';
import { siteLink } from './buttons.js';

const MAX = 3;
const number = (value) => typeof value === 'number' && Number.isFinite(value);
const radarOf = (asset) => (asset.radar && asset.radar.tier ? asset.radar : null);

/** "/compare AMD MU", "/compare AMD vs MU", "/compare amd, mu and nvda" → the typed names. */
export function compareArgs(args) {
  return String(args ?? '').split(/[\s,]+|\bvs\b\.?|\band\b/i).map((part) => part.trim()).filter((part) => /[A-Za-z0-9]/.test(part));
}

const ROWS = [
  ['Last close', (a) => `${a.ccy} ${price(a.close)} (${dayLabel(a.asOf)})`],
  ['Heading', (a) => (a.trend && a.trend.v ? a.trend.v : null)],
  ['Health check', (a) => {
    const radar = radarOf(a);
    if (!radar) return a.class === 'index' ? 'none (an index)' : null;
    const label = tierLabel(radar.tier);
    return `${label ? label.name : radar.tier}, ${radar.score}/4${radar.held ? ' (held)' : ''}`;
  }],
  ['Against its benchmark, 3 months', (a) => {
    const rs = read(a.rs3m);
    return number(rs) ? `${pct(rs, 1, { signed: true })} vs ${benchmarkName(a.rs1m && a.rs1m.vs).replace(/^the /, '')}` : null;
  }],
  ['Past year (with dividends)', (a) => (radarOf(a) && number(a.radar.yearReturn) ? pct(a.radar.yearReturn, 1, { signed: true }) : null)],
  ['Below its 1-year high', (a) => (radarOf(a) && number(a.radar.drawdown) ? pct(a.radar.drawdown, 1) : null)],
  ['Swings (EWMA volatility a year)', (a) => (number(read(a.ewmaVol)) ? pct(read(a.ewmaVol), 0) : null)],
  ['A rough day (1-in-20 loss)', (a) => (number(read(a.var95)) ? pct(-Math.abs(read(a.var95)), 1, { signed: true }) : null)],
  ['Technical · Fundamental score', (a) => {
    const t = read(a.technical);
    const f = read(a.fundamental);
    if (!number(t) && !number(f)) return null;
    return `${number(t) ? fixed(t, 0) : '–'} · ${number(f) ? fixed(f, 0) : '–'}`;
  }],
  ['Dividend yield (past year)', (a) => {
    const radar = radarOf(a);
    if (!radar || !number(radar.dividendYield)) return null;
    if (radar.dividendYield === 0) return 'none';
    return `${pct(radar.dividendYield, 1)}${radar.dividendTrap ? ' ⚠ possible trap' : ''}`;
  }],
  ['Risk boundary, 3-6 months', (a) => {
    const stop = radarOf(a) && a.radar.stops ? a.radar.stops.medium : null;
    return stop && number(stop.init) ? `${pct(stop.init, 1, { signed: true })} from the close` : null;
  }],
  ['Next earnings', (a) => (a.nextEarnings && a.nextEarnings.date ? `~${longDate(a.nextEarnings.date)}` : null)],
];

/** Up to three plain sentences on the clearest differences between the first two assets. */
export function differences(a, b) {
  const lines = [];
  const volA = read(a.ewmaVol);
  const volB = read(b.ewmaVol);
  if (number(volA) && number(volB) && Math.max(volA, volB) >= 1.25 * Math.min(volA, volB)) {
    const [jumpy, calm] = volA > volB ? [a, b] : [b, a];
    lines.push(`${jumpy.ticker} has been swinging much more than ${calm.ticker} (${pct(Math.max(volA, volB), 0)} against ${pct(Math.min(volA, volB), 0)} a year).`);
  }
  const ra = radarOf(a);
  const rb = radarOf(b);
  if (ra && rb && ra.score !== rb.score) {
    const [high, low] = ra.score > rb.score ? [a, b] : [b, a];
    lines.push(`${high.ticker} passes more of the four health checks (${high.radar.score} against ${low.radar.score}).`);
  }
  const rsA = read(a.rs3m);
  const rsB = read(b.rs3m);
  if (number(rsA) && number(rsB) && Math.sign(rsA) !== Math.sign(rsB) && Math.abs(rsA - rsB) >= 0.02) {
    const [ahead, behind] = rsA > rsB ? [a, b] : [b, a];
    lines.push(`Over 3 months ${ahead.ticker} has beaten its benchmark and ${behind.ticker} has trailed its own.`);
  }
  return lines;
}

export function compareLines(args, context, env = {}, footer = () => '') {
  const typed = compareArgs(args);
  if (typed.length < 2) {
    return ['Name two or three assets, for example /compare AMD MU or /compare DBS UOB SIA.', '', ...watchlistLines(context.assets)];
  }
  if (typed.length > MAX) return [`Up to ${MAX} assets at a time: /compare ${typed.slice(0, MAX).join(' ')}`];
  const assets = [];
  for (const query of typed) {
    const found = resolveTicker(query, context.assets);
    if (!found.asset) {
      const guess = found.suggestion ? ` Did you mean ${found.suggestion.ticker} (${found.suggestion.name})?` : '';
      return [`${found.query} isn't tracked in QuantLens.${guess}`, '', 'The watchlist:', ...watchlistLines(context.assets)];
    }
    if (assets.some((asset) => asset.ticker === found.asset.ticker)) return [`${found.asset.ticker} is named twice: pick different assets.`];
    assets.push(found.asset);
  }
  const lines = [[bold(assets.map((asset) => asset.ticker).join(' vs '))], assets.map((asset) => `${asset.ticker}: ${asset.name}`).join(' · ')];
  for (const [label, read] of ROWS) {
    const values = assets.map((asset) => read(asset));
    if (values.every((value) => value === null)) continue;
    lines.push('', [bold(label)], values.map((value, i) => `${assets[i].ticker} ${value ?? 'N/A'}`).join(' · '));
  }
  const said = differences(assets[0], assets[1]);
  if (said.length) lines.push('', [bold('In plain words')], ...said);
  if (assets.some((asset) => ROWS.some(([, read]) => read(asset) === null))) lines.push('', `N/A: not available for that asset; /details ${assets[0].ticker} gives the reason.`);
  lines.push('', 'A description of the past, side by side: not a ranking, a forecast or advice.', footer(context));
  const link = siteLink(env, `?t=${assets.map((asset) => encodeURIComponent(asset.ticker)).join(',')}`);
  if (link) lines.push(link);
  return lines;
}
