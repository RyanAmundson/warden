import { computed, signal } from "@angular/core";
import { afterDelay } from "../../../src/runner/sources/clock.ts";
import { lost } from "./live.js";
import { resource } from "./resources.js";

const SEEN = "warden-splash";
const LONGEST = 3400;

const held = signal("done");
const rested = signal(false);

const answered = computed(() => {
  const { data, error } = resource("/api/projects?view=cards")();
  return data !== undefined || error !== undefined || lost();
});

export const splash = computed(() => (held() === "playing" && answered() && rested() ? "opening" : held()));

export const rest = () => rested.set(true);

export const finish = () => held.set("done");

export const startSplash = ({ page, seen, still }) => {
  if (page !== "overview" || seen.getItem(SEEN) !== null) return;
  seen.setItem(SEEN, "shown");
  held.set("playing");
  if (still) rest();
  else afterDelay(LONGEST).subscribe(rest);
};
