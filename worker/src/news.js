/**
 * news.js (V6.0): /news and /alerts, from the two files the hourly news watch keeps.
 *
 *   /news <TICKER>  the latest stories that name the asset (then the rest of its feed), each with its
 *                   outlet, age, tone and link, and what the alert rules made of it
 *   /news           the whole watchlist: alerts, stories being watched, and the newest story that
 *                   names each asset in the last 24 hours
 *   /alerts         the alerts of the last 7 days, newest first
 *
 * Both files are read-only here: news.json (the `live` branch, rewritten every hour) at NEWS_URL, and
 * data/alerts.json (the default branch, changed only when an alert fires) at ALERTS_URL. Headlines
 * are third-party text: they are quoted, never followed, and never given to Gemini.
 *
 * Never throws: a failure comes back as { ok: false, problem } in words the reply can use.
 */

import { bold, clockIn, longDate } from './format.js';
import { resolveTicker } from './tickers.js';

export const NEWS_SCHEMA = 'quantlens.news/1';
export const ALERTS_SCHEMA = 'quantlens.alerts/1';
export const FEED_COMMANDS = new Set(['news', 'alerts']);
export const NEWS_STALE_HOURS = 7; // weekend scans are six hours apart
const TIMEOUT_MS = 10000;
const STORIES_SHOWN = 5;
const ALERT_DAYS = 7;
const ALERTS_SHOWN = 10;
const LATEST_SHOWN = 10;
const WATCHING_SHOWN = 5;
const ZONE = 'Asia/Singapore';

const iso = (value) => typeof value === 'string' && !Number.isNaN(Date.parse(value));

/** What is wrong with a parsed news.json, or null. */
export function newsProblem(doc) {
  if (!doc || typeof doc !== 'object') return 'the news file is not an object';
  if (doc.schema !== NEWS_SCHEMA) return `the news file has schema ${JSON.stringify(doc.schema)}, not ${NEWS_SCHEMA}`;
  if (!iso(doc.asOf)) return 'the news file has no valid asOf time';
  if (!Array.isArray(doc.assets) || !doc.assets.length || !doc.assets.every((asset) => asset && typeof asset.ticker === 'string' && Array.isArray(asset.stories))) {
    return 'the news file lists no assets';
  }
  return null;
}

/** What is wrong with a parsed data/alerts.json, or null. */
export function alertsProblem(doc) {
  if (!doc || typeof doc !== 'object') return 'the alert log is not an object';
  if (doc.schema !== ALERTS_SCHEMA) return `the alert log has schema ${JSON.stringify(doc.schema)}, not ${ALERTS_SCHEMA}`;
  if (!Array.isArray(doc.alerts) || !doc.alerts.every((alert) => alert && typeof alert.id === 'string' && iso(alert.at))) return 'the alert log has no valid alerts list';
  return null;
}

const SOURCES = {
  news: { url: 'NEWS_URL', check: newsProblem, what: 'the news file' },
  alerts: { url: 'ALERTS_URL', check: alertsProblem, what: 'the alert log' },
};

/**
 * Fetch the file a feed command reads, cached at the edge like the snapshot summary.
 * @returns {Promise<{ ok:true, doc:object } | { ok:false, problem:string }>}
 */
export async function loadFeed(env, name, { fetchImpl = fetch } = {}) {
  const source = SOURCES[name];
  const url = source ? env[source.url] : null;
  if (!url) return { ok: false, problem: `${source ? source.url : name} is not set` };
  const ttl = Number(env.CONTEXT_CACHE_SECONDS) > 0 ? Number(env.CONTEXT_CACHE_SECONDS) : 300;
  let response;
  try {
    response = await fetchImpl(url, { headers: { accept: 'application/json' }, cf: { cacheTtl: ttl, cacheEverything: true }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error) {
    return { ok: false, problem: `GitHub did not answer (${error && error.name === 'TimeoutError' ? 'timed out' : 'network error'})` };
  }
  if (!response.ok) return { ok: false, problem: `GitHub returned HTTP ${response.status} for ${source.what}` };
  let doc;
  try {
    doc = await response.json();
  } catch {
    return { ok: false, problem: `${source.what} is not valid JSON` };
  }
  const problem = source.check(doc);
  return problem ? { ok: false, problem } : { ok: true, doc };
}

/** "25 min ago", "3 h ago", "2 days ago". */
export function ageText(at, now) {
  const minutes = Math.max(0, Math.floor((now.getTime() - Date.parse(at)) / 60000));
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours} h ago` : `${Math.floor(hours / 24)} days ago`;
}

/** "Thu 19 Dec 2:05 PM SGT". */
export function sgt(at) {
  const clock = clockIn(at, ZONE);
  return `${clock.day} ${clock.time} SGT`;
}

const toneWord = (tone) => (typeof tone !== 'number' ? null : tone >= 0.05 ? 'tone positive' : tone <= -0.05 ? 'tone negative' : 'tone neutral');
const icon = (severity) => (severity === 'critical' ? '🚨' : '⚠️');

/** What the alert rules made of a story, in words, or null. */
export function flagText(flag) {
  if (!flag) return null;
  const label = String(flag.label ?? flag.type).toLowerCase();
  switch (flag.status) {
    case 'alert': return `${icon(flag.severity)} Alert sent: ${label}`;
    case 'dismissed': return `Flagged as ${label}, stopped by the second check (Gemini)`;
    case 'earlier': return `Reports ${label}; this asset already had an alert in the last 72 hours`;
    case 'watching': return `⚑ Reports ${label}; not an alert yet${flag.waitingFor ? ` (it needs ${flag.waitingFor})` : ''}`;
    default: return null;
  }
}

export function storyLines(story, now) {
  const about = [story.outlet, ageText(story.publishedAt, now), story.copies > 1 ? `${story.copies} copies` : null, toneWord(story.tone)].filter(Boolean);
  const lines = [`• ${story.title}`, `   ${about.join(' · ')}`];
  const flag = flagText(story.flag);
  if (flag) lines.push(`   ${flag}`);
  if (story.link) lines.push(`   ${story.link}`);
  return lines;
}

function newsFooter(doc, now) {
  const age = (now.getTime() - Date.parse(doc.asOf)) / 3_600_000;
  const stale = age > NEWS_STALE_HOURS ? ` (${Math.floor(age)} hours ago: the hourly scan may have stopped)` : '';
  return `Read from Yahoo Finance ${sgt(doc.asOf)}${stale} · headlines are quoted from third parties · not financial advice`;
}

/** /news <TICKER>: one asset's stories. */
export function assetNewsLines(asset, doc, now) {
  const lines = [[bold(`News · ${asset.ticker} (${asset.name})`)]];
  if (asset.related) lines.push('Not on the watchlist: it is watched because its news can move names that are.');
  if (asset.status !== 'fresh') lines.push(asset.note ?? 'The feed could not be read in the last scan.');
  const stories = asset.stories.slice(0, STORIES_SHOWN);
  if (!stories.length) lines.push('No stories in its feed right now.');
  const named = stories.filter((story) => story.named);
  if (stories.length && !named.length) lines.push('None of these headlines names it: they come from its feed and are about the market or its peers.');
  for (const story of stories) lines.push(...storyLines(story, now));
  lines.push('', 'Tone is a headline score from −1 to +1, shown for context only: the alerts never use it.', newsFooter(doc, now));
  return lines;
}

/** /news: the whole watchlist. */
export function watchlistNewsLines(doc, now) {
  const lines = [[bold('News across the watchlist')]];
  const flagged = [];
  for (const asset of doc.assets) {
    for (const story of asset.stories) if (story.flag) flagged.push({ asset, story });
  }
  const alerts = flagged.filter(({ story }) => story.flag.status === 'alert');
  const watching = flagged.filter(({ story }) => story.flag.status === 'watching');
  if (alerts.length) {
    lines.push('', [bold('Alerts (last 72 hours)')]);
    for (const { asset, story } of alerts) lines.push(`${icon(story.flag.severity)} ${asset.ticker} · ${story.flag.label}: ${story.title}`);
  }
  if (watching.length) {
    lines.push('', [bold('Being watched')], 'They report an event, but the evidence is not yet enough for an alert.');
    for (const { asset, story } of watching.slice(0, WATCHING_SHOWN)) lines.push(`⚑ ${asset.ticker} · ${String(story.flag.label).toLowerCase()}: ${story.title}`);
  }
  const day = now.getTime() - 24 * 3_600_000;
  const latest = doc.assets
    .map((asset) => ({ asset, story: asset.stories.find((story) => story.named && Date.parse(story.publishedAt) >= day) }))
    .filter(({ story }) => story)
    .sort((a, b) => Date.parse(b.story.publishedAt) - Date.parse(a.story.publishedAt))
    .slice(0, LATEST_SHOWN);
  lines.push('', [bold('Newest story naming each asset (24 hours)')]);
  if (!latest.length) lines.push('None in the last 24 hours.');
  for (const { asset, story } of latest) lines.push(`• ${asset.ticker}: ${story.title} (${[story.outlet, ageText(story.publishedAt, now)].filter(Boolean).join(', ')})`);
  lines.push('', 'For one asset, with links: /news AMD · the last 7 days of alerts: /alerts', newsFooter(doc, now));
  return lines;
}

export function newsLines(args, loaded, now = new Date()) {
  if (!loaded.ok) return [`The news file is unreachable right now: ${loaded.problem}. Try again in a few minutes.`];
  const { doc } = loaded;
  if (!args) return watchlistNewsLines(doc, now);
  const found = resolveTicker(args, doc.assets);
  if (found.asset) return assetNewsLines(found.asset, doc, now);
  const guess = found.suggestion ? ` Did you mean ${found.suggestion.ticker} (${found.suggestion.name})?` : '';
  return [`${found.query} has no news feed in QuantLens.${guess}`, `Feeds: ${doc.assets.map((asset) => asset.ticker).join(' ')}`];
}

/** One alert of the log, as lines. */
export function alertLines(alert) {
  if (alert.kind === 'shock') {
    const what = alert.vix ? `VIX at ${Number(alert.price).toFixed(1)}` : `${alert.name} ${alertMove(alert.move)} on the day`;
    return [`${icon(alert.severity)} ${sgt(alert.at)} · Market shock: ${what}`];
  }
  const lines = [`${icon(alert.severity)} ${sgt(alert.at)} · ${alert.ticker} · ${alert.label}${alert.related ? ' (not on the watchlist)' : ''}`, `   ${alert.title}`];
  const why = [`${alert.headlines} headline${alert.headlines === 1 ? '' : 's'}`];
  if (alert.market && typeof alert.market.move === 'number') {
    const sigma = typeof alert.market.z === 'number' ? ` (${alert.market.z < 0 ? '−' : '+'}${Math.abs(alert.market.z).toFixed(1)}σ)` : '';
    why.push(`${alert.ticker} ${alertMove(alert.market.move)} that session${sigma}`);
  }
  lines.push(`   Evidence: ${why.join(' · ')}`);
  if (alert.link) lines.push(`   ${alert.link}`);
  return lines;
}

function alertMove(move) {
  if (typeof move !== 'number') return '';
  const text = `${Math.abs(move * 100).toFixed(1)}%`;
  return move < 0 ? `−${text}` : `+${text}`;
}

const DELIVERED = new Set(['sent', 'sent-plain', 'partial']);

/** /alerts: the last 7 days of the log. */
export function alertsLines(loaded, now = new Date()) {
  if (!loaded.ok) return [`The alert log is unreachable right now: ${loaded.problem}. Try again in a few minutes.`];
  const since = now.getTime() - ALERT_DAYS * 86_400_000;
  const recent = loaded.doc.alerts.filter((alert) => Date.parse(alert.at) >= since).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const delivered = recent.filter((alert) => DELIVERED.has(alert.delivery));
  const dismissed = recent.filter((alert) => alert.delivery === 'dismissed').length;
  const unsent = recent.filter((alert) => alert.delivery === 'not-configured' || alert.delivery === 'failed').length;
  const lines = [[bold(`Alerts in the last ${ALERT_DAYS} days`)]];
  if (!delivered.length) {
    lines.push('None sent. The news watch fires rarely by design: a story must name the asset, report a serious event or a crash, and be backed by the market or by several headlines.');
  }
  for (const alert of delivered.slice(0, ALERTS_SHOWN)) lines.push(...alertLines(alert));
  if (delivered.length > ALERTS_SHOWN) lines.push(`…and ${delivered.length - ALERTS_SHOWN} more.`);
  if (dismissed) lines.push(`${dismissed} more ${dismissed === 1 ? 'was' : 'were'} stopped by the second check (Gemini) and not sent.`);
  if (unsent) lines.push(`${unsent} ${unsent === 1 ? 'was' : 'were'} recorded but could not be delivered.`);
  const updated = loaded.doc.updated ? `, last changed ${longDate(loaded.doc.updated)}` : '';
  lines.push('', `From the news watch's log${updated}. Fixed rules on headlines and prices: not a forecast, not financial advice.`);
  return lines;
}
