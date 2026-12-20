# Control hierarchy: shades, heights and sizes

Three rules keep controls readable in every app style (boxed, semi-rounded, rounded), theme (light, dark, frame palette) and product. The kit implements them; screens follow them; `apps/e2e-playwright/tests/nucleum/ui-hierarchy.spec.ts` checks the first two on Overview and the calendar day, month and year views.

## 1. One shade per step

A control surface sits exactly one background shade above the surface it is drawn on. Shades are the `bgs1` to `bgs6` palette tokens, from the page (`bgs1`) upward.

- `parentBgIndex` names the shade of the surface a control sits on: `1` on a `bgs1` page or card, `2` on a `bgs2` panel or tinted page, and so on.
- `bg(parentBgIndex)` (in `@21n/ui/environment/presentation`) is one shade above that surface. Use it for switcher tracks, filled control backgrounds and solid hovers.
- Framed switcher tracks (`BoxSwitcher`, the `PanelSwitcher` bar track, the train switcher and train or icon `OptionSelector`s) use `bg(parentBgIndex)`. Do not add `+ 1`. Boxed segmented and bar tracks keep their older shade.
- The kit marks every filled framed track it draws with `data-ui-track` (a track drawn without a fill on purpose is not marked); the check compares each marked track with the shade it sits on, and fails a marked track with no palette fill or on an unrecognised backdrop.
- When a screen tints its ground (for example the calendar day view and the Overview dashboard, which draw white cards on `bgs2`), controls on the tinted ground pass `parentBgIndex={2}`, and the top bar context tab takes the same tint through `ContextZoneContent`'s `surface`.
- Striped hovers already add their own contrast; a control uses either the striped hover or a solid fill, never both.

## 2. One height per row

Controls that share a row (buttons, switchers, selectors, date pickers) share a height.

| Size | Framed height |
| --- | --- |
| `Size.xs` | 24px (`h-6`) |
| `Size.sm` | 32px (`h-8`, and a small switcher track) |
| `Size.md`, `Size.lg` | 40px (`h-10`, and a default switcher track) |

`BoxButton` and square `Button`s take their framed height from `size`, and `BoxSwitcher`'s track from `trackSize`. Give every control in a row the same size instead of fixing heights with classes. A `PanelSwitcher`'s `size` sets its text and spacing; its framed bar track stays 40px at every size.

Known exception: in the calendar day view, the header's date picker (40px) sits beside 32px arrows in semi and rounded; the check skips that row only while the date picker is in it, and TIDY-970 aligns it.

Kit controls carry `data-ui-control`. The check groups them by the closest `data-ui-row` container, or else the closest flex row; mark a row with `data-ui-row` when its controls sit in separate wrappers (as the calendar header's arrows and date do).

## 3. One size down under a top bar switcher

When a page's top bar context tab holds a switcher (Overview's Dashboard, Graph and Map; the calendar's Day, Week, Month and Year), switchers inside that page are one size smaller, so the page reads below the top bar.

- The page sets the step with `setControlScaleStep(1)` from `@21n/ui/environment/control-scale` in the component that registers the top bar switcher.
- `BoxSwitcher` takes its default track size from that step when the caller does not pass `trackSize`. Pass a size only to break the rule on purpose.
- `PanelSwitcher` and other controls do not read the step: give them their size explicitly (for example, Overview's analytics pages bar passes `Size.sm` inside the page and `Size.md` in the top bar).
- The step reaches only components rendered inside the page. Shared components that also render elsewhere (the calendar column in Today, the day review and the narrow calendar) pass their size explicitly.
- Snippets rendered in the top bar keep their own size: the step is a page context and does not reach the top bar.
