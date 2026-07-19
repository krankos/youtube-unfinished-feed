(function attachParser(root) {
  "use strict";

  const WATCH_LATER_URL = "https://www.youtube.com/playlist?list=WL";
  const HISTORY_URL = "https://www.youtube.com/feed/history";

  function extractYtInitialData(html) {
    if (!html || typeof html !== "string") return null;

    const marker = "ytInitialData";
    const markerIndex = html.indexOf(marker);
    if (markerIndex === -1) return null;

    const equalsIndex = html.indexOf("=", markerIndex);
    if (equalsIndex === -1) return null;

    const firstBrace = html.indexOf("{", equalsIndex);
    if (firstBrace === -1) return null;

    const jsonText = readBalancedJsonObject(html, firstBrace);
    if (!jsonText) return null;

    try {
      return JSON.parse(jsonText);
    } catch (_error) {
      return null;
    }
  }

  function readBalancedJsonObject(text, startIndex) {
    let depth = 0;
    let inString = false;
    let escaped = false;

    for (let index = startIndex; index < text.length; index += 1) {
      const char = text[index];

      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (char === "\\") {
          escaped = true;
        } else if (char === "\"") {
          inString = false;
        }
        continue;
      }

      if (char === "\"") {
        inString = true;
      } else if (char === "{") {
        depth += 1;
      } else if (char === "}") {
        depth -= 1;
        if (depth === 0) return text.slice(startIndex, index + 1);
      }
    }

    return null;
  }

  function parseQueueFromHtml(html, source) {
    const initialData = extractYtInitialData(html);
    return parseQueueFromInitialData(initialData, source);
  }

  function parseQueueFromInitialData(initialData, source) {
    if (!initialData || typeof initialData !== "object") return [];

    const renderers = [];
    walk(initialData, (value) => {
      if (!value || typeof value !== "object") return;
      if (value.videoRenderer) renderers.push(value.videoRenderer);
      if (value.playlistVideoRenderer) renderers.push(value.playlistVideoRenderer);
      if (value.compactVideoRenderer) renderers.push(value.compactVideoRenderer);
    });

    return renderers
      .map((renderer, index) => normalizeRenderer(renderer, source, index))
      .filter(Boolean);
  }

  function walk(value, visit) {
    visit(value);

    if (Array.isArray(value)) {
      value.forEach((item) => walk(item, visit));
      return;
    }

    if (!value || typeof value !== "object") return;

    Object.keys(value).forEach((key) => {
      walk(value[key], visit);
    });
  }

  function normalizeRenderer(renderer, source, index) {
    const id = renderer.videoId || renderer.navigationEndpoint?.watchEndpoint?.videoId;
    if (!id) return null;

    const title = textFromRuns(renderer.title) || textFromRuns(renderer.headline) || "Untitled video";
    const channel =
      textFromRuns(renderer.ownerText) ||
      textFromRuns(renderer.shortBylineText) ||
      textFromRuns(renderer.longBylineText) ||
      "";
    const durationText =
      textFromRuns(renderer.lengthText) ||
      textFromRuns(renderer.thumbnailOverlays) ||
      "";
    const progressPercent = getProgressPercent(renderer);

    if (source === "history" && progressPercent === null) return null;

    return {
      id,
      title,
      url: `https://www.youtube.com/watch?v=${id}`,
      channel,
      thumbnail: bestThumbnail(renderer.thumbnail),
      durationText,
      durationSeconds: parseDurationText(durationText),
      progressPercent,
      source,
      setVideoId: renderer.setVideoId || null,
      feedbackToken: removalFeedbackToken(renderer),
      lastSeenOrder: index
    };
  }

  // The feedback token that removes a video from watch history, taken from its overflow
  // menu ("Remove from watch history"). Present on history videoRenderers.
  function removalFeedbackToken(renderer) {
    const items = renderer.menu?.menuRenderer?.items || [];
    for (const item of items) {
      const token = item?.menuServiceItemRenderer?.serviceEndpoint?.feedbackEndpoint?.feedbackToken;
      if (token) return token;
    }
    return null;
  }

  // "12:50" -> 770, "1:02:03" -> 3723. Returns null when unparseable.
  function parseDurationText(text) {
    if (!text || typeof text !== "string") return null;
    const parts = text.trim().split(":");
    if (!parts.length || parts.some((part) => !/^\d+$/.test(part))) return null;

    return parts.reduce((total, part) => total * 60 + Number(part), 0);
  }

  function getProgressPercent(renderer) {
    const overlays = renderer.thumbnailOverlays || [];
    for (const overlay of overlays) {
      const value = overlay?.thumbnailOverlayResumePlaybackRenderer?.percentDurationWatched;
      if (Number.isFinite(value)) return Math.max(0, Math.min(100, value));
    }

    const progressBar = renderer.thumbnail?.overlays?.find?.(
      (overlay) => overlay?.thumbnailOverlayResumePlaybackRenderer
    );
    const progressValue = progressBar?.thumbnailOverlayResumePlaybackRenderer?.percentDurationWatched;
    if (Number.isFinite(progressValue)) return Math.max(0, Math.min(100, progressValue));

    return null;
  }

  function textFromRuns(value) {
    if (!value) return "";
    if (typeof value === "string") return value;
    if (value.simpleText) return value.simpleText;
    if (Array.isArray(value.runs)) return value.runs.map((run) => run.text || "").join("").trim();
    if (Array.isArray(value)) {
      return value.map(textFromRuns).filter(Boolean).join(" ").trim();
    }
    if (typeof value === "object") {
      if (value.text) return value.text;
      if (value.accessibility?.accessibilityData?.label) {
        return value.accessibility.accessibilityData.label;
      }
    }
    return "";
  }

  function bestThumbnail(thumbnail) {
    const thumbnails = thumbnail?.thumbnails || [];
    if (!thumbnails.length) return "";

    return thumbnails
      .slice()
      .sort((left, right) => (right.width || 0) - (left.width || 0))[0]
      .url.replace(/^\/\//, "https://");
  }

  function dedupeAndOrder(historyItems, watchLaterItems, maxItems) {
    const seen = new Set();
    const ordered = [];

    for (const item of [...historyItems, ...watchLaterItems]) {
      if (!item?.id || seen.has(item.id)) continue;
      seen.add(item.id);
      ordered.push(item);
      if (ordered.length >= maxItems) break;
    }

    return ordered;
  }

  const api = {
    HISTORY_URL,
    WATCH_LATER_URL,
    dedupeAndOrder,
    extractYtInitialData,
    parseDurationText,
    parseQueueFromHtml,
    parseQueueFromInitialData
  };

  root.YTQueueParser = api;

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
