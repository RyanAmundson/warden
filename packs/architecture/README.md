# Architecture boundaries

## Configure the pack

Scope the pack to your source tree. Use `groupCollections` to identify groups and their ports. Use `world` and `sinkModules` to describe external dependencies.

Each group collection requires a suite beside its port. The default name is `<port>.conformance.ts`. When the proofs pack uses that suffix for executable model specifications, set `suiteSuffix: contract` on the collection. Both the file check and the factory test import check then require `<port>.contract.ts`.

## What the checks report

Warden checks reads and writes across source and sink boundaries. For configured groups, it also checks ports, adapters, conformance tests, and dependency cycles.

A composition root connects a factory to the type declared in its port. Import only the named create function from the implementation. Assign it once to a const annotated with the factory type imported from that group's port. Direct calls, unrelated exports, and bindings to another group's port are violations. Composition roots also undergo world, store and cycle checks.

A configured Node filesystem store is directional. Sources can use named read operations. Sinks can use named write operations. Every use of open or openSync must have flags proving the direction. Unknown bindings, mixed modes, and copies that read and write require separate operations.
