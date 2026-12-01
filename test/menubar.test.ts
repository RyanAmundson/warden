import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";

interface Shown { symbol: string; title: string; label: string; detail?: string }
const { healthOf, describe: shown } = runInNewContext(`${readFileSync(resolve(import.meta.dirname, "../menubar/menubar.js"), "utf8")}; ({ healthOf, describe })`, { ObjC: { import: () => {} } }) as {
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
  expect(healthOf('{"status":"ok","openAlerts":2,"version":"0.1.25"}')).toMatchObject({ openAlerts: 2 });
  for (const text of ["", "null", "<html>", '{"status":"ok"}', '{"status":"ok","openAlerts":"2","version":"0.1.25"}']) expect(healthOf(text)).toBeUndefined();
});
