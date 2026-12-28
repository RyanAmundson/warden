import { signal } from "@angular/core";

const LEGACY = { layers: "packs" };

const pageOf = (pathname) => {
  const name = pathname.replace(/^\/+|\/+$/g, "") || "overview";
  return LEGACY[name] ?? name;
};

const routeOf = (url) => {
  const params = new URLSearchParams(url.search);
  return { page: pageOf(url.pathname), params, project: params.get("project") ?? undefined, hash: url.hash };
};

export const currentRoute = signal(routeOf(location));

export const pathFor = (page, params = {}) => {
  const query = new URLSearchParams(Object.entries(params).filter(([, value]) => value !== undefined && value !== null && value !== "")).toString();
  return `/${page === "overview" ? "" : page}${query === "" ? "" : `?${query}`}`;
};

export const navigate = (to, { replace = false } = {}) => {
  const url = new URL(to, location.href);
  if (replace) history.replaceState(null, "", url.href);
  else history.pushState(null, "", url.href);
  currentRoute.set(routeOf(url));
};

export const followHistory = () => {
  const changed = () => currentRoute.set(routeOf(location));
  addEventListener("popstate", changed);
  return () => removeEventListener("popstate", changed);
};
