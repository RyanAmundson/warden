export const pageOf = (path) => path.replace(/^\/+|\/+$/g, "") || "overview";
const legacyStrength = (url) => pageOf(url.pathname) === "layers" && url.hash === "#rule-strength";
export const routeAddress = (url) => `${url.pathname}${url.search}${legacyStrength(url) || url.hash === "#pack-config" ? url.hash : ""}`;
const routedPage = (url, params) => {
  const path = pageOf(url.pathname);
  if (path === "configuration" && url.hash === "#pack-config" && params.has("project")) {
    params.set("tab", "checks");
    return "project";
  }
  if (path === "layers") return legacyStrength(url) ? "rule-strength" : "packs";
  if (path === "runs" && params.has("run")) return "run";
  return path;
};
const routedView = (url, page, params) => ({ tab: params.get("tab"), alertIndex: 0, root: params.get("root") ?? undefined, run: params.get("run") ?? undefined, outcome: "all", tier: "", file: "", packShortcut: page === "packs" && (url.hash === "#pack-config" || pageOf(url.pathname) === "packs"), paused: false, ruleGroup: "strength", packMessage: undefined, ruleFilters: { pack: params.get("pack") ?? "" }, ruleSort: undefined, ruleSearchComposing: false, expandedRules: new Set() });
export const dashboardRoute = (url) => {
  const params = new URLSearchParams(url.search);
  const page = routedPage(url, params);
  return { params, page, project: params.get("project") ?? undefined, address: routeAddress(url), view: routedView(url, page, params) };
};
