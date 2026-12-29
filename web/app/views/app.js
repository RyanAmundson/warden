import { Fragment, h } from "../h.js";
import { useSignal } from "../bridges/use-signal.js";
import { useHashTarget } from "../bridges/use-hash-target.js";
import { lost, reconnect, streamClosed } from "../store/live.js";
import { currentRoute } from "../store/route.js";
import { scene, splash } from "../store/splash.js";
import { NextAction, PageHead } from "./common.js";
import { Rail } from "./rail.js";
import { Ring } from "./ring.js";
import { Splash } from "./splash.js";
import { PAGES } from "./pages.js";

const LostBanner = () => {
  const isLost = useSignal(lost);
  const closed = useSignal(streamClosed);
  if (!isLost) return null;
  return h("section", { className: "lost", role: "alert" },
    h("div", null,
      h("h2", null, "The Warden daemon stopped answering"),
      h("p", null, `This page shows the last data it received. ${closed ? "The event stream closed." : "The page reconnects on its own."} Edit and commit checks still run and still write evidence.`)),
    h("button", { type: "button", className: "btn", onClick: reconnect }, "Reconnect now"),
    h(NextAction, { text: "run warden daemon install" }));
};

const Unknown = ({ page }) => h(PageHead, { title: "Page not found", sub: `The dashboard has no page named ${page}.` });

const Shell = ({ children }) => {
  const opening = useSignal(splash);
  const { docked } = useSignal(scene);
  return h("div", { className: `shell${opening ? " staging" : ""}`, inert: opening, style: opening ? { "--docked": docked } : undefined }, children);
};

export const App = () => {
  const at = useSignal(currentRoute);
  const main = useHashTarget(at);
  const Page = PAGES[at.page];
  return h(Fragment, null,
    h(Shell, null,
      h(Rail),
      h("main", { className: "main", id: "main", ref: main },
        h(Ring, { compact: at.page !== "overview" }),
        h(LostBanner),
        Page ? h(Page, { at }) : h(Unknown, { page: at.page }))),
    h(Splash));
};
