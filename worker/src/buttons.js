/**
 * buttons.js (V6.0): the buttons under /check and /details, and what a press asks for.
 *
 * A press reaches the Worker as a callback query carrying only the short text written here
 * ("q:details:AMD"). It is read back against a strict pattern and turned into the same command a
 * person could type, so a button can do nothing a typed command cannot. "Open on site" is a link
 * button: Telegram opens it, and the Worker never sees the press.
 */

import { resolveTicker } from './tickers.js';

const DATA = /^q:(check|details|news):(\^?[A-Z0-9][A-Z0-9.\-=]{0,14})$/;

export const buttonData = (name, ticker) => `q:${name}:${ticker}`;

/** The command a button stands for ("/details AMD"), or null for anything not written by buttonData. */
export function buttonCommand(data) {
  const match = DATA.exec(String(data ?? ''));
  return match ? `/${match[1]} ${match[2]}` : null;
}

/** A link to the site with these tickers selected, or null when SITE_URL is not an https address. */
export function siteLink(env, query) {
  const base = String(env.SITE_URL ?? '');
  return /^https:\/\/[^\s]+$/.test(base) ? `${base}${query}` : null;
}

/**
 * The inline keyboard under a reply, or null. /check offers the exact figures, /details the plain
 * English; both offer the asset's news and the site.
 */
export function replyButtons(command, loaded, env = {}) {
  if (!['check', 'details'].includes(command.name) || !command.args || !loaded || !loaded.ok) return null;
  const found = resolveTicker(command.args, loaded.context.assets);
  if (!found.asset) return null;
  const { ticker } = found.asset;
  const row = [
    command.name === 'check'
      ? { text: 'Exact figures', callback_data: buttonData('details', ticker) }
      : { text: 'Plain English', callback_data: buttonData('check', ticker) },
    { text: 'News', callback_data: buttonData('news', ticker) },
  ];
  const link = siteLink(env, `?t=${encodeURIComponent(ticker)}`);
  if (link) row.push({ text: 'Open on site', url: link });
  return [row];
}
