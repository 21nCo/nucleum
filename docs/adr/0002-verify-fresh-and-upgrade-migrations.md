# Verify schema migrations on fresh and existing databases

Status: Accepted
Date: 2026-09-15

## Context

Schema changes affect installations starting from an empty database and installations upgrading with existing records.

## Decision

Deliver the DataFn schema changes as a forward migration and verify both the fresh install and the upgrade from the prior schema on disposable PostgreSQL. The migration and verifier landed as part of [PR #584](https://github.com/21nCo/nucleum/pull/584).

## Consequences

Migration verification covers mapped columns, preserved rows, defaults, indexes and cascades. A fresh schema check alone cannot demonstrate that existing data survives.
