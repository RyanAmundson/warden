# Architecture boundaries

## Configure the pack

Scope the pack to your source tree. Use `groupCollections` to identify groups and their ports. Use `world` and `sinkModules` to describe external dependencies.

## What the checks report

Warden checks reads and writes across source and sink boundaries. For configured groups, it also checks ports, adapters, conformance tests, and dependency cycles.
