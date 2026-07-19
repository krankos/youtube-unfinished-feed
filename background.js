"use strict";

// Chrome loads this as a service worker and pulls in the parser via importScripts.
// Firefox loads parser.js + background.js as event-page scripts (see manifest
// background.scripts), where importScripts doesn't exist and the parser is already
// present, so this call is skipped.
if (typeof importScripts === "function") importScripts("parser.js");

const browserApi = typeof browser !== "undefined" ? browser : chrome;

const DEFAULT_SETTINGS = {
  enabled: true,
  displayMode: "replace", // "replace" | "section"
  sources: { history: true, watchLater: true },
  maxItems: 36
};

const CACHE_KEY = "queueCache";
const SETTINGS_KEY = "settings";
const FIRSTSEEN_KEY = "firstSeen";
const DISMISSED_KEY = "dismissed";
const CACHE_TTL_MS = 10 * 60 * 1000;

browserApi.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handleMessage(message)
    .then(sendResponse)
    .catch(() => sendResponse(null));
  return true; // keep the channel open for the async response
});

async function handleMessage(message) {
  if (!message || typeof message.type !== "string") return null;

  switch (message.type) {
    case "GET_QUEUE":
      return getQueue(false);
    case "REFRESH_QUEUE":
      return getQueue(true);
    case "GET_SETTINGS":
      return getSettings();
    case "UPDATE_SETTINGS":
      return updateSettings(message.patch || {});
    case "DISMISS_ITEM":
      return dismissItem(message.id, message.reason);
    case "UNDISMISS_ITEM":
      return undismissItem(message.id);
    default:
      return null;
  }
}

async function readMap(key) {
  const stored = await browserApi.storage.local.get(key);
  return stored[key] || {};
}

// Hide a video from the queue locally (the actual YouTube-side removal is done by the
// content script, which has the cookies). Keeps it hidden even if that call fails.
async function dismissItem(id, reason) {
  if (!id) return { ok: false };
  const dismissed = await readMap(DISMISSED_KEY);
  dismissed[id] = { reason: reason === "notInterested" ? "notInterested" : "watched", ts: Date.now() };
  await browserApi.storage.local.set({ [DISMISSED_KEY]: dismissed });
  return { ok: true };
}

async function undismissItem(id) {
  if (!id) return { ok: false };
  const dismissed = await readMap(DISMISSED_KEY);
  if (id in dismissed) {
    delete dismissed[id];
    await browserApi.storage.local.set({ [DISMISSED_KEY]: dismissed });
  }
  return { ok: true };
}

async function getSettings() {
  const stored = await browserApi.storage.local.get(SETTINGS_KEY);
  const saved = stored[SETTINGS_KEY] || {};
  return {
    ...DEFAULT_SETTINGS,
    ...saved,
    sources: { ...DEFAULT_SETTINGS.sources, ...(saved.sources || {}) }
  };
}

async function updateSettings(patch) {
  const current = await getSettings();
  const clean = sanitizeSettings(patch);
  const next = {
    ...current,
    ...clean,
    sources: { ...current.sources, ...(clean.sources || {}) }
  };

  await browserApi.storage.local.set({ [SETTINGS_KEY]: next });
  return next;
}

function sanitizeSettings(patch) {
  const next = {};

  if (typeof patch.enabled === "boolean") {
    next.enabled = patch.enabled;
  }

  if (patch.displayMode === "replace" || patch.displayMode === "section") {
    next.displayMode = patch.displayMode;
  }

  if (patch.sources && typeof patch.sources === "object") {
    const sources = {};
    if (typeof patch.sources.history === "boolean") sources.history = patch.sources.history;
    if (typeof patch.sources.watchLater === "boolean") sources.watchLater = patch.sources.watchLater;
    if (Object.keys(sources).length) next.sources = sources;
  }

  if (patch.maxItems !== undefined) {
    const maxItems = Number(patch.maxItems);
    if (Number.isFinite(maxItems)) {
      next.maxItems = Math.max(6, Math.min(80, Math.round(maxItems)));
    }
  }

  return next;
}

async function getQueue(forceRefresh) {
  const [settings, dismissed] = await Promise.all([getSettings(), readMap(DISMISSED_KEY)]);
  let cache = await readCache();

  const fromCache = !forceRefresh && cache && Date.now() - cache.fetchedAt < CACHE_TTL_MS;

  if (!fromCache) {
    cache = await refreshQueue();
    await browserApi.storage.local.set({ [CACHE_KEY]: cache });
    await recordFirstSeen(cache);
  }

  const firstSeen = await readMap(FIRSTSEEN_KEY);

  return {
    ...buildQueue(cache, settings, dismissed, firstSeen),
    settings,
    innertube: cache.innertube || null,
    fromCache: Boolean(fromCache)
  };
}

// Stamp the first time we ever saw each video id, so the UI can show how long a video
// has been sitting in the queue. Never overwrites an existing stamp.
async function recordFirstSeen(cache) {
  const firstSeen = await readMap(FIRSTSEEN_KEY);
  const now = Date.now();
  let changed = false;

  for (const item of [...(cache.history || []), ...(cache.watchLater || [])]) {
    if (item?.id && !(item.id in firstSeen)) {
      firstSeen[item.id] = now;
      changed = true;
    }
  }

  if (changed) await browserApi.storage.local.set({ [FIRSTSEEN_KEY]: firstSeen });
}

// Merge the raw cached source arrays into the final ordered list, respecting source
// toggles, dropping dismissed videos, and attaching per-item first-seen stamps. Kept
// out of refreshQueue so source/max/dismiss changes apply instantly without a refetch.
function buildQueue(cache, settings, dismissed, firstSeen) {
  const kept = (item) => item && item.id && !dismissed[item.id];
  const history = (settings.sources.history ? cache.history || [] : []).filter(kept);
  const watchLater = (settings.sources.watchLater ? cache.watchLater || [] : []).filter(kept);

  // Full deduped list (uncapped) drives the stats; the visible list is capped.
  const allUnique = YTQueueParser.dedupeAndOrder(history, watchLater, Number.MAX_SAFE_INTEGER);
  const items = allUnique.slice(0, settings.maxItems).map((item) => ({
    ...item,
    firstSeenAt: firstSeen[item.id] || null
  }));

  return {
    items,
    stats: computeStats(allUnique),
    status: cache.status,
    fetchedAt: cache.fetchedAt
  };
}

function computeStats(items) {
  let watchLater = 0;
  let history = 0;
  let secondsLeft = 0;

  for (const item of items) {
    if (item.source === "watchLater") watchLater += 1;
    else if (item.source === "history") history += 1;

    const duration = Number.isFinite(item.durationSeconds) ? item.durationSeconds : 0;
    const percent = Number.isFinite(item.progressPercent) ? item.progressPercent : 0;
    // History videos are partly watched; count only the unwatched remainder.
    secondsLeft += item.source === "history" ? duration * (1 - percent / 100) : duration;
  }

  return { total: items.length, watchLater, history, secondsLeft: Math.round(secondsLeft) };
}

async function readCache() {
  const stored = await browserApi.storage.local.get(CACHE_KEY);
  return stored[CACHE_KEY] || null;
}

async function refreshQueue() {
  const status = {
    history: "pending",
    watchLater: "pending"
  };

  const [historyResult, watchLaterResult] = await Promise.all([
    fetchSource(YTQueueParser.HISTORY_URL, "history"),
    fetchSource(YTQueueParser.WATCH_LATER_URL, "watchLater")
  ]);

  status.history = historyResult.ok ? "ok" : historyResult.error;
  status.watchLater = watchLaterResult.ok ? "ok" : watchLaterResult.error;

  return {
    history: historyResult.items,
    watchLater: watchLaterResult.items,
    innertube: watchLaterResult.innertube || historyResult.innertube || null,
    status,
    fetchedAt: Date.now()
  };
}

async function fetchSource(url, source) {
  try {
    const response = await fetch(url, {
      credentials: "include",
      cache: "no-store"
    });

    if (!response.ok) {
      return { ok: false, error: `HTTP ${response.status}`, items: [] };
    }

    const html = await response.text();
    const items = YTQueueParser.parseQueueFromHtml(html, source === "watchLater" ? "watchLater" : "history");

    return { ok: true, items, innertube: extractInnertubeConfig(html) };
  } catch (error) {
    return {
      ok: false,
      error: error && error.message ? error.message : "Fetch failed",
      items: []
    };
  }
}

// Pull the InnerTube API key + client version out of a YouTube page so the content
// script can sign write calls (remove-from-Watch-Later, remove-from-history).
function extractInnertubeConfig(html) {
  const apiKey = html.match(/"INNERTUBE_API_KEY":"([^"]+)"/)?.[1] || null;
  const clientVersion =
    html.match(/"INNERTUBE_CONTEXT_CLIENT_VERSION":"([^"]+)"/)?.[1] ||
    html.match(/"clientVersion":"([\d.]+)"/)?.[1] ||
    null;

  return apiKey ? { apiKey, clientVersion } : null;
}
