# Scoped SurrealDB access for the legacy API

TIDY-720 plans the move of the legacy account and billing handlers from a root database credential to scoped identities. This document covers the checked-in code and behavior verified on a disposable SurrealDB 2.3.3 instance with synthetic data. It is not a live inventory: dated production evidence stays on the restricted issue records. TIDY-952 owns provisioning and rollout, and each production stage there needs the owner's approval.

[#732](https://github.com/21nCo/nucleum/pull/732) and [#734](https://github.com/21nCo/nucleum/pull/734) changed the checked-in source to harden queries, including a database host allowlist. Scoping the credential limits the damage if a handler or its credential is compromised. It does not replace query hardening: the exact release artifact must include both changes and pass a security review in stage 2.

## Target identities

[`performRootQuery`](../../server/surrealHelpers.ts) sends one `DB_USER` and `DB_PASS` pair with every query. It omits the `surreal-auth-ns` and `surreal-auth-db` headers, so SurrealDB 2.3.3 checks the pair against root users only. Replace it with these identities, all defined on the admin database:

| Identity | Role | Handlers | Operations the handlers need |
| --- | --- | --- | --- |
| Account | Database `EDITOR` | Guest, bootstrap, sign-up, sign-in, OAuth, ping and waitlist, through the [database provider](../../server/database/providers/surreal.provider.ts) | Read and write `user`, `guest`, `activity`, `userPlan` and `subscribedBy`. Read `betaList` and `product`. |
| Billing | Database `EDITOR` | Plan [subscribe](../../server/common/plan/subscribe/index.ts), [verify](../../server/common/plan/verify/index.ts), [modify](../../server/common/plan/modify/index.ts) and [restore](../../server/common/plan/restore/index.ts) | Read `user`. Read and write `userPlan` and `transaction`. |
| Read-only | Database `VIEWER` | Plan [get](../../server/common/plan/get/index.ts) and product configuration | Read `user`, `userPlan` and `product`. |

No routine handler needs `OWNER`, a namespace role or a root role. Sign-in needs `EDITOR` because it writes the activity log and can migrate a legacy password hash.

Separate identities allow independent rotation, revocation and attribution. They do not isolate the tables from each other. In 2.3.3 a database `EDITOR` or `VIEWER` bypasses table `PERMISSIONS` for the actions its role allows. All three identities can read every table in the admin database, including password hashes and billing records. Either `EDITOR` can also change every record and define or remove tables and functions. The owner accepts that residual risk explicitly at approval, or billing data moves to its own database as separate work.

**Scope also depends on table permissions.** When a query falls outside the identity's scope or role, 2.3.3 applies the target table's `PERMISSIONS`. It does not reject the query. A table with `PERMISSIONS FULL` stays readable and writable from another database on the same host, and even a `VIEWER` can write to it. The default is `NONE`, which denies both. Any table with other permissions needs to be tightened, or accepted by the owner, before a scoped identity counts as contained.

### Work outside the admin database

- **Timezone seed.** After bootstrap, the provider writes one `tz` record to the user's own database. A scoped account identity cannot do this, and the write is lost without an error while bootstrap still succeeds. Confirm that no supported reader uses the record and get the owner's agreement to drop it. Otherwise move the write to the lifecycle identity below. Do not widen the account identity for it.
- **Database lifecycle.** With `SYNC_PROVIDER=surreal`, bootstrap defines a database per user and account deletion removes it. If the inventory shows this in use, give those operations a separate namespace `EDITOR` identity on the user namespace, on each regional database host they reach. That role can define and remove every database in the namespace. Create it as well if the timezone seed is retained or definition updates are in use, whatever the sync provider. If none of these applies, do not create it.
- **Definition updates.** Both `updateDb` and `updateDbV2` in [`server/account.ts`](../../server/account.ts) change definitions in the calling agent's database, whatever the sync provider. Map the namespaces and hosts each deployed route reaches and provision the lifecycle identity on each.
- **Mixed operations.** Bootstrap and deletion with Surreal sync, and the deprecated `updateDb`, query both the admin database and a per-user database in one request. They need the account and lifecycle identities together. With only one, they can report success after doing half the work, such as deleting the `user` record and leaving the user's database behind.
- **User and space data.** With `SYNC_PROVIDER=surreal`, the [sync up](../../server/common/sync/up/index.ts) and [clone up](../../server/common/sync/cloneup/index.ts) handlers read and write records in per-user databases, or in the space namespace for a space agent. Under an admin database identity those writes can be acknowledged and lost. If the inventory shows them in use, give them their own namespace `EDITOR` identity on each namespace they reach. Otherwise record them as retired before stage 6.
- **Handlers not in this tree.** The [legacy server](../../server/DEPRECATED.md) is no longer deployed from this repository, and the checked-in CDK declares handlers, including token refresh, whose source is not in this tree. Map each handler found in the inventory from its deployed artifact before changing its credential. An unmapped handler blocks retirement of the root credential.

## Verified behavior on SurrealDB 2.3.3

The provider and plan handlers were run over `/rpc` with each identity. Payment provider calls were stubbed.

| Check | Result |
| --- | --- |
| Database user without both scope headers | HTTP 401 |
| Root user with the scope headers | HTTP 401 |
| Account `EDITOR`: guest, sign-up, sign-in, wrong password, legacy password migration, bootstrap, product read, waitlist, ping | Succeeds, apart from the timezone seed above |
| Billing `EDITOR`: subscribe, verify, restore, cancel | Succeeds, with `userPlan` and `transaction` changes read back |
| `VIEWER`: plan and product reads | Succeeds |
| `EDITOR` or `VIEWER`: define users or access methods, define or remove databases, define namespaces, root or namespace `INFO` | Statement status `ERR` with an IAM error, inside an HTTP 200 response |
| `EDITOR` or `VIEWER`: read or create records in another database or namespace | With default table permissions, statement status `OK` with an empty result. Nothing is read or written |
| `VIEWER`: create a record in its own database | With default table permissions, statement status `OK` with an empty result. Nothing is written |
| `EDITOR` or `VIEWER`: read or create records in another database, on a table with `PERMISSIONS FULL` | Succeeds. A `VIEWER` can also create records in such a table in its own database |
| Namespace `EDITOR`: define and remove a database, create a record in a new one | Succeeds in its own namespace. Defining users is denied |

**A denied read or write can look like success.** Handlers can pass that on: guest creation under `VIEWER` returned the new guest ID and stored nothing. Sign-in with a denied or empty read reports an unknown account. HTTP status, Lambda errors and IAM error counts therefore cannot prove that a scoped identity works. Every gate below needs a write followed by an independent read of the stored record.

Apple verification, sync of a live subscription, OAuth sign-up and account deletion were not exercised. In the source they use the same tables as the checks above. Cover them in preproduction, with the store and payment sandboxes where they apply.

## Stages

Before stage 2, change `performRootQuery` in its own tested PR, based on the source of the deployed handlers:

- Choose the credential by query target, so one request can use the admin database identity and a namespace identity. Reject a target with no configured identity.
- Take the credential scope from explicit configuration. Send both scope headers for a database identity and only `surreal-auth-ns` for a namespace identity. Reject missing or partial scope configuration instead of falling back to root authentication.
- Check the HTTP status and every statement status. Today a 401 surfaces as a generic database error and a refused statement is returned to the caller as a normal result. Log a distinct, redacted event for each, and fail the request when a statement is refused.

| Stage | Work | Evidence to advance |
| --- | --- | --- |
| 1. Inventory | Read-only. List every deployed handler that holds the root credential, the version serving each route and region, the database version and the sync provider setting. List every database host that accepts the credential and every other consumer, such as backup and maintenance jobs. Record table and function `PERMISSIONS` in every database on each host. | A dated, redacted record covering every route, host and consumer. Unmapped handlers and tables with permissions other than `NONE` are listed as blockers. |
| 2. Preproduction | With owner approval, create the identities on a preproduction database of the production version. Repeat the checks above, including the `PERMISSIONS FULL` case, with the exact release artifact and synthetic accounts. | The artifact includes the query hardening above and has passed its security review. Allowed workflows pass with read-back. Access outside the scope is denied. The rollback below is rehearsed and timed. |
| 3. Provision | With separate owner approval, create the production identities and store each secret through the approved secret route. Define users with `PASSHASH` so no password appears in a statement or trace. Handler configuration does not change yet. | `INFO FOR DB` for database users and `INFO FOR NS` for namespace users, run by the operator on each applicable host, show the expected users and roles, with hashes redacted in the record. Each identity authenticates and reads. |
| 4. Canary | With owner approval of the target, signals and rollback version, move one handler group in one region. Start with the read-only group, then account, then billing. Move any lifecycle identity together with the account group, and any sync identity as its own group. | The smoke checks pass on the scoped version. For that version alone, sign-in, sign-up, plan and payment outcomes stay within the approved thresholds for the approved period. |
| 5. Expand | Move one region at a time. Keep the root credential valid. | The stage 4 evidence for each region, and no serving version still configured with root. |
| 6. Retire | Before the old root credential is retired, database host startup, restores and replacement hosts need their own approved plan, and this stage does not start until the work that plan requires before the rotation is complete and verified. Migrate or retire every consumer in the inventory first. With separate owner approval, rotate the root password on every database host, since each has its own root user. Use `DEFINE USER OVERWRITE ... ON ROOT` with `PASSHASH`: changing the server's `--pass` option does not update an existing root user. Remove the old secret from current handler configuration. Published versions are immutable, so remove references to the root-backed ones and delete them under the same approval, or record each one kept and that it still holds the rotated secret. | Each host rejects the old password. Retained jobs complete with their replacement credentials. Smoke checks pass in every region. Database administration works with the new root credential. |

The scope headers and the credential must change together, because either one alone returns HTTP 401. A published Lambda version keeps its own code and environment variables, so publish the pair as one version and have the route invoke an alias or a specific version. A route that invokes the unqualified function serves code and configuration updates as they land, one after the other, so requests in between can fail. Change such an integration first, under its own approval, and rehearse the switch and the switch back. [Lambda versions](https://docs.aws.amazon.com/lambda/latest/dg/configuration-versions.html), [weighted aliases](https://docs.aws.amazon.com/lambda/latest/dg/configuring-alias-routing.html)

With a weighted alias, either version can answer a request. Confirm from the executed version that the scoped version handled each smoke request, and evaluate its metrics separately from the previous version's.

### Smoke checks

Use a dedicated synthetic account in each region and remove its records afterward under the approved procedure.

1. Create a guest, sign up, sign in, try a wrong password and bootstrap. Read back the `guest`, `user`, `userPlan` and `activity` records with an operator identity.
2. Read the plan and product configuration and compare them with the stored values.
3. Create a sandbox purchase, verify it, sync it and cancel it. Read back `transaction` and `userPlan` after each step. Run the full set in preproduction. In production, run only the billing checks the owner approved.
4. With each admin database credential, confirm that defining a user and a database returns an IAM error, and that a synthetic record in another database can be neither read nor created. Confirm from the release configuration that each handler group uses its intended user. With the read-only credential, also attempt to create a synthetic record in each table it reads, and read back independently that nothing was stored.
5. If the `tz` record is retained, bootstrap an account with timezone data and read the record back. If Surreal sync is in use, bootstrap and delete a disposable account, confirm that its database is created and removed, and read back synced records. For each deployed definition-update route, apply an update in preproduction on every host and namespace mapped to it, not once per route. After each update, read back the changed definitions from that host and namespace, plus the stored version for `updateDb`. `updateDbV2` does not store one. For each namespace identity, confirm that defining a user returns an IAM error and that it cannot read or write synthetic records outside its namespace.

### Stop and roll back

Stop on a failed read-back, an HTTP 401 from the database, an IAM error, or a rise in unknown-account sign-ins, missing plans or billing failures. Switch each affected function back to its approved rollback version in that region, then rerun the smoke checks. The rollback version must include the query hardening above.

Affected guests, activity rows and transactions may have been acknowledged without being stored. Record the canary start and stop times, compare handler and payment provider records with the database for that window, and reconcile the provider outcome, the `transaction` state and the `userPlan` entitlement for every payment before resuming. A completed `transaction` can sit beside an entitlement that was never updated, and an ordinary retry does not repair it.

After stage 6 the root-backed versions cannot connect, and a new credential does not repair them because a published version keeps its old environment. Before retirement, name and test a scoped version as the rollback target for each deployed function in each region, and preserve its release artifact. To replace its credential later, publish a new version from that artifact and pass the smoke checks before switching traffic. Retire only after every region has completed the approved observation period.

## Relationship to the legacy cutover

The [installed-client cutover](legacy-installed-client-cutover-plan.md) retires these handlers. If it will finish first, the owner can choose to retire the root credential with the handlers and skip stages 2 to 5. Either way, retirement is complete only with the stage 6 evidence, including for consumers other than the handlers. On the cutover path the legacy smoke checks do not apply. Replace them with the cutover plan's evidence, in every region, that legacy calls cannot reach a handler and the replacement clients work. The other stage 6 evidence stays required.

References: [SurrealDB system users and roles](https://surrealdb.com/docs/learn/security/authentication/users), [`DEFINE USER`](https://surrealdb.com/docs/surrealql/statements/define/user).
