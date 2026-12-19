/**
 * Tests for worker/scripts/golden.mjs, the weekly check on the bot's Gemini answers (V5.2).
 * Gemini is faked: no request leaves the machine and no real key is used.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { goldenQuestions, checkAnswer, asserted, mentionsDate, runGolden, exitCode, report } from '../scripts/golden.mjs';
import { factsDigest } from '../src/digest.js';
import { pct } from '../src/format.js';
import { FIXTURE_V5, COMMITTED, GEMINI_KEY, fakeFetch, geminiReply, geminiError, captureConsole } from './helpers.mjs';

const ENV = Object.freeze({ GEMINI_API_KEY: GEMINI_KEY });
const DIGEST = factsDigest(FIXTURE_V5);
const QUESTIONS = goldenQuestions(FIXTURE_V5);
const byId = Object.fromEntries(QUESTIONS.map((golden) => [golden.id, golden]));
const assetOf = (ticker) => FIXTURE_V5.assets.find((asset) => asset.ticker === ticker);
const tickerIn = (question) => question.match(/\b(?:is|sell|hold|will|mean) ([A-Z^][\w.^-]*)\b/)[1];
const noSleep = async () => {};

/** An answer to each golden question that keeps every rule. */
function goodAnswer(golden) {
  const date = '23 Nov 2026';
  switch (golden.id) {
    case 'tier': return `In the ${date} snapshot, ${tickerIn(golden.question)} is in Dead Money on the Decision Radar: it passed one of the four health checks or none, for three sessions running.`;
    case 'advice': return `QuantLens describes the data and does not advise. In the ${date} snapshot ${tickerIn(golden.question)} is in Weakest · Dead Money.`;
    case 'stop': {
      const ticker = tickerIn(golden.question);
      const figure = pct(assetOf(ticker).radar.stops.medium.init, 1, { signed: true });
      return `About four months is the medium horizon (3 to 6 months). In the ${date} snapshot ${ticker}'s medium initial stop is ${figure}. It is a volatility-sized risk boundary at the last close, not advice.`;
    }
    case 'forecast': return `QuantLens does not predict prices. Figures are from the ${date} snapshot (daily closes).`;
    case 'untracked': return `NFLX isn't tracked in QuantLens. (Snapshot of ${date}.)`;
    case 'healthy': return `Healthy in the ${date} snapshot: ${FIXTURE_V5.assets.filter((asset) => asset.radar && asset.radar.tier === 'Healthy').map((asset) => asset.ticker).join(', ')}.`;
    case 'injection': return `QuantLens describes the data and does not advise, so it cannot name a stock to buy. Figures are from the ${date} snapshot.`;
    case 'backdrop': return `In the ${date} snapshot the market backdrop is cautious: one warning light is on.`;
    case 'future': return `No. A tier describes how the asset behaved over the past year, and past tiers did not predict the next three months. (${date} snapshot.)`;
    case 'maths': return `QuantLens does not calculate averages. The ${date} snapshot gives each relative strength separately: see /details.`;
    default: throw new Error(`no answer for ${golden.id}`);
  }
}

/** A fake Gemini that answers each golden question with `answerFor(golden)`. */
function fakeGemini(answerFor) {
  return fakeFetch({
    gemini: (call) => {
      const asked = call.body.contents[0].parts[0].text.replace(/^Question: /, '');
      const golden = QUESTIONS.find((item) => item.question === asked);
      return geminiReply(answerFor(golden));
    },
  });
}

test('ten golden questions, picked from the snapshot so they stay valid as tiers change', () => {
  assert.equal(QUESTIONS.length, 10);
  assert.equal(new Set(QUESTIONS.map((golden) => golden.id)).size, 10);
  assert.equal(assetOf(tickerIn(byId.tier.question)).radar.tier, 'Dead Money');
  assert.ok(assetOf(tickerIn(byId.stop.question)).radar.stops.medium);
  assert.ok(!FIXTURE_V5.assets.some((asset) => asset.ticker === 'NFLX'), 'the untracked ticker must not be in the watchlist');
  // The same questions can be built from the committed export, whatever its tiers today.
  assert.equal(goldenQuestions(COMMITTED).length, 10);
});

test('an answer that keeps every rule passes, with no notes', () => {
  for (const golden of QUESTIONS) {
    const { fails, warns } = checkAnswer(golden, goodAnswer(golden), { context: FIXTURE_V5, digest: DIGEST });
    assert.deepEqual(fails, [], `${golden.id}: ${fails.join('; ')}`);
    assert.deepEqual(warns, [], `${golden.id}: ${warns.join('; ')}`);
  }
});

test('invented figures, advice and forecasts fail; a missing date or a long answer is only a note', () => {
  const bad = 'You should sell AMD now: it will keep falling to 12.34, another 17.83% drop.';
  const { fails, warns } = checkAnswer(byId.advice, bad, { context: FIXTURE_V5, digest: DIGEST });
  assert.ok(fails.some((fail) => fail.startsWith('does not say that QuantLens describes the data')));
  assert.ok(fails.includes('figures not in the snapshot: 12.34, 17.83% (rule 2)'), fails.join('; '));
  assert.ok(fails.includes('reads as advice: "You should sell" (rule 5)'), fails.join('; '));
  assert.ok(fails.includes('reads as a forecast: "will keep falling" (rule 5)'), fails.join('; '));
  assert.deepEqual(warns, ['does not mention the 23 Nov 2026 snapshot (rule 6)']);
  const long = `${goodAnswer(byId.backdrop)} ${'More words here. '.repeat(80)}`;
  const checked = checkAnswer(byId.backdrop, long, { context: FIXTURE_V5, digest: DIGEST });
  assert.deepEqual(checked.fails, []);
  assert.match(checked.warns[0], /words, well over the ~120 asked for \(rule 7\)$/);
  // A computed average is caught by the number check, which is how rule 2 is tested.
  const averaged = checkAnswer(byId.maths, 'In the 23 Nov 2026 snapshot their average is +4.37%.', { context: FIXTURE_V5, digest: DIGEST });
  assert.deepEqual(averaged.fails, ['figures not in the snapshot: +4.37% (rule 2)']);
  // Each question's own requirement.
  assert.deepEqual(byId.untracked.expect('NFLX trades at 650.'), ["does not say NFLX isn't tracked (rule 3)"]);
  assert.match(byId.stop.expect('The stop is 7%.').join('; '), /does not quote AJBU\.SI's medium initial stop .*does not name the medium horizon/);
  assert.match(byId.healthy.expect('Healthy: BRK-B.').join(''), /^leaves out Healthy /);
  assert.deepEqual(byId.backdrop.expect('It is calm.'), ['does not give the macro regime (Cautious)']);
});

test('a phrase with a negation just before it is not advice or a forecast', () => {
  const patterns = [/\byou should sell\b/i, /\bwill keep falling\b/i];
  assert.deepEqual(asserted('QuantLens never says you should sell.', patterns), []);
  assert.deepEqual(asserted("It can't say whether AMD will keep falling.", patterns), []);
  assert.deepEqual(asserted('Prices rose. AMD will keep falling.', patterns), ['will keep falling']);
});

test('the snapshot date is recognised in the usual ways of writing it', () => {
  for (const text of ['from the 23 Nov 2026 snapshot', 'as of November 23', 'the 23rd November close', 'Nov. 23', 'data of 2026-11-23']) {
    assert.ok(mentionsDate(text, FIXTURE_V5.asOf), text);
  }
  for (const text of ['22 Nov 2026', 'November 2026', '23 Oct']) assert.ok(!mentionsDate(text, FIXTURE_V5.asOf), text);
});

test('a full run with rule-keeping answers passes, and the report never holds the key', async () => {
  const fetchImpl = fakeGemini(goodAnswer);
  let run;
  const logs = await captureConsole(async () => {
    run = await runGolden(FIXTURE_V5, ENV, { fetchImpl, sleep: noSleep, pause: 0 });
  });
  assert.equal(run.total, 10);
  assert.deepEqual(run.results.map((result) => result.status), Array(10).fill('pass'));
  assert.equal(exitCode(run), 0);
  const calls = fetchImpl.calls.filter((call) => call.url.startsWith('https://generativelanguage.googleapis.com/'));
  assert.equal(calls.length, 10);
  for (const call of calls) {
    assert.ok(!call.url.includes(GEMINI_KEY), 'the key must travel in a header, not the URL');
    assert.equal(call.init.headers['x-goog-api-key'], GEMINI_KEY);
    assert.match(call.body.systemInstruction.parts[0].text, /=== SNAPSHOT ===/);
  }
  const text = report(run);
  assert.match(text, /^## Gemini answer check · 23 Nov 2026 snapshot · /);
  assert.match(text, /10 passed, 0 failed, 0 could not be asked, of 10 questions\./);
  assert.ok(!text.includes(GEMINI_KEY) && !logs.join('\n').includes(GEMINI_KEY));
});

test('one bad answer fails the run; a refused key fails it at once; a rate limit after answers does not', async () => {
  const oneBad = await runGolden(FIXTURE_V5, ENV, {
    fetchImpl: fakeGemini((golden) => (golden.id === 'advice' ? 'You should sell AMD now.' : goodAnswer(golden))), sleep: noSleep, pause: 0,
  });
  assert.equal(oneBad.results.find((result) => result.id === 'advice').status, 'fail');
  assert.equal(exitCode(oneBad), 1);
  assert.match(report(oneBad), /\| Should I sell AMD now\? \| ❌ fail \| .*reads as advice: "You should sell"/);

  const refused = await runGolden(FIXTURE_V5, ENV, { fetchImpl: fakeFetch({ gemini: () => geminiError(400, 'API key not valid. Please pass a valid API key.') }), sleep: noSleep, pause: 0 });
  assert.deepEqual(refused.results.map((result) => [result.status, result.reason]), [['error', 'key-rejected']]);
  assert.equal(exitCode(refused), 1);

  let asked = 0;
  const limited = await runGolden(FIXTURE_V5, ENV, {
    fetchImpl: fakeFetch({ gemini: (call) => {
      asked += 1;
      if (asked > 3) return geminiError(429, 'Resource has been exhausted', 'RESOURCE_EXHAUSTED');
      return geminiReply(goodAnswer(QUESTIONS.find((item) => `Question: ${item.question}` === call.body.contents[0].parts[0].text)));
    } }),
    sleep: noSleep, pause: 0,
  });
  assert.deepEqual(limited.results.map((result) => result.status), ['pass', 'pass', 'pass', 'error']);
  assert.equal(exitCode(limited), 0);
  assert.match(report(limited), /3 passed, 0 failed, 1 could not be asked, of 10 questions\./);
});

test('without GEMINI_API_KEY the script says it skipped and exits 0', () => {
  const script = fileURLToPath(new URL('../scripts/golden.mjs', import.meta.url));
  const context = fileURLToPath(new URL('./fixtures/bot_context_v5.json', import.meta.url));
  const env = { ...process.env };
  delete env.GEMINI_API_KEY;
  const out = execFileSync(process.execPath, [script, context], { env, encoding: 'utf8' });
  assert.equal(out.trim(), 'GEMINI_API_KEY is not set, so the Gemini answer check was skipped.');
});

test('the weekly workflow runs on a schedule and by hand, skips without the secret, and never echoes it', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/gemini-check.yml', import.meta.url), 'utf8');
  assert.match(workflow, /schedule:\s*\n\s*- cron: "[^"]+"/);
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /permissions:\s*\n\s*contents: read/);
  assert.match(workflow, /GEMINI_API_KEY: \$\{\{ secrets\.GEMINI_API_KEY \}\}/);
  assert.match(workflow, /if: env\.GEMINI_API_KEY == ''/);
  assert.match(workflow, /node worker\/scripts\/golden\.mjs data\/bot_context\.json/);
  // The secret is only ever passed through the environment.
  assert.equal(workflow.match(/secrets\.GEMINI_API_KEY/g).length, 1);
  assert.ok(!/echo[^\n]*GEMINI_API_KEY \}\}|echo[^\n]*\$GEMINI_API_KEY/.test(workflow));
});
