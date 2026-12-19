/**
 * holdings.js (V6.0): a list of holdings typed by hand, for the bot's /portfolio and the private
 * holdings alerts of the daily run (scripts/holdings.mjs).
 *
 *   D05.SI 40 @38.20 2026-03-02, BRK-B 30 @480.5, BTC-USD 30
 *
 * Each holding is a ticker, then in any order a weight, the price paid after "@", and the date
 * bought (YYYY-MM-DD); commas between holdings are optional. Weights are any positive numbers
 * and are scaled to total 100%; leave every weight out for equal weights. Never an amount of money. The list lives
 * in a secret (QUANTLENS_HOLDINGS) or is typed into /portfolio: it is never written to a file, a
 * log or the site. An entry that cannot be read is reported by its position, not silently dropped.
 */

const DATE = /^\d{4}-\d{2}-\d{2}$/;
export const MAX_HOLDINGS = 8; // the site's Portfolio tab holds at most eight

const validDate = (text) => DATE.test(text) && !Number.isNaN(Date.parse(`${text}T00:00:00Z`))
  && new Date(`${text}T00:00:00Z`).toISOString().slice(0, 10) === text;

/**
 * @param {string} raw
 * @param {{ resolve?: (text:string) => (string|null), max?: number }} [options] resolve turns what
 *   was typed into a watchlist ticker, or null when it is not on the watchlist
 * @returns {{ holdings: {ticker:string, weight:number, entry:number|null, since:string|null}[], errors: string[] }}
 *   weights scaled to total 100
 */
export function parseHoldings(raw, { resolve = (text) => text, max = MAX_HOLDINGS } = {}) {
  // Commas and new lines are optional: any word that is not a weight, an @price or a date starts
  // the next holding, so "D05 40 BRK-B 30" and "D05 40, BRK-B 30" read the same.
  const tokens = String(raw ?? '').split(/[\s,;]+/).filter(Boolean);
  const groups = [];
  const errors = [];
  for (const token of tokens) {
    const kind = tokenKind(token);
    if (kind === 'ticker') groups.push({ typed: token.replace(/^\$/, '').toUpperCase(), tokens: [] });
    else if (groups.length) groups[groups.length - 1].tokens.push(token);
    else errors.push(`"${token.slice(0, 20)}" comes before any ticker`);
  }
  const parsed = [];
  groups.forEach((group, index) => {
    const where = `holding ${index + 1}`;
    const ticker = resolve(group.typed);
    if (!ticker) {
      errors.push(`${where}: ${group.typed.slice(0, 20)} is not on the watchlist`);
      return;
    }
    if (parsed.some((holding) => holding.ticker === ticker)) {
      errors.push(`${where}: ${ticker} is listed twice`);
      return;
    }
    const holding = { ticker, weight: null, entry: null, since: null };
    for (const token of group.tokens) {
      const kind = tokenKind(token);
      const field = { price: 'entry', date: 'since', weight: 'weight' }[kind];
      if (holding[field] !== null) {
        errors.push(`${where} (${ticker}): two ${kind === 'price' ? 'prices' : kind === 'date' ? 'dates' : 'weights'}`);
        return;
      }
      holding[field] = kind === 'date' ? token : Number((kind === 'price' ? token.slice(1) : token).replace(/[,%]/g, ''));
    }
    parsed.push(holding);
  });
  if (parsed.length > max) {
    errors.push(`only the first ${max} holdings are used`);
    parsed.length = max;
  }
  const weighted = parsed.filter((holding) => holding.weight !== null).length;
  if (weighted && weighted < parsed.length) {
    errors.push('give every holding a weight, or none of them for equal weights');
    return { holdings: [], errors };
  }
  const total = weighted ? parsed.reduce((sum, holding) => sum + holding.weight, 0) : parsed.length;
  const holdings = parsed.map((holding) => ({ ...holding, weight: ((weighted ? holding.weight : 1) / total) * 100 }));
  return { holdings, errors };
}

/** 'weight' (40, 12.5, 30%), 'price' (@38.20), 'date' (2026-03-02) or 'ticker' (anything else). */
export function tokenKind(token) {
  if (/^@\d+(?:\.\d+)?$/.test(token) && Number(token.slice(1)) > 0) return 'price';
  if (validDate(token)) return 'date';
  if (/^\d+(?:\.\d+)?%?$/.test(token) && Number(token.replace('%', '')) > 0) return 'weight';
  return 'ticker';
}
