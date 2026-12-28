# Unit layout and documentation

## Configure the pack

Declare the required document and its ordered headings under `unitKinds`. Register each folder and its kind under `units`. Use `layout` to restrict allowed paths and `publicEntry` to document module exports.

If you use Impeccable, list its project inputs by exact path in the pack settings. Only regular files at the listed paths qualify. The unit still needs its own document. Link and term checks cover the listed inputs.

```yaml
  - id: unit-layout
    paths: ["**/*"]
    settings:
      impeccableDocuments: [PRODUCT.md, DESIGN.md, .impeccable/surfaces/web-index-html.md]
```

## What the checks report

Warden checks folder ownership, allowed paths, the number of documents, and heading order. It also validates local links, Term references, and documented exports.
