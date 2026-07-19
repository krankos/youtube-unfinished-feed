"use strict";

(function initContentScript() {
  const browserApi = typeof browser !== "undefined" ? browser : chrome;
  const ROOT_ID = "yt-unfinished-feed-root";
  const HIDDEN_CLASS = "yt-unfinished-feed-default-hidden";
  const HINT_KEY = "ytuf:settingsHint";
  const YT_ORIGIN = "https://www.youtube.com";
  let renderToken = 0;
  let renderTimer = 0;
  let undoTimer = 0;
  let currentMode = "replace"; // last-rendered displayMode, tracks whether to re-hide the feed
  let innertube = null; // { apiKey, clientVersion } for signing removal calls
  let currentStats = null; // live copy of queue.stats, adjusted as cards are dismissed

  window.addEventListener("yt-navigate-finish", scheduleRender);
  window.addEventListener("popstate", scheduleRender);
  window.addEventListener("resize", applyTopOffset);
  document.addEventListener("DOMContentLoaded", scheduleRender);
  new MutationObserver(() => {
    const root = document.getElementById(ROOT_ID);
    if (isHomePage() && root) {
      // Keep the native feed hidden in replace mode; section mode leaves it visible.
      if (currentMode === "replace") hideDefaultFeed();
      applyTopOffset();
      return;
    }
    if (isHomePage() || root) scheduleRender();
  }).observe(document.documentElement, { childList: true, subtree: true });

  // Reflect popup setting changes and dismissals live, without a page reload.
  browserApi.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && (changes.settings || changes.queueCache || changes.dismissed)) scheduleRender();
  });

  // Close any open card menu when clicking elsewhere on the page.
  document.addEventListener("click", () => closeAllMenus());

  // First render runs immediately (not debounced) so the optimistic hide below lands
  // before the default feed can flash in.
  renderForCurrentPage();

  function scheduleRender() {
    window.clearTimeout(renderTimer);
    renderTimer = window.setTimeout(renderForCurrentPage, 150);
  }

  async function renderForCurrentPage() {
    renderToken += 1;
    const token = renderToken;

    if (!isHomePage()) {
      removeRoot();
      showDefaultFeed();
      return;
    }

    // Optimistic pass (synchronous): use the last-known settings hint to hide the feed
    // and paint skeletons immediately, before the async settings round-trip, so the
    // real feed never flashes while we load.
    const hint = readHint();
    if (hint.enabled !== false) {
      const hintMode = hint.displayMode === "section" ? "section" : "replace";
      currentMode = hintMode;
      if (hintMode === "replace") hideDefaultFeed();
      renderShell(hintMode);
      renderSkeletons(hintMode);
    }

    const settings = await sendMessage({ type: "GET_SETTINGS" });
    if (token !== renderToken) return;
    writeHint(settings);

    if (!settings || !settings.enabled) {
      removeRoot();
      showDefaultFeed();
      return;
    }

    const mode = settings.displayMode === "section" ? "section" : "replace";

    // Mode changed since the last render: tear down the old root and reset the feed.
    if (mode !== currentMode) {
      removeRoot();
      showDefaultFeed();
    }
    currentMode = mode;

    if (mode === "replace") hideDefaultFeed();
    else showDefaultFeed();

    renderShell(mode);
    renderSkeletons(mode);

    const queue = await sendMessage({ type: "GET_QUEUE" });
    if (token !== renderToken || !isHomePage()) return;

    renderQueue(queue, mode);
  }

  function isHomePage() {
    return location.hostname === "www.youtube.com" && (location.pathname === "/" || location.pathname === "");
  }

  function findMountTarget() {
    return (
      document.querySelector("ytd-browse[page-subtype='home'] #primary") ||
      document.querySelector("ytd-browse #primary") ||
      document.querySelector("ytd-page-manager") ||
      document.body
    );
  }

  function findDefaultFeed() {
    return (
      document.querySelector("ytd-browse[page-subtype='home'] ytd-rich-grid-renderer") ||
      document.querySelector("ytd-browse ytd-rich-grid-renderer") ||
      document.querySelector("ytd-rich-grid-renderer")
    );
  }

  function hideDefaultFeed() {
    const feed = findDefaultFeed();
    if (feed) feed.classList.add(HIDDEN_CLASS);
  }

  function showDefaultFeed() {
    document.querySelectorAll(`.${HIDDEN_CLASS}`).forEach((element) => {
      element.classList.remove(HIDDEN_CLASS);
    });
  }

  function renderShell(mode) {
    let root = document.getElementById(ROOT_ID);
    if (root && root.dataset.mode === mode) {
      mountShell(root, mode);
      applyTopOffset();
      return root;
    }
    if (root) root.remove();

    const listClass = mode === "section" ? "ytuf-shelf" : "ytuf-grid";
    root = document.createElement("section");
    root.id = ROOT_ID;
    root.dataset.mode = mode;
    root.innerHTML = `
      <div class="ytuf-header">
        <div>
          <h2>Continue watching</h2>
          <p>Unfinished history videos and Watch Later</p>
        </div>
        <button type="button" class="ytuf-refresh">Refresh</button>
      </div>
      <div class="ytuf-status">Loading your queue...</div>
      <div class="${listClass}" aria-live="polite"></div>
    `;

    root.querySelector(".ytuf-refresh").addEventListener("click", async () => {
      setStatus("Refreshing...");
      const queue = await sendMessage({ type: "REFRESH_QUEUE" });
      renderQueue(queue, mode);
    });

    mountShell(root, mode);
    applyTopOffset();
    return root;
  }

  // Size the top padding to clear YouTube's fixed #frosted-glass band (masthead +
  // filter-chip bar), whose height varies with window width / chip count. A hardcoded
  // value can't cover every layout, so measure it and adapt; the CSS value is the
  // fallback when the band isn't found yet.
  function applyTopOffset() {
    const root = document.getElementById(ROOT_ID);
    if (!root) return;
    const frost = document.getElementById("frosted-glass");
    if (!frost) return;
    const frostH = frost.getBoundingClientRect().height;
    if (!frostH) return;
    const masthead = document.querySelector("#masthead-container");
    const mastH = masthead ? masthead.getBoundingClientRect().height : 56;
    // #primary starts just below the fixed masthead, so the chip-bar portion of the
    // band (frostH - mastH) is what overlaps our header. Add a small buffer.
    const pad = Math.max(16, Math.round(frostH - mastH) + 12);
    root.style.paddingTop = `${pad}px`;
  }

  // Place the shell: replace mode sits at the top of #primary; section mode sits
  // directly above the native feed grid so the real feed stays below it.
  function mountShell(root, mode) {
    if (mode === "section") {
      const feed = findDefaultFeed();
      if (feed && feed.parentNode) {
        if (root.nextElementSibling !== feed) feed.parentNode.insertBefore(root, feed);
        return;
      }
    }
    const mountTarget = findMountTarget();
    if (root.parentNode !== mountTarget || mountTarget.firstElementChild !== root) {
      mountTarget.prepend(root);
    }
  }

  function renderQueue(queue, mode) {
    const root = renderShell(mode);
    const grid = root.querySelector(".ytuf-grid, .ytuf-shelf");
    const items = Array.isArray(queue?.items) ? queue.items : [];

    grid.dataset.state = "loaded";
    if (queue?.innertube) innertube = queue.innertube;
    currentStats = queue?.stats ? { ...queue.stats } : null;

    if (!items.length) {
      if (mode === "replace") hideDefaultFeed();
      grid.replaceChildren();
      setStatus("No queue items found. Open History or Watch Later in this browser, then refresh.");
      return;
    }

    if (mode === "replace") hideDefaultFeed();
    renderStats(currentStats);
    grid.replaceChildren(...items.map(createCard));
  }

  // Render the stats line: "N to watch · Xh left" plus a per-source breakdown.
  function renderStats(stats) {
    const el = document.querySelector(`#${ROOT_ID} .ytuf-status`);
    if (!el) return;
    if (!stats) {
      el.classList.remove("ytuf-stats");
      el.textContent = "";
      return;
    }

    const strong = (text) => {
      const node = document.createElement("strong");
      node.textContent = text;
      return node;
    };
    const span = (text) => {
      const node = document.createElement("span");
      node.textContent = text;
      return node;
    };

    const main = document.createElement("span");
    main.className = "ytuf-stats-main";
    main.append(strong(String(stats.total)), span(" to watch"));
    if (stats.secondsLeft) {
      main.append(span(" · "), strong(formatDuration(stats.secondsLeft)), span(" left"));
    }

    const parts = [];
    if (stats.watchLater) parts.push(`${stats.watchLater} Watch Later`);
    if (stats.history) parts.push(`${stats.history} History`);

    el.classList.add("ytuf-stats");
    el.replaceChildren(main);
    if (parts.length) {
      const sub = document.createElement("span");
      sub.className = "ytuf-stats-sub";
      sub.textContent = parts.join(" · ");
      el.append(sub);
    }
  }

  // Keep the stats line in sync when a card is optimistically removed (sign -1) or
  // restored via undo (sign +1).
  function adjustStats(item, sign) {
    if (!currentStats) return;
    currentStats.total = Math.max(0, currentStats.total + sign);
    if (item.source === "watchLater") currentStats.watchLater = Math.max(0, currentStats.watchLater + sign);
    else if (item.source === "history") currentStats.history = Math.max(0, currentStats.history + sign);

    const duration = Number.isFinite(item.durationSeconds) ? item.durationSeconds : 0;
    const percent = Number.isFinite(item.progressPercent) ? item.progressPercent : 0;
    const remaining = item.source === "history" ? duration * (1 - percent / 100) : duration;
    currentStats.secondsLeft = Math.max(0, Math.round(currentStats.secondsLeft + sign * remaining));

    renderStats(currentStats);
  }

  // Fill the grid/shelf with placeholder cards while the queue loads. No-op once real
  // cards are in, or if skeletons are already showing.
  function renderSkeletons(mode) {
    const root = document.getElementById(ROOT_ID);
    if (!root) return;
    const grid = root.querySelector(".ytuf-grid, .ytuf-shelf");
    if (!grid || grid.dataset.state === "loaded" || grid.dataset.state === "skeleton") return;

    grid.dataset.state = "skeleton";
    setStatus("Loading your queue...");
    const count = mode === "section" ? 8 : 12;
    grid.replaceChildren(...Array.from({ length: count }, createSkeletonCard));
  }

  function createSkeletonCard() {
    const card = document.createElement("div");
    card.className = "ytuf-card ytuf-skeleton";
    card.setAttribute("aria-hidden", "true");
    card.innerHTML = `
      <div class="ytuf-thumb ytuf-shimmer"></div>
      <div class="ytuf-meta">
        <div class="ytuf-skeleton-line ytuf-shimmer"></div>
        <div class="ytuf-skeleton-line ytuf-shimmer short"></div>
      </div>
    `;
    return card;
  }

  // A fast, synchronous hint of the last-known settings, used to decide the optimistic
  // pass before the async settings message resolves. Stored in page localStorage.
  function readHint() {
    try {
      return JSON.parse(localStorage.getItem(HINT_KEY)) || {};
    } catch (_error) {
      return {};
    }
  }

  function writeHint(settings) {
    try {
      localStorage.setItem(
        HINT_KEY,
        JSON.stringify({ enabled: settings.enabled, displayMode: settings.displayMode })
      );
    } catch (_error) {
      /* storage may be unavailable; hint is best-effort */
    }
  }

  function createCard(item) {
    const anchor = document.createElement("a");
    anchor.className = "ytuf-card";
    anchor.href = item.url || `https://www.youtube.com/watch?v=${item.id}`;

    const thumb = document.createElement("div");
    thumb.className = "ytuf-thumb";

    if (item.thumbnail) {
      const img = document.createElement("img");
      img.src = item.thumbnail;
      img.alt = "";
      img.loading = "lazy";
      thumb.append(img);
    }

    if (item.durationText) {
      const duration = document.createElement("span");
      duration.className = "ytuf-duration";
      duration.textContent = item.durationText;
      thumb.append(duration);
    }

    if (Number.isFinite(item.progressPercent)) {
      const progress = document.createElement("span");
      progress.className = "ytuf-progress";
      progress.style.width = `${Math.max(2, Math.min(100, item.progressPercent))}%`;
      thumb.append(progress);
    }

    if (item.firstSeenAt) {
      const age = document.createElement("span");
      age.className = "ytuf-age";
      age.textContent = formatAge(item.firstSeenAt);
      age.title = `In your queue since ${new Date(item.firstSeenAt).toLocaleDateString()}`;
      thumb.append(age);
    }

    const meta = document.createElement("div");
    meta.className = "ytuf-meta";

    const title = document.createElement("h3");
    title.textContent = item.title || "Untitled video";

    const channel = document.createElement("p");
    channel.textContent = [item.channel, sourceLabel(item.source)].filter(Boolean).join(" - ");

    meta.append(title, channel);
    // Mounted on the card (not the thumb, which clips overflow) so the menu can drop out.
    anchor.append(thumb, meta, createCardMenu(anchor, item));
    return anchor;
  }

  // The "⋮" overflow menu with the two remove actions. Lives inside the card anchor, so
  // every handler must stop the click from navigating to the video.
  function createCardMenu(anchor, item) {
    const wrap = document.createElement("div");
    wrap.className = "ytuf-menu-wrap";

    const button = document.createElement("button");
    button.type = "button";
    button.className = "ytuf-menu-btn";
    button.setAttribute("aria-label", "Video options");
    button.textContent = "⋮";

    const menu = document.createElement("div");
    menu.className = "ytuf-menu";
    menu.hidden = true;

    const action = (label, reason) => {
      const item2 = document.createElement("button");
      item2.type = "button";
      item2.className = "ytuf-menu-item";
      item2.textContent = label;
      item2.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        closeAllMenus();
        dismissCard(anchor, item, reason);
      });
      return item2;
    };

    menu.append(action("Mark watched", "watched"), action("Not interested", "notInterested"));

    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const willOpen = menu.hidden;
      closeAllMenus();
      menu.hidden = !willOpen;
    });

    wrap.append(button, menu);
    return wrap;
  }

  function closeAllMenus() {
    document.querySelectorAll(`#${ROOT_ID} .ytuf-menu`).forEach((menu) => {
      menu.hidden = true;
    });
  }

  function sourceLabel(source) {
    if (source === "watchLater") return "Watch Later";
    if (source === "history") return "History";
    return "";
  }

  function setStatus(text) {
    const status = document.querySelector(`#${ROOT_ID} .ytuf-status`);
    if (status) {
      status.classList.remove("ytuf-stats");
      status.textContent = text;
    }
  }

  function removeRoot() {
    document.getElementById(ROOT_ID)?.remove();
  }

  // Remove a card: update the UI immediately, then remove it from YouTube (best effort)
  // and persist the local hide so it stays gone even if the YouTube call fails.
  async function dismissCard(anchor, item, reason) {
    anchor.remove();
    adjustStats(item, -1);
    showUndoToast(item, reason);

    try {
      await ytRemove(item);
    } catch (_error) {
      /* keep it hidden locally; the persisted dismissal below still applies */
    }
    sendMessage({ type: "DISMISS_ITEM", id: item.id, reason });
  }

  async function undoDismiss(item) {
    await sendMessage({ type: "UNDISMISS_ITEM", id: item.id });
    try {
      await ytUndo(item);
    } catch (_error) {
      /* local un-hide already applied; YouTube state may differ */
    }
    scheduleRender();
  }

  function showUndoToast(item, reason) {
    let toast = document.getElementById("ytuf-toast");
    if (!toast) {
      toast = document.createElement("div");
      toast.id = "ytuf-toast";
      toast.className = "ytuf-toast";
      document.body.append(toast);
    }

    const label = document.createElement("span");
    label.textContent = reason === "notInterested" ? "Marked not interested" : "Marked watched";

    const undo = document.createElement("button");
    undo.type = "button";
    undo.className = "ytuf-toast-undo";
    undo.textContent = "Undo";
    undo.addEventListener("click", () => {
      hideToast();
      undoDismiss(item);
    });

    toast.replaceChildren(label, undo);
    toast.classList.add("show");
    window.clearTimeout(undoTimer);
    undoTimer = window.setTimeout(hideToast, 6000);
  }

  function hideToast() {
    document.getElementById("ytuf-toast")?.classList.remove("show");
  }

  // --- YouTube InnerTube write calls (same-origin, signed with the SAPISID cookie) ---

  async function ytRemove(item) {
    if (item.source === "watchLater" && item.setVideoId) {
      const result = await innertubeFetch("browse/edit_playlist", {
        playlistId: "WL",
        actions: [{ action: "ACTION_REMOVE_VIDEO", setVideoId: item.setVideoId }]
      });
      if (result && result.status && result.status !== "STATUS_SUCCEEDED") {
        throw new Error(result.status);
      }
      return;
    }

    if (item.source === "history" && item.feedbackToken) {
      await innertubeFetch("feedback", {
        feedbackTokens: [item.feedbackToken],
        isFeedbackTokenUnencrypted: false,
        shouldMerge: false
      });
      return;
    }

    throw new Error("no removal token"); // nothing to call; stays hidden locally
  }

  async function ytUndo(item) {
    if (item.source === "watchLater" && item.id) {
      await innertubeFetch("browse/edit_playlist", {
        playlistId: "WL",
        actions: [{ action: "ACTION_ADD_VIDEO", addedVideoId: item.id }]
      });
    }
    // History removals have no reliable programmatic undo; the local un-hide stands.
  }

  async function innertubeFetch(endpoint, body) {
    if (!innertube || !innertube.apiKey) throw new Error("missing InnerTube config");
    const auth = await sapisidHash(YT_ORIGIN);
    if (!auth) throw new Error("missing SAPISID cookie");

    const response = await fetch(
      `${YT_ORIGIN}/youtubei/v1/${endpoint}?key=${innertube.apiKey}&prettyPrint=false`,
      {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          Authorization: auth,
          "X-Goog-AuthUser": "0",
          "X-Origin": YT_ORIGIN
        },
        body: JSON.stringify({
          context: { client: { clientName: "WEB", clientVersion: innertube.clientVersion || "2.0" } },
          ...body
        })
      }
    );

    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  }

  async function sapisidHash(origin) {
    const sapisid = getCookie("SAPISID") || getCookie("__Secure-3PAPISID");
    if (!sapisid) return null;
    const timestamp = Math.floor(Date.now() / 1000);
    const digest = await crypto.subtle.digest(
      "SHA-1",
      new TextEncoder().encode(`${timestamp} ${sapisid} ${origin}`)
    );
    const hex = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    return `SAPISIDHASH ${timestamp}_${hex}`;
  }

  function getCookie(name) {
    const match = document.cookie.match(new RegExp(`(^|;\\s*)${name}=([^;]+)`));
    return match ? match[2] : null;
  }

  function formatAge(timestamp) {
    const days = Math.floor((Date.now() - timestamp) / 86400000);
    if (days < 1) return "today";
    if (days < 7) return `${days}d`;
    if (days < 30) return `${Math.floor(days / 7)}w`;
    if (days < 365) return `${Math.floor(days / 30)}mo`;
    return `${Math.floor(days / 365)}y`;
  }

  function formatDuration(seconds) {
    if (seconds >= 3600) return `${Math.round(seconds / 3600)}h`;
    return `${Math.max(1, Math.round(seconds / 60))}m`;
  }

  function sendMessage(message) {
    return browserApi.runtime.sendMessage(message);
  }
})();
