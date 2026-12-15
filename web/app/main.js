import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { h } from "./h.js";
import { App } from "./views/app.js";
import { startLive } from "./store/live.js";
import { followHistory } from "./store/route.js";

startLive();
followHistory();
createRoot(document.getElementById("app")).render(h(StrictMode, null, h(App)));
