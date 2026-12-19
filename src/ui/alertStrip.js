/**
 * alertStrip.js (V6.0): the news watch's alerts of the last 30 days, above every view.
 *
 * The hourly news watch (scripts/news_watch.py) keeps data/alerts.json: major news that names a
 * watchlist asset or a related name and is backed by the market or by several headlines, and
 * market-wide shocks. On GitHub Pages the strip reads that file straight from the repository
 * (raw.githubusercontent.com, current within minutes of an alert) and falls back to the copy
 * deployed with the site (current as of the last daily run); anywhere else it reads the local copy.
 *
 * Collapsed, it says how many alerts the last 7 days held and names the latest; opened, it lists
 * every delivered alert of the last 30 days with its evidence and the story's link. Nothing is
 * shown when there is none. Headlines are third-party text: every one is escaped, and only https
 * links are kept. Nothing is stored.
 */

export const ALERTS_SCHEMA = 'quantlens.alerts/1';
const DELIVERED = new Set(['sent', 'sent-plain', 'partial']);
const DAY_MS = 86_400_000;
export const STRIP_DAYS = 30;
export const SUMMARY_DAYS = 7;

/** Where to read the log: the repository first on GitHub Pages, then the deployed copy. */
export function alertSources(location) {
  const local = new URL('./data/alerts.json', location.href).href;
  const owner = /^([a-z0-9-]+)\.github\.io$/i.exec(location.hostname);
  const repo = location.pathname.split('/').filter(Boolean)[0];
  if (owner && repo) return [`https://raw.githubusercontent.com/${owner[1]}/${repo}/main/data/alerts.json`, local];
  return [local];
}

/** The delivered alerts of the last `days` days, newest first; anything malformed is left out. */
export function recentAlerts(doc, now = new Date(), days = STRIP_DAYS) {
  if (!doc || doc.schema !== ALERTS_SCHEMA || !Array.isArray(doc.alerts)) return [];
  const since = now.getTime() - days * DAY_MS;
  return doc.alerts
    .filter((alert) => alert && typeof alert.id === 'string' && (alert.kind === 'news' || alert.kind === 'shock')
      && DELIVERED.has(alert.delivery) && typeof alert.ticker === 'string' && Number.isFinite(Date.parse(alert.at))
      && Date.parse(alert.at) >= since && Date.parse(alert.at) <= now.getTime() + 3_600_000)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

const percent = (value) => (typeof value === 'number' && Number.isFinite(value)
  ? `${value < 0 ? '−' : value > 0 ? '+' : ''}${Math.abs(value * 100).toFixed(1)}%` : '');
const mark = (alert) => (alert.severity === 'critical' ? '🚨' : '⚠️');

/** "AMD · Guidance cut" or "Market shock: S&P 500 −5.2% on the day". */
export function alertHeadline(alert) {
  if (alert.kind === 'shock') {
    return alert.vix && typeof alert.price === 'number' ? `Market shock: VIX at ${alert.price.toFixed(1)}` : `Market shock: ${alert.name} ${percent(alert.move)} on the day`;
  }
  return `${alert.ticker} · ${alert.label ?? 'Major news'}`;
}

export function ageWords(at, now = new Date()) {
  const minutes = Math.max(0, Math.floor((now.getTime() - Date.parse(at)) / 60000));
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours} h ago` : `${Math.floor(hours / 24)} days ago`;
}

/** The collapsed line: how many in the last 7 days, and the latest one. */
export function alertSummary(alerts, now = new Date()) {
  if (!alerts.length) return null;
  const week = alerts.filter((alert) => Date.parse(alert.at) >= now.getTime() - SUMMARY_DAYS * DAY_MS);
  const latest = alerts[0];
  const count = week.length
    ? `${week.length} alert${week.length === 1 ? '' : 's'} in the last ${SUMMARY_DAYS} days`
    : `No alerts in the last ${SUMMARY_DAYS} days · ${alerts.length} in the last ${STRIP_DAYS}`;
  return `${count} · latest: ${mark(latest)} ${alertHeadline(latest)}, ${ageWords(latest.at, now)}`;
}

const WHEN = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** The strip's HTML for the given alerts (empty string when there are none). */
export function alertStripHtml(alerts, now, h) {
  const summary = alertSummary(alerts, now);
  if (!summary) return '';
  const recentCritical = alerts.some((alert) => alert.severity === 'critical' && Date.parse(alert.at) >= now.getTime() - SUMMARY_DAYS * DAY_MS);
  const recent = alerts.some((alert) => Date.parse(alert.at) >= now.getTime() - SUMMARY_DAYS * DAY_MS);
  const tone = recentCritical ? 'banner--danger' : recent ? 'banner--warning' : '';
  const items = alerts.map((alert) => {
    const when = `<time datetime="${h.esc(alert.at)}">${h.esc(WHEN.format(new Date(alert.at)))}</time>`;
    let body = `${mark(alert)} <strong>${h.esc(alertHeadline(alert))}</strong>`;
    if (alert.kind === 'news') {
      const title = typeof alert.link === 'string' && alert.link.startsWith('https://')
        ? `<a href="${h.esc(alert.link)}" target="_blank" rel="noopener noreferrer">${h.esc(alert.title)}</a>`
        : h.esc(alert.title);
      const evidence = [`${alert.headlines} headline${alert.headlines === 1 ? '' : 's'}`];
      if (alert.market && typeof alert.market.move === 'number') evidence.push(`${alert.ticker} ${percent(alert.market.move)} that session`);
      if (alert.related) evidence.push('not on the watchlist');
      body += `: ${title} <span class="alert-strip__evidence">· ${h.esc(evidence.join(' · '))}</span>`;
    }
    return `<li>${when} · ${body}</li>`;
  }).join('');
  return `
    <div class="banner ${tone} alert-strip__banner" role="note" aria-label="Recent alerts">
      ${h.toneMark(recentCritical ? 'risky' : 'caution')}
      <details class="alert-strip__details">
        <summary><span class="banner__title">${h.esc(summary)}</span></summary>
        <ol class="alert-strip__list">${items}</ol>
        <p class="alert-strip__note">From the hourly news watch's log. A story must name the asset, report a serious event or a crash, and be backed by the market or by several headlines. Fixed rules on headlines and prices: not a forecast, not advice.</p>
      </details>
    </div>`;
}

/** Fetch the log from the first source that answers with a valid one. */
export async function loadAlerts(sources, fetchImpl = fetch) {
  for (const url of sources) {
    try {
      const response = await fetchImpl(url, { cache: 'no-cache' });
      if (!response.ok) continue;
      const doc = await response.json();
      if (doc && doc.schema === ALERTS_SCHEMA && Array.isArray(doc.alerts)) return doc;
    } catch {
      // try the next source
    }
  }
  return null;
}

export function mountAlertStrip(root, app, { fetchImpl = fetch, location = window.location, now = () => new Date() } = {}) {
  if (!root) return { destroy() {} };
  let cancelled = false;
  loadAlerts(alertSources(location), fetchImpl).then((doc) => {
    if (cancelled) return;
    const html = alertStripHtml(recentAlerts(doc, now()), now(), app.h);
    root.innerHTML = html;
    root.hidden = !html;
  });
  return { destroy() { cancelled = true; } };
}
