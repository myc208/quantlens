/**
 * commands.js: the slash commands, answered by code from bot_context.json (no model involved).
 *
 *   /start, /help     what the bot does and how to ask
 *   /check <TICKER>   one asset in plain English: what is happening, its health check (the radar
 *                     tier, score and dividend trap), what it risks, what is coming up, and its
 *                     risk boundary: the medium two-stage stop, with its active warnings
 *   /details <TICKER> the same asset as exact figures: both scores, relative strength, beta,
 *                     EWMA volatility, VaR, spread, Amihud, traded value, the Decision Radar's
 *                     four points and all three stop horizons
 *   /radar            (V5.0) the macro regime, the health tiers and the dividend traps
 *   /regime           what the VIX curve is saying, and the next FOMC and CPI (ET and SGT)
 *   /triggers         what fired in the snapshot (the Telegram briefing's rules), or a quiet day
 *   /rotation         which groups lead and lag the S&P 500 in USD
 *   /upcoming         the next 30 days: macro events, closures, earnings, ex-dividends
 *   /news [TICKER]    (V6.0) the latest stories about one asset, with links, or the whole watchlist
 *                     (news.js, from the hourly news watch's news.json)
 *   /alerts           (V6.0) the major-news and market-shock alerts of the last 7 days (news.js)
 *   /compare A B [C]  (V6.0) two or three assets side by side in plain words (compare.js)
 *   /portfolio …      (V6.0) an allocation on the Decision Radar, through the site's portfolio engine;
 *                     alone, the bot's private list, in a private chat only (portfolio.js)
 *   /status           (V6.0) data ages, failed sources and the scheduled jobs' last runs (status.js)
 *
 * Two registers, one set of numbers. The default commands translate each figure through
 * plain.js into a sentence a beginner can act on; /details prints the figures themselves. Both
 * read the same published cell, so they can describe the same asset differently but can never
 * contradict each other.
 *
 * A missing figure is shown with the snapshot's own reason, word for word, in /details; /check
 * leaves the line out and says where to read why. Every reply ends with the snapshot's date, so
 * an answer is never mistaken for a live quote.
 */

import { bold, pct, fixed, sig, price, compact, longDate, dayLabel, bothClocks, clockIn, ordinal } from './format.js';
import { resolveTicker, watchlistLines } from './tickers.js';
import { radarLines, plainRadarLines, radarCard, horizonLines, hasRadar } from './radar.js';
import { FEED_COMMANDS, newsLines, alertsLines } from './news.js';
import { compareLines } from './compare.js';
import { portfolioLines } from './portfolio.js';
import { statusLines } from './status.js';
import {
  read, trendPlain, strengthPlain, betaPlain, volatilityPlain, var95Plain, liquidityPlain,
  technicalPlain, fundamentalPlain, rotationPlain, movePlain, tierPlain, pointsPlain, trapPlain,
  gapPlain, exDividendPlain, stopPlain, stopBasisPlain, regimePlain, stressPlain,
} from './plain.js';

export const COMMANDS = ['start', 'help', 'check', 'details', 'compare', 'portfolio', 'radar', 'regime', 'triggers', 'rotation', 'upcoming', 'news', 'alerts', 'status'];
const QUADRANTS = ['Leading', 'Weakening', 'Lagging', 'Improving'];
const TIMING = { 'before-open': 'before the open', 'during-session': 'during the session', 'after-close': 'after the close' };
const STATE_MARK = { normal: '🟢', elevated: '🟡', stressed: '🔴' };
const MARKETS = { US: 'US', SG: 'SGX', UK: 'London', CRYPTO: 'crypto' };

/** "/check@QuantLensBot d05" → { name: 'check', args: 'd05' }; null for text that is not a command. */
export function parseCommand(text) {
  const match = /^\/([A-Za-z_]+)(?:@[A-Za-z0-9_]+)?(?:\s+([\s\S]*))?$/.exec(String(text ?? '').trim());
  if (!match) return null;
  return { name: match[1].toLowerCase(), args: (match[2] ?? '').trim() };
}

/** The last line of every reply: the snapshot's date, and that this is not advice. */
export function footer(context) {
  return `Snapshot ${longDate(context.asOf)} · not financial advice`;
}

export function staleLine(loaded) {
  if (!loaded.stale) return [];
  const days = Math.floor(loaded.ageHours / 24);
  return [`⚠ This snapshot is ${days} day${days === 1 ? '' : 's'} old: the daily refresh may have failed.`];
}

export function unavailable(loaded) {
  return [`QuantLens data is unreachable right now: ${loaded.problem}. Try again in a few minutes; the commands answer only from the published snapshot.`];
}

/* ------------------------------------------------------------------ */
/* /help                                                               */
/* ------------------------------------------------------------------ */

export function helpLines(loaded) {
  const lines = [
    [bold('QuantLens bot')],
    'Facts about the 30-asset QuantLens watchlist, straight from the latest daily snapshot.',
    '',
    '/check D05 · one asset in plain English: what is happening, how healthy it is, what it risks, what is coming up',
    '/details D05 · the same asset as exact figures: scores, relative strength, beta, volatility, VaR, trading costs, all three stops',
    '/compare AMD MU · two or three assets side by side, in plain words',
    '/portfolio D05 40 BRK-B 30 BTC 30 · a mix of holdings: health tiers, dividend traps, the stop sum and beta',
    '/radar · how healthy the whole watchlist is, and any dividend traps',
    '/regime · what the market mood is, and the next FOMC decision and CPI release',
    '/triggers · what fired in the latest snapshot',
    '/rotation · which groups lead and lag the S&P 500',
    '/upcoming · the next 30 days: macro events, closures, earnings, ex-dividends',
    '/news AMD · the latest stories about one asset, with links; /news alone for the whole watchlist',
    '/alerts · the major-news and market-shock alerts of the last 7 days',
    '/status · how fresh the data is, and whether the scheduled jobs ran',
    '',
    'New to this? Start with /check, and reach for /details only when you want the raw numbers.',
    'Plain-English questions work too ("how is DBS trending?"). They are answered only from the snapshot; reply to an answer to ask a follow-up.',
  ];
  if (loaded.ok) lines.push('', footer(loaded.context));
  else lines.push('', unavailable(loaded)[0]);
  return lines;
}

/* ------------------------------------------------------------------ */
/* /check                                                              */
/* ------------------------------------------------------------------ */

const has = (cell) => cell && typeof cell === 'object' && 'v' in cell && cell.v !== null;
const missing = (cell) => (cell && typeof cell === 'object' && typeof cell.na === 'string' ? cell.na : null);

/** The card of one asset, as message lines. */
export function assetCard(asset, context, env = {}) {
  const lines = [[bold(`${asset.ticker} · ${asset.name}`)]];
  const market = MARKETS[asset.market] ?? asset.market;
  const kind = asset.class === market ? market : `${market} · ${asset.class}`;
  lines.push(`${kind} · close ${asset.ccy} ${price(asset.close)} on ${longDate(asset.asOf)}${asset.status && asset.status !== 'fresh' ? ` (${asset.status})` : ''}`);
  const gaps = new Map(); // reason -> labels: a reason shared by several figures is written once
  const gap = (label, cell) => {
    const reason = missing(cell);
    if (reason) gaps.set(reason, [...(gaps.get(reason) ?? []), label]);
  };
  const row = (items) => {
    const shown = items.filter(Boolean);
    if (shown.length) lines.push(shown.join(' · '));
  };

  row([
    has(asset.trend) ? `Trend: ${asset.trend.v}` : (gap('Trend', asset.trend), null),
    has(asset.technical) ? `Technical ${fixed(asset.technical.v, 0)}` : (gap('Technical score', asset.technical), null),
    has(asset.fundamental) ? `Fundamental ${fixed(asset.fundamental.v, 0)}` : (gap('Fundamental score', asset.fundamental), null),
  ]);
  const vs = asset.rs1m && asset.rs1m.vs ? ` vs ${asset.rs1m.vs}` : '';
  row([
    has(asset.rs1m) ? `RS 1M ${pct(asset.rs1m.v, 1, { signed: true })}` : (gap('RS 1M', asset.rs1m), null),
    has(asset.rs3m) ? `RS 3M ${pct(asset.rs3m.v, 1, { signed: true })}${vs}` : (gap('RS 3M', asset.rs3m), null),
  ]);
  row([
    has(asset.rotation) ? `Rotation vs S&P 500 (USD): ${asset.rotation.v}${asset.group ? ` · group ${asset.group}` : ''}` : (gap('Rotation', asset.rotation), null),
  ]);
  row([
    has(asset.beta) ? `Beta ${fixed(asset.beta.v, 2)}` : (gap('Beta', asset.beta), null),
    has(asset.ewmaVol) ? `EWMA vol ${pct(asset.ewmaVol.v, 1)} a year` : (gap('EWMA volatility', asset.ewmaVol), null),
    has(asset.var95) ? `1-day VaR 95% ${pct(asset.var95.v, 1)}` : (gap('VaR 95%', asset.var95), null),
  ]);
  if (asset.shock && typeof asset.shock.ret === 'number') {
    lines.push(`Last move ${pct(asset.shock.ret, 1, { signed: true })} (${fixed(asset.shock.z, 1, { signed: true })}σ) on ${longDate(asset.shock.date)}`);
  } else gap('Last move', asset.shock);
  row([
    has(asset.spread) ? `Spread at least ${pct(asset.spread.v, 3)} (one tick)` : (gap('Spread', asset.spread), null),
    has(asset.amihud) ? `Amihud ${sig(asset.amihud.v, 2)} bp per US$1M` : (gap('Amihud', asset.amihud), null),
    has(asset.adv) ? `traded ${asset.adv.ccy ?? asset.ccy} ${compact(asset.adv.v)} a day` : (gap('Traded value', asset.adv), null),
  ]);
  const earnings = asset.nextEarnings;
  if (earnings && earnings.date) {
    const when = TIMING[earnings.timing] ?? 'time not known';
    const days = Number.isInteger(earnings.tradingDays) ? ` (${earnings.tradingDays} trading day${earnings.tradingDays === 1 ? '' : 's'})` : '';
    lines.push(`Next earnings ~${longDate(earnings.date)}, ${when}${days}`);
  } else gap('Next earnings', earnings);
  const dividend = asset.nextExDividend;
  if (dividend && dividend.date) lines.push(`Next ex-dividend ${dividend.estimated ? '~' : ''}${longDate(dividend.date)}${dividend.estimated ? ' (estimated)' : ''}`);
  else gap('Next ex-dividend', dividend);
  // V5.0: the Decision Radar's tier, score and trap, the medium stop and its warnings.
  const radar = radarCard(asset, context);
  lines.push(...radar.lines);
  for (const [label, reason] of radar.gaps) gap(label, { na: reason });

  for (const [reason, labels] of gaps) lines.push(`${labels.join(', ')}: N/A. ${reason}`);
  lines.push(footer(context));
  if (env.SITE_URL) lines.push(`${env.SITE_URL}?t=${encodeURIComponent(asset.ticker)}`);
  return lines;
}

/* ------------------------------------------------------------------ */
/* /details: the same asset, as exact figures                          */
/* ------------------------------------------------------------------ */

/**
 * The full quant card: everything assetCard prints, plus the Decision Radar's four points and
 * all three stop horizons. This is the view that carries every N/A reason word for word.
 */
export function detailsCard(asset, context, env = {}) {
  const lines = assetCard(asset, context, env);
  const extra = horizonLines(asset, context);
  if (!extra.length) return lines;
  // Keep the footer (and the link under it) last: the horizons go in just above them.
  const tail = env.SITE_URL ? 2 : 1;
  // The block below lists the medium stop beside the other two, so the card's standalone
  // medium line would print the same sentence twice. An N/A medium keeps its line: that one
  // carries the snapshot's reason and is not repeated word for word below.
  const body = lines.slice(0, -tail)
    .filter((line) => !(typeof line === 'string' && line.startsWith('Medium stop, 3 to 6 months')));
  return [...body, ...extra, ...lines.slice(-tail)];
}

/* ------------------------------------------------------------------ */
/* /check: the same asset, in plain English                            */
/* ------------------------------------------------------------------ */

const sentence = (text) => (text ? `${text[0].toUpperCase()}${text.slice(1)}` : text);
const finite = (value) => typeof value === 'number' && Number.isFinite(value);

/** "15 Feb 2027, after the close, 58 trading days away" */
function earningsWhen(earnings) {
  const when = TIMING[earnings.timing] ?? 'time not known';
  const days = Number.isInteger(earnings.tradingDays)
    ? `, ${earnings.tradingDays} trading day${earnings.tradingDays === 1 ? '' : 's'} away` : '';
  return `${longDate(earnings.date)}, ${when}${days}`;
}

/**
 * One asset for someone who does not read charts: what is happening, how healthy it is, what it
 * risks, what is coming up, and its risk boundary for a 3-to-6-month hold (the radar's medium
 * two-stage stop: initial stop, breakeven trigger and trail, with its ex-dividend and
 * earnings-gap warnings, as the V5.0 plan asks of /check). Every sentence is a
 * figure from the snapshot put through plain.js; a figure the snapshot does not carry simply
 * leaves its line out, and the closing line points at /details, which says why it is missing.
 */
export function plainCard(asset, context, env = {}) {
  const market = MARKETS[asset.market] ?? asset.market;
  const kind = asset.class === market ? market : `${market} ${asset.class}`;
  const lines = [
    [bold(asset.name)],
    `${asset.ticker} · ${kind} · ${asset.ccy} ${price(asset.close)} on ${longDate(asset.asOf)}`
      + `${asset.status && asset.status !== 'fresh' ? ` (${asset.status})` : ''}`,
  ];
  const section = (title, body) => {
    const shown = body.filter(Boolean);
    if (shown.length) lines.push('', [bold(title)], ...shown);
  };

  // --- What is happening ------------------------------------------------
  const standing = [
    rotationPlain(has(asset.rotation) ? asset.rotation.v : null),
    strengthPlain(read(asset.rs3m), asset.rs1m ? asset.rs1m.vs : null),
  ].filter(Boolean).join(' · ');
  const move = asset.shock && finite(asset.shock.ret) ? movePlain(asset.shock.ret, asset.shock.z) : null;
  const reading = [technicalPlain(read(asset.technical)), fundamentalPlain(read(asset.fundamental))].filter(Boolean);
  section('What is happening', [
    trendPlain(has(asset.trend) ? asset.trend.v : null),
    standing,
    move ? `It ${move}.` : null,
    reading.length ? `${sentence(reading.join(', and '))}.` : null,
  ]);

  // --- Health check (V5.0) ----------------------------------------------
  section('Health check', [tierPlain(asset.radar), pointsPlain(asset.radar), trapPlain(asset.radar)]);

  // --- What it risks ----------------------------------------------------
  const risk = [
    betaPlain(read(asset.beta)),
    volatilityPlain(read(asset.ewmaVol)),
    var95Plain(read(asset.var95)),
    liquidityPlain(read(asset.amihud)),
  ].filter(Boolean);
  section('What it risks', [risk.length ? `${sentence(risk.join(' · '))}.` : null]);

  // --- Coming up --------------------------------------------------------
  const coming = [];
  if (asset.nextEarnings && asset.nextEarnings.date) {
    coming.push(`Earnings around ${earningsWhen(asset.nextEarnings)}. Results can move the price sharply.`);
  }
  if (asset.nextExDividend && asset.nextExDividend.date) {
    coming.push(`Goes ex-dividend ${asset.nextExDividend.estimated ? 'around ' : 'on '}${longDate(asset.nextExDividend.date)}.`
      + ' You must already own it before that date to receive the payout, and the price usually drops by roughly the dividend that morning.');
  }
  section('Coming up', coming);

  // --- Risk boundary: the medium two-stage stop and its warnings (V5.0) ---
  const radar = asset.radar;
  const levels = radar && radar.stops ? stopPlain(radar.stops.medium, asset.ccy, radar.tick) : null;
  if (levels) {
    section('Risk boundary for a 3-to-6-month hold', [
      ...levels,
      stopBasisPlain(context.stress && context.stress.state),
      exDividendPlain(radar.warnings),
      gapPlain(radar.warnings, 'medium'),
    ]);
  }

  lines.push('', `Exact figures and anything missing: /details ${asset.ticker}`);
  lines.push(footer(context));
  if (env.SITE_URL) lines.push(`${env.SITE_URL}?t=${encodeURIComponent(asset.ticker)}`);
  return lines;
}

/* ------------------------------------------------------------------ */

/** /check and /details share their argument handling; only the card differs. */
function cardLines(args, context, env, { name, card }) {
  if (!args) {
    return [`Which asset? For example /${name} D05, /${name} BTC or /${name} TSLA.`, '', ...watchlistLines(context.assets)];
  }
  const found = resolveTicker(args, context.assets);
  if (found.asset) return card(found.asset, context, env);
  const guess = found.suggestion ? ` Did you mean ${found.suggestion.ticker} (${found.suggestion.name})?` : '';
  return [`${found.query} isn't tracked in QuantLens.${guess}`, '', 'The watchlist:', ...watchlistLines(context.assets)];
}

/* ------------------------------------------------------------------ */
/* /regime                                                             */
/* ------------------------------------------------------------------ */

function curveLine(regime) {
  const { vix, vix3m } = regime.levels ?? {};
  const ratio = fixed(regime.ratio, 2);
  if (regime.inverted || regime.state === 'stressed') {
    const streak = Number.isInteger(regime.invertedStreak) && regime.invertedStreak > 0 ? `, ${ordinal(regime.invertedStreak)} session in a row` : '';
    return `VIX ${fixed(vix, 1)} above VIX3M ${fixed(vix3m, 1)} (ratio ${ratio}): the curve is inverted${streak}`;
  }
  const shape = regime.ratio < (regime.rules?.elevatedRatio ?? 0.95) ? 'the curve slopes up (contango)' : 'the curve is flat';
  return `VIX ${fixed(vix, 1)} and VIX3M ${fixed(vix3m, 1)} (ratio ${ratio}): ${shape}`;
}

export function regimeLines(context) {
  const regime = context.regime;
  const lines = [];
  if (!regime || regime.status === 'unavailable' || !regime.levels) {
    lines.push([bold('Market regime: unavailable')], 'The VIX curve could not be read for this snapshot.');
  } else {
    lines.push([bold(`Market regime: ${regime.state}`), ` ${STATE_MARK[regime.state] ?? ''}`.trimEnd()]);
    lines.push(curveLine(regime));
    lines.push(`VIX9D ${fixed(regime.levels.vix9d, 1)} · reading of ${longDate(regime.asOf)}${regime.status === 'stale' ? ' (an older reading)' : ''}`);
  }
  for (const [kind, name] of [['fomc-decision', 'FOMC rate decision'], ['cpi', 'US CPI release']]) {
    const next = context.events.find((event) => event.kind === kind && event.at);
    lines.push(next ? `Next ${next.label ?? name}: ${bothClocks(next.at)}` : `No ${name} in the next 30 days of the snapshot.`);
  }
  if (hasRadar(context) && context.stress.state) {
    // V5.0: the VIX curve is now one of three pillars, and the regime they make widens the radar's stops.
    const stress = context.stress;
    lines.push(`Macro regime (three pillars): ${stress.state} ×${fixed(stress.multiplier, 2)}, ${stress.flags} of ${stress.active} flagged · /radar for the pillars`);
    lines.push('Context: the regime changes no score, trend regime or position size; its multiplier widens the Decision Radar\'s stops.');
  } else {
    lines.push('Context only: the regime changes no score, trend regime or position size.');
  }
  lines.push(footer(context));
  return lines;
}

/* ------------------------------------------------------------------ */
/* /triggers                                                           */
/* ------------------------------------------------------------------ */

function moveText(move) {
  const z = typeof move.zScore === 'number' ? `${fixed(move.zScore, 1, { signed: true })}σ` : 'σ not known';
  const size = move.rule === 'size' && typeof move.threshold === 'number' ? `, beyond ${fixed(move.threshold * 100, 0)}%` : '';
  return `${move.ticker} ${pct(move.dailyReturn, 1, { signed: true })} (${z}${size})`;
}

/** "Macro regime: Calm ×1.00 → Cautious ×1.15 (newly flagged: credit)" (V5.2). */
export function stressChangeText(change) {
  const times = (value) => (typeof value === 'number' ? ` ×${fixed(value, 2)}` : '');
  const parts = [];
  if (change.raised && change.raised.length) parts.push(`newly flagged: ${change.raised.join(', ')}`);
  if (change.cleared && change.cleared.length) parts.push(`cleared: ${change.cleared.join(', ')}`);
  return `Macro regime: ${change.from}${times(change.previousMultiplier)} → ${change.to}${times(change.multiplier)}${parts.length ? ` (${parts.join('; ')})` : ''}`;
}

/** "AMD Neutral → Dead Money (score 0)" or "CSPX.L Dead Money → Neutral (score 2, held two closes)" (V5.2). */
export function tierChangeText(change) {
  const score = typeof change.score === 'number' ? `score ${change.score}` : 'score not known';
  return `${change.ticker} ${change.from} → ${change.to} (${score}${change.direction === 'out' ? ', held two closes' : ''})`;
}

/** "⚠️ AMD guidance cut" or "🚨 S&P 500 −5.2% on the day" (V6.0: an alert of the hourly news watch). */
export function alertTriggerText(alert) {
  const mark = alert.severity === 'critical' ? '🚨' : '⚠️';
  if (alert.type === 'news') return `${mark} ${alert.ticker} ${String(alert.label ?? 'news').toLowerCase()}`;
  if (alert.vix && typeof alert.price === 'number') return `${mark} VIX at ${fixed(alert.price, 1)}`;
  return `${mark} ${alert.name}${typeof alert.move === 'number' ? ` ${pct(alert.move, 1, { signed: true })} on the day` : ''}`;
}

/** "MU +12.4% (2.1× its typical ±5.9%)" (V6.0: the session after an earnings release). */
export function reactionText(reaction) {
  const move = pct(reaction.move, 1, { signed: true });
  if (typeof reaction.typical !== 'number' || typeof reaction.ratio !== 'number') return `${reaction.ticker} ${move} (too few past releases to compare)`;
  return `${reaction.ticker} ${move} (${fixed(reaction.ratio, 1)}× its typical ±${pct(reaction.typical, 1)})`;
}

/** "turned positive", or "more positive" / "less positive" when the label held (V5.2). */
export function toneChange(tone) {
  const label = tone.to ?? 'neutral';
  if (tone.from !== tone.to) return `turned ${label}`;
  if (label === 'neutral') return 'still neutral';
  return `${Math.abs(tone.after) > Math.abs(tone.before) ? 'more' : 'less'} ${label}`;
}

export function triggerLines(context) {
  const triggers = context.triggers;
  const lines = [[bold(`Triggers in the snapshot of ${longDate(context.asOf)}`)]];
  if (!triggers.length) {
    lines.push('A quiet day: no alerts, big moves, earnings reactions, trend flips, Dead Money crossings, macro-regime or VIX curve change, FOMC or CPI within 48 hours, earnings within 5 trading days or tone shifts.');
    lines.push(footer(context));
    return lines;
  }
  const of = (kind) => triggers.filter((trigger) => trigger.kind === kind);
  for (const event of of('macro')) lines.push(`• ${event.label}: ${bothClocks(event.at)}`);
  for (const vix of of('vix')) {
    lines.push(vix.change === 'inverted'
      ? `• VIX curve inverted, day 1: VIX ${fixed(vix.vix, 1)} above VIX3M ${fixed(vix.vix3m, 1)}`
      : `• VIX curve no longer inverted: ${vix.state} after ${vix.priorStreak} inverted session${vix.priorStreak === 1 ? '' : 's'} (VIX ${fixed(vix.vix, 1)}, VIX3M ${fixed(vix.vix3m, 1)})`);
  }
  for (const change of of('stress')) lines.push(`• ${stressChangeText(change)}`);
  if (of('alert').length) lines.push(`• Alerts sent in the 24 hours before the snapshot: ${of('alert').map(alertTriggerText).join(' · ')} (/alerts)`);
  if (of('move').length) lines.push(`• Big moves: ${of('move').map(moveText).join(' · ')}`);
  if (of('reaction').length) lines.push(`• Earnings reactions: ${of('reaction').map(reactionText).join(' · ')}`);
  if (of('flip').length) lines.push(`• Trend flips (held two closes): ${of('flip').map((flip) => `${flip.ticker} ${flip.from} → ${flip.to}`).join(' · ')}`);
  if (of('tier').length) lines.push(`• Radar tiers: ${of('tier').map(tierChangeText).join(' · ')}`);
  for (const earnings of of('earnings')) {
    const when = TIMING[earnings.timing] ?? 'time not known';
    const size = typeof earnings.typicalMove === 'number' && typeof earnings.worstMove === 'number'
      ? ` · typical move ±${pct(earnings.typicalMove, 1)}, worst ${pct(earnings.worstMove, 1, { signed: true })}` : '';
    lines.push(`• Earnings: ${earnings.ticker} ~${dayLabel(earnings.date)}, ${when} (${earnings.tradingDays} trading day${earnings.tradingDays === 1 ? '' : 's'})${size}`);
  }
  for (const tone of of('tone')) {
    lines.push(`• Headline tone: ${tone.ticker} ${toneChange(tone)} (${fixed(tone.before, 2, { signed: true })} → ${fixed(tone.after, 2, { signed: true })})`);
    if (tone.headline) lines.push(`   “${tone.headline}”`);
  }
  lines.push(`Computed when the snapshot was built (${String(context.builtAt ?? context.asOf).replace('T', ' ').replace('Z', ' UTC')}), against the snapshot before it.`);
  lines.push(footer(context));
  return lines;
}

/* ------------------------------------------------------------------ */
/* /rotation                                                           */
/* ------------------------------------------------------------------ */

export function rotationLines(context) {
  const { groups = [] } = context.rotation;
  const lines = [[bold('Rotation vs the S&P 500 in USD')], 'Group medians of relative strength over 3 months · 1 month.'];
  for (const quadrant of QUADRANTS) {
    const members = groups.filter((group) => group.quadrant === quadrant).sort((a, b) => (b.rs3m ?? 0) - (a.rs3m ?? 0));
    lines.push('', [bold(`${quadrant}${members.length ? '' : ': none'}`)]);
    for (const group of members) lines.push(`${group.group}: ${pct(group.rs3m, 1, { signed: true })} · ${pct(group.rs1m, 1, { signed: true })} (${group.members.join(', ')})`);
  }
  const unplaced = groups.filter((group) => !QUADRANTS.includes(group.quadrant));
  if (unplaced.length) lines.push('', `No reading: ${unplaced.map((group) => group.group).join(', ')}`);
  lines.push('', 'A description of the past one and three months, not a signal.', footer(context));
  return lines;
}

/* ------------------------------------------------------------------ */
/* /upcoming                                                           */
/* ------------------------------------------------------------------ */

function eventText(event) {
  switch (event.kind) {
    case 'earnings': {
      const size = typeof event.typicalMove === 'number' && typeof event.worstMove === 'number'
        ? `; typical move ±${pct(event.typicalMove, 1)}, worst ${pct(event.worstMove, 1, { signed: true })}` : '';
      return `earnings ${event.ticker} (${TIMING[event.timing] ?? 'time not known'}${size})`;
    }
    case 'ex-dividend':
      return `ex-dividend ${event.ticker}${event.estimated ? ' (estimated)' : ''}`;
    case 'fomc-decision':
    case 'cpi':
    case 'fomc-minutes': {
      if (!event.at) return event.label;
      const sgt = clockIn(event.at, 'Asia/Singapore');
      return `${event.label} at ${clockIn(event.at, 'America/New_York').time} ET (${sgt.weekday} ${sgt.time} SGT)`;
    }
    default:
      return event.label ?? event.kind;
  }
}

export function upcomingLines(context) {
  const lines = [[bold('The next 30 days')]];
  if (!context.events.length) {
    lines.push('Nothing scheduled: no FOMC, CPI, market closures, watchlist earnings or ex-dividend dates.');
  } else {
    const byDate = new Map();
    for (const event of context.events) byDate.set(event.date, [...(byDate.get(event.date) ?? []), eventText(event)]);
    for (const [day, items] of byDate) lines.push([bold(dayLabel(day)), `: ${items.join(' · ')}`]);
  }
  lines.push('Counted from the snapshot date. Earnings dates come from company calendars and can move.');
  lines.push(footer(context));
  return lines;
}

/* ------------------------------------------------------------------ */
/* The plain-English editions of /regime, /rotation and /upcoming      */
/*                                                                     */
/* The detailed versions above stay exactly as they are: digest.js     */
/* feeds them to the model, and numbers.js checks its answers against  */
/* that same text, so the figures must survive there unchanged.        */
/* ------------------------------------------------------------------ */

export function plainRegimeLines(context) {
  const regime = context.regime;
  const mood = regime && regime.state ? regimePlain(regime.state) : null;
  const lines = [[bold('What the market mood is')]];
  if (!mood || !regime.levels || regime.status === 'unavailable') {
    lines.push('The market-mood gauge could not be read for this snapshot.');
  } else {
    lines.push(`${mood.mark} ${mood.title}`, mood.meaning);
    if (regime.inverted && Number.isInteger(regime.invertedStreak) && regime.invertedStreak > 0) {
      lines.push(`It has stayed that way for ${regime.invertedStreak} session${regime.invertedStreak === 1 ? '' : 's'} in a row.`);
    }
    lines.push(`Reading of ${longDate(regime.asOf)}${regime.status === 'stale' ? ' (an older reading)' : ''}.`);
  }
  lines.push('');
  for (const [kind, name] of [['fomc-decision', 'FOMC rate decision'], ['cpi', 'US CPI release']]) {
    const next = context.events.find((event) => event.kind === kind && event.at);
    lines.push(next ? `Next ${next.label ?? name}: ${bothClocks(next.at)}` : `No ${name} in the next 30 days of the snapshot.`);
  }
  lines.push('Both can move everything at once: the Fed sets the price of money, and CPI is the inflation reading it watches.');
  if (hasRadar(context) && context.stress.state) {
    const backdrop = stressPlain(context.stress.state);
    if (backdrop) lines.push('', `${backdrop.mark} Wider backdrop: ${backdrop.meaning}. /radar shows what is flashing.`);
  }
  lines.push('', 'Background only: this changes no score, no trend and no position size.', footer(context));
  return lines;
}

const QUADRANT_PLAIN = {
  Leading: 'Ahead, and still gaining',
  Weakening: 'Ahead, but losing steam',
  Lagging: 'Behind, and still slipping',
  Improving: 'Behind, but catching up',
};

export function plainRotationLines(context) {
  const { groups = [] } = context.rotation;
  const lines = [
    [bold('Which groups lead and lag')],
    'Each group against the S&P 500 in US dollars, over the past 3 months.',
  ];
  for (const quadrant of QUADRANTS) {
    const members = groups.filter((group) => group.quadrant === quadrant).sort((a, b) => (b.rs3m ?? 0) - (a.rs3m ?? 0));
    lines.push('', [bold(QUADRANT_PLAIN[quadrant]), members.length ? '' : ': none']);
    for (const group of members) lines.push(`${group.group} · ${pct(group.rs3m, 1, { signed: true })} · ${group.members.join(', ')}`);
  }
  const unplaced = groups.filter((group) => !QUADRANTS.includes(group.quadrant));
  if (unplaced.length) lines.push('', `No reading yet: ${unplaced.map((group) => group.group).join(', ')}`);
  lines.push('', 'This describes the last one and three months. It is not a signal, and leading groups do not have to keep leading.', footer(context));
  return lines;
}

/** The same events as upcomingLines, said in terms of what they mean for a holder. */
function plainEventText(event) {
  switch (event.kind) {
    case 'earnings': {
      const size = typeof event.typicalMove === 'number'
        ? `, and usually moves about ${pct(event.typicalMove, 1)} that day` : '';
      return `${event.ticker} reports earnings ${TIMING[event.timing] ?? 'at a time not yet known'}${size}`;
    }
    case 'ex-dividend':
      return `${event.ticker} goes ex-dividend${event.estimated ? ' (estimated)' : ''}`;
    case 'fomc-decision':
    case 'cpi':
    case 'fomc-minutes': {
      if (!event.at) return event.label;
      const sgt = clockIn(event.at, 'Asia/Singapore');
      return `${event.label}, ${clockIn(event.at, 'America/New_York').time} ET (${sgt.weekday} ${sgt.time} SGT)`;
    }
    default:
      return event.label ?? event.kind;
  }
}

export function plainUpcomingLines(context) {
  const lines = [[bold('What is coming up')], 'The next 30 days from the snapshot date.'];
  if (!context.events.length) {
    lines.push('', 'Nothing scheduled: no Fed decision, inflation reading, market closure, earnings or ex-dividend date.');
  } else {
    const byDate = new Map();
    for (const event of context.events) byDate.set(event.date, [...(byDate.get(event.date) ?? []), plainEventText(event)]);
    lines.push('');
    for (const [day, items] of byDate) lines.push([bold(dayLabel(day)), `: ${items.join(' · ')}`]);
  }
  if (context.events.some((event) => event.kind === 'ex-dividend')) {
    lines.push('', 'Ex-dividend: you must already own the shares before that date to receive the payout, and the price usually drops by roughly the dividend that morning.');
  }
  lines.push('Earnings dates come from company calendars and can move.', footer(context));
  return lines;
}

/* ------------------------------------------------------------------ */

/**
 * The reply to a command, as message lines.
 * @param {{ name:string, args:string }} command
 * @param {{ ok:boolean, context?:object, problem?:string, stale?:boolean, ageHours?:number }} loaded
 * @param {{ feed?:{ ok:boolean, doc?:object, problem?:string }, now?:Date, status?:object, privateChat?:boolean }} [extras]
 *   V6.0: for /news and /alerts the file they read, and for /status every source it reads, loaded
 *   by index.js; privateChat lets /portfolio alone show the bot's private list
 */
export function runCommand(command, loaded, env = {}, extras = {}) {
  if (command.name === 'start' || command.name === 'help') return helpLines(loaded);
  if (!COMMANDS.includes(command.name)) return [`/${command.name} isn't a command here.`, '', ...helpLines(loaded)];
  if (FEED_COMMANDS.has(command.name)) {
    const feed = extras.feed ?? { ok: false, problem: 'the file was not loaded' };
    const now = extras.now ?? new Date();
    return command.name === 'news' ? newsLines(command.args, feed, now) : alertsLines(feed, now);
  }
  if (command.name === 'status') {
    return extras.status ? statusLines(extras.status, env, extras.now ?? new Date()) : ['The status sources were not loaded. Try /status again.'];
  }
  if (!loaded.ok) return unavailable(loaded);
  const { context } = loaded;
  const body = {
    check: () => cardLines(command.args, context, env, { name: 'check', card: plainCard }),
    details: () => cardLines(command.args, context, env, { name: 'details', card: detailsCard }),
    compare: () => compareLines(command.args, context, env, footer),
    portfolio: () => portfolioLines(command.args, context, env, footer, { privateChat: Boolean(extras.privateChat) }),
    radar: () => [...plainRadarLines(context), footer(context)],
    regime: () => plainRegimeLines(context),
    triggers: () => triggerLines(context),
    rotation: () => plainRotationLines(context),
    upcoming: () => plainUpcomingLines(context),
  }[command.name]();
  return [...staleLine(loaded), ...body];
}
