/**
 * /news and /alerts (V6.0): the news watch's two files, read straight from GitHub. Exact text
 * against small inline documents, the routing in index.js, every failure as words, and MarkdownV2
 * safety for headlines, which are third-party text full of special characters.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  loadFeed, newsProblem, alertsProblem, newsLines, alertsLines, flagText, ageText, NEWS_SCHEMA, ALERTS_SCHEMA,
} from '../src/news.js';
import { parseCommand, runCommand, helpLines } from '../src/commands.js';
import { respond } from '../src/index.js';
import { renderLine } from '../src/format.js';
import { ENV, CHAT, COMMITTED_ALERTS, clone, fakeFetch, fakeSleep, json, markdownProblem, captureConsole } from './helpers.mjs';

const NOW = new Date('2026-12-19T10:00:00Z');
const plain = (lines) => lines.map((line) => renderLine(line, false));

const story = (title, publishedAt, extra = {}) => ({
  title, link: `https://www.reuters.com/markets/${title.length}`, outlet: 'Reuters', publishedAt, copies: 1, tone: -0.3, named: true, flag: null, ...extra,
});

export const NEWS = {
  schema: NEWS_SCHEMA,
  asOf: '2026-12-19T09:17:00Z',
  source: 'Yahoo Finance RSS',
  notes: [],
  assets: [
    {
      ticker: 'AMD', name: 'Advanced Micro Devices, Inc.', related: false, status: 'fresh', note: null,
      stories: [
        story('AMD cuts full-year guidance as data center demand slows', '2026-12-19T08:05:00Z', {
          copies: 3, tone: -0.402,
          flag: { type: 'guidance', label: 'Guidance cut', status: 'alert', severity: 'major', waitingFor: null },
        }),
        story('AMD [AI] chips: what *investors* need to know (Q4_2026)', '2026-12-18T21:00:00Z', { tone: 0.0, outlet: 'Motley Fool', link: null }),
        story('Wells Fargo sets $650 AMD target', '2026-12-17T10:00:00Z', { tone: 0.5574 }),
      ],
    },
    {
      ticker: 'D05.SI', name: 'DBS Group Holdings Ltd', related: false, status: 'fresh', note: null,
      stories: [story('Straits Times Index slips as banks lag', '2026-12-19T06:00:00Z', { named: false, tone: 0 })],
    },
    {
      ticker: 'NVDA', name: 'Nvidia', related: true, status: 'fresh', note: null,
      stories: [story('Nvidia sinks as export curbs widen', '2026-12-19T07:30:00Z', {
        tone: 0, flag: { type: 'crash', label: 'Crash', status: 'watching', severity: null, waitingFor: 'the market to agree and a second headline' },
      })],
    },
    { ticker: 'BHP', name: 'BHP Group Limited (ADR)', related: false, status: 'unavailable', note: 'The news feed could not be reached in this scan.', stories: [] },
  ],
};

export const ALERTS = {
  schema: ALERTS_SCHEMA,
  updated: '2026-12-19T09:17:30Z',
  notes: [],
  alerts: [
    { id: 'news:AMD:guidance:2026-12-19T08:05:00Z', kind: 'news', at: '2026-12-19T09:17:00Z', severity: 'major', ticker: 'AMD', name: 'Advanced Micro Devices, Inc.', related: false,
      type: 'guidance', label: 'Guidance cut', title: 'AMD cuts full-year guidance as data center demand slows', link: 'https://www.reuters.com/markets/amd',
      outlet: 'Reuters', publishedAt: '2026-12-19T08:05:00Z', headlines: 3, market: { session: '2026-12-18', move: -0.084, z: -3.12, rule: 'sigma', threshold: 0.1 },
      moves: [], review: null, delivery: 'sent', quiet: false },
    { id: 'shock:^GSPC:critical:2026-12-18', kind: 'shock', at: '2026-12-18T18:17:00Z', severity: 'critical', ticker: '^GSPC', name: 'S&P 500', vix: false,
      move: -0.0521, price: 5669, previousClose: 5980.1, session: '2026-12-18', delivery: 'sent', quiet: true },
    { id: 'news:TSLA:fraud:2026-12-17T01:00:00Z', kind: 'news', at: '2026-12-17T02:17:00Z', severity: 'critical', ticker: 'TSLA', name: 'Tesla, Inc.', related: false,
      type: 'fraud', label: 'Fraud or charges', title: 'Old story', link: null, outlet: null, publishedAt: '2026-12-17T01:00:00Z', headlines: 2, market: null,
      moves: [], review: { by: 'gemini-test', verdict: 'dismissed', why: 'a lawsuit advert' }, delivery: 'dismissed', quiet: false },
    { id: 'shock:BTC-USD:major:2026-12-01', kind: 'shock', at: '2026-12-01T03:17:00Z', severity: 'major', ticker: 'BTC-USD', name: 'Bitcoin', vix: false,
      move: -0.11, price: 80000, previousClose: 89887, session: '2026-12-01', delivery: 'sent', quiet: false },
  ],
};

const feed = (doc) => ({ ok: true, doc });

test('the two documents are checked before use, and the committed alert log passes', () => {
  assert.equal(newsProblem(NEWS), null);
  assert.equal(alertsProblem(ALERTS), null);
  assert.equal(alertsProblem(COMMITTED_ALERTS), null);
  assert.match(newsProblem({ ...NEWS, schema: 'x' }), /schema "x"/);
  assert.match(newsProblem({ ...NEWS, asOf: 'soon' }), /asOf/);
  assert.match(newsProblem({ ...NEWS, assets: [] }), /lists no assets/);
  assert.match(alertsProblem({ ...ALERTS, alerts: [{ id: 'a', at: 'never' }] }), /no valid alerts list/);
  assert.match(alertsProblem(null), /not an object/);
});

test('each file is fetched from its own URL, cached at the edge, and failures come back in words', async () => {
  const fetchImpl = fakeFetch({ news: NEWS, alerts: ALERTS });
  const news = await loadFeed(ENV, 'news', { fetchImpl });
  const alerts = await loadFeed(ENV, 'alerts', { fetchImpl });
  assert.equal(news.ok, true);
  assert.equal(alerts.ok, true);
  assert.deepEqual(fetchImpl.calls.map((call) => call.url), [ENV.NEWS_URL, ENV.ALERTS_URL]);
  assert.deepEqual(fetchImpl.calls[0].init.cf, { cacheTtl: 300, cacheEverything: true });
  const cases = [
    [{ news: () => json({}, 404) }, 'GitHub returned HTTP 404 for the news file'],
    [{ news: () => new Response('<html>', { status: 200 }) }, 'the news file is not valid JSON'],
    [{ news: { ...NEWS, schema: 'old' } }, `the news file has schema "old", not ${NEWS_SCHEMA}`],
  ];
  for (const [fakes, problem] of cases) assert.deepEqual(await loadFeed(ENV, 'news', { fetchImpl: fakeFetch(fakes) }), { ok: false, problem });
  assert.deepEqual(await loadFeed({ ...ENV, NEWS_URL: '' }, 'news', { fetchImpl }), { ok: false, problem: 'NEWS_URL is not set' });
  const down = await loadFeed(ENV, 'alerts', { fetchImpl: async () => { throw new TypeError('fetch failed'); } });
  assert.deepEqual(down, { ok: false, problem: 'GitHub did not answer (network error)' });
});

test('/news AMD lists its stories with outlet, age, copies, tone, flag and link', () => {
  assert.deepEqual(plain(newsLines('amd', feed(NEWS), NOW)), [
    'News · AMD (Advanced Micro Devices, Inc.)',
    '• AMD cuts full-year guidance as data center demand slows',
    '   Reuters · 1 h ago · 3 copies · tone negative',
    '   ⚠️ Alert sent: guidance cut',
    '   https://www.reuters.com/markets/55',
    '• AMD [AI] chips: what *investors* need to know (Q4_2026)',
    '   Motley Fool · 13 h ago · tone neutral',
    '• Wells Fargo sets $650 AMD target',
    '   Reuters · 2 days ago · tone positive',
    '   https://www.reuters.com/markets/32',
    '',
    'Tone is a headline score from −1 to +1, shown for context only: the alerts never use it.',
    'Read from Yahoo Finance Sat 19 Dec 5:17 PM SGT · headlines are quoted from third parties · not financial advice',
  ]);
});

test('/news for a related name, an asset whose feed names it nowhere, one that failed, and an unknown one', () => {
  const nvda = plain(newsLines('nvidia', feed(NEWS), NOW));
  assert.equal(nvda[0], 'News · NVDA (Nvidia)');
  assert.equal(nvda[1], 'Not on the watchlist: it is watched because its news can move names that are.');
  assert.ok(nvda.includes('   ⚑ Reports crash; not an alert yet (it needs the market to agree and a second headline)'));
  const dbs = plain(newsLines('DBS', feed(NEWS), NOW));
  assert.equal(dbs[0], 'News · D05.SI (DBS Group Holdings Ltd)');
  assert.equal(dbs[1], 'None of these headlines names it: they come from its feed and are about the market or its peers.');
  const bhp = plain(newsLines('BHP', feed(NEWS), NOW));
  assert.deepEqual(bhp.slice(0, 3), ['News · BHP (BHP Group Limited (ADR))', 'The news feed could not be reached in this scan.', 'No stories in its feed right now.']);
  const unknown = plain(newsLines('GME', feed(NEWS), NOW));
  assert.equal(unknown[0], "GME has no news feed in QuantLens.");
  assert.equal(unknown[1], 'Feeds: AMD D05.SI NVDA BHP');
});

test('/news alone: alerts first, then what is being watched, then the newest story naming each asset', () => {
  assert.deepEqual(plain(newsLines('', feed(NEWS), NOW)), [
    'News across the watchlist',
    '',
    'Alerts (last 72 hours)',
    '⚠️ AMD · Guidance cut: AMD cuts full-year guidance as data center demand slows',
    '',
    'Being watched',
    'They report an event, but the evidence is not yet enough for an alert.',
    '⚑ NVDA · crash: Nvidia sinks as export curbs widen',
    '',
    'Newest story naming each asset (24 hours)',
    '• AMD: AMD cuts full-year guidance as data center demand slows (Reuters, 1 h ago)',
    '• NVDA: Nvidia sinks as export curbs widen (Reuters, 2 h ago)',
    '',
    'For one asset, with links: /news AMD · the last 7 days of alerts: /alerts',
    'Read from Yahoo Finance Sat 19 Dec 5:17 PM SGT · headlines are quoted from third parties · not financial advice',
  ]);
});

test('an old news file says so, and an unreachable one says why', () => {
  const late = new Date(Date.parse(NEWS.asOf) + 9 * 3_600_000);
  assert.match(plain(newsLines('AMD', feed(NEWS), late)).at(-1), /\(9 hours ago: the hourly scan may have stopped\)/);
  assert.deepEqual(newsLines('AMD', { ok: false, problem: 'GitHub returned HTTP 404 for the news file' }, NOW),
    ['The news file is unreachable right now: GitHub returned HTTP 404 for the news file. Try again in a few minutes.']);
});

test('/alerts: the last 7 days, newest first, with the evidence; dismissed ones are only counted', () => {
  assert.deepEqual(plain(alertsLines(feed(ALERTS), NOW)), [
    'Alerts in the last 7 days',
    '⚠️ Sat 19 Dec 5:17 PM SGT · AMD · Guidance cut',
    '   AMD cuts full-year guidance as data center demand slows',
    '   Evidence: 3 headlines · AMD −8.4% that session (−3.1σ)',
    '   https://www.reuters.com/markets/amd',
    '🚨 Sat 19 Dec 2:17 AM SGT · Market shock: S&P 500 −5.2% on the day',
    '1 more was stopped by the second check (Gemini) and not sent.',
    '',
    "From the news watch's log, last changed 19 Dec 2026. Fixed rules on headlines and prices: not a forecast, not financial advice.",
  ]);
  const quiet = clone(ALERTS);
  quiet.alerts = [];
  assert.match(plain(alertsLines(feed(quiet), NOW))[1], /^None sent\. The news watch fires rarely by design/);
});

test('flags and ages read as words', () => {
  assert.equal(flagText(null), null);
  assert.equal(flagText({ type: 'fraud', label: 'Fraud or charges', status: 'alert', severity: 'critical' }), '🚨 Alert sent: fraud or charges');
  assert.equal(flagText({ type: 'probe', label: 'Investigation', status: 'dismissed' }), 'Flagged as investigation, stopped by the second check (Gemini)');
  assert.equal(flagText({ type: 'probe', label: 'Investigation', status: 'earlier' }), 'Reports investigation; this asset already had an alert in the last 72 hours');
  assert.equal(ageText('2026-12-19T09:59:00Z', NOW), '1 min ago');
  assert.equal(ageText('2026-12-19T12:00:00Z', NOW), '0 min ago');
  assert.equal(ageText('2026-12-16T09:00:00Z', NOW), '3 days ago');
});

test('headlines full of MarkdownV2 special characters still render safely', () => {
  for (const lines of [newsLines('AMD', feed(NEWS), NOW), newsLines('', feed(NEWS), NOW), alertsLines(feed(ALERTS), NOW)]) {
    for (const line of lines) assert.equal(markdownProblem(renderLine(line, true)), null, renderLine(line, false));
  }
});

test('/help lists the two new commands, and runCommand routes them to their file', () => {
  const help = plain(helpLines({ ok: false, problem: 'x' })).join('\n');
  assert.match(help, /\/news AMD · the latest stories about one asset, with links/);
  assert.match(help, /\/alerts · the major-news and market-shock alerts of the last 7 days/);
  const lines = runCommand(parseCommand('/alerts'), { ok: false, problem: 'the summary is down' }, ENV, { feed: feed(ALERTS), now: NOW });
  assert.equal(plain(lines)[0], 'Alerts in the last 7 days', 'the feed commands do not need the snapshot summary');
  assert.match(plain(runCommand(parseCommand('/news'), { ok: true }, ENV, {}))[0], /the file was not loaded/);
});

test('respond() answers /news from news.json without touching the snapshot summary, and logs no text', async () => {
  const fetchImpl = fakeFetch({ news: NEWS, context: () => { throw new Error('the summary must not be read'); } });
  let outcome;
  const logged = await captureConsole(async () => {
    outcome = await respond({ chat: { id: CHAT }, messageId: 5, text: '/news AMD' }, ENV, { fetchImpl, sleep: fakeSleep(), now: () => NOW });
  });
  assert.equal(outcome, 'sent');
  assert.deepEqual(fetchImpl.calls.filter((call) => !call.url.startsWith('https://api.telegram.org/')).map((call) => call.url), [ENV.NEWS_URL]);
  assert.match(fetchImpl.texts()[0], /News · AMD/);
  assert.deepEqual(logged.map((line) => JSON.parse(line)), [{ event: 'command', command: 'news', data: 'ok', outcome: 'sent' }]);
  for (const line of logged) assert.ok(!line.includes(String(CHAT)) && !line.includes('guidance'), line);
});
