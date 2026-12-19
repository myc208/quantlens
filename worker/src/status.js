/**
 * status.js (V6.0): /status, the health of QuantLens at a glance, for maintenance mode.
 *
 *   Data            the snapshot summary's age and which assets or readings are stale or missing,
 *                   the news watch's last scan and failed feeds, the alert log's last change
 *   Scheduled jobs  the latest run of the daily refresh, the news watch and the weekly Gemini
 *                   answer check, from the public GitHub Actions API (no token)
 *   This bot        whether plain-English questions and the private holdings list are set up,
 *                   said as on or off, never a value
 *
 * Every source is fetched at once, cached at the edge, and a failure is one line in words: /status
 * itself never fails because one source is down.
 */

import { bold, clockIn, dayLabel, longDate } from './format.js';
import { loadContext } from './context.js';
import { loadFeed, NEWS_STALE_HOURS } from './news.js';

const ZONE = 'Asia/Singapore';
const TIMEOUT_MS = 8000;
const RUNS_CACHE_SECONDS = 600;
const ALERT_DAYS = 7;
export const WORKFLOWS = [
  ['update-market-data.yml', 'Daily refresh'],
  ['news-watch.yml', 'News watch'],
  ['gemini-check.yml', 'Gemini answer check'],
];
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const MARK = { ok: '🟢', warn: '🟡', bad: '🔴', none: '⚪' };
const READING = { fresh: 'fresh', stale: 'stale', unavailable: 'missing' };

/** "17 min ago", "9 h ago", "3 days ago". */
export function ago(at, now) {
  const minutes = Math.max(0, Math.round((now.getTime() - Date.parse(at)) / 60000));
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`;
}

const when = (at) => {
  const clock = clockIn(at, ZONE);
  return `${clock.day} ${clock.time} SGT`;
};

/** The latest run of one workflow, or { problem } in words. */
export async function latestRun(env, file, { fetchImpl = fetch } = {}) {
  const repo = String(env.GITHUB_REPO ?? '');
  if (!REPO.test(repo)) return { problem: 'GITHUB_REPO is not set' };
  let response;
  try {
    response = await fetchImpl(`https://api.github.com/repos/${repo}/actions/workflows/${file}/runs?per_page=1&exclude_pull_requests=true`, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'quantlens-bot', 'x-github-api-version': '2022-11-28' },
      cf: { cacheTtl: RUNS_CACHE_SECONDS, cacheEverything: true },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    return { problem: `GitHub did not answer (${error && error.name === 'TimeoutError' ? 'timed out' : 'network error'})` };
  }
  if (response.status === 403 || response.status === 429) return { problem: 'GitHub\'s API limit was reached; try again later' };
  if (!response.ok) return { problem: `GitHub returned HTTP ${response.status}` };
  let body;
  try {
    body = await response.json();
  } catch {
    return { problem: 'GitHub\'s answer was not valid JSON' };
  }
  const run = body && Array.isArray(body.workflow_runs) ? body.workflow_runs[0] : null;
  if (!run) return { problem: 'no runs yet' };
  return { status: String(run.status ?? ''), conclusion: run.conclusion ? String(run.conclusion) : null, at: run.run_started_at ?? run.created_at ?? null };
}

/** Every source /status reads, fetched at once. Never throws. */
export async function loadStatus(env, { fetchImpl = fetch, now = () => new Date() } = {}) {
  const [context, news, alerts, ...runs] = await Promise.all([
    loadContext(env, { fetchImpl, now }),
    loadFeed(env, 'news', { fetchImpl }),
    loadFeed(env, 'alerts', { fetchImpl }),
    ...WORKFLOWS.map(([file]) => latestRun(env, file, { fetchImpl })),
  ]);
  return { context, news, alerts, runs };
}

function snapshotLines(loaded, now) {
  if (!loaded.ok) return [`${MARK.bad} Snapshot summary: unreachable (${loaded.problem})`];
  const { context } = loaded;
  const built = context.builtAt ?? context.asOf;
  const assets = context.assets;
  const behind = assets.filter((asset) => asset.status && asset.status !== 'fresh');
  const lines = [`${loaded.stale ? MARK.warn : MARK.ok} Daily snapshot of ${longDate(context.asOf)}, built ${when(built)} (${ago(built, now)})`
    + ` · ${assets.length} assets, ${behind.length ? `${behind.length} not fresh` : 'all fresh'}`];
  if (loaded.stale) lines.push('   Older than 48 hours: the daily refresh may have failed. Its last run is listed below.');
  if (behind.length) lines.push(`   ${behind.map((asset) => `${asset.ticker} (${READING[asset.status] ?? asset.status})`).join(' · ')}`);
  const readings = [['VIX curve', context.regime], ['Macro regime', context.stress]]
    .filter(([, block]) => block && block.status && block.status !== 'fresh')
    .map(([name, block]) => `${name}: ${READING[block.status] ?? block.status}`);
  if (readings.length) lines.push(`${MARK.warn} ${readings.join(' · ')}`);
  return lines;
}

function newsLine(feed, now) {
  if (!feed.ok) return `${MARK.bad} News watch file: unreachable (${feed.problem})`;
  const { doc } = feed;
  const old = (now.getTime() - Date.parse(doc.asOf)) / 3_600_000 > NEWS_STALE_HOURS;
  const feeds = doc.feeds && Number.isInteger(doc.feeds.read) && Array.isArray(doc.feeds.failed)
    ? ` · ${doc.feeds.read} feeds read, ${doc.feeds.failed.length ? `${doc.feeds.failed.length} failed (${doc.feeds.failed.slice(0, 6).join(', ')})` : 'none failed'}`
    : '';
  const failing = doc.feeds && Array.isArray(doc.feeds.failed) && doc.feeds.failed.length;
  return `${old ? MARK.warn : failing ? MARK.warn : MARK.ok} News watch: last scan ${ago(doc.asOf, now)}${feeds}${old ? ' (the hourly scan may have stopped)' : ''}`;
}

function alertLine(feed, now) {
  if (!feed.ok) return `${MARK.bad} Alert log: unreachable (${feed.problem})`;
  const { doc } = feed;
  const since = now.getTime() - ALERT_DAYS * 86_400_000;
  const recent = doc.alerts.filter((alert) => Date.parse(alert.at) >= since && ['sent', 'sent-plain', 'partial'].includes(alert.delivery));
  const failed = doc.alerts.filter((alert) => Date.parse(alert.at) >= since && alert.delivery === 'failed');
  const changed = doc.updated ? `last changed ${dayLabel(doc.updated)}` : 'no alert yet';
  return `${failed.length ? MARK.warn : MARK.ok} Alert log: ${changed} · ${recent.length} alert${recent.length === 1 ? '' : 's'} sent in the last ${ALERT_DAYS} days`
    + `${failed.length ? ` · ${failed.length} not delivered` : ''}`;
}

function runLine([, name], run, now) {
  if (run.problem) return `${MARK.none} ${name}: ${run.problem}`;
  const started = run.at ? ` ${run.status === 'completed' ? 'started' : 'since'} ${now.getTime() - Date.parse(run.at) < 86_400_000 ? ago(run.at, now) : when(run.at)}` : '';
  if (run.status !== 'completed') return `${MARK.none} ${name}: running${started}`;
  const mark = run.conclusion === 'success' ? MARK.ok : ['failure', 'timed_out', 'startup_failure'].includes(run.conclusion) ? MARK.bad : MARK.warn;
  const word = { success: 'succeeded', failure: 'failed', cancelled: 'was cancelled', timed_out: 'timed out', skipped: 'was skipped' }[run.conclusion] ?? (run.conclusion ?? 'finished');
  return `${mark} ${name}: ${word},${started}`;
}

export function statusLines(status, env = {}, now = new Date()) {
  const lines = [[bold('QuantLens status')], '', [bold('Data')]];
  lines.push(...snapshotLines(status.context, now), newsLine(status.news, now), alertLine(status.alerts, now));
  lines.push('', [bold('Scheduled jobs (GitHub Actions)')]);
  WORKFLOWS.forEach((workflow, i) => lines.push(runLine(workflow, status.runs[i], now)));
  lines.push('', [bold('This bot')]);
  lines.push(env.GEMINI_API_KEY ? `Plain-English questions: on (${env.GEMINI_MODEL || 'the default model'})` : 'Plain-English questions: off (no GEMINI_API_KEY): the slash commands still answer');
  lines.push(`Saved holdings for /portfolio: ${String(env.QUANTLENS_HOLDINGS ?? '').trim() ? 'set' : 'not set'}`);
  lines.push('', `Checked ${when(now.toISOString())}. Job results are cached for up to 10 minutes.`);
  return lines;
}
