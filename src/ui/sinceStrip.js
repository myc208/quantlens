/**
 * sinceStrip.js (V6.0): what changed since the snapshot before this one, above every view.
 *
 * The daily run stores the triggers of the Telegram briefing's ⚡ block in data/bot_context.json,
 * which is deployed with the site: big moves beyond the asset's own volatility, trend flips held
 * for two closes, moves into or out of Dead Money, earnings reactions, a change of macro regime or
 * of the VIX curve, FOMC and CPI releases within 48 hours, earnings within five trading days, the
 * alerts of the last 24 hours and headline tone shifts. The strip renders those same records, so
 * the site, the briefing and the bot's /triggers can never disagree.
 *
 * Collapsed, it counts what fired; opened, it lists each one. A quiet day says so in one line. The
 * file is read once per visit and nothing is stored. Headline text is escaped.
 */

export const CONTEXT_SCHEMA = 'quantlens.bot_context/1';

const minus = (text) => text.replace('-', '−');
const signedPct = (value, digits = 1) => (typeof value === 'number' && Number.isFinite(value)
  ? `${value > 0 ? '+' : ''}${minus((value * 100).toFixed(digits))}%` : 'N/A');
const plainPct = (value, digits = 1) => (typeof value === 'number' && Number.isFinite(value) ? `${(Math.abs(value) * 100).toFixed(digits)}%` : 'N/A');
const signedNum = (value, digits) => (typeof value === 'number' && Number.isFinite(value)
  ? `${value > 0 ? '+' : ''}${minus(value.toFixed(digits))}` : 'N/A');
const num = (value, digits) => (typeof value === 'number' && Number.isFinite(value) ? value.toFixed(digits) : 'N/A');
const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

const DAY = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const WHEN = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' });
const dayLabel = (iso) => DAY.format(new Date(`${iso}T00:00:00Z`));
const TIMING = Object.freeze({ bmo: 'before the open', amc: 'after the close', dmh: 'during market hours' });

/** "⚠️ AMD guidance cut", "🚨 S&P 500 −5.2% on the day" (the bot's wording). */
export function alertWords(alert) {
  const mark = alert.severity === 'critical' ? '🚨' : '⚠️';
  if (alert.type === 'news') return `${mark} ${alert.ticker} ${String(alert.label ?? 'news').toLowerCase()}`;
  if (alert.vix && typeof alert.price === 'number') return `${mark} VIX at ${num(alert.price, 1)}`;
  return `${mark} ${alert.name}${typeof alert.move === 'number' ? ` ${signedPct(alert.move)} on the day` : ''}`;
}

/** One line of words per trigger record, in the briefing's order; an unknown kind is left out. */
const GROUPS = Object.freeze([
  { kind: 'macro', title: 'Within 48 hours', noun: ['macro release', 'macro releases'],
    words: (event) => `${event.label}: ${WHEN.format(new Date(event.at))}` },
  { kind: 'vix', title: 'VIX curve', noun: ['VIX curve change', 'VIX curve changes'],
    words: (vix) => (vix.change === 'inverted'
      ? `Inverted, day 1: VIX ${num(vix.vix, 1)} above VIX3M ${num(vix.vix3m, 1)}`
      : `No longer inverted: ${vix.state} after ${plural(vix.priorStreak, 'inverted session')} (VIX ${num(vix.vix, 1)}, VIX3M ${num(vix.vix3m, 1)})`) },
  { kind: 'stress', title: 'Macro regime', noun: ['regime change', 'regime changes'],
    words: (change) => {
      const times = (value) => (typeof value === 'number' ? ` ×${value.toFixed(2)}` : '');
      const parts = [];
      if (change.raised && change.raised.length) parts.push(`newly flagged: ${change.raised.join(', ')}`);
      if (change.cleared && change.cleared.length) parts.push(`cleared: ${change.cleared.join(', ')}`);
      return `${change.from}${times(change.previousMultiplier)} → ${change.to}${times(change.multiplier)}${parts.length ? ` (${parts.join('; ')})` : ''}`;
    } },
  { kind: 'alert', title: 'Alerts in the 24 hours before the snapshot', noun: ['alert', 'alerts'], words: alertWords },
  { kind: 'move', title: 'Big moves', noun: ['big move', 'big moves'],
    words: (move) => {
      const z = typeof move.zScore === 'number' ? `${signedNum(move.zScore, 1)}σ` : 'σ not known';
      const size = move.rule === 'size' && typeof move.threshold === 'number' ? `, beyond ${(move.threshold * 100).toFixed(0)}%` : '';
      return `${move.ticker} ${signedPct(move.dailyReturn)} (${z}${size})`;
    } },
  { kind: 'reaction', title: 'Earnings reactions', noun: ['earnings reaction', 'earnings reactions'],
    words: (reaction) => (typeof reaction.typical !== 'number' || typeof reaction.ratio !== 'number'
      ? `${reaction.ticker} ${signedPct(reaction.move)} (too few past releases to compare)`
      : `${reaction.ticker} ${signedPct(reaction.move)} (${reaction.ratio.toFixed(1)}× its typical ±${plainPct(reaction.typical)})`) },
  { kind: 'flip', title: 'Trend flips (held two closes)', noun: ['trend flip', 'trend flips'],
    words: (flip) => `${flip.ticker} ${flip.from} → ${flip.to}` },
  { kind: 'tier', title: 'Dead Money crossings', noun: ['Dead Money crossing', 'Dead Money crossings'],
    words: (change) => `${change.ticker} ${change.from} → ${change.to} (${typeof change.score === 'number' ? `score ${change.score}` : 'score not known'}${change.direction === 'out' ? ', held two closes' : ''})` },
  { kind: 'earnings', title: 'Earnings within 5 trading days', noun: ['earnings release', 'earnings releases'],
    words: (earnings) => {
      const size = typeof earnings.typicalMove === 'number' && typeof earnings.worstMove === 'number'
        ? ` · typical move ±${plainPct(earnings.typicalMove)}, worst ${signedPct(earnings.worstMove)}` : '';
      return `${earnings.ticker} ~${dayLabel(earnings.date)}, ${TIMING[earnings.timing] ?? 'time not known'} (${plural(earnings.tradingDays, 'trading day')})${size}`;
    } },
  { kind: 'tone', title: 'Headline tone', noun: ['tone shift', 'tone shifts'],
    words: (tone) => {
      const label = tone.to ?? 'neutral';
      let change = `turned ${label}`;
      if (tone.from === tone.to) change = label === 'neutral' ? 'still neutral' : `${Math.abs(tone.after) > Math.abs(tone.before) ? 'more' : 'less'} ${label}`;
      return `${tone.ticker} ${change} (${signedNum(tone.before, 2)} → ${signedNum(tone.after, 2)})${tone.headline ? `: “${tone.headline}”` : ''}`;
    } },
]);

/** The triggers grouped and in words: [{ kind, title, noun, lines }], only the groups that fired. */
export function sinceGroups(context) {
  if (!context || context.schema !== CONTEXT_SCHEMA || !Array.isArray(context.triggers)) return null;
  const groups = [];
  for (const group of GROUPS) {
    const lines = [];
    for (const trigger of context.triggers) {
      if (!trigger || trigger.kind !== group.kind) continue;
      try {
        lines.push(group.words(trigger));
      } catch {
        // a malformed record is left out
      }
    }
    if (lines.length) groups.push({ kind: group.kind, title: group.title, noun: lines.length === 1 ? group.noun[0] : group.noun[1], lines });
  }
  return groups;
}

/** "3 big moves · 1 trend flip · 2 tone shifts", or null on a quiet day. */
export function sinceSummary(groups) {
  if (!groups || !groups.length) return null;
  return groups.map((group) => `${group.lines.length} ${group.noun}`).join(' · ');
}

/** The strip's HTML ('' when the file could not be read). */
export function sinceStripHtml(context, h) {
  const groups = sinceGroups(context);
  if (groups === null) return '';
  const asOf = typeof context.asOf === 'string' && !Number.isNaN(Date.parse(context.asOf))
    ? `<time datetime="${h.esc(context.asOf)}">${h.esc(WHEN.format(new Date(context.asOf)))}</time>` : 'the latest snapshot';
  const summary = sinceSummary(groups);
  if (!summary) {
    return `<p class="since-strip__quiet">Since the snapshot before ${asOf}: a quiet day. No big moves, trend flips, Dead Money crossings, regime changes, alerts or tone shifts.</p>`;
  }
  const list = groups.map((group) => `
        <li><strong>${h.esc(group.title)}:</strong>
          ${group.lines.length === 1 ? h.esc(group.lines[0]) : `<ul>${group.lines.map((line) => `<li>${h.esc(line)}</li>`).join('')}</ul>`}</li>`).join('');
  return `
    <details class="since-strip__details">
      <summary><span class="since-strip__label">Since the snapshot before</span> ${asOf}: ${h.esc(summary)}</summary>
      <ul class="since-strip__list">${list}</ul>
      <p class="since-strip__note">The same records as the Telegram briefing's ⚡ block, computed when the snapshot was built. A move counts when it is beyond 2.5 times the asset's own daily volatility or a fixed size; a flip must hold two closes. Fixed rules on past prices: not a forecast, not advice.</p>
    </details>`;
}

/** Read the bot context deployed with the site. */
export async function loadContext(url, fetchImpl = fetch) {
  try {
    const response = await fetchImpl(url, { cache: 'no-cache' });
    if (!response.ok) return null;
    const doc = await response.json();
    return doc && doc.schema === CONTEXT_SCHEMA ? doc : null;
  } catch {
    return null;
  }
}

export function mountSinceStrip(root, app, { fetchImpl = fetch, location = window.location } = {}) {
  if (!root) return { destroy() {} };
  let cancelled = false;
  loadContext(new URL('./data/bot_context.json', location.href).href, fetchImpl).then((context) => {
    if (cancelled) return;
    const html = sinceStripHtml(context, app.h);
    root.innerHTML = html;
    root.hidden = !html;
  });
  return { destroy() { cancelled = true; } };
}
