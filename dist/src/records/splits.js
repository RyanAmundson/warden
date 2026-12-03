export const ruleSplits = new Map([
    ["architecture-source-shape", {
            pack: "architecture", practice: "architecture-sources-only-emit", previous: "eslint:architecture/source-shape",
            replacements: {
                "architecture-source-no-sink-imports": "eslint:architecture/source-no-sink-imports",
                "architecture-source-no-world-exports": "eslint:architecture/source-no-world-exports",
                "architecture-source-observable-exports": "eslint:architecture/source-observable-exports",
            },
        }],
    ["architecture-group-named-by-term", {
            pack: "architecture", practice: "architecture-group-named-by-term", previous: "fs:architecture/group-named-by-term",
            replacements: {
                "architecture-group-suffix": "fs:architecture/group-suffix",
                "architecture-group-term": "fs:architecture/group-term",
            },
        }],
    ["warden-collection-names-are-plural-kebab-case", {
            pack: "collection-folders", practice: "collection-names-are-plural-kebab-case", previous: "fs:collection-folders/plural-kebab-case",
            replacements: {
                "warden-collection-kebab-case": "fs:collection-folders/kebab-case",
                "warden-collection-plural": "fs:collection-folders/plural",
            },
        }],
    ["warden-no-suppressions", {
            pack: "core", practice: "no-suppressions", previous: "eslint:warden/no-suppressions",
            replacements: {
                "warden-no-inline-suppressions": "eslint:warden/no-suppressions",
                "warden-no-skipped-tests": "eslint:warden/no-skipped-tests",
            },
        }],
    ["declarative-ui-dom-writes", {
            pack: "declarative-ui", practice: "declarative-ui-dom-by-rendering", previous: "eslint:declarative-ui/dom-writes",
            replacements: {
                "declarative-ui-no-dom-queries": "eslint:declarative-ui/dom-queries",
                "declarative-ui-no-dom-writes": "eslint:declarative-ui/dom-writes",
            },
        }],
    ["warden-generated-regions", {
            pack: "generators", practice: "generated-code-comes-from-its-generator", previous: "cmd:exec node \"$WARDEN_PACK_DIR/check.js\" regions",
            replacements: {
                "warden-generated-region-markers": "cmd:exec node \"$WARDEN_PACK_DIR/check.js\" markers",
                "warden-generated-region-digest": "cmd:exec node \"$WARDEN_PACK_DIR/check.js\" digest",
            },
        }],
    ["warden-idempotent-operations", {
            pack: "idempotency", practice: "idempotent-operations", previous: "cmd:exec node \"$WARDEN_PACK_DIR/check.js\"",
            replacements: {
                "warden-operation-determinism": "cmd:exec node \"$WARDEN_PACK_DIR/check.js\" determinism",
                "warden-operation-replay": "cmd:exec node \"$WARDEN_PACK_DIR/check.js\" replay",
                "warden-operation-crash-recovery": "cmd:exec node \"$WARDEN_PACK_DIR/check.js\" retry",
            },
        }],
    ["warden-machine-tables", {
            pack: "machines", practice: "machine-tables", previous: "fs:machines/tables",
            replacements: {
                "warden-machine-table-validity": "fs:machines/validity",
                "warden-machine-determinism": "fs:machines/determinism",
                "warden-machine-reachability": "fs:machines/reachability",
            },
        }],
    ["warden-proofs-check", {
            pack: "proofs", practice: "proofs-check", previous: "cmd:exec node \"$WARDEN_PACK_DIR/check.js\"",
            replacements: {
                "warden-proof-build": "cmd:exec node \"$WARDEN_PACK_DIR/check.js\" build",
                "warden-proof-complete": "cmd:exec node \"$WARDEN_PACK_DIR/check.js\" complete",
                "warden-proof-no-axioms": "cmd:exec node \"$WARDEN_PACK_DIR/check.js\" axioms",
            },
        }],
    ["warden-unit-layout", {
            pack: "unit-layout", practice: "unit-layout", previous: "fs:unit-layout/unit-layout",
            replacements: {
                "warden-unit-ownership": "fs:unit-layout/ownership",
                "warden-unit-allowed-paths": "fs:unit-layout/allowed-paths",
                "warden-unit-one-document": "fs:unit-layout/one-document",
                "warden-unit-document-sections": "fs:unit-layout/document-sections",
            },
        }],
    ["warden-unit-public-interfaces", {
            pack: "unit-layout", practice: "unit-public-interfaces", previous: "fs:unit-layout/public-interfaces",
            replacements: {
                "warden-unit-public-entry": "fs:unit-layout/public-entry",
                "warden-unit-public-module": "fs:unit-layout/public-module",
                "warden-unit-interfaces-section": "fs:unit-layout/interfaces-section",
                "warden-unit-documented-exports": "fs:unit-layout/documented-exports",
            },
        }],
    ["review-gate", {
            pack: "review", practice: "review-gate-first", previous: "cmd:exec node \"$WARDEN_PACK_DIR/gate.js\"",
            replacements: {
                "review-candidate-tests": "cmd:exec node \"$WARDEN_PACK_DIR/gate.js\" candidate",
                "review-regression-witness": "cmd:exec node \"$WARDEN_PACK_DIR/gate.js\" base",
            },
        }],
]);
