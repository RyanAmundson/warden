import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";

interface Shown { symbol: string; title: string; label: string; detail?: string }
const source = readFileSync(resolve(import.meta.dirname, "../menubar/menubar.js"), "utf8");
const { healthOf, describe: shown } = runInNewContext(`${source}; ({ healthOf, describe })`, { ObjC: { import: () => {} } }) as {
  healthOf: (text: string) => object | undefined;
  describe: (state: { kind: string; openAlerts?: number }) => Shown;
};

it("shows the open alert count only when there are open alerts", () => {
  expect(shown({ kind: "up", openAlerts: 0 })).toMatchObject({ symbol: "shield", title: "", label: "Warden: no open alerts" });
  expect(shown({ kind: "up", openAlerts: 1 })).toMatchObject({ symbol: "shield", title: " 1", label: "Warden: 1 open alert" });
  expect(shown({ kind: "up", openAlerts: 4 })).toMatchObject({ symbol: "shield", title: " 4", label: "Warden: 4 open alerts" });
});

it("slashes the shield and names the cause when the daemon is stopped or silent", () => {
  expect(shown({ kind: "stopped" })).toMatchObject({ symbol: "shield.slash", title: "", label: "The Warden daemon is not running" });
  expect(shown({ kind: "silent" })).toMatchObject({ symbol: "shield.slash", title: "", label: "The Warden daemon is not answering" });
});

it("accepts only a Warden health reply", () => {
  expect(healthOf('{"status":"ok","openAlerts":2}')).toMatchObject({ openAlerts: 2 });
  for (const text of ["", "null", "<html>", '{"status":"ok"}', '{"status":"ok","openAlerts":"2"}']) expect(healthOf(text)).toBeUndefined();
});

it("discards unsaved edits only when the same link is clicked again with no edit between", () => {
  const { PAGE_SCRIPT: page } = runInNewContext(`${source}; ({ PAGE_SCRIPT })`, { ObjC: { import: () => {} } }) as { PAGE_SCRIPT: string };
  let reloads = 0;
  const listeners: Record<string, (event: unknown) => void> = {};
  const window: { confirm?: (question: string) => boolean } = {};
  const element = { setAttribute: () => {}, style: {}, remove: () => {} };
  runInNewContext(page, { window, location: { origin: "o", reload: () => { reloads += 1; } }, confirm: (question: string) => window.confirm?.(question), dispatchEvent: () => false, Event: class {}, document: { createElement: () => element, body: { append: () => {} } }, setTimeout: () => {}, addEventListener: (type: string, listener: (event: unknown) => void) => { listeners[type] = listener; } });
  const leave = (href: string): boolean | undefined => {
    listeners.click?.({ target: { closest: () => ({ href, origin: "o" }) } });
    return window.confirm?.("Leave?");
  };
  expect([leave("/a"), leave("/a")]).toEqual([false, true]);
  expect([leave("/a"), leave("/b"), leave("/b")]).toEqual([false, false, true]);
  expect(leave("/a")).toBe(false);
  listeners.input?.({ target: { id: "pack", value: "on" } });
  expect([leave("/a"), leave("/a")]).toEqual([false, true]);
  const choose = (value: string): boolean | undefined => {
    listeners.change?.({ target: { id: "checkout", value } });
    return window.confirm?.("Leave?");
  };
  expect([choose("b"), choose("b")]).toEqual([false, true]);
  const reload = (repeat: boolean): number => {
    listeners.keydown?.({ metaKey: true, key: "r", repeat, preventDefault: () => {} });
    return reloads;
  };
  expect([reload(false), reload(true), reload(false)]).toEqual([0, 0, 1]);
});
