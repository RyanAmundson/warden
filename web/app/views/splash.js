import { h } from "../h.js";
import { useSignal } from "../bridges/use-signal.js";
import { scene, skip, splash } from "../store/splash.js";

const FADE = 14;

export const Splash = () => {
  const playing = useSignal(splash);
  const { docked } = useSignal(scene);
  if (!playing) return null;
  return h("section", { className: "splash", "aria-label": "Warden is starting", style: { opacity: Math.max(0, 1 - docked * FADE) } },
    h("p", { className: "splash-name", role: "status" }, h("strong", null, "Warden"), h("span", null, "Connecting to the daemon…")),
    h("button", { type: "button", className: "splash-skip", autoFocus: true, onClick: skip, onKeyDown: skip }, h("span", null, "Skip")));
};
