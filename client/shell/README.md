# `client/shell` — application shell: arrangement and navigation (`@nucleum/shell`)

Charter: how the app is arranged and moved through, independent of what content
fills it. Pure "where things go and how you move", never "what a screen does".

## Owners

`navigation` (URL/history, resource navigation, the layer 0 base page and
layer 1 resource page, full screen and phone back), `topNav`, `leftPanel`,
`rightPanel`, `layers` (theme, metadata, embed), `overlays`, `modal`, `paint`
(page and resource resolvers fed through the shared-state action renderer),
`split views`, retired app `tabs`, `interaction`, `navigator` (search, history
and the access trail tree with recent trails), `shortcuts`, `sync` and
`notifications` chrome.

`navigation/NavigationLayout.svelte` owns route-driven arrangement and receives
connected nav snippets from application. `overlays/ModalLayer.svelte` owns the
overlay stack and resolves action content through the registered renderer.

## Belongs here

Anything that owns URL state, panel arrangement, tab/sidebar behavior, product
menus, or shell events. If removing it would not change what any single screen
does, only how screens are framed and reached, it belongs here.

## Not here

- Domain screens and workflows (account, library, settings, command) ->
  `surfaces/`.
- Portable domain-free UI -> `ui/`.
- Content capabilities -> `features/`.
- Sync scheduling -> `datafn/visibility-sync`; telemetry mechanics ->
  `runtime/telemetry`; consent/lifecycle wiring -> application layers;
  connected support -> `surfaces/help/support`.
- Application composition layers that wire the running product together
  (base/user layers, the action `ComponentResolver`, `AppLoadingView`, and the
  final settings action assembly) -> `composition/`.

## Dependency direction (enforced)

Shell is acyclic: it must not import `composition/`, `surfaces/`, or
`products/`, directly or transitively. Product navigation config enters through
`@nucleum/shared-state/product/product-config-host`; concrete chrome
(brand/logo, account avatar, bulk-edit bar, offline status, quick actions,
persistent indicators) enters through optional Svelte snippet props provided by
the application chrome adapters (`client/composition/chrome/`), with product
base layers supplying quick actions and persistent indicators.
Pages and resources register their view controls for the top bar context zone
with `topNav/contextZone/ContextZoneContent.svelte`; the zone follows the pane
(`ContextZonePaneScope`) the user worked in last.
A page switcher shown outside the zone, such as the Library types in the side
panel, registers its views with `contextZone.registerViews` so the view keys
(Option+Left/Right and 1 to 9, plus the Next view tab command,
`CYCLE_CONTEXT_VIEW`, which has no default key and runs from the command
palette or a saved key mapping) can step it. The keys use, in order, the
shown entry's own views, then the newest visible page switcher registered on
the shown pane (when several register on one pane, the newest wins), then the
shown entry's `fallbackViews`, such as a space layout below the tabs of a
resource shown inside the space. The registry drops switchers on covered
layers; the key handlers also skip every view key while a modal, dialog,
popover or `aria-modal` sheet is in front. `RightPanel` sets no
`ContextZonePaneScope`, so a switcher registered inside it, such as a Library
opened in the panel, lands on the base pane.

## Junk-drawer test

A shell component may read navigation and shell state, but it must not contain a
feature workflow. If it orchestrates a domain task (sign-in, billing, resource
browsing), it is a surface, not shell.
