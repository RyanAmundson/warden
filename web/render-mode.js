import { esc } from "./dashboard-format.js";

export let quiet = false;

export const nextBox = (text) => quiet ? "" : `<div class="next"><span class="lbl">Next action</span><code>${esc(text)}</code><button class="btnr" type="button" data-copy="${esc(text)}">Copy</button></div>`;

export const withoutActions = (render) => {
  quiet = true;
  try {
    return render();
  } finally {
    quiet = false;
  }
};
