import { StrictMode } from "react";
import { h } from "./h.js";
import { App } from "./views/app.js";
import { mount } from "./bridges/mount.js";
import { startLive } from "./store/live.js";
import { followHistory } from "./store/route.js";

startLive();
followHistory();
mount(h(StrictMode, null, h(App)));
