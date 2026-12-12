/**
 * plain.js: the vocabulary that turns a published figure into a sentence.
 *
 * The bands matter more than the wording, so each one is checked at its edges, and every
 * function is checked for the missing case: a figure the snapshot does not carry must come back
 * null so the caller drops the line instead of printing "N/A" or "undefined" at a beginner.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  read, trendPlain, benchmarkName, strengthPlain, betaPlain, volatilityPlain, var95Plain,
  liquidityPlain, technicalPlain, fundamentalPlain, rotationPlain, movePlain, tierPlain,
  tierLabel, pointsPlain, trapPlain, gapPlain, regimePlain, stressPlain, pillarPlain, POINT_ORDER,
} from '../src/plain.js';
import { COMMITTED } from './helpers.mjs';

test('read takes the value of a cell and refuses everything else', () => {
  assert.equal(read({ v: 1.25 }), 1.25);
  assert.equal(read({ v: 0 }), 0);
  for (const cell of [null, undefined, {}, { na: 'no data' }, { v: null }, { v: 'x' }, { v: NaN }, { v: Infinity }]) {
    assert.equal(read(cell), null, JSON.stringify(cell));
  }
});

test('every trend regime has plain words, and an unknown one has none', () => {
  for (const regime of ['Uptrend', 'Extended', 'Pullback', 'Recovering', 'Downtrend']) {
    const text = trendPlain(regime);
    assert.ok(text && text.length > 4, regime);
    assert.ok(!text.includes(regime), `${regime} still names itself`);
  }
  assert.equal(trendPlain('Sideways'), null);
  assert.equal(trendPlain(null), null);
});

test('beta becomes a comparison with the market, including below zero', () => {
  assert.equal(betaPlain(1.35), 'swings about 35% harder than the market');
  assert.equal(betaPlain(1.10), 'swings about 10% harder than the market');
  assert.equal(betaPlain(0.72), 'swings about 28% less than the market');
  assert.equal(betaPlain(1.0), 'swings about as much as the market');
  assert.equal(betaPlain(1.05), 'swings about 5% harder than the market', 'the upper edge');
  assert.equal(betaPlain(0.95), 'swings about 5% less than the market', 'the lower edge');
  assert.equal(betaPlain(-0.53), 'tends to move opposite the market', 'inverse ETFs are real here');
  assert.equal(betaPlain(null), null);
});

test('volatility and the bad-day figure are banded, not quoted', () => {
  assert.equal(volatilityPlain(0.157), 'calm day to day');
  assert.equal(volatilityPlain(0.20), 'normal day-to-day swings', 'the band edge');
  assert.equal(volatilityPlain(0.327), 'normal day-to-day swings');
  assert.equal(volatilityPlain(0.35), 'jumpy day to day', 'the band edge');
  assert.equal(volatilityPlain(1.185), 'very jumpy day to day', 'crypto');
  assert.equal(volatilityPlain(null), null);
  assert.equal(var95Plain(0.0267), 'a rough day is about −2.7%');
  assert.equal(var95Plain(-0.0267), 'a rough day is about −2.7%', 'always stated as a loss');
  assert.equal(var95Plain(null), null);
});

test('the Amihud impact becomes how hard it is to trade', () => {
  assert.equal(liquidityPlain(0.0062), 'very easy to buy and sell');
  assert.equal(liquidityPlain(0.212), 'easy to buy and sell');
  assert.equal(liquidityPlain(1.1), 'costs a little to trade in size');
  assert.equal(liquidityPlain(7.04), 'thinly traded, so large orders move the price');
  assert.equal(liquidityPlain(null), null);
});

test('the two scores are banded at 35 and 65', () => {
  assert.equal(technicalPlain(74.1), 'price action looks strong');
  assert.equal(technicalPlain(65), 'price action looks strong');
  assert.equal(technicalPlain(35), 'price action is mixed');
  assert.equal(technicalPlain(14.0), 'price action looks weak');
  assert.equal(fundamentalPlain(100), 'the business looks financially solid');
  assert.equal(fundamentalPlain(51.9), 'the business looks financially middling');
  assert.equal(fundamentalPlain(21.4), 'the business looks financially weak');
  assert.equal(technicalPlain(null), null);
  assert.equal(fundamentalPlain(null), null);
});

test('relative strength says which way and against what', () => {
  assert.equal(strengthPlain(0.282, '^GSPC'), '28.2% ahead of the S&P 500 over 3 months');
  assert.equal(strengthPlain(-0.021, '^STI'), '2.1% behind the STI over 3 months');
  assert.equal(strengthPlain(0.001, '^STI'), 'Keeping pace with the STI over 3 months');
  assert.equal(strengthPlain(0.05, 'self'), '5.0% ahead of its benchmark over 3 months');
  assert.equal(strengthPlain(0.05, null), '5.0% ahead of its benchmark over 3 months');
  assert.equal(strengthPlain(null, '^STI'), null);
  assert.equal(benchmarkName('^GSPC'), 'the S&P 500');
  assert.equal(benchmarkName('XYZ'), 'XYZ', 'an unknown benchmark is passed through');
});

test('the latest move is judged against the asset own volatility', () => {
  assert.equal(movePlain(-0.018, -1.7), 'fell 1.8% last session, a bigger move than usual for it');
  assert.equal(movePlain(0.022, 0.795), 'rose 2.2% last session, a normal-sized move for it');
  assert.equal(movePlain(-0.0712, -2.24), 'fell 7.1% last session, a big move for it');
  assert.equal(movePlain(0.124, 3.4), 'rose 12.4% last session, a very big move for it');
  assert.equal(movePlain(0.031, null), 'rose 3.1% last session', 'no sigma, no judgement');
  assert.equal(movePlain(0, 0), 'was flat last session, a normal-sized move for it');
  assert.equal(movePlain(null, 1), null);
});

test('rotation quadrants are said as position and direction', () => {
  assert.equal(rotationPlain('Leading'), 'Leading the S&P 500');
  assert.equal(rotationPlain('Weakening'), 'Was leading the S&P 500, now losing steam');
  assert.equal(rotationPlain('Improving'), 'Behind the S&P 500, but catching up');
  assert.equal(rotationPlain('nonsense'), null);
  // Named benchmarks, so it never reads as a contradiction beside the strength line.
  for (const quadrant of ['Leading', 'Weakening', 'Lagging', 'Improving']) {
    assert.ok(rotationPlain(quadrant).includes('S&P 500'), quadrant);
  }
});

test('the earnings-gap warning says the break level can be jumped', () => {
  const text = gapPlain([{ kind: 'earnings-gap', typicalMove: 0.0912, horizons: [{ horizon: 'medium' }] }]);
  assert.ok(text.startsWith('Careful around earnings:'));
  assert.ok(text.includes('9.1%'));
  assert.equal(gapPlain([{ kind: 'ex-dividend', drop: 0.04 }]), null, 'only the earnings gap');
  assert.equal(gapPlain([{ kind: 'earnings-gap' }]), null, 'no figure, no sentence');
  assert.equal(gapPlain([]), null);
  assert.equal(gapPlain(undefined), null);
});

test('the radar tier is a mark, a word and a count of checks passed', () => {
  assert.equal(tierPlain({ tier: 'Healthy', score: 4 }), '💚 Healthy · passed 4 of 4 health checks');
  assert.equal(tierPlain({ tier: 'Dead Money', score: 0 }), '🥀 Weakest · passed 0 of 4 health checks');
  assert.equal(tierPlain({ tier: 'Neutral', score: 1, held: true }),
    '😐 Mixed · passed 1 of 4 health checks, though not yet weak for three sessions running');
  assert.deepEqual(tierLabel('Healthy'), { mark: '💚', name: 'Healthy' });
  assert.equal(tierLabel('nonsense'), null);
  for (const radar of [null, undefined, {}, { na: 'no radar' }, { tier: 'Healthy' }]) {
    assert.equal(tierPlain(radar), null, JSON.stringify(radar));
  }
});

test('the four points are split into passed and failed, never left blank', () => {
  const all = Object.fromEntries(POINT_ORDER.map((name) => [name, true]));
  assert.equal(pointsPlain({ points: all }), 'Passed: in an uptrend, beating its benchmark, positive momentum, close to its high.');
  const none = Object.fromEntries(POINT_ORDER.map((name) => [name, false]));
  assert.equal(pointsPlain({ points: none }), 'Failed: in an uptrend, beating its benchmark, positive momentum, close to its high.');
  assert.equal(pointsPlain({ points: { ...none, trend: true } }),
    'Passed: in an uptrend. Failed: beating its benchmark, positive momentum, close to its high.');
  assert.equal(pointsPlain({}), null);
  assert.equal(pointsPlain(null), null);
});

test('a dividend trap is explained as a risk, not a bargain', () => {
  const text = trapPlain({ dividendTrap: true, dividendYield: 0.071 });
  assert.ok(text.startsWith('⚠ Possible dividend trap:'));
  assert.ok(text.includes('7.1%'));
  assert.ok(/may be at risk/.test(text));
  assert.equal(trapPlain({ dividendTrap: false, dividendYield: 0.071 }), null);
  assert.equal(trapPlain(null), null);
});

test('the two market-mood gauges have words for every state', () => {
  for (const state of ['normal', 'elevated', 'stressed']) {
    const mood = regimePlain(state);
    assert.ok(mood && mood.mark && mood.title && mood.meaning.endsWith('.'), state);
  }
  assert.equal(regimePlain('unknown'), null);
  for (const state of ['Calm', 'Cautious', 'Stressed']) {
    const backdrop = stressPlain(state);
    assert.ok(backdrop && backdrop.mark && backdrop.meaning, state);
  }
  assert.equal(stressPlain(null), null);
  for (const pillar of ['volatility', 'credit', 'rates']) {
    assert.ok(pillarPlain(pillar).length > 10, pillar);
    assert.ok(!pillarPlain(pillar).includes(pillar), `${pillar} still names itself`);
  }
});

test('every figure in the committed snapshot has words, or is left out', () => {
  // The real file is the only proof the bands cover what the pipeline actually publishes.
  const translators = [
    ['beta', betaPlain], ['ewmaVol', volatilityPlain], ['var95', var95Plain],
    ['amihud', liquidityPlain], ['technical', technicalPlain], ['fundamental', fundamentalPlain],
  ];
  for (const asset of COMMITTED.assets) {
    for (const [key, translate] of translators) {
      const value = read(asset[key]);
      const text = translate(value);
      if (value === null) assert.equal(text, null, `${asset.ticker} ${key}`);
      else assert.ok(typeof text === 'string' && text.length > 0, `${asset.ticker} ${key}=${value} has no words`);
    }
    if (asset.trend && asset.trend.v) assert.ok(trendPlain(asset.trend.v), `${asset.ticker} trend ${asset.trend.v}`);
    if (asset.rotation && asset.rotation.v) assert.ok(rotationPlain(asset.rotation.v), `${asset.ticker} rotation ${asset.rotation.v}`);
    if (asset.radar && asset.radar.tier) assert.ok(tierPlain(asset.radar), `${asset.ticker} tier ${asset.radar.tier}`);
  }
});
