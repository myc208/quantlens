/**
 * V4.1 (QuantLens V5.0): the Decision Radar in the bot. /radar, the radar lines of /check and
 * /regime, the digest Gemini reads, the rules about stops and the weakest tier, and the
 * questions the radar was built for, end to end with Telegram, GitHub Pages and Gemini faked.
 * A summary published before V5.0 (FIXTURE) must still be read, and must say the radar is missing.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCommand, runCommand, assetCard, detailsCard, regimeLines, COMMANDS } from '../src/commands.js';
import { radarLines, radarCard, stressLines, stopLines, horizonLines, hasRadar, hasRecord, recordLines, NOT_YET, HORIZONS } from '../src/radar.js';
import { factsDigest } from '../src/digest.js';
import { rules } from '../src/prompt.js';
import { unsupportedNumbers } from '../src/numbers.js';
import { renderLine, tickPrice } from '../src/format.js';
import { answerQuestion } from '../src/answer.js';
import { handle } from '../src/index.js';
import {
  FIXTURE, FIXTURE_V5, ENV, GEMINI_ENV, GEMINI_KEY, CHAT, TOKEN, clone, fakeFetch, fakeCtx, fakeSleep, geminiReply, hoursAfter,
  webhook, textUpdate, captureConsole,
} from './helpers.mjs';

const plain = (lines) => lines.map((line) => renderLine(line, false));
const loaded = (context) => ({ ok: true, context, ageHours: 5, stale: false });
const reply = (text, context = FIXTURE_V5) => plain(runCommand(parseCommand(text), loaded(context), ENV));
const assetOf = (context, ticker) => context.assets.find((asset) => asset.ticker === ticker);
const FOOTER = 'Snapshot 23 Nov 2026 · not financial advice';

/** A full three-pillar regime: credit and rates read from FRED, two pillars flagged. */
function stressed() {
  const context = clone(FIXTURE_V5);
  context.stress = {
    ...context.stress,
    state: 'Stressed', multiplier: 1.35, flags: 2, active: 3, status: 'fresh', note: null,
    pillars: {
      volatility: { ...context.stress.pillars.volatility },
      credit: { status: 'fresh', flag: true, value: 0.0468, change: 0.0061, from: '2026-10-22', twoYearChange: null, asOf: '2026-11-20', series: 'BAMLH0A0HYM2' },
      rates: { status: 'stale', flag: false, value: 0.0052, change: 0.0012, from: '2026-10-22', twoYearChange: -0.0008, asOf: '2026-11-19', series: 'T10Y2Y' },
    },
  };
  return context;
}

test('tick prices keep exactly the decimals of the tick, with thousands separated', () => {
  assert.equal(tickPrice(58.04, 0.01), '58.04');
  assert.equal(tickPrice(76.2, 0.01), '76.20');
  assert.equal(tickPrice(0.975, 0.005), '0.975');
  assert.equal(tickPrice(0.0712, 0.0001), '0.0712');
  assert.equal(tickPrice(51716.14, 0.01), '51,716.14');
  assert.equal(tickPrice(1234567.5, 0.5), '1,234,567.5');
  assert.equal(tickPrice(12, 1), '12');
  assert.equal(tickPrice(-3.5, 0.01), '−3.50');
  assert.equal(tickPrice(null, 0.01), 'N/A');
  assert.equal(tickPrice(5.85, null), '5.85', 'no tick: a cent');
});

test('/radar is a command, listed in /help', () => {
  assert.ok(COMMANDS.includes('radar'));
  assert.ok(reply('/help').some((line) => line.startsWith('/radar · ')));
  assert.deepEqual(parseCommand('/radar@QuantLensBot'), { name: 'radar', args: '' });
});

test('radarLines, the edition the model reads: the regime, every tier with its count, and the dividend traps with their reasons', () => {
  const lines = plain([...radarLines(FIXTURE_V5), FOOTER]);
  assert.equal(lines[0], 'Decision Radar');
  assert.equal(lines[1], 'Macro regime: Cautious ×1.15 🟡');
  assert.ok(lines.includes('• Volatility: flagged. VIX ÷ VIX3M 1.16 (flag at 1.00 or above)'));
  assert.ok(lines.includes(`• Credit: not read. ${FIXTURE_V5.stress.pillars.credit.note}`));
  assert.ok(lines.includes('With fewer than three pillars read, the count can only understate stress.'));
  assert.ok(lines.includes('Healthy · score 3-4 (6)'));
  assert.ok(lines.includes('BRK-B 4/4 · C6L.SI 4/4 · LLY 4/4 · AJBU.SI 3/4 · J69U.SI 3/4 · WMT 3/4'));
  assert.ok(lines.includes('Neutral · score 2, or 0-1 not yet on three sessions (5)'));
  assert.ok(lines.includes('BLK 2/4 · CSPX.L 2/4 · D05.SI 2/4 · A17U.SI 1/4 (held) · TSLA 1/4 (held)'));
  assert.ok(lines.includes('Weakest · Dead Money · 0-1 of 4 on three sessions running (15)'));
  assert.ok(lines.includes('Dividend traps (5)'));
  assert.ok(lines.includes('D05.SI: yield 4.9%, 15.0% below its 52-week high'));
  assert.ok(lines.includes('A17U.SI: yield 7.1%, 22.6% below its 52-week high, 1-year total return −20.1%'));
  assert.equal(lines.at(-1), FOOTER);
  // Every tradable asset is in exactly one tier; indices are left out.
  const listed = lines.filter((line) => / \d\/4/.test(line)).flatMap((line) => line.split(' · ').map((item) => item.split(' ')[0]));
  const tradable = FIXTURE_V5.assets.filter((asset) => asset.radar.tier).map((asset) => asset.ticker);
  assert.deepEqual([...listed].sort(), [...tradable].sort());
  assert.ok(!listed.some((ticker) => ticker.startsWith('^')));
});

test('radarLines labels the weakest factually: no cut, sell or buy instruction', () => {
  const text = plain(radarLines(FIXTURE_V5)).join('\n');
  assert.ok(!/cut candidate/i.test(text));
  assert.ok(!/\b(cut|sell|buy|exit|trim)\b(?! or sell)/i.test(text.replace('a recommendation to buy or sell', '')), 'no instruction words outside the disclaimer');
  assert.match(text, /not a forecast or a recommendation to buy or sell/);
});

test('/radar sorts the watchlist into plain tiers and keeps the same factual rule', () => {
  const lines = reply('/radar');
  assert.equal(lines[0], 'How the watchlist is doing');
  assert.ok(lines.includes('🟡 Market backdrop: cautious — one warning light is on.'));
  assert.ok(lines.includes('Flashing: how nervous the options market is.'));
  assert.ok(lines.includes('💚 Healthy (6) · passed 3 or 4 of the four health checks'));
  assert.ok(lines.includes('BRK-B, C6L.SI, LLY, AJBU.SI, J69U.SI, WMT'), lines.join('\n'));
  assert.ok(lines.includes('😐 Neutral (5) · passed 2, or failed but not yet for three sessions running'));
  assert.ok(lines.includes('🥀 Weakest · Dead Money (15) · passed 1 or none, for three sessions running'));
  assert.ok(lines.includes('When the backdrop is poor, the stops in /check are set further away, so a normal wobble does not look like a breakdown.'));
  assert.ok(lines.includes('⚠ Possible dividend traps (5)'));
  assert.ok(lines.some((line) => line.startsWith('The four health checks, on total return over the past year')));
  assert.equal(lines.at(-1), FOOTER);
  const text = lines.join('\n');
  // "Dead Money" is not jargon here: it is the tier's name on the site and in the digest.
  for (const jargon of ['×1.15', 'VIX3M', 'score 3-4', '4/4', 'multiplier']) {
    assert.ok(!text.includes(jargon), `/radar still says "${jargon}"`);
  }
  // Still no instruction words outside the disclaimer.
  assert.ok(!/\b(cut|sell|buy|exit|trim)\b(?! or sell)/i.test(text.replace('not a list to buy or sell', '')));
  // Every tradable asset appears in exactly one tier.
  const tradable = FIXTURE_V5.assets.filter((asset) => asset.radar.tier).map((asset) => asset.ticker);
  const listed = lines.filter((line) => /^[A-Z^][\w.^-]*(, |$)/.test(line) && line.includes(',')).flatMap((line) => line.split(', '));
  for (const ticker of tradable) assert.ok(listed.includes(ticker), `${ticker} is not in any tier`);
});

test('/radar on a summary from before V5.0 says the radar is not there yet', () => {
  assert.equal(hasRadar(FIXTURE), false);
  assert.equal(hasRadar(FIXTURE_V5), true);
  assert.deepEqual(reply('/radar', FIXTURE), ['How the watchlist is doing', NOT_YET, 'Snapshot 22 Nov 2026 · not financial advice']);
  assert.deepEqual(plain(radarLines(FIXTURE)), ['Decision Radar', NOT_YET]);
  assert.deepEqual(plain(stressLines(FIXTURE)), [NOT_YET]);
});

test('the three pillars when FRED was read: values, changes, the 2-year, an older reading and the state', () => {
  const lines = plain(stressLines(stressed()));
  assert.equal(lines[0], 'Macro regime: Stressed ×1.35 🔴');
  assert.equal(lines[1], '2 flags out of 3 pillars read (volatility, credit), so every Decision Radar stop is widened ×1.35. The scale: 0 flags Calm ×1.00, 1 Cautious ×1.15, 2-3 Stressed ×1.35.');
  assert.equal(lines[3], '• Credit: flagged. US high-yield spread 4.68%, +0.61 points in 20 sessions (flag at 4.50%, or 0.50 points wider)');
  assert.equal(lines[4], '• Rates: clear. 10Y − 2Y spread +0.52%, +0.12 points in 20 sessions, 2-year yield −0.08 points (flag below 0, or 0.35 points steeper while the 2-year fell) (an older reading, 19 Nov 2026)');
  assert.equal(lines.length, 5, 'all three pillars read: no fallback note');
  const none = clone(FIXTURE_V5);
  none.stress = { ...none.stress, state: null, flags: 0, active: 0, status: 'unavailable' };
  assert.deepEqual(plain(stressLines(none)), ['Macro regime: not read', 'None of the three pillars could be read, so the stops carry no regime multiplier (×1.00).']);
});

test('/details D05 adds the tier, score, trap and the medium stop at tick prices', () => {
  const lines = reply('/details D05');
  assert.ok(lines.includes('Decision Radar: Neutral, score 2/4 · trend ✗ strength ✓ momentum ✓ drawdown ✗ · strength vs ^STI, a price index'));
  assert.ok(lines.includes('⚠ Dividend trap: yield 4.9%, 15.0% below its 52-week high'));
  // The standalone medium line belongs to assetCard, which digest.js feeds to the model;
  // /details folds it into the horizons block instead (see the next test).
  assert.ok(plain(assetCard(assetOf(FIXTURE_V5, 'D05.SI'), FIXTURE_V5, ENV)).includes(
    'Medium stop, 3 to 6 months · regime Cautious ×1.15: initial −12.2% at SGD 58.04 · breakeven trigger +15.3% at 76.20, then raise the stop to the entry · trail −14.0% below the highest close (56.83 today)'));
  assert.equal(lines.at(-2), FOOTER);
  const before = plain(assetCard(assetOf(FIXTURE, 'D05.SI'), FIXTURE, ENV));
  assert.ok(!before.some((line) => line.startsWith('Decision Radar') || line.includes('stop')), 'a summary from before V5.0 prints the V4.0 card');
});

test('/details adds all three stop horizons under the card', () => {
  const lines = reply('/details D05');
  const heading = lines.findIndex((line) => line.startsWith('Stops by horizon'));
  assert.ok(heading > 0, 'the horizons block is present');
  assert.equal(lines[heading], 'Stops by horizon (widened ×1.15 by the Cautious regime)');
  assert.ok(lines[heading + 1].startsWith('short (2 weeks to 1 month): initial −6.0% at SGD 62.17'));
  assert.ok(lines[heading + 3].startsWith('long (1 year or more): initial −15.3% at SGD 56.02'));
  assert.equal(lines.at(-2), FOOTER, 'the footer stays last, above the link');
  assert.ok(lines.at(-1).startsWith('https://'));
  // The medium stop is said once, in the block, not twice.
  assert.equal(lines.filter((line) => line.includes('initial −12.2% at SGD 58.04')).length, 1);
  assert.ok(!lines.some((line) => line.startsWith('Medium stop, 3 to 6 months')));
  // Otherwise /details is the full card: it never prints less than assetCard did.
  const base = plain(assetCard(assetOf(FIXTURE_V5, 'D05.SI'), FIXTURE_V5, ENV))
    .filter((line) => !line.startsWith('Medium stop, 3 to 6 months'));
  for (const line of base) assert.ok(lines.includes(line), `/details dropped: ${line}`);
  // A summary with no stops adds nothing.
  assert.deepEqual(horizonLines(assetOf(FIXTURE, 'D05.SI'), FIXTURE), []);
  assert.deepEqual(detailsCard(assetOf(FIXTURE, 'D05.SI'), FIXTURE, ENV), assetCard(assetOf(FIXTURE, 'D05.SI'), FIXTURE, ENV));
});

test('a stop horizon the engine could not size keeps its reason in /details', () => {
  const context = clone(FIXTURE_V5);
  const asset = context.assets.find((item) => item.ticker === 'D05.SI');
  asset.radar.stops.long = { na: 'At least 250 daily returns are needed for the one-year stop.' };
  const lines = plain(detailsCard(asset, context, ENV));
  assert.ok(lines.includes('long (1 year or more): N/A. At least 250 daily returns are needed for the one-year stop.'));
});

test('/details: a held tier, a self-benchmark, a yield with no trap, an ex-dividend warning and an index', () => {
  const tsla = reply('/details TSLA');
  assert.ok(tsla.some((line) => line.startsWith('Decision Radar: Neutral (held: not yet three weak sessions), score 1/4')));
  const voo = reply('/details VOO');
  assert.ok(voo.some((line) => line.startsWith('Decision Radar: Dead Money, score 1/4') && line.endsWith('· strength: its own 3-month return')));
  const sia = reply('/details SIA');
  assert.ok(sia.includes('Dividend yield 5.3%: no dividend trap'));
  assert.ok(sia.includes('⚠ Ex-dividend 25 Nov 2026, in 2 trading days: the price drops about 4.1% (SGD 0.29) at the open, mechanically, toward the stop'));
  const spx = reply('/details spx');
  assert.ok(spx.includes(`Decision Radar: N/A. ${assetOf(FIXTURE_V5, '^GSPC').radar.na}`));
  assert.ok(!spx.some((line) => line.startsWith('Medium stop')));
});

test('/check gives the tier, score, trap and the full medium two-stage stop with its warnings (the V5.0 plan)', () => {
  const d05 = reply('/check D05');
  assert.equal(d05[0], 'DBS Group Holdings Ltd');
  assert.ok(d05.includes('Health check'));
  assert.ok(d05.includes('😐 Neutral: passed 2 of 4 health checks'));
  assert.ok(d05.includes('Passed: beating its benchmark, positive momentum. Failed: in an uptrend, close to its high.'));
  assert.ok(d05.some((line) => line.startsWith('⚠ Possible dividend trap:')));
  const at = d05.indexOf('Risk boundary for a 3-to-6-month hold');
  assert.ok(at > 0);
  assert.deepEqual(d05.slice(at + 1, at + 5), [
    'Stage 1 · stop: SGD 58.04, 12.2% below the last close.',
    'Breakeven trigger: SGD 76.20, 15.3% above. If it gets there, the stop moves up to the starting price (the last close).',
    "Stage 2 · trailing stop: 14.0% below the highest close from then on (SGD 56.83 at today's close).",
    'Sized from how much it usually swings, with extra room because the market backdrop is cautious. A risk boundary to plan around in advance, not a forecast or advice; stops for shorter and longer holds are in /details.',
  ]);
  // The same levels as /details and the digest: the plain card only words them.
  const medium = assetOf(FIXTURE_V5, 'D05.SI').radar.stops.medium;
  for (const level of [medium.initPrice, medium.breakevenPrice, medium.trailPrice]) assert.ok(d05.join('\n').includes(tickPrice(level, 0.01)), String(level));
  assert.ok(!/case has stopped working|break level/.test(d05.join('\n')), 'a risk boundary, not a verdict on the holding');

  const tsla = reply('/check TSLA');
  assert.ok(tsla.some((line) => line.startsWith('😐 Neutral: passed 1 of 4 health checks, though not yet weak for three sessions running')));
  const btc = reply('/check BTC');
  assert.ok(btc.some((line) => line.startsWith('🥀 Weakest · Dead Money: passed 0 of 4 health checks')));

  // An active ex-dividend warning keeps its trading days and its mechanical drop.
  const sia = reply('/check SIA');
  const warning = assetOf(FIXTURE_V5, 'C6L.SI').radar.warnings.find((entry) => entry.kind === 'ex-dividend');
  assert.ok(sia.includes(`⚠ Ex-dividend on 25 Nov 2026, in ${warning.tradingDays} trading days: the price drops about 4.1% (SGD 0.29) that morning, mechanically, which brings it closer to the stop.`), sia.join('\n'));

  // An index has no radar and no stops: those sections simply do not appear.
  const spx = reply('/check spx');
  assert.ok(!spx.includes('Health check'));
  assert.ok(!spx.includes('Risk boundary for a 3-to-6-month hold'));
  assert.ok(spx.includes('Exact figures and anything missing: /details ^GSPC'));
});

test('the earnings-gap warning names the horizons whose stop the typical move exceeds', () => {
  const asset = clone(assetOf(FIXTURE_V5, 'AMD'));
  asset.radar.warnings = [{ kind: 'earnings-gap', date: '2026-12-02', tradingDays: 7, typicalMove: 0.0912, worstMove: -0.172, horizons: [{ horizon: 'short', stop: -0.08 }, { horizon: 'medium', stop: -0.09 }] }];
  const { lines } = radarCard(asset, FIXTURE_V5);
  assert.equal(lines.at(-1), '⚠ Earnings ~2 Dec 2026, in 7 trading days: the typical earnings-day move ±9.1%, worst −17.2% is larger than the short and medium stops; a gap can open beyond it');
  asset.radar.warnings[0].horizons = [{ horizon: 'short', stop: -0.08 }];
  assert.match(radarCard(asset, FIXTURE_V5).lines.at(-1), /larger than the short stop; a gap/);
});

test('a stop the engine could not size is an N/A with its reason', () => {
  const asset = clone(assetOf(FIXTURE_V5, 'D05.SI'));
  asset.radar.stops.medium = { na: 'At least 20 daily returns are needed for the EWMA volatility.' };
  const { lines, gaps } = radarCard(asset, FIXTURE_V5);
  assert.ok(!lines.some((line) => line.startsWith('Medium stop')));
  assert.deepEqual(gaps, [['Medium stop', 'At least 20 daily returns are needed for the EWMA volatility.']]);
  const card = plain(assetCard(asset, FIXTURE_V5, ENV));
  assert.ok(card.includes('Medium stop: N/A. At least 20 daily returns are needed for the EWMA volatility.'));
});

test('regimeLines points to the three-pillar regime when the summary has it, and keeps its V4.0 text otherwise', () => {
  const lines = plain(regimeLines(FIXTURE_V5));
  assert.ok(lines.includes('Macro regime (three pillars): Cautious ×1.15, 1 of 1 flagged · /radar for the pillars'));
  assert.ok(lines.includes("Context: the regime changes no score, trend regime or position size; its multiplier widens the Decision Radar's stops."));
  assert.ok(plain(regimeLines(FIXTURE)).includes('Context only: the regime changes no score, trend regime or position size.'));
});

test('/regime mentions the wider backdrop in words when the summary carries it', () => {
  const lines = reply('/regime');
  assert.ok(lines.includes('🟡 Wider backdrop: one warning light is on. /radar shows what is flashing.'));
  assert.ok(!reply('/regime', FIXTURE).some((line) => line.includes('Wider backdrop')), 'nothing to say before V5.0');
});

test('the digest carries the radar, the regime, and all three stops of every tradable asset', () => {
  const digest = factsDigest(FIXTURE_V5);
  const order = ['== Market regime ==', '== Decision Radar ==', '== Stops by horizon ==', '== Triggers ==', '== Assets =='].map((heading) => digest.indexOf(heading));
  assert.ok(order.every((index, i) => index > 0 && (i === 0 || index > order[i - 1])), `sections in order: ${order}`);
  for (const line of plain(radarLines(FIXTURE_V5)).slice(1).filter(Boolean)) assert.ok(digest.includes(line), line);
  assert.ok(digest.includes('D05.SI, prices in SGD: short: initial −6.0% at 62.17 · breakeven +7.4% at 71.04 · trail −6.0% (62.17 today) | medium: initial −12.2% at 58.04 · breakeven +15.3% at 76.20 · trail −14.0% (56.83 today) | long: initial −15.3% at 56.02 · breakeven +22.9% at 81.24 · trail −19.1% (53.50 today)'));
  const stops = stopLines(FIXTURE_V5);
  assert.equal(stops.length, FIXTURE_V5.assets.filter((asset) => asset.radar.tier).length, 'one line per tradable asset');
  assert.ok(digest.includes('Stops by horizon: short = 2 weeks to 1 month, medium = 3 to 6 months, long = 1 year or more.'));
  assert.ok(digest.includes('Weakest · Dead Money = 0-1 on three sessions running'));
  assert.ok(digest.length < 48000, `${digest.length} characters`);
  const before = factsDigest(FIXTURE);
  for (const heading of ['== Decision Radar ==', '== Stops by horizon ==', 'Stops by horizon:']) assert.ok(!before.includes(heading), heading);
  for (const raw of ['undefined', 'NaN', '[object Object]', 'null']) assert.ok(!digest.includes(raw), raw);
});

test('the rules tell Gemini how to answer a stop-loss question and how to name the weakest', () => {
  const text = rules(FIXTURE_V5);
  for (const n of [9, 10]) assert.match(text, new RegExp(`^${n}\\. `, 'm'));
  for (const phrase of ['/radar', 'short: 2 weeks to 1 month; medium: 3 to 6 months; long: 1 year or more', 'exactly as "Stops by horizon" writes them',
    'volatility-sized risk boundaries', 'never present the weakest as a list to sell', 'Quoting the Decision Radar\'s stops under rule 9 is allowed']) {
    assert.ok(text.includes(phrase), phrase);
  }
  assert.deepEqual(Object.keys(HORIZONS), ['short', 'medium', 'long']);
});

test('answers quoting the radar pass the number check; an invented stop does not', () => {
  const digest = factsDigest(FIXTURE_V5);
  const sixMonths = 'For a 3 to 6 month hold of D05.SI the medium stop is an initial −12.2% at SGD 58.04, a breakeven trigger of +15.3% at 76.20, then a trail of −14.0% (56.83 today). It is a dividend trap: yield 4.9%, 15.0% below its 52-week high.';
  assert.deepEqual(unsupportedNumbers(sixMonths, digest), []);
  const year = 'Held for a year, BTC-USD has a long stop of −25.0% at 45,070.56, breakeven +37.5% at 82,629.38.';
  assert.deepEqual(unsupportedNumbers(year, digest), []);
  const deadMoney = 'Weakest · Dead Money (15): AVAX-USD 1/4 · VOO 1/4 · XOM 1/4 · AMD 0/4 · BHP 0/4. The regime is Cautious ×1.15.';
  assert.deepEqual(unsupportedNumbers(deadMoney, digest), []);
  assert.deepEqual(unsupportedNumbers('A safer stop for D05 would be −9.5% at SGD 59.83.', digest), ['−9.5%', '59.83']);
});

test('"What\'s a good stop-loss for D05 if I hold for 6 months?" end to end: Gemini sees the stops and the reply keeps its figures', async () => {
  const answer = 'QuantLens describes the data and does not advise. For a 3 to 6 month hold of D05.SI (snapshot of 23 Nov 2026), the medium stop is −12.2% at SGD 58.04; after a rise of +15.3% (76.20) the stop moves to the entry and trails −14.0% (56.83 today). These are volatility-sized risk boundaries, not advice.';
  const fetchImpl = fakeFetch({ context: FIXTURE_V5, gemini: () => geminiReply(answer) });
  const result = await answerQuestion({ chat: { id: CHAT }, messageId: 77, text: "What's a good stop-loss for D05 if I hold for 6 months?", replyTo: null },
    GEMINI_ENV, { fetchImpl, sleep: fakeSleep(), now: () => hoursAfter(FIXTURE_V5.asOf, 5) });
  assert.deepEqual(result, { outcome: 'sent-plain', answer: 'gemini', flagged: 0 });
  const [call] = fetchImpl.calls.filter((entry) => entry.url.startsWith('https://generativelanguage.googleapis.com/'));
  const system = call.body.systemInstruction.parts[0].text;
  assert.ok(system.includes('9. Stop-loss questions'));
  assert.ok(system.includes('medium: initial −12.2% at 58.04 · breakeven +15.3% at 76.20 · trail −14.0% (56.83 today)'));
  const [sent] = fetchImpl.messages();
  assert.equal(sent.text, `${answer}\n\n${FOOTER}`);
});

test('/radar through the webhook: one MarkdownV2 reply, and the logs hold no token, chat id or text', async () => {
  const fetchImpl = fakeFetch({ context: FIXTURE_V5 });
  const ctx = fakeCtx();
  const logs = await captureConsole(async () => {
    const response = await handle(webhook(textUpdate('/radar')), ENV, ctx, { fetchImpl, sleep: fakeSleep(), now: () => hoursAfter(FIXTURE_V5.asOf, 5) });
    assert.equal(response.status, 200);
    await ctx.settled();
  });
  const [message] = fetchImpl.messages();
  assert.equal(message.parse_mode, 'MarkdownV2');
  assert.ok(message.text.startsWith('*How the watchlist is doing*'));
  assert.ok(message.text.includes('*🥀 Weakest · Dead Money \\(15\\)*'));
  const logged = logs.join('\n');
  assert.match(logged, /"command":"radar"/);
  for (const secret of [TOKEN, String(CHAT), GEMINI_KEY, 'How the watchlist', '/radar']) assert.ok(!logged.includes(secret), `log leaks ${secret}`);
});

/** The pooled track record of 19 Dec 2026, as bot_context.mjs exported it (V5.2). */
const RECORD = {"from": "2022-07-08", "to": "2026-10-15", "assets": 26, "horizon": 63, "all": 0.0830422, "tiers": {"Healthy": {"days": 9413, "mean": 0.0716656, "excess": -0.0164707, "upShare": 0.62573}, "Neutral": {"days": 4435, "mean": 0.0719023, "excess": -0.00254066, "upShare": 0.608343}, "Dead Money": {"days": 7636, "mean": 0.103536, "excess": 0.0217793, "upShare": 0.631875}}, "meanIc": -0.168, "positiveIc": 6, "icAssets": 26, "reliable": 0, "multiplier": 1, "stops": {"short": {"hold": 21, "entries": 27824, "stopMean": 0.0951128, "hitShare": 0.199288, "recoveredShare": 0.562489, "armedShare": 0.23451, "exitMean": -0.109418}, "medium": {"hold": 126, "entries": 25094, "stopMean": 0.165102, "hitShare": 0.251415, "recoveredShare": 0.736725, "armedShare": 0.477803, "exitMean": -0.193804}, "long": {"hold": 252, "entries": 21818, "stopMean": 0.191417, "hitShare": 0.228069, "recoveredShare": 0.7709, "armedShare": 0.535292, "exitMean": -0.23338}}};

test('/radar ends with what happened next in the past, and the digest carries the figures', () => {
  const withRecord = { ...clone(FIXTURE_V5), radarRecord: RECORD };
  assert.equal(hasRecord(FIXTURE_V5), false);
  assert.equal(hasRecord(withRecord), true);
  const lines = reply('/radar', withRecord);
  const at = lines.indexOf('📜 What happened next, in the past');
  assert.ok(at > 0, lines.join('\n'));
  assert.equal(lines[at + 1], 'Since 8 Jul 2022, in the 3 months after a day in Weakest · Dead Money, assets here returned +10.4% on average, against +7.2% after a Healthy day. So a tier has not told you what comes next: it describes the past year.');
  assert.equal(lines[at + 2], 'A 6-month stop like the one in /check was hit 25% of the time, and 74% of those prices were back above where they were sold by the end of the six months.');
  assert.ok(!reply('/radar').includes('📜 What happened next, in the past'));               // written before V5.2
  const exact = plain(recordLines(withRecord));
  assert.match(exact[0], /^Track record, 8 Jul 2022 to 15 Oct 2026, 26 assets, total return over the next 63 sessions: Healthy \+7\.2% \(−1\.6% vs the asset's average day, 9413 days\)/);
  assert.match(exact[0], /no tier predicted the next three months\.$/);
  assert.match(exact[1], /^Stops replayed at every past close \(×1\.00, on closes\): short \(about 9\.5% below\) hit 20% of the time within 1 month/);
  const digest = factsDigest(withRecord);
  assert.ok(digest.includes(exact[0]) && digest.includes(exact[1]));
  assert.match(rules(withRecord), /quote the Track record lines: past tiers did not predict the next three months/);
});
