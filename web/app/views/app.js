import { Fragment, h } from "../h.js";
import { useSignal } from "../bridges/use-signal.js";
import { useHashTarget } from "../bridges/use-hash-target.js";
import { lost, reconnect, streamClosed } from "../store/live.js";
import { currentRoute } from "../store/route.js";
import { finish, splash } from "../store/splash.js";
import { jangle } from "../store/sway.js";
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

const loopDrops = (event) => {
  if (event.animationName === "lower") jangle();
};

const loopHangs = (event) => {
  if (event.animationName === "lower") finish();
};

export const App = () => {
  const at = useSignal(currentRoute);
  useHashTarget(at);
  const phase = useSignal(splash);
  const Page = PAGES[at.page];
  return h(Fragment, null,
    h("div", { className: `shell${phase === "opening" ? " opening" : ""}`, inert: phase === "playing", onAnimationStart: loopDrops, onAnimationEnd: loopHangs },
      h(Rail),
      h("main", { className: "main", id: "main" },
        h(Ring, { compact: at.page !== "overview" }),
        h(LostBanner),
        Page ? h(Page, { at }) : h(Unknown, { page: at.page }))),
    h(Splash));
};
