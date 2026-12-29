import { StrictMode } from "react";
import { h } from "./h.js";
import { App } from "./views/app.js";
import { mount } from "./bridges/mount.js";
import { startLive } from "./store/live.js";
import { currentRoute, followHistory } from "./store/route.js";
import { startSplash } from "./store/splash.js";
import { allowSway } from "./store/sway.js";

const still = matchMedia("(prefers-reduced-motion: reduce)");

startLive();
followHistory();
allowSway(() => !still.matches);
startSplash({ page: currentRoute().page, seen: sessionStorage, still: still.matches });
mount(h(StrictMode, null, h("div", { id: "app" }, h(App))));
