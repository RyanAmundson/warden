import { resolve } from "node:path";
import { expect, it } from "vitest";

it("reads each linked Unit document once, even when its own links refer to anchors", async () => {
  const packPath = resolve(import.meta.dirname, "../../packs/unit-layout/fs.js");
  const { default: pack } = await import(packPath);
  const documents = new Map([
    ["one/UNIT.md", "# One"],
    ["two/UNIT.md", "# Two"],
  ]);
  const reads: string[] = [];
  const findings: unknown = pack["document-links"]({
    files: [...documents.keys()],
    read: (file: string) => {
      reads.push(file);
      return documents.get(file);
    },
    markdownLinks: (body: string) => body === "# One" ? ["#one", "../two/UNIT.md#two", "#missing"] : ["#two"],
    markdownAnchors: (body: string) => [body.slice(2).toLowerCase()],
    terms: [],
    unitStructure: { units: [...documents.keys()].map((document) => ({ document })), ignoreCase: false },
  });
  expect(findings).toEqual([expect.objectContaining({ file: "one/UNIT.md", message: expect.stringContaining("#missing") })]);
  expect(reads).toEqual(["one/UNIT.md", "two/UNIT.md"]);
});

it("recognizes only configured regular Impeccable inputs and keeps checking their links", async () => {
  const { default: pack } = await import(resolve(import.meta.dirname, "../../packs/unit-layout/fs.js"));
  const brief = ".impeccable/surfaces/dashboard.md";
  const impeccableDocuments = ["PRODUCT.md", "DESIGN.md", brief];
  const files = ["README.md", ...impeccableDocuments, ".impeccable/surfaces/other.md", "api/PRODUCT.md", "notes.md"];
  const unit = { id: "root", folder: ".", document: "README.md", kindRecord: { sections: ["Install"] } };
  const input = {
    files, settings: { impeccableDocuments },
    unitStructure: { units: [unit], owners: Object.fromEntries(files.map((file) => [file, unit.id])) },
    read: (file: string) => file,
    markdownLinks: (file: string) => file === brief ? ["missing.md"] : [],
    terms: [],
  };
  const extras = (overrides: object): string[] => pack["one-document"]({ ...input, ...overrides }).map(({ file }: { file: string }) => file);
  expect(extras({})).toEqual(files.slice(4));
  expect(extras({ settings: {} })).toEqual(files.slice(1));
  expect(extras({ nonRegular: [brief] })).toEqual(files.slice(3));
  expect(extras({ files: files.slice(1) })).toContain("");
  expect(pack["document-links"](input)).toEqual([expect.objectContaining({ file: brief })]);
});
