# Architecture boundaries

## Configure the pack

Scope the pack to your source tree. Use `groupCollections` to identify groups and their ports. Use `world` and `sinkModules` to describe external dependencies.

To restrict Node.js filesystem writes to sinks, set `sinkModules: [fs]` and `filesystemWritesOnly: true`. This lets sources import named reads from `fs` and `fs/promises`, including their `node:` forms. The check reports named writes and unrestricted module access, including namespace imports. It checks imports only. It cannot infer flags passed to `open` or track writes through file handles. Other store modules still require a sink or composition root for every value import.

## What the checks report

Warden checks reads and writes across source and sink boundaries. For configured groups, it also checks ports, adapters, conformance tests, and dependency cycles.
