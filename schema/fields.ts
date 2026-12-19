import type { CapabilityEntry } from "@datafn/core";

export const shareable: CapabilityEntry = {
  shareable: {
    levels: ["viewer", "editor", "owner"],
    default: "private",
    visibilityDefault: "private",
    supportsScopeGrants: true,
    crossNsShareable: true,
    principalMode: "opaque-id"
  }
};

/** Fields DataFn's `timestamps` and `audit` capabilities add to a resource. */
export type SystemCapabilityField =
  | "createdAt"
  | "updatedAt"
  | "createdBy"
  | "updatedBy";

/** Fields the shareable capability list adds to a resource. */
export type ShareableCapabilityField =
  | SystemCapabilityField
  | "trashedAt"
  | "trashedBy"
  | "isArchived"
  | "visibility";

declare const capabilityFields: unique symbol;

/**
 * A capability list whose type records the fields it adds, so contracts can
 * name a resource's capability fields without widening to every capability.
 */
export type CapabilityList<Field extends string> = CapabilityEntry[] & {
  readonly [capabilityFields]?: Field;
};

/** The fields a capability list adds; none for a list without a recorded type. */
export type CapabilityFieldsOf<List> =
  List extends CapabilityList<infer Field> ? Field : never;

export const shareableCapabilities = [
  "timestamps",
  "audit",
  "trash",
  "archivable",
  shareable
] as CapabilityEntry[] as CapabilityList<ShareableCapabilityField>;

export const systemCapabilities: CapabilityList<SystemCapabilityField> = [
  "timestamps",
  "audit"
];

export const idField = {
  name: "id",
  type: "string",
  required: true,
  unique: true
} as const;

export const labelField = {
  name: "label",
  type: "string",
  required: false,
  nullable: false
} as const;

export const jsonField = <
  const Name extends string,
  const Required extends boolean = false,
  const Nullable extends boolean = false
>(
  name: Name,
  required?: Required,
  nullable?: Nullable
) =>
  ({
    name,
    type: "json",
    required: (required ?? false) as Required,
    nullable: (nullable ?? false) as Nullable
  }) as const;

export const objectField = <
  const Name extends string,
  const Required extends boolean = false,
  const Nullable extends boolean = false
>(
  name: Name,
  required?: Required,
  nullable?: Nullable
) =>
  ({
    name,
    type: "object",
    required: (required ?? false) as Required,
    nullable: (nullable ?? false) as Nullable
  }) as const;

export const arrayField = <
  const Name extends string,
  const Required extends boolean = false,
  const Nullable extends boolean = false
>(
  name: Name,
  required?: Required,
  defaultValue?: unknown[],
  nullable?: Nullable
) =>
  ({
    name,
    type: "array",
    required: (required ?? false) as Required,
    nullable: (nullable ?? false) as Nullable,
    ...(defaultValue === undefined ? {} : { default: defaultValue })
  }) as const;

export const stringField = <
  const Name extends string,
  const Required extends boolean = false,
  const Nullable extends boolean = false
>(
  name: Name,
  required?: Required,
  nullable?: Nullable,
  defaultValue?: string
) =>
  ({
    name,
    type: "string",
    required: (required ?? false) as Required,
    nullable: (nullable ?? false) as Nullable,
    ...(defaultValue === undefined ? {} : { default: defaultValue })
  }) as const;

export const numberField = <
  const Name extends string,
  const Required extends boolean = false,
  const Nullable extends boolean = false
>(
  name: Name,
  required?: Required,
  nullable?: Nullable,
  defaultValue?: number
) =>
  ({
    name,
    type: "number",
    required: (required ?? false) as Required,
    nullable: (nullable ?? false) as Nullable,
    ...(defaultValue === undefined ? {} : { default: defaultValue })
  }) as const;

export const booleanField = <
  const Name extends string,
  const Required extends boolean = false,
  const Nullable extends boolean = false
>(
  name: Name,
  required?: Required,
  defaultValue?: boolean,
  nullable?: Nullable
) =>
  ({
    name,
    type: "boolean",
    required: (required ?? false) as Required,
    nullable: (nullable ?? false) as Nullable,
    ...(defaultValue === undefined ? {} : { default: defaultValue })
  }) as const;

export const dateField = <
  const Name extends string,
  const Required extends boolean = false,
  const Nullable extends boolean = false
>(
  name: Name,
  required?: Required,
  nullable?: Nullable
) =>
  ({
    name,
    type: "date",
    required: (required ?? false) as Required,
    nullable: (nullable ?? false) as Nullable
  }) as const;

export const commonShareFields = [
  booleanField("isStarred", false, false),
  booleanField("isLocked", false, false),
  stringField("importId")
] as const;
