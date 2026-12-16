# Switch the shared client runtime to DataFn in one change

Status: Accepted
Date: 2026-09-01

## Context

Changing the shared record APIs before all callers moved left a client tree that could not typecheck.

## Decision

Migrate the shared resource APIs and their client consumers together. Retire the legacy web Flux runtime after all its callers have moved to DataFn. [PR #578](https://github.com/21nCo/nucleum/pull/578)

## Consequences

Shared runtime changes need a dependency-closed change and checks across the consuming app builds. The same record APIs serve the migrated callers.
