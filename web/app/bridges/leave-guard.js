import { useCallback, useSyncExternalStore } from "react";
import { signal } from "@angular/core";

const QUESTION = "Leave this page? Your unsaved pack changes will be lost.";

const plainClick = (event) => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

const samePage = (url) => url.pathname === location.pathname && url.search === location.search;

const leavingLink = (event) => {
  const link = event.target.closest?.("a[href]");
  if (!link || link.target || !plainClick(event)) return false;
  const url = new URL(link.href);
  return url.origin === location.origin && !samePage(url);
};

const holdUnload = (event) => {
  event.preventDefault();
  event.returnValue = "";
};

const held = signal(undefined);

const onBack = (event) => {
  const here = held();
  if (here === undefined || samePage(here) || confirm(QUESTION)) return;
  event.stopImmediatePropagation();
  history.pushState(null, "", here.href);
};

addEventListener("popstate", onBack);

const guard = () => {
  held.set(new URL(location.href));
  const onLink = (event) => {
    if (!leavingLink(event) || confirm(QUESTION)) return;
    event.preventDefault();
    event.stopPropagation();
  };
  addEventListener("beforeunload", holdUnload);
  document.addEventListener("click", onLink, true);
  return () => {
    removeEventListener("beforeunload", holdUnload);
    held.set(undefined);
    document.removeEventListener("click", onLink, true);
  };
};

const idle = () => () => {};

const unchanged = () => 0;

export const useLeaveGuard = (dirty) => {
  const subscribe = useCallback(dirty ? guard : idle, [dirty]);
  useSyncExternalStore(subscribe, unchanged, unchanged);
};
