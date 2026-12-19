/**
 * V6.0 checkpoint 2 in the bot: the buttons under /check and /details and what a press may ask
 * for, /compare, /portfolio through the site's own portfolio engine (and the private list, only
 * in a private chat), /status from every source at once, and the holdings parser they share
 * with the daily run's private alerts.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buttonCommand, buttonData, replyButtons } from '../src/buttons.js';
import { readUpdate, sendLines } from '../src/telegram.js';
import { compareArgs, compareLines } from '../src/compare.js';
import { portfolioLines, radarMetrics } from '../src/portfolio.js';
import { statusLines, loadStatus, latestRun, ago } from '../src/status.js';
import { parseCommand, runCommand, footer, helpLines } from '../src/commands.js';
import { handle } from '../src/index.js';
import { renderLine } from '../src/format.js';
import { parseHoldings, tokenKind } from '../../src/core/holdings.js';
import { analyzePortfolioRadar } from '../../src/engines/portfolioRadarEngine.js';
import { ENV, CHAT, TOKEN, FIXTURE, FIXTURE_V5, fakeFetch, fakeCtx, fakeSleep, webhook, json, markdownProblem, captureConsole, hoursAfter, clone } from './helpers.mjs';

const plain = (lines) => lines.map((line) => renderLine(line, false));
const V5 = { ok: true, context: FIXTURE_V5, stale: false };
const NOW = hoursAfter(FIXTURE_V5.asOf, 5);

/* ------------------------------------------------------------------ */
/* Buttons                                                             */
/* ------------------------------------------------------------------ */

test('a button carries only a short command, and only what buttonData wrote is read back', () => {
  assert.equal(buttonData('details', 'D05.SI'), 'q:details:D05.SI');
  assert.equal(buttonCommand('q:details:D05.SI'), '/details D05.SI');
  assert.equal(buttonCommand('q:news:^GSPC'), '/news ^GSPC');
  for (const junk of ['q:status:AMD', 'q:details:amd', 'q:details:AMD extra', 'q:details:', '/details AMD', 'q:check:A;B', null, '']) {
    assert.equal(buttonCommand(junk), null, String(junk));
  }
  for (const ticker of FIXTURE_V5.assets.map((asset) => asset.ticker)) {
    assert.ok(Buffer.byteLength(buttonData('details', ticker)) <= 64, 'Telegram allows 64 bytes of callback data');
    assert.equal(buttonCommand(buttonData('details', ticker)), `/details ${ticker}`);
  }
});

test('/check offers the exact figures, /details the plain English; both offer news and the site', () => {
  assert.deepEqual(replyButtons(parseCommand('/check dbs'), V5, ENV), [[
    { text: 'Exact figures', callback_data: 'q:details:D05.SI' },
    { text: 'News', callback_data: 'q:news:D05.SI' },
    { text: 'Open on site', url: 'https://pages.example.test/quantlens/?t=D05.SI' },
  ]]);
  assert.equal(replyButtons(parseCommand('/details BTC'), V5, ENV)[0][0].text, 'Plain English');
  assert.equal(replyButtons(parseCommand('/details BTC'), V5, { ...ENV, SITE_URL: 'http://insecure.test/' })[0].length, 2, 'only an https site gets a link');
  for (const text of ['/check', '/check GME', '/radar', '/compare AMD MU']) assert.equal(replyButtons(parseCommand(text), V5, ENV), null, text);
  assert.equal(replyButtons(parseCommand('/check AMD'), { ok: false, problem: 'down' }, ENV), null);
});

test('a button press is read as the command it stands for, and anything else is ignored', () => {
  const press = (data, chat = { id: CHAT, type: 'private' }) => ({ update_id: 1, callback_query: { id: '77', from: { id: CHAT }, data, message: { message_id: 5, chat } } });
  assert.deepEqual(readUpdate(press('q:news:AMD')), { chat: { id: CHAT, type: 'private' }, messageId: 5, text: '/news AMD', replyTo: null, callbackId: '77' });
  assert.equal(readUpdate(press('q:anything:AMD')), null);
  assert.equal(readUpdate({ callback_query: { id: '1', data: 'q:news:AMD' } }), null, 'no message, no chat to answer in');
});

test('the keyboard goes under the last message only, and survives the plain-text fallback', async () => {
  const buttons = [[{ text: 'News', callback_data: 'q:news:AMD' }]];
  const long = Array.from({ length: 300 }, (_, i) => `line ${i} ${'x'.repeat(30)}`);
  const ok = fakeFetch();
  await sendLines(ENV, CHAT, long, { fetchImpl: ok, sleep: fakeSleep(), buttons });
  const sent = ok.messages();
  assert.ok(sent.length >= 2);
  assert.deepEqual(sent.map((message) => Boolean(message.reply_markup)), [...sent.slice(1).map(() => false), true]);
  assert.deepEqual(sent.at(-1).reply_markup, { inline_keyboard: buttons });
  let first = true;
  const rejecting = fakeFetch({ telegram: (call) => {
    if (call.body.parse_mode && first) {
      first = false;
      return json({ ok: false, description: "Bad Request: can't parse entities" }, 400);
    }
    return json({ ok: true, result: {} });
  } });
  assert.equal(await sendLines(ENV, CHAT, ['one'], { fetchImpl: rejecting, sleep: fakeSleep(), buttons }), 'sent-plain');
  assert.deepEqual(rejecting.messages().at(-1).reply_markup, { inline_keyboard: buttons });
});

test('pressing "Exact figures" stops the spinner, then answers /details with its own buttons', async () => {
  const fetchImpl = fakeFetch({ context: FIXTURE_V5 });
  const ctx = fakeCtx();
  const update = { update_id: 9, callback_query: { id: 'cb-1', from: { id: CHAT }, data: 'q:details:BRK-B', message: { message_id: 3, chat: { id: CHAT, type: 'private' } } } };
  let logged;
  await captureConsole(async () => {
    const response = await handle(webhook(update), ENV, ctx, { fetchImpl, sleep: fakeSleep(), now: () => NOW });
    assert.equal(response.status, 200);
    await ctx.settled();
  }).then((lines) => { logged = lines; });
  const methods = fetchImpl.calls.filter((call) => call.method).map((call) => call.method);
  assert.equal(methods[0], 'answerCallbackQuery');
  assert.deepEqual(fetchImpl.calls[0].body, { callback_query_id: 'cb-1' });
  const reply = fetchImpl.messages().at(-1);
  assert.match(fetchImpl.texts()[0], /BRK\\-B · Berkshire Hathaway/);
  assert.equal(reply.reply_markup.inline_keyboard[0][0].callback_data, 'q:check:BRK-B');
  assert.deepEqual(logged.map((line) => JSON.parse(line)), [{ event: 'command', command: 'details', data: 'ok', outcome: 'sent', via: 'button' }]);
  for (const line of logged) assert.ok(!line.includes(TOKEN) && !line.includes(String(CHAT)) && !line.includes('cb-1'));
});

test('a press from a chat that is not allowed, or with forged data, gets nothing', async () => {
  for (const [data, chat] of [['q:details:AMD', { id: 999, type: 'private' }], ['q:status:x', { id: CHAT, type: 'private' }]]) {
    const fetchImpl = fakeFetch();
    const ctx = fakeCtx();
    await captureConsole(async () => {
      await handle(webhook({ update_id: 1, callback_query: { id: 'x', data, message: { message_id: 1, chat } } }), ENV, ctx, { fetchImpl, sleep: fakeSleep(), now: () => NOW });
      await ctx.settled();
    });
    assert.equal(fetchImpl.calls.length, 0);
  }
});

/* ------------------------------------------------------------------ */
/* /compare                                                            */
/* ------------------------------------------------------------------ */

test('/compare reads "A B", "A vs B" and "A, B and C"', () => {
  assert.deepEqual(compareArgs('AMD MU'), ['AMD', 'MU']);
  assert.deepEqual(compareArgs('amd vs mu'), ['amd', 'mu']);
  assert.deepEqual(compareArgs('DBS, UOB and SIA'), ['DBS', 'UOB', 'SIA']);
  assert.deepEqual(compareArgs('BRK-B vs. D05.SI'), ['BRK-B', 'D05.SI']);
});

test('/compare BRK-B BTC: one row per question, then the clearest differences', () => {
  const lines = plain(compareLines('BRK-B BTC', FIXTURE_V5, ENV, footer));
  assert.equal(lines[0], 'BRK-B vs BTC-USD');
  const row = (label) => lines[lines.indexOf(label) + 1];
  assert.equal(row('Health check'), 'BRK-B Healthy, 4/4 · BTC-USD Weakest · Dead Money, 0/4');
  assert.equal(row('Swings (EWMA volatility a year)'), 'BRK-B 18% · BTC-USD 52%');
  assert.equal(row('Risk boundary, 3-6 months'), 'BRK-B −12.1% from the close · BTC-USD −25.0% from the close');
  assert.equal(row('Dividend yield (past year)'), 'BRK-B none · BTC-USD none');
  assert.match(row('Against its benchmark, 3 months'), /^BRK-B [+−]\d+\.\d% vs S&P 500 · BTC-USD N\/A$/);
  const plainWords = lines.slice(lines.indexOf('In plain words') + 1, lines.indexOf('In plain words') + 3);
  assert.deepEqual(plainWords, [
    'BTC-USD has been swinging much more than BRK-B (52% against 18% a year).',
    'BRK-B passes more of the four health checks (4 against 0).',
  ]);
  assert.equal(lines.at(-1), 'https://pages.example.test/quantlens/?t=BRK-B,BTC-USD');
  assert.equal(lines.at(-2), footer(FIXTURE_V5));
});

test('/compare explains what it needs, an unknown name, a repeat and too many', () => {
  assert.match(plain(compareLines('AMD', FIXTURE_V5, ENV, footer))[0], /^Name two or three assets/);
  assert.match(plain(compareLines('AMD GME', FIXTURE_V5, ENV, footer))[0], /^GME isn't tracked in QuantLens\./);
  assert.equal(plain(compareLines('BTC BTC-USD', FIXTURE_V5, ENV, footer))[0], 'BTC-USD is named twice: pick different assets.');
  assert.equal(plain(compareLines('AMD MU TSLA WMT', FIXTURE_V5, ENV, footer))[0], 'Up to 3 assets at a time: /compare AMD MU TSLA');
  const old = plain(compareLines('AMD MU', FIXTURE, ENV, footer));
  assert.ok(!old.includes('Health check'), 'a summary from before the radar simply has no health row');
});

/* ------------------------------------------------------------------ */
/* /portfolio                                                          */
/* ------------------------------------------------------------------ */

test('the holdings parser: commas optional, any order, equal weights, and errors by position', () => {
  const resolve = (text) => ({ D05: 'D05.SI', 'BRK-B': 'BRK-B', BRK: 'BRK-B', BTC: 'BTC-USD', 'D05.SI': 'D05.SI' })[text] ?? null;
  const spaced = parseHoldings('D05 40 BRK-B 30 BTC 30', { resolve });
  const commas = parseHoldings('D05 40, BRK-B 30; BTC 30', { resolve });
  assert.deepEqual(spaced, commas);
  assert.deepEqual(spaced.holdings.map((h) => [h.ticker, h.weight]), [['D05.SI', 40], ['BRK-B', 30], ['BTC-USD', 30]]);
  const full = parseHoldings('D05.SI @38.20 2026-03-02 2\nBRK 1', { resolve });
  assert.deepEqual(full.holdings[0], { ticker: 'D05.SI', weight: (2 / 3) * 100, entry: 38.2, since: '2026-03-02' });
  assert.deepEqual(parseHoldings('D05 BRK BTC', { resolve }).holdings.map((h) => Number(h.weight.toFixed(4))), [33.3333, 33.3333, 33.3333]);
  assert.deepEqual(parseHoldings('40 D05 GME 10 D05 5', { resolve }).errors, ['"40" comes before any ticker', 'holding 2: GME is not on the watchlist', 'holding 3: D05.SI is listed twice']);
  assert.deepEqual(parseHoldings('D05 40 BRK', { resolve }), { holdings: [], errors: ['give every holding a weight, or none of them for equal weights'] });
  assert.deepEqual(parseHoldings('D05 40 50', { resolve }).errors, ['holding 1 (D05.SI): two weights']);
  assert.equal(parseHoldings('D05 2026-02-30', { resolve }).errors[0], 'holding 2: 2026-02-30 is not on the watchlist', 'an impossible date is not a date');
  assert.deepEqual(['40', '12.5', '30%', '@38.2', '2026-03-02', '0', '@0', 'AMD'].map(tokenKind), ['weight', 'weight', 'weight', 'price', 'date', 'ticker', 'ticker', 'ticker']);
  assert.equal(parseHoldings(Array.from({ length: 10 }, (_, i) => `T${i} 1`).join(' ')).holdings.length, 8);
});

test('/portfolio D05 40 BRK-B 30 BTC 30, checked by hand against the V5 summary', () => {
  assert.deepEqual(plain(portfolioLines('D05 40 BRK-B 30 BTC 30', FIXTURE_V5, ENV, footer)), [
    'Portfolio · 3 holdings',
    '• D05.SI 40.0% · 😐 Neutral (2/4) · medium stop −12.2% · ⚠ possible dividend trap',
    '• BRK-B 30.0% · 💚 Healthy (4/4) · medium stop −12.1%',
    '• BTC-USD 30.0% · 🥀 Weakest · Dead Money (0/4) · medium stop −25.0%',
    '',
    'Health mix: Healthy 30.0% · Neutral 40.0% · Dead Money 30.0%',
    'Possible dividend traps: 40.0% of the weight (D05.SI)',
    // 0.4 × −12.2% + 0.3 × −12.1% + 0.3 × −25.0% = −16.01%
    "If every medium stop were hit on the same day: −16.0% from today's closes (regime Cautious ×1.15)",
    'Beta, each against its own benchmark: D05.SI 1.10 vs STI · BRK-B 0.09 vs S&P 500',
    '',
    "Where the holdings stand, not a forecast or advice: the radar's tiers did not predict the next three months.",
    footer(FIXTURE_V5),
    'https://pages.example.test/quantlens/?view=portfolio&p=D05.SI:40,BRK-B:30,BTC-USD:30',
  ]);
});

test('the bot feeds the site engine the same readings: an index counts as having no radar', () => {
  const byTicker = new Map(FIXTURE_V5.assets.map((asset) => [asset.ticker, asset]));
  assert.equal(radarMetrics(byTicker.get('^GSPC'), FIXTURE_V5), null);
  const result = analyzePortfolioRadar({ weights: [{ ticker: 'WMT', weight: 1 }, { ticker: '^GSPC', weight: 1 }], radars: { WMT: radarMetrics(byTicker.get('WMT'), FIXTURE_V5), '^GSPC': null } });
  assert.deepEqual(result.metrics.portfolioStopLoss.meta.leftOut, ['^GSPC']);
  assert.ok(Math.abs(result.metrics.portfolioStopLoss.value - 0.5 * -0.1546) < 1e-12);
  const lines = plain(portfolioLines('WMT 1 SPX 1 VOO 1', FIXTURE_V5, ENV, footer));
  assert.ok(lines.includes('• ^GSPC 33.3% · no Decision Radar (an index)'));
  assert.ok(lines.some((line) => line.endsWith('with ^GSPC counted as unchanged')));
  assert.ok(lines.includes('Weighted beta to the S&P 500: 0.49, across 66.7% of the weight'), 'WMT −0.01 and VOO 0.99 share the S&P 500');
});

test('/portfolio alone: the private list in a private chat only, and help without one', () => {
  const env = { ...ENV, QUANTLENS_HOLDINGS: 'D05.SI 40, BRK-B 30, BTC-USD 30' };
  const mine = plain(portfolioLines('', FIXTURE_V5, env, footer, { privateChat: true }));
  assert.equal(mine[0], "Your holdings (the bot's private list) · 3 holdings");
  assert.deepEqual(plain(portfolioLines('', FIXTURE_V5, env, footer, { privateChat: false })),
    ['Your saved holdings are shown only in a private chat with the bot. Here, type them: /portfolio D05 40 BRK-B 30']);
  assert.match(plain(portfolioLines('', FIXTURE_V5, ENV, footer, { privateChat: true }))[0], /^Give tickers and weights/);
  assert.match(plain(portfolioLines('GME 50', FIXTURE_V5, ENV, footer))[0], /^⚠ holding 1: GME is not on the watchlist$/);
  const routed = plain(runCommand(parseCommand('/portfolio'), V5, env, { privateChat: false }));
  assert.match(routed[0], /private chat/);
});

/* ------------------------------------------------------------------ */
/* /status                                                             */
/* ------------------------------------------------------------------ */

const NEWS_DOC = { schema: 'quantlens.news/1', asOf: new Date(NOW.getTime() - 17 * 60000).toISOString(), feeds: { read: 33, failed: ['BHP', 'CCJ'] }, assets: [{ ticker: 'AMD', stories: [] }] };
const ALERTS_DOC = { schema: 'quantlens.alerts/1', updated: '2026-11-22T09:00:00Z', notes: [], alerts: [
  { id: 'a', kind: 'news', at: '2026-11-22T09:00:00Z', delivery: 'sent' },
  { id: 'b', kind: 'shock', at: '2026-11-21T09:00:00Z', delivery: 'failed' },
  { id: 'c', kind: 'news', at: '2026-10-01T09:00:00Z', delivery: 'sent' },
] };
const RUNS = {
  'update-market-data.yml': { status: 'completed', conclusion: 'success', run_started_at: new Date(NOW.getTime() - 9 * 3_600_000).toISOString() },
  'news-watch.yml': { status: 'in_progress', conclusion: null, run_started_at: new Date(NOW.getTime() - 3 * 60000).toISOString() },
  'gemini-check.yml': { status: 'completed', conclusion: 'failure', run_started_at: '2026-11-16T07:23:00Z' },
};
const github = (call) => {
  const file = call.url.split('/workflows/')[1].split('/')[0];
  return json({ total_count: 1, workflow_runs: [RUNS[file]] });
};

test('/status: data, the scheduled jobs and the bot, with a mark on every line', async () => {
  const fetchImpl = fakeFetch({ context: FIXTURE_V5, news: NEWS_DOC, alerts: ALERTS_DOC, github });
  const status = await loadStatus({ ...ENV, GEMINI_API_KEY: 'k' }, { fetchImpl, now: () => NOW });
  const lines = plain(statusLines(status, { ...ENV, GEMINI_API_KEY: 'k' }, NOW));
  assert.equal(lines[0], 'QuantLens status');
  assert.match(lines[3], /^🟢 Daily snapshot of 23 Nov 2026, built Mon 23 Nov \d+:\d\d [AP]M SGT \(\d+ (min|h) ago\) · 30 assets, all fresh$/);
  assert.ok(lines.includes('🟡 News watch: last scan 17 min ago · 33 feeds read, 2 failed (BHP, CCJ)'));
  assert.ok(lines.includes('🟡 Alert log: last changed Sun 22 Nov · 1 alert sent in the last 7 days · 1 not delivered'));
  assert.ok(lines.includes('🟢 Daily refresh: succeeded, started 9 h ago'));
  assert.ok(lines.includes('⚪ News watch: running since 3 min ago'));
  assert.ok(lines.includes('🔴 Gemini answer check: failed, started Mon 16 Nov 3:23 PM SGT'));
  assert.ok(lines.includes('Plain-English questions: on (gemini-test-model)'));
  assert.ok(lines.includes('Saved holdings for /portfolio: not set'));
  const api = fetchImpl.calls.filter((call) => call.url.startsWith('https://api.github.com/'));
  assert.equal(api.length, 3);
  assert.equal(api[0].url, 'https://api.github.com/repos/example/quantlens/actions/workflows/update-market-data.yml/runs?per_page=1&exclude_pull_requests=true');
  assert.equal(api[0].init.headers['user-agent'], 'quantlens-bot');
  assert.ok(!('authorization' in api[0].init.headers), 'the public API, without a token');
  for (const line of lines) assert.equal(markdownProblem(renderLine(line, true)), null, line);
});

test('/status still answers when every source is down, one line each', async () => {
  const down = async () => { throw new TypeError('fetch failed'); };
  const status = await loadStatus(ENV, { fetchImpl: down, now: () => NOW });
  const lines = plain(statusLines(status, ENV, NOW));
  assert.ok(lines.includes('🔴 Snapshot summary: unreachable (GitHub Pages did not answer (network error))'));
  assert.ok(lines.includes('🔴 News watch file: unreachable (GitHub did not answer (network error))'));
  assert.ok(lines.includes('⚪ Daily refresh: GitHub did not answer (network error)'));
  assert.ok(lines.includes('Plain-English questions: off (no GEMINI_API_KEY): the slash commands still answer'));
  assert.deepEqual(await latestRun({ ...ENV, GITHUB_REPO: 'not a repo' }, 'x.yml', { fetchImpl: down }), { problem: 'GITHUB_REPO is not set' });
  assert.deepEqual(await latestRun(ENV, 'x.yml', { fetchImpl: async () => json({ message: 'rate limited' }, 403) }), { problem: "GitHub's API limit was reached; try again later" });
  assert.deepEqual(await latestRun(ENV, 'x.yml', { fetchImpl: async () => json({ workflow_runs: [] }) }), { problem: 'no runs yet' });
});

test('/status through the webhook: one reply, logged without text', async () => {
  const fetchImpl = fakeFetch({ context: FIXTURE_V5, news: NEWS_DOC, alerts: ALERTS_DOC, github });
  const ctx = fakeCtx();
  const update = { update_id: 3, message: { message_id: 4, date: 1, chat: { id: CHAT, type: 'private' }, from: { id: CHAT }, text: '/status' } };
  const logged = await captureConsole(async () => {
    await handle(webhook(update), ENV, ctx, { fetchImpl, sleep: fakeSleep(), now: () => NOW });
    await ctx.settled();
  });
  assert.match(fetchImpl.texts()[0], /QuantLens status/);
  assert.deepEqual(logged.map((line) => JSON.parse(line)), [{ event: 'command', command: 'status', data: 'ok', outcome: 'sent' }]);
  assert.equal(ago(new Date(NOW.getTime() - 3 * 86_400_000).toISOString(), NOW), '3 days ago');
});

test('/help lists the three new commands', () => {
  const help = plain(helpLines(V5)).join('\n');
  for (const command of ['/compare AMD MU', '/portfolio D05 40 BRK-B 30 BTC 30', '/status']) assert.ok(help.includes(command), command);
});

test('the new replies are valid MarkdownV2', () => {
  const env = { ...ENV, QUANTLENS_HOLDINGS: 'D05.SI 40, BRK-B 30, BTC-USD 30' };
  for (const text of ['/compare AMD MU TSLA', '/compare BRK-B BTC', '/portfolio D05 40 BRK-B 30 BTC 30 ^GSPC 10', '/portfolio', '/portfolio GME']) {
    for (const line of runCommand(parseCommand(text), V5, env, { privateChat: true })) assert.equal(markdownProblem(renderLine(line, true)), null, `${text}: ${renderLine(line, false)}`);
  }
  const copy = clone(FIXTURE_V5);
  copy.assets[0].name = 'Bit_coin (*test*) [x]';
  for (const line of compareLines('BTC ETH', copy, ENV, footer)) assert.equal(markdownProblem(renderLine(line, true)), null);
});
