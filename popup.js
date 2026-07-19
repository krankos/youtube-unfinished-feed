"use strict";

const browserApi = typeof browser !== "undefined" ? browser : chrome;

const enabled = document.getElementById("enabled");
const displayModeInputs = Array.from(document.querySelectorAll('input[name="displayMode"]'));
const sourceHistory = document.getElementById("sourceHistory");
const sourceWatchLater = document.getElementById("sourceWatchLater");
const maxItems = document.getElementById("maxItems");
const refresh = document.getElementById("refresh");
const status = document.getElementById("status");

init();

async function init() {
  const [settings, queue] = await Promise.all([
    browserApi.runtime.sendMessage({ type: "GET_SETTINGS" }),
    browserApi.runtime.sendMessage({ type: "GET_QUEUE" })
  ]);

  enabled.checked = settings.enabled;
  setDisplayMode(settings.displayMode);
  sourceHistory.checked = settings.sources.history;
  sourceWatchLater.checked = settings.sources.watchLater;
  maxItems.value = settings.maxItems;
  renderStatus(queue);
}

function setDisplayMode(mode) {
  displayModeInputs.forEach((input) => {
    input.checked = input.value === mode;
  });
}

function updateSettings(patch) {
  return browserApi.runtime.sendMessage({ type: "UPDATE_SETTINGS", patch });
}

enabled.addEventListener("change", async () => {
  await updateSettings({ enabled: enabled.checked });
  status.textContent = enabled.checked ? "Enabled" : "Disabled";
});

displayModeInputs.forEach((input) => {
  input.addEventListener("change", async () => {
    if (!input.checked) return;
    await updateSettings({ displayMode: input.value });
    status.textContent = input.value === "section" ? "Continue watching shelf" : "Replacing home feed";
  });
});

sourceHistory.addEventListener("change", async () => {
  await updateSettings({ sources: { history: sourceHistory.checked } });
  status.textContent = `History ${sourceHistory.checked ? "on" : "off"}`;
});

sourceWatchLater.addEventListener("change", async () => {
  await updateSettings({ sources: { watchLater: sourceWatchLater.checked } });
  status.textContent = `Watch Later ${sourceWatchLater.checked ? "on" : "off"}`;
});

maxItems.addEventListener("change", async () => {
  const settings = await updateSettings({ maxItems: maxItems.value });
  maxItems.value = settings.maxItems;
  status.textContent = `Max videos set to ${settings.maxItems}`;
});

refresh.addEventListener("click", async () => {
  refresh.disabled = true;
  status.textContent = "Refreshing...";

  try {
    const queue = await browserApi.runtime.sendMessage({ type: "REFRESH_QUEUE" });
    renderStatus(queue);
  } finally {
    refresh.disabled = false;
  }
});

function renderStatus(queue) {
  const count = Array.isArray(queue?.items) ? queue.items.length : 0;
  const fetchedAt = queue?.fetchedAt ? new Date(queue.fetchedAt).toLocaleTimeString() : "never";
  status.textContent = `${count} videos loaded - ${fetchedAt}`;
}
