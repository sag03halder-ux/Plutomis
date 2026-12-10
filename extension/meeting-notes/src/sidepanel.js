// The side panel: the LinkedIn and task tools next to the page the person is on. It follows the active tab (its address only).
import { APP_ORIGIN } from "./config.js";
import { mountTools } from "./tools-view.js";

async function activeTab() {
  // @test-only-start
  // The browser test cannot drive the real side panel, so it opens this page in a tab and says which tab address it stands for.
  const q = new URLSearchParams(location.search);
  if (q.get("tabUrl")) return { id: 1, url: q.get("tabUrl") };
  // @test-only-end
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab ?? null;
}

const view = mountTools(document.getElementById("tools"), {
  mode: "panel",
  getTab: activeTab,
  onPaired: (res) => (document.getElementById("where").textContent = res.workspace?.name ?? ""),
});

chrome.storage.local.get("gp_device").then(({ gp_device }) => (document.getElementById("where").textContent = gp_device?.workspace?.name ?? ""));
document.getElementById("open-app").addEventListener("click", () => chrome.tabs.create({ url: APP_ORIGIN }));
chrome.tabs.onActivated.addListener(() => void view.tabChanged());
chrome.tabs.onUpdated.addListener((_id, info) => {
  if (info.url || info.status === "complete") void view.tabChanged();
});
chrome.permissions.onAdded.addListener(() => void view.load());
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.gp_device) void view.load();
});
view.load();
