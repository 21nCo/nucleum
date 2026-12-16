import { Product } from "@nucleum/client/config/product.type";

export const e2eProducts = [
  Product.NUCLEUM,
  Product.MEMOTRON,
  Product.POINTRON
] as const;

export type E2EProduct = (typeof e2eProducts)[number];

/** Whether Playwright is running against the static product runner. */
export const isStaticE2EBuild = process.env.E2E_STATIC_BUILD === "true";

export type SurfaceKey =
  | "calendar"
  | "calendar.layout.classic"
  | "calendar.layout.bird"
  | "calendar.view.day"
  | "calendar.view.month"
  | "calendar.view.year"
  | "overview.focus"
  | "focus.quickFocus"
  | "library"
  | "library.collections"
  | "library.objectives"
  | "library.tasks"
  | "library.nodes";

export interface SurfaceRoleAnchor {
  role: "button" | "tab" | "tablist" | "link" | "textbox" | "heading";
  name?: string | RegExp;
}

type SurfaceTriggerRole = "button" | "tab" | "link";

export interface SurfaceContract {
  route?: string;
  /** Wait on the current page when its path is already under route. */
  reuseCurrentRoute?: boolean;
  /** Library section path to open directly when the navigation controls are hidden. */
  librarySectionPath?: string;
  triggerTestId?: string;
  /** Role of the trigger; a list matches an element with any of the roles. */
  triggerRole?: SurfaceTriggerRole | readonly SurfaceTriggerRole[];
  triggerName?: string | RegExp;
  triggerText?: string | RegExp;
  anchorTestIds: readonly string[];
  anchorRoles?: readonly SurfaceRoleAnchor[];
  anchorTexts?: readonly (string | RegExp)[];
}

export function isE2EProduct(value: string): value is E2EProduct {
  return (e2eProducts as readonly string[]).includes(value);
}

export function requireE2EProduct(value: string): E2EProduct {
  if (isE2EProduct(value)) return value;
  throw new Error(`Unknown E2E product: ${value}`);
}

const CALENDAR_SURFACE: SurfaceContract = {
  route: "/calendar",
  triggerRole: "button",
  triggerName: /^Calendar$/i,
  anchorTestIds: [],
  anchorRoles: [{ role: "button", name: /Today/i }]
};

const CALENDAR_LAYOUT_CLASSIC_SURFACE: SurfaceContract = {
  route: "/calendar",
  triggerRole: "button",
  triggerName: /^Classic$/i,
  anchorTestIds: ["calendar-layout-classic"]
};

const CALENDAR_LAYOUT_BIRD_SURFACE: SurfaceContract = {
  route: "/calendar",
  triggerRole: "button",
  triggerName: /^Columns$/i,
  anchorTestIds: ["calendar-layout-bird"]
};

const CALENDAR_VIEW_DAY_SURFACE: SurfaceContract = {
  route: "/calendar",
  triggerText: /^(?:D|Day|Days)$/i,
  anchorTestIds: ["calendar-view-day"]
};

const CALENDAR_VIEW_MONTH_SURFACE: SurfaceContract = {
  route: "/calendar",
  triggerText: /^(?:M|Month|Months)$/i,
  anchorTestIds: ["calendar-view-month"]
};

const CALENDAR_VIEW_YEAR_SURFACE: SurfaceContract = {
  route: "/calendar",
  triggerText: /^(?:Y|Year|Years)$/i,
  anchorTestIds: ["calendar-view-year"]
};

const OVERVIEW_FOCUS_SURFACE: SurfaceContract = {
  route: "/overview",
  triggerRole: "button",
  triggerName: /^Overview$/i,
  anchorTestIds: [],
  anchorRoles: [{ role: "tablist" }, { role: "tab", name: /^All$/i }]
};

const QUICK_FOCUS_SURFACE: SurfaceContract = {
  triggerRole: "button",
  triggerName: /^Focus$/i,
  anchorTestIds: ["quick-focus-search"],
  anchorRoles: [
    { role: "textbox", name: /Search an objective to quick focus/i }
  ]
};

const QUICK_FOCUS_SURFACE_WITH_TAB: SurfaceContract = {
  ...QUICK_FOCUS_SURFACE,
  anchorRoles: [
    ...(QUICK_FOCUS_SURFACE.anchorRoles ?? []),
    { role: "tab", name: /^Quick Focus$/i }
  ]
};

const LIBRARY_SURFACE: SurfaceContract = {
  route: "/library",
  reuseCurrentRoute: true,
  anchorTestIds: ["resource-records-container", "task-library"],
  anchorRoles: [
    { role: "button", name: /^Collections(?:\s+\d+)?$/i },
    { role: "textbox", name: /Search (?:collections|objectives|nodes)/i }
  ]
};

function makeLibrarySurface(
  resource: string,
  resourceLabel: string,
  searchLabel: string,
  anchorTestIds: readonly string[] = []
): SurfaceContract {
  return {
    route: "/library",
    reuseCurrentRoute: true,
    librarySectionPath: `/library/${resource}`,
    triggerRole: ["button", "tab"],
    triggerName: new RegExp(String.raw`^(${resourceLabel})(\s+\d+)?$`, "i"),
    anchorTestIds,
    anchorRoles: searchLabel
      ? [
          {
            role: "textbox",
            name: new RegExp(`Search ${searchLabel}`, "i")
          }
        ]
      : []
  };
}

const LIBRARY_COLLECTIONS_SURFACE = makeLibrarySurface(
  "collection",
  "Collections",
  "collections"
);
const LIBRARY_OBJECTIVES_SURFACE = makeLibrarySurface(
  "objective",
  "Objectives",
  "objectives"
);
const LIBRARY_TASKS_SURFACE = makeLibrarySurface("task", "Tasks", "", [
  "task-library"
]);
const LIBRARY_NODES_SURFACE = makeLibrarySurface("node", "Nodes", "nodes");

type SurfaceResolver = (product: E2EProduct) => SurfaceContract | null;

function isFocusProduct(product: E2EProduct): boolean {
  return product === Product.NUCLEUM || product === Product.POINTRON;
}

function isMemoryProduct(product: E2EProduct): boolean {
  return product === Product.NUCLEUM || product === Product.MEMOTRON;
}

const surfaceResolvers: Record<SurfaceKey, SurfaceResolver> = {
  calendar: () => CALENDAR_SURFACE,
  "calendar.layout.classic": () => CALENDAR_LAYOUT_CLASSIC_SURFACE,
  "calendar.layout.bird": (product) =>
    product === Product.NUCLEUM ? CALENDAR_LAYOUT_BIRD_SURFACE : null,
  "calendar.view.day": (product) =>
    isFocusProduct(product) ? CALENDAR_VIEW_DAY_SURFACE : null,
  "calendar.view.month": () => CALENDAR_VIEW_MONTH_SURFACE,
  "calendar.view.year": () => CALENDAR_VIEW_YEAR_SURFACE,
  "overview.focus": (product) =>
    isFocusProduct(product) ? OVERVIEW_FOCUS_SURFACE : null,
  "focus.quickFocus": (product) => {
    if (!isFocusProduct(product)) return null;
    return product === Product.POINTRON
      ? QUICK_FOCUS_SURFACE_WITH_TAB
      : QUICK_FOCUS_SURFACE;
  },
  library: () => LIBRARY_SURFACE,
  "library.collections": () => LIBRARY_COLLECTIONS_SURFACE,
  "library.objectives": (product) =>
    isFocusProduct(product) ? LIBRARY_OBJECTIVES_SURFACE : null,
  "library.tasks": (product) =>
    isFocusProduct(product) ? LIBRARY_TASKS_SURFACE : null,
  "library.nodes": (product) =>
    isMemoryProduct(product) ? LIBRARY_NODES_SURFACE : null
};

export function resolveSurfaceContract(
  product: E2EProduct,
  surface: SurfaceKey
): SurfaceContract | null {
  return surfaceResolvers[surface](product);
}
