# Type and contract ownership

Current type-placement contract. The constitution and semantic ownership rules remain authoritative. The inventory/checker verifies recorded destinations and baseline runtime enum declarations, not semantic placement of every type. Update the inventory in the same change that moves a type module.

Application, navigation, account, file, and command ownership lives in [client boundaries](client-boundaries.md). The TIDY-478 phase journal lives in [history/tidy-478-type-ownership.md](history/tidy-478-type-ownership.md).

## Conventions

Definitions stay beside their implementation unless independent consumers need a neutral contract. Feature contracts belong to the feature, and external callers use the public entries in `tools/check/feature-entrypoints.json`.

Portable UI controls own their structural prop and style types:

| Contract | Owner |
| --- | --- |
| Primitive prop and style types | `client/ui/elements` |
| Domain-neutral composition contracts | `client/ui/compositions` |
| Generic DOM-action contracts | `client/ui/actions` |
| Package-wide host contracts | `client/ui/hosts` |
| Portable platform state | `client/ui/environment` |
| Visual asset contracts | `client/ui/icons`, `client/ui/illustrations`, or `client/ui/branding` |

Those UI contracts do not derive from schema records, DataFn resources, runtime types, application actions, or state interfaces. Owning adapters translate domain models at the UI boundary.

| Contract | Owner |
| --- | --- |
| Keyboard | `client/ui/elements/keyboard` |
| Global action identifiers | `client/config`; capability-specific identifiers may live with their feature, such as memory actions. |
| Command host | `client/shared-state/commands` |
| Application events | `client/shared-state/events`. Focus and memory events live here. Clipper transport events live in `client/runtime/extensions`. |
| Resource panel and selection | `client/shared-state/resources` |
| Headless notification state | `client/shared-state/notifications` |
| Connected notification rendering | `client/shell/notifications` |
| Error recovery screens | `client/surfaces/help/errors` |
| Product menu contracts | `client/shell/navigation/app-menu.type.ts` |
| Browser ambient declarations | `client/ambient` |
| Cross-layer account, subscription, and legacy wire contracts | `schema` |
| Generated AuthFn and DataFn/Drizzle files | `services/account` generation scripts. Do not edit them by hand. |

`schema/account` owns profile and subscription wire data. Billing presentation fields stay in `client/surfaces/subscription`. `schema/legacy` owns the existing Surreal mutation, query, sync, resource-action, and store-data encodings. Do not derive those legacy shapes from current DataFn records. `schema/datafn.ts` derives resource names from `nucleumDatafnSchema`. Client `Resource` and `Product` compose schema values with the Next overlay; `MetaResource` directly aliases the schema value; backend callers import schema directly.

Generic error codes are schema-owned. The default error message belongs to `client/shared-state/notifications`. Markdown validation belongs to memory. Responsive text truncation belongs to the text primitive.

Native transcription model identifiers and worker model identifiers are different protocols. Both live in `client/runtime/inference`, in separate modules, with their original enum values.

The global `client/types` and `shared/types` packages are retired. Do not replace them with a catch-all types package or a compatibility export. Splits use a direct import to the actual owner.

## Import and export rules

Import interfaces and aliases with `import type` or a named `type` specifier. A runtime enum stays a value import. Do not re-export a moved definition from its former location. Public feature entries in `tools/check/feature-entrypoints.json` match the feature package exports. DataFn and schema expose their contracts directly.

`npm run check:architecture` checks static imports, exports, dynamic imports, import types, CommonJS requires, and Vitest mock imports. Production files under `schema`, `shared`, `server`, and `services` may not import `client` files. This boundary rule excludes tests/specs. Client-to-schema/shared imports are permitted subject to portable UI restrictions and workspace declarations. Retired package aliases are rejected in tests as well as production code. Historical specs and append-only `.conduct` reports may still name the old layout. Active guidance and configuration use the current owners.

`node tools/check/type-ownership.mjs` checks every recorded destination in [type-ownership-inventory.json](type-ownership-inventory.json) and compares runtime enum declarations to that baseline. The baseline enums are committed in [type-ownership-baseline-enums.json](type-ownership-baseline-enums.json), so the check also runs in a copy without the Git history; where the baseline commit is there, the file must equal it (`node tools/check/type-ownership.mjs --write-baseline` makes it). Audited retirements are recorded there: the disconnected shell cache `CacheKey` enum, the Gathery `GatheryEvent` enum, `InteractionMode` (TIDY-507), and `CombinationType`, which was retired when combinations became spaces and a space started storing its `view` (sidenav or wall) instead of a layout type (TIDY-485). No other runtime-enum retirement is exempt. Audited renames keep their members unless also audited as changed: `CombinationNavItemType` became `SpaceNavItemType` (TIDY-485), which later gained `PAGE` for space page links (TIDY-487). Intentional member changes are pinned in `tools/check/type-ownership.mjs`, and the checker compares each changed enum's destination members and values to the audited member list recorded there: `AccessMode` and `AppSearchParam` changed when access modes were renamed to the layered opening model (TIDY-488). `ResourceBase` gained the `navigatorHistory` KV key and `AppSearchParam` lost `resource` when library views moved into the URL path (TIDY-464). `ResourceAccessPoint.COMBINATION` became `ResourceAccessPoint.SPACE` (TIDY-485). `AccessMode` lost `FULL`, `TAB` and `OPEN_IN_BACKGROUND`, `AppSearchParam` lost `fullAt`, `ResourceBase` gained the `accessTrails` KV key and `BlockAction` lost `OPEN_AS_TAB` when full screen became a page toggle and app tabs were retired (TIDY-484). In the same change `Action` gained `OPEN_NAVIGATOR` and `CYCLE_CONTEXT_VIEW` for the navigator shortcut and the top bar context zone, and `UIState` lost `isInThinMode` and gained `liveActionAccessMode` for per-action opening modes (TIDY-484). `LayoutContext` lost `PORTRAIT` when the phone Home hub replaced the portrait bottom navigation (TIDY-489). `Action` lost `GLOBAL_SEARCH_MODAL` when the super bar replaced the separate search overlay (TIDY-486). `Action` gained `PREVIOUS_CONTEXT_VIEW` and `NEXT_CONTEXT_VIEW` for the Option+Left/Right view keys (TIDY-525), then `PREVIOUS_SUB_VIEW` and `NEXT_SUB_VIEW` for the Option+Shift+Left/Right in-page switcher keys (TIDY-527) and `PREVIOUS_LIST_ITEM` and `NEXT_LIST_ITEM` for the Option+Up/Down list keys (TIDY-528). `Preference` gained `CLOSE_NAVIGATOR_AFTER_OPEN` for the navigator's close-after-open setting (TIDY-484). `AppSearchParam` gained `MAX_OPENED` (`maxOpened`), which marks a page opened straight into full screen so Minimize returns to where it was opened from (TIDY-526). Any other runtime-enum change, or any further change to a pinned enum, fails the check until its pinned list is updated.
