# Keep portable UI independent of application composition

Status: Accepted
Date: 2026-10-18

## Context

Controls, compound UI and presentation assets need to travel independently of the application behavior that uses them.

## Decision

Keep portable presentation in `client/ui`. Application composition assembles product behavior and supplies it through props or narrow host contracts. The [client ownership contract](../architecture/client-boundaries.md) specifies the allowed dependencies. [PR #596](https://github.com/21nCo/nucleum/pull/596)

## Consequences

Connected behavior stays with its application or capability owner. Changes to package ownership update the boundary documentation and import policy with the code.
