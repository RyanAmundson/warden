import { h } from "../h.js";
import { useSignal } from "../bridges/use-signal.js";
import { rest, splash } from "../store/splash.js";

export const Splash = () => {
  const phase = useSignal(splash);
  if (phase === "done") return null;
  return h("section", { className: `splash splash-${phase}`, "aria-label": "Warden is starting" },
    h("picture", null,
      h("source", { media: "(prefers-reduced-motion: reduce)", srcSet: "/splash-rest.webp" }),
      h("img", { src: "/splash-start.webp", alt: "" })),
    h("video", { src: "/splash.mp4", autoPlay: true, muted: true, playsInline: true, preload: "auto", onEnded: rest, onError: rest, "aria-hidden": true, tabIndex: -1 }),
    h("p", { className: "splash-name", role: "status" }, h("strong", null, "Warden"), h("span", null, "Connecting to the daemon…")),
    h("button", { type: "button", className: "splash-skip", autoFocus: true, onClick: rest, onKeyDown: rest }, h("span", null, "Skip")));
};
