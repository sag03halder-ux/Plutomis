/** Whether a trend monitor or a feed row follows a different number of keywords than the saved list (only once the setup is saved). */
export function keywordsOutOfSync(state: {
  exists: boolean;
  settings: { keywords: unknown[] };
  targets: { monitor: { keyword_count: number } | null; feed: Array<{ keyword_count: number }> };
}): boolean {
  if (!state.exists) return false;
  const saved = state.settings.keywords.length;
  if (state.targets.monitor && state.targets.monitor.keyword_count !== saved) return true;
  return state.targets.feed.some((f) => f.keyword_count !== saved);
}
