import type { ComposedDefinition } from "./features";
import { resolveProductTableNames } from "./features";
import type { CapabilityFieldsOf, ShareableCapabilityField } from "./fields";
import { Product } from "./product.type";

type SchemaResource = ComposedDefinition["resources"][number];

type SchemaResourceNamed<Name> = Extract<SchemaResource, { name: Name }>;

/** Resource names declared by the DataFn schema features. */
export type InterfaceSchemaResource = SchemaResource["name"];

/** Every field DataFn's capabilities can add to a resource. */
export type InterfaceCapabilityField = ShareableCapabilityField;

/**
 * Declared field names of one DataFn resource and the capability fields its
 * own capability list adds, so `visibility` belongs to shareable resources
 * only and never to a system resource such as `accessLog`.
 */
export type InterfaceFieldName<Name extends InterfaceSchemaResource> =
  | SchemaResourceNamed<Name>["fields"][number]["name"]
  | CapabilityFieldsOf<SchemaResourceNamed<Name>["capabilities"]>;

/**
 * Row states that make a row read-only to interface updates, each with the
 * field that holds it and the value that clears it: an unlock sets
 * `isLocked` to false, an unarchive sets `isArchived` to false and a restore
 * sets `trashedAt` to null.
 */
export const interfaceReadOnlyStates = {
  locked: { field: "isLocked", cleared: false },
  archived: { field: "isArchived", cleared: false },
  trashed: { field: "trashedAt", cleared: null }
} as const;

/** A row state that makes a row read-only to interface updates. */
export type InterfaceReadOnlyState = keyof typeof interfaceReadOnlyStates;

/** The read-only states a resource's fields can hold. */
type InterfaceReadOnlyStateOf<Name extends InterfaceSchemaResource> = {
  [State in InterfaceReadOnlyState]: (typeof interfaceReadOnlyStates)[State]["field"] extends InterfaceFieldName<Name>
    ? State
    : never;
}[InterfaceReadOnlyState];

/** Apps that expose an MCP server, a versioned REST API, an SDK and a CLI. */
export const interfaceApps = ["memotron", "pointron", "nucleum"] as const;

/** One app with a public interface. */
export type InterfaceApp = (typeof interfaceApps)[number];

/**
 * Operations the generated interfaces may offer for a resource. Deletes,
 * trash and bulk operations are excluded from v1.
 */
export type InterfaceOperation = "list" | "get" | "create" | "update";

/**
 * How an app-scoped token sees a resource that more than one app uses. A
 * `nucleum` token is never filtered.
 *
 * - `field`: the row's `field` names the resource type it holds; list queries
 *   must filter it to the app's types and creates must set it to one of them.
 * - `collections`: the row is visible through the collections linked by the
 *   named collection relation, filtered by their `resource` field. Rows are
 *   filtered after the query runs, so lists are not paged.
 * - `links`: the row is visible through the links that name it in the
 *   `metadata` field of `joinTable`, by the types of their endpoints. Lists are
 *   not paged.
 * - `items`: the row is visible, and each entry of its `field` tree is
 *   visible when the type it points at is. Lists cannot filter or sort by it.
 */
export type InterfaceSharedFilter =
  | { kind: "field"; field: "resource"; paged: true }
  | { kind: "collections"; relation: "views"; paged: false }
  | { kind: "links"; joinTable: "record_links"; metadata: "tags"; paged: false }
  | { kind: "items"; field: "items"; paged: true };

/**
 * Fields the apps write together with, or derive from, other fields. The
 * fields a rule names are never in a write list on their own.
 *
 * - `hierarchy`: `parent` places the row under another row of the same
 *   resource, and `derived` hold its ancestor chain, which the apps rewrite for
 *   the row and its descendants whenever the parent changes. The parent is
 *   readable and filterable but not writable in v1: creates place the row at
 *   the top level, and moves stay in the apps.
 * - `completion`: a write of `checked` also sets `completedAt`, to the write
 *   time when it is true and to null when it is false. `completedAt` is never
 *   written directly.
 */
export type InterfaceDerivedRule =
  | { kind: "hierarchy"; parent: string; derived: readonly string[] }
  | { kind: "completion"; checked: string; completedAt: string };

/**
 * Exposure of one DataFn resource through MCP tools, REST routes and CLI
 * commands. `fields` is the fixed list and get projection; `filters` and
 * `sorts` are the list allowlists; `create` and `update` are the writable
 * field allowlists, or `false` when the operation is not offered. `derived`
 * lists the fields written together with or derived from others. `shared` is
 * the filter app-scoped tokens see the resource through.
 *
 * `readOnly` is the update policy for locked, archived and trashed rows: the
 * states in which a row of the resource refuses updates. An update of a row
 * in one of them is refused unless its body only clears one state the row is
 * in (a pure unlock, unarchive or restore) and changes nothing else; a
 * trashed row accepts only a restore. It is empty when `update` is false.
 */
export interface InterfaceResourceContract {
  resource: InterfaceSchemaResource;
  description: string;
  fields: readonly string[];
  filters: readonly string[];
  sorts: readonly string[];
  create: false | readonly string[];
  update: false | readonly string[];
  readOnly: readonly InterfaceReadOnlyState[];
  derived?: readonly InterfaceDerivedRule[];
  shared?: InterfaceSharedFilter;
}

/** A derived-field rule whose field names are checked against the schema. */
type InterfaceDerivedRuleDefinition<Name extends InterfaceSchemaResource> =
  | {
      kind: "hierarchy";
      parent: InterfaceFieldName<Name>;
      derived: readonly InterfaceFieldName<Name>[];
    }
  | {
      kind: "completion";
      checked: InterfaceFieldName<Name>;
      completedAt: InterfaceFieldName<Name>;
    };

/** A resource contract whose field names are checked against the schema. */
type InterfaceResourceDefinition<Name extends InterfaceSchemaResource> = Omit<
  InterfaceResourceContract,
  "resource" | "fields" | "filters" | "sorts" | "create" | "update" | "readOnly" | "derived"
> & {
  resource: Name;
  fields: readonly InterfaceFieldName<Name>[];
  filters: readonly InterfaceFieldName<Name>[];
  sorts: readonly InterfaceFieldName<Name>[];
  create: false | readonly InterfaceFieldName<Name>[];
  update: false | readonly InterfaceFieldName<Name>[];
  readOnly: readonly InterfaceReadOnlyStateOf<Name>[];
  derived?: readonly InterfaceDerivedRuleDefinition<Name>[];
};

/** One app's interface: its paths, scopes and exposed resources. */
export interface InterfaceAppContract {
  app: InterfaceApp;
  product: Product;
  mcpPath: `/mcp/${InterfaceApp}`;
  restPath: `/v1/${InterfaceApp}`;
  scopes: { read: `${InterfaceApp}:read`; write: `${InterfaceApp}:write` };
  resources: readonly InterfaceExposedResource[];
}

const recordMeta = ["isArchived", "createdAt", "updatedAt"] as const;
const recordSorts = ["createdAt", "updatedAt"] as const;

/**
 * Checks a resource contract's field names against the schema and returns it
 * with its literal types, so field allowlists stay literal unions and an
 * operation that is not offered stays `false`.
 */
function defineResource<
  const Name extends InterfaceSchemaResource,
  const Definition extends InterfaceResourceDefinition<Name>
>(definition: Definition & { resource: Name }): Definition {
  return definition;
}

/** Resource contracts shared by every app that exposes the resource. */
export const interfaceResources = {
  node: defineResource({
    resource: "node",
    description: "Notes, links and other memory nodes.",
    fields: [
      "id",
      "label",
      "contentType",
      "metaType",
      "url",
      "notes",
      "text",
      "parent",
      "date",
      "isStarred",
      "isLocked",
      ...recordMeta
    ],
    filters: ["contentType", "metaType", "parent", "isStarred", "isArchived"],
    sorts: ["label", "date", ...recordSorts],
    create: ["label", "contentType", "url", "notes", "date", "isStarred"],
    update: ["label", "url", "notes", "date", "isStarred", "isLocked"],
    readOnly: ["locked", "archived", "trashed"],
    derived: [{ kind: "hierarchy", parent: "parent", derived: ["parentPath", "mdParent"] }]
  }),
  file: defineResource({
    resource: "file",
    description: "File records; uploads go through the files API.",
    fields: [
      "id",
      "label",
      "name",
      "type",
      "size",
      "duration",
      "url",
      "thumbnailUrl",
      "fileId",
      ...recordMeta
    ],
    filters: ["type", "isArchived"],
    sorts: ["label", "size", ...recordSorts],
    create: false,
    update: false,
    readOnly: []
  }),
  objective: defineResource({
    resource: "objective",
    description: "Goals, projects and routines with optional parents.",
    fields: [
      "id",
      "label",
      "type",
      "status",
      "description",
      "startDate",
      "endDate",
      "parentId",
      "color",
      "sortOrder",
      "isPinnedForQuickFocus",
      "isStarred",
      "isLocked",
      ...recordMeta
    ],
    filters: [
      "type",
      "status",
      "parentId",
      "isPinnedForQuickFocus",
      "isStarred",
      "isArchived"
    ],
    sorts: ["label", "sortOrder", "startDate", "endDate", ...recordSorts],
    create: [
      "label",
      "type",
      "status",
      "description",
      "startDate",
      "endDate",
      "color",
      "sortOrder",
      "isPinnedForQuickFocus",
      "isStarred"
    ],
    update: [
      "label",
      "status",
      "description",
      "startDate",
      "endDate",
      "color",
      "sortOrder",
      "isPinnedForQuickFocus",
      "isStarred",
      "isLocked"
    ],
    readOnly: ["locked", "archived", "trashed"],
    derived: [{ kind: "hierarchy", parent: "parentId", derived: ["parentPath"] }]
  }),
  task: defineResource({
    resource: "task",
    description: "Dated tasks, optionally under an objective.",
    fields: [
      "id",
      "label",
      "isChecked",
      "dateUnix",
      "estimated",
      "minutes",
      "completedAtUnix",
      "objectiveId",
      ...recordMeta
    ],
    filters: ["isChecked", "dateUnix", "objectiveId", "isArchived"],
    sorts: ["label", "dateUnix", "completedAtUnix", ...recordSorts],
    create: ["label", "dateUnix", "estimated", "objectiveId", "isChecked"],
    update: ["label", "dateUnix", "estimated", "objectiveId", "isChecked"],
    readOnly: ["archived", "trashed"],
    derived: [{ kind: "completion", checked: "isChecked", completedAt: "completedAtUnix" }]
  }),
  session: defineResource({
    resource: "session",
    description: "Focus sessions; started and stopped by the focus tools.",
    fields: [
      "id",
      "type",
      "start",
      "startUnix",
      "end",
      "endUnix",
      "plannedEndUnix",
      "elapsed",
      "extended",
      "createdAt",
      "updatedAt"
    ],
    filters: ["type", "startUnix", "endUnix"],
    sorts: ["startUnix", "endUnix", ...recordSorts],
    create: false,
    update: false,
    readOnly: []
  }),
  sessionLog: defineResource({
    resource: "sessionLog",
    description: "Focus time logged against sessions, objectives and tasks.",
    fields: [
      "id",
      "sessionId",
      "objectiveId",
      "taskId",
      "taskName",
      "start",
      "startUnix",
      "end",
      "endUnix",
      "focus",
      "breakTime",
      "tzOffset",
      "createdAt",
      "updatedAt"
    ],
    filters: ["sessionId", "objectiveId", "taskId", "startUnix", "endUnix"],
    sorts: ["startUnix", "endUnix", ...recordSorts],
    create: false,
    update: false,
    readOnly: []
  }),
  event: defineResource({
    resource: "event",
    description: "Calendar events.",
    fields: ["id", "label", "event", "startUnix", "endUnix", "value", ...recordMeta],
    filters: ["event", "startUnix", "endUnix", "isArchived"],
    sorts: ["label", "startUnix", "endUnix", ...recordSorts],
    create: ["label", "event", "startUnix", "endUnix", "value"],
    update: ["label", "startUnix", "endUnix", "value"],
    readOnly: ["archived", "trashed"]
  }),
  collection: defineResource({
    resource: "collection",
    description: "Collections and types of the app's records.",
    fields: [
      "id",
      "label",
      "type",
      "resource",
      "typeToExtend",
      "description",
      "isStarred",
      ...recordMeta
    ],
    filters: ["resource", "type", "typeToExtend", "isStarred", "isArchived"],
    sorts: ["label", ...recordSorts],
    create: ["label", "type", "resource", "typeToExtend", "description", "isStarred"],
    update: ["label", "description", "isStarred"],
    readOnly: ["archived", "trashed"],
    shared: { kind: "field", field: "resource", paged: true }
  }),
  property: defineResource({
    resource: "property",
    description: "Properties defined for the app's records.",
    fields: [
      "id",
      "label",
      "type",
      "resource",
      "propertyType",
      "options",
      "isRequired",
      "isMulti",
      "description",
      "order",
      ...recordMeta
    ],
    filters: ["resource", "type", "propertyType", "isArchived"],
    sorts: ["label", "order", ...recordSorts],
    create: [
      "label",
      "type",
      "resource",
      "propertyType",
      "options",
      "isRequired",
      "isMulti",
      "description",
      "order"
    ],
    update: ["label", "options", "isRequired", "isMulti", "description", "order"],
    readOnly: ["archived", "trashed"],
    shared: { kind: "field", field: "resource", paged: true }
  }),
  view: defineResource({
    resource: "view",
    description: "Saved collection views.",
    fields: ["id", "label", "layout", "tabBy", "groupBy", "subGroupBy", ...recordMeta],
    filters: ["layout", "isArchived"],
    sorts: ["label", ...recordSorts],
    create: false,
    update: false,
    readOnly: [],
    shared: { kind: "collections", relation: "views", paged: false }
  }),
  linkTag: defineResource({
    resource: "linkTag",
    description: "Tags applied to links between records.",
    fields: ["id", "label", "group", "color", ...recordMeta],
    filters: ["group", "isArchived"],
    sorts: ["label", ...recordSorts],
    create: false,
    update: false,
    readOnly: [],
    shared: {
      kind: "links",
      joinTable: "record_links",
      metadata: "tags",
      paged: false
    }
  }),
  space: defineResource({
    resource: "space",
    description: "Spaces that group items from the app.",
    fields: ["id", "label", "description", "view", "items", "isStarred", ...recordMeta],
    filters: ["isStarred", "isArchived"],
    sorts: ["label", ...recordSorts],
    create: ["label", "description", "isStarred"],
    update: ["label", "description", "isStarred"],
    readOnly: ["archived", "trashed"],
    shared: { kind: "items", field: "items", paged: true }
  })
} as const;

/** A resource the interfaces expose. */
export type InterfaceExposedResource = keyof typeof interfaceResources;

/**
 * Schema resources no interface exposes, with the reason. Every other
 * resource of an app's product features must be exposed by that app.
 */
export const interfaceInternalResources = {
  accessLog: "Remote-only audit of record access, written by the clients.",
  vector: "Remote-only embeddings with no DataFn read policy.",
  capture: "Capture editor drafts; the capture tools create nodes instead."
} as const satisfies Partial<Record<InterfaceSchemaResource, string>>;

const memotronResources = [
  "node",
  "file",
  "collection",
  "property",
  "view",
  "linkTag",
  "space"
] as const satisfies readonly InterfaceExposedResource[];

const pointronResources = [
  "objective",
  "task",
  "session",
  "sessionLog",
  "event",
  "collection",
  "property",
  "view",
  "linkTag",
  "space"
] as const satisfies readonly InterfaceExposedResource[];

function appContract(
  app: InterfaceApp,
  product: Product,
  resources: readonly InterfaceExposedResource[]
): InterfaceAppContract {
  return {
    app,
    product,
    mcpPath: `/mcp/${app}`,
    restPath: `/v1/${app}`,
    scopes: { read: `${app}:read`, write: `${app}:write` },
    resources
  };
}

/** Per-app interface contract the MCP servers, REST API and CLIs are generated from. */
export const interfaceContract: Readonly<Record<InterfaceApp, InterfaceAppContract>> = {
  memotron: appContract("memotron", Product.MEMOTRON, memotronResources),
  pointron: appContract("pointron", Product.POINTRON, pointronResources),
  nucleum: appContract("nucleum", Product.NUCLEUM, [
    ...new Set<InterfaceExposedResource>([...memotronResources, ...pointronResources])
  ])
};

/** The resource contracts one app exposes, in declaration order. */
export function resolveInterfaceResources(
  app: InterfaceApp
): InterfaceResourceContract[] {
  return interfaceContract[app].resources.map((name) => interfaceResources[name]);
}

/**
 * Resource types an app's token sees in shared resources: a `field` filter
 * value, a linked collection's `resource`, a link endpoint or a space item
 * type must be one of them. `all` means the token is never filtered.
 */
export function resolveInterfaceVisibleTypes(
  app: InterfaceApp
): "all" | readonly string[] {
  if (app === "nucleum") return "all";
  return resolveProductTableNames(interfaceContract[app].product);
}

/**
 * The filter an app applies to a resource it exposes, or `null` when the
 * app's token reads it unfiltered: the app owns it alone, or the app is
 * `nucleum`. Throws for a resource the app does not expose.
 */
export function resolveInterfaceSharedFilter(
  app: InterfaceApp,
  resource: InterfaceExposedResource
): InterfaceSharedFilter | null {
  if (!interfaceContract[app].resources.includes(resource)) {
    throw new Error(`The ${app} interface does not expose ${resource}`);
  }
  if (app === "nucleum") return null;
  const contract: InterfaceResourceContract = interfaceResources[resource];
  return contract.shared ?? null;
}

/** True when an app may run an operation on a resource. Never true for deletes. */
export function isInterfaceOperationAllowed(
  app: InterfaceApp,
  resource: string,
  operation: string
): boolean {
  if (!(interfaceContract[app].resources as readonly string[]).includes(resource)) {
    return false;
  }
  const contract: InterfaceResourceContract = interfaceResources[resource as InterfaceExposedResource];
  if (operation === "list" || operation === "get") return true;
  if (operation === "create") return contract.create !== false;
  if (operation === "update") return contract.update !== false;
  return false;
}

/**
 * How an update body meets a resource's read-only row policy for the row it
 * targets: `content` changes the row and needs it in no read-only state,
 * `clear` only clears one state (a pure unlock, unarchive or restore), and
 * `refused` is any other update of a row in a read-only state.
 */
export type InterfaceUpdatePolicyResult =
  | { kind: "content" }
  | { kind: "clear"; state: InterfaceReadOnlyState }
  | { kind: "refused"; states: readonly InterfaceReadOnlyState[] };

/** The read-only states, among those a resource declares, that a stored row is in. */
export function resolveInterfaceRowStates(
  contract: InterfaceResourceContract,
  row: Readonly<Record<string, unknown>>
): InterfaceReadOnlyState[] {
  return contract.readOnly.filter((state) => {
    const value = row[interfaceReadOnlyStates[state].field];
    return state === "trashed" ? value !== null && value !== undefined : value === true;
  });
}

/**
 * Applies a resource's read-only row policy to an update body and the stored
 * row it targets. A body whose only member sets a declared state's field to
 * its cleared value is a `clear`; it is allowed on a row in no read-only
 * state, and on a row in one when it clears one of the row's states and
 * either the row is not trashed or the clear is the restore. Any other body
 * is `content`, allowed only on a row in no read-only state. Everything else
 * is `refused`, combined updates such as an unlock with a content change
 * included.
 */
export function resolveInterfaceUpdatePolicy(
  contract: InterfaceResourceContract,
  row: Readonly<Record<string, unknown>>,
  body: Readonly<Record<string, unknown>>
): InterfaceUpdatePolicyResult {
  const states = resolveInterfaceRowStates(contract, row);
  const names = Object.keys(body);
  const clear = names.length === 1
    ? contract.readOnly.find((state) =>
        interfaceReadOnlyStates[state].field === names[0] &&
        body[names[0]] === interfaceReadOnlyStates[state].cleared)
    : undefined;
  if (states.length === 0) return clear ? { kind: "clear", state: clear } : { kind: "content" };
  if (clear && states.includes(clear) && (clear === "trashed" || !states.includes("trashed"))) {
    return { kind: "clear", state: clear };
  }
  return { kind: "refused", states };
}

/**
 * The state fields an update body may hold beyond the `update` allowlist,
 * each only with its cleared value: `isArchived: false` to unarchive and
 * `trashedAt: null` to restore, for the states the resource declares.
 */
export function resolveInterfaceClearFields(
  contract: InterfaceResourceContract
): { state: InterfaceReadOnlyState; field: string; cleared: boolean | null }[] {
  if (contract.update === false) return [];
  const update: readonly string[] = contract.update;
  return contract.readOnly
    .map((state) => ({ state, ...interfaceReadOnlyStates[state] }))
    .filter((entry) => !update.includes(entry.field));
}
