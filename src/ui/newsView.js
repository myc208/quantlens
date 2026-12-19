/**
 * newsView.js (V6.0): the News tab. The watchlist's latest stories, with links, in one place.
 *
 * Source: news.json, which the hourly news watch (scripts/news_watch.py) force-pushes to the
 * repository's `live` branch. On GitHub Pages it is read straight from raw.githubusercontent.com,
 * so it is at most an hour old. If it cannot be read (or anywhere other than GitHub Pages), the tab
 * falls back to the headlines stored in the daily snapshot.
 *
 * Each asset lists the stories that name it first, newest first, with the outlet, the age, the
 * headline tone and what the alert rules made of the story: an alert was sent, the rules are
 * watching it (an event, but not enough evidence yet), the second check stopped it, or the asset
 * already had an alert. "Flagged only" keeps just those. The related names (Nvidia, TSMC, Apple and
 * the like) are not on the watchlist: they are read because their news moves names that are.
 *
 * The screener's filters apply to the watchlist assets shown. Headlines are third-party text:
 * every one is escaped, and only https links are kept. Nothing is stored.
 */

import { filterAssets, hasActiveFilters } from '../core/store.js';

export const NEWS_SCHEMA = 'quantlens.news/1';
export const NEWS_STALE_HOURS = 7; // weekend scans are six hours apart
const SHOWN = Object.freeze({ all: 'All stories', flagged: 'Flagged only' });
const FLAG_ORDER = Object.freeze({ alert: 0, watching: 1, earlier: 2, dismissed: 3 });

/** Where to read news.json: the `live` branch, on GitHub Pages only (it is not deployed with the site). */
export function newsSources(location) {
  const owner = /^([a-z0-9-]+)\.github\.io$/i.exec(location.hostname);
  const repo = location.pathname.split('/').filter(Boolean)[0];
  return owner && repo ? [`https://raw.githubusercontent.com/${owner[1]}/${repo}/live/news.json`] : [];
}

/** What is wrong with a parsed news.json, or null. */
export function newsProblem(doc) {
  if (!doc || typeof doc !== 'object') return 'not an object';
  if (doc.schema !== NEWS_SCHEMA) return `schema ${JSON.stringify(doc.schema)}`;
  if (typeof doc.asOf !== 'string' || Number.isNaN(Date.parse(doc.asOf))) return 'no asOf time';
  if (!Array.isArray(doc.assets) || !doc.assets.every((asset) => asset && typeof asset.ticker === 'string' && Array.isArray(asset.stories))) return 'no assets';
  return null;
}

const httpsLink = (link) => (typeof link === 'string' && /^https:\/\//i.test(link) ? link : null);

function cleanStory(story) {
  if (!story || typeof story.title !== 'string' || !story.title.trim() || Number.isNaN(Date.parse(story.publishedAt))) return null;
  const flag = story.flag && Object.hasOwn(FLAG_ORDER, story.flag.status) ? story.flag : null;
  return {
    title: story.title.trim().slice(0, 300), link: httpsLink(story.link), outlet: typeof story.outlet === 'string' ? story.outlet.slice(0, 80) : null,
    publishedAt: story.publishedAt, copies: Number.isInteger(story.copies) && story.copies > 0 ? story.copies : 1,
    tone: typeof story.tone === 'number' && Number.isFinite(story.tone) ? story.tone : null,
    named: typeof story.named === 'boolean' ? story.named : null, flag,
  };
}

/** The hourly file as rows: [{ ticker, name, related, status, note, stories }], malformed stories left out. */
export function hourlyRows(doc) {
  return doc.assets.map((asset) => ({
    ticker: asset.ticker, name: typeof asset.name === 'string' ? asset.name : asset.ticker, related: asset.related === true,
    status: asset.status === 'fresh' ? 'fresh' : 'unavailable', note: typeof asset.note === 'string' ? asset.note : null,
    stories: asset.stories.map(cleanStory).filter(Boolean),
  }));
}

/** The daily snapshot's headlines in the same shape (no outlets and no flags: the alert rules run hourly). */
export function snapshotRows(snapshot) {
  return snapshot.assets.filter((asset) => asset.news).map((asset) => ({
    ticker: asset.ticker, name: asset.name, related: false,
    status: asset.news.status === 'unavailable' ? 'unavailable' : 'fresh', note: asset.news.note,
    stories: asset.news.clusters.map((cluster) => cleanStory({
      title: cluster.title, link: cluster.link, outlet: null, publishedAt: cluster.publishedAt, copies: cluster.duplicates + 1,
      tone: cluster.scores ? cluster.scores.compound : null, named: null, flag: null,
    })).filter(Boolean).sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt)),
  }));
}

/** Assets with a flag first (alerts, then watching), then the one with the newest story. */
export function orderRows(rows) {
  const rank = (row) => Math.min(...row.stories.map((story) => (story.flag ? FLAG_ORDER[story.flag.status] : 9)), 9);
  const newest = (row) => Math.max(...row.stories.map((story) => Date.parse(story.publishedAt)), 0);
  return [...rows].sort((a, b) => rank(a) - rank(b) || newest(b) - newest(a) || a.ticker.localeCompare(b.ticker));
}

export function ageWords(at, now) {
  const minutes = Math.max(0, Math.floor((now.getTime() - Date.parse(at)) / 60000));
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours} h ago` : `${Math.floor(hours / 24)} days ago`;
}

const toneWord = (tone) => (tone === null ? null : tone >= 0.05 ? 'positive' : tone <= -0.05 ? 'negative' : 'neutral');

/** [badge class, words] for a story's flag, or null (the bot's /news says the same). */
export function flagBadge(flag) {
  if (!flag) return null;
  const label = String(flag.label ?? flag.type ?? 'news').toLowerCase();
  switch (flag.status) {
    case 'alert': return ['badge--risky', `${flag.severity === 'critical' ? '🚨' : '⚠️'} Alert sent: ${label}`];
    case 'watching': return ['badge--caution', `⚑ Watching: ${label}, not an alert yet${flag.waitingFor ? ` (needs ${flag.waitingFor})` : ''}`];
    case 'earlier': return ['badge--caution', `Reports ${label}; already alerted in the last 72 hours`];
    case 'dismissed': return ['badge--na', `Flagged as ${label}, stopped by the second check`];
    default: return null;
  }
}

export function storyHtml(story, now, h) {
  const title = story.link
    ? `<a href="${h.esc(story.link)}" target="_blank" rel="noopener noreferrer">${h.esc(story.title)}</a>` : h.esc(story.title);
  const about = [
    story.outlet ? h.esc(story.outlet) : null,
    `<time datetime="${h.esc(story.publishedAt)}">${h.esc(ageWords(story.publishedAt, now))}</time>`,
    story.copies > 1 ? `${story.copies} copies` : null,
    story.tone === null ? null : `tone ${toneWord(story.tone)} (${story.tone > 0 ? '+' : ''}${story.tone.toFixed(2).replace('-', '−')})`,
  ].filter(Boolean).join(' · ');
  const badge = flagBadge(story.flag);
  return `<li class="news-story${story.named === false ? ' news-story--feed' : ''}">
      <p class="news-story__title">${title}</p>
      <p class="news-story__about">${about}${story.named === false ? ' · <span class="chip">from its feed</span>' : ''}</p>
      ${badge ? `<p class="news-story__flag"><span class="badge badge--sm ${badge[0]}">${h.esc(badge[1])}</span></p>` : ''}
    </li>`;
}

export function assetCardHtml(row, now, h, { flaggedOnly = false } = {}) {
  const stories = flaggedOnly ? row.stories.filter((story) => story.flag) : row.stories;
  const flags = row.stories.filter((story) => story.flag && story.flag.status === 'alert').length;
  const id = `news-${row.ticker.replace(/[^A-Za-z0-9]/g, '_')}`;
  const notes = [];
  if (row.related) notes.push('Not on the watchlist: read because its news can move names that are.');
  if (row.status !== 'fresh') notes.push(row.note ?? 'Its feed could not be read in the last scan.');
  if (row.stories.length && row.stories.every((story) => story.named === false)) notes.push('None of these headlines names it: they come from its feed and are about the market or its peers.');
  return `
    <section class="card news-card" aria-labelledby="${id}">
      <div class="sandbox__block-title">
        <h2 class="panel-title" id="${id}">${h.esc(row.ticker)} <span class="news-card__name">· ${h.esc(row.name)}</span></h2>
        ${flags ? `<span class="badge badge--sm badge--risky">${flags} alert${flags === 1 ? '' : 's'}</span>` : ''}
      </div>
      ${notes.map((note) => `<p class="field__hint">${h.esc(note)}</p>`).join('')}
      ${stories.length ? `<ol class="news-list">${stories.map((story) => storyHtml(story, now, h)).join('')}</ol>`
    : `<p class="empty-note">${row.stories.length ? 'No flagged stories.' : 'No stories in its feed right now.'}</p>`}
    </section>`;
}

/** Fetch news.json from the first source that answers with a valid one. */
export async function loadNews(sources, fetchImpl = fetch) {
  for (const url of sources) {
    try {
      const response = await fetchImpl(url, { cache: 'no-cache' });
      if (!response.ok) continue;
      const doc = await response.json();
      if (!newsProblem(doc)) return doc;
    } catch {
      // try the next source
    }
  }
  return null;
}

export function mountNewsView(root, app, { fetchImpl = fetch, location = window.location, now = () => new Date() } = {}) {
  const { store, h } = app;
  const { esc } = h;
  let shown = 'all';
  let hourly; // undefined: not loaded yet; null: could not be read
  let loading = null;

  function load() {
    if (!loading) {
      loading = loadNews(newsSources(location), fetchImpl).then((doc) => {
        hourly = doc;
        renderIfVisible();
      });
    }
    return loading;
  }

  function render() {
    const state = store.getState();
    if (!state.snapshot) return;
    if (hourly === undefined) {
      root.innerHTML = '<div class="status-card"><span class="spinner" aria-hidden="true"></span><p class="status-card__title">Reading the latest headlines…</p></div>';
      load();
      return;
    }
    const moment = now();
    const visible = new Set(filterAssets(state.snapshot.assets, state.filters, app.trends(), app.tiers()).map((asset) => asset.ticker));
    const rows = hourly ? hourlyRows(hourly) : snapshotRows(state.snapshot);
    const watchlist = orderRows(rows.filter((row) => !row.related && visible.has(row.ticker)));
    const related = orderRows(rows.filter((row) => row.related));
    const flaggedOnly = shown === 'flagged';
    const keep = (row) => !flaggedOnly || row.stories.some((story) => story.flag);
    const flagged = rows.reduce((count, row) => count + row.stories.filter((story) => story.flag).length, 0);
    let source;
    if (hourly) {
      const hours = (moment.getTime() - Date.parse(hourly.asOf)) / 3_600_000;
      source = `Yahoo Finance headlines read by the hourly news watch ${esc(ageWords(hourly.asOf, moment))}`
        + (hours > NEWS_STALE_HOURS ? ' <strong>(the hourly scan may have stopped)</strong>' : '');
    } else {
      source = `Headlines from the daily snapshot of ${esc(h.shortDate(state.snapshot.generatedAt, true))}: the hourly file could not be read${newsSources(location).length ? '' : ' (it is read on GitHub Pages only)'}, so there are no outlets or alert flags`;
    }
    const segmented = `
      <fieldset class="segmented" data-control="news-shown">
        <legend class="sr-only">Which stories to show</legend>
        ${Object.entries(SHOWN).map(([value, label]) => `
          <label><input type="radio" name="news-shown" value="${value}" ${value === shown ? 'checked' : ''}${value === 'flagged' && !hourly ? ' disabled' : ''}><span>${esc(label)}</span></label>`).join('')}
      </fieldset>`;
    const cards = watchlist.filter(keep).map((row) => assetCardHtml(row, moment, h, { flaggedOnly })).join('');
    const relatedCards = related.filter(keep).map((row) => assetCardHtml(row, moment, h, { flaggedOnly })).join('');
    root.innerHTML = `
      <header class="view-toolbar">
        <div>
          <h1 class="matrix__title" id="news-title">News</h1>
          <p class="matrix__sub">${source}</p>
          <p class="matrix__sub">${watchlist.length} watchlist asset${watchlist.length === 1 ? '' : 's'}${hasActiveFilters(state.filters) ? ' (filtered)' : ''}${hourly ? ` · ${flagged} flagged stor${flagged === 1 ? 'y' : 'ies'}` : ''} · headlines are quoted from third parties</p>
        </div>
        <div class="toolbar-actions">${segmented}</div>
      </header>
      ${state.mode === 'guided' ? `
        <div class="guide-note guided-only">
          <span class="guide-note__badge">Guided</span>
          <span>An alert needs a story that names the asset and reports a serious event (fraud, a guidance cut, a halt, a crash), backed by the market or by several headlines; most days nothing qualifies. "Watching" means the event is there but the evidence is not yet enough. Tone is a headline score from −1 to +1, shown for context only: the alerts never use it.</span>
        </div>` : ''}
      <div class="news-grid">${cards || `<p class="empty-note">${flaggedOnly ? 'No watchlist asset has a flagged story right now.' : 'No watchlist asset matches the filters.'}</p>`}</div>
      ${relatedCards ? `<h2 class="news-related__title">Related names (not on the watchlist)</h2><div class="news-grid">${relatedCards}</div>` : ''}
      <p class="field__hint news-footnote">Not financial advice. A headline is what an outlet wrote, not a fact checked here.</p>`;
  }

  function renderIfVisible() {
    if (store.getState().view === 'news') render();
  }

  root.addEventListener('change', (event) => {
    if (event.target.name !== 'news-shown') return;
    shown = event.target.value === 'flagged' ? 'flagged' : 'all';
    render();
  });

  store.subscribe((next, previous) => {
    const structural = next.snapshot !== previous.snapshot || next.filters !== previous.filters || next.mode !== previous.mode;
    if (next.view === 'news' && (next.view !== previous.view || structural)) render();
  });

  renderIfVisible();
  return { reload() { loading = null; hourly = undefined; renderIfVisible(); }, destroy() {} };
}
