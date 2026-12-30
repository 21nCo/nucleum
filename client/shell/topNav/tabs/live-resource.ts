import { readable, type Readable } from "svelte/store";
import { toSvelteStore } from "@datafn/svelte";
import { datafn } from "@nucleum/datafn/datafn.store";
import { Resource } from "@nucleum/datafn/resource.enum";
import { normalizeResourceRecord } from "@nucleum/datafn/resource-query.utils";
import {
  determineResourceType,
  isRecordId
} from "@nucleum/datafn/resource.utils";
import type { IAction } from "@nucleum/shared-state/commands/action.type";
import { requireCommandHost } from "@nucleum/shared-state/commands/command-host";
import type { IRecordId } from "@nucleum/schema/legacy/data.type";
import { logger } from "@nucleum/client/runtime/logging/logger";

/** A record or page action shown by its label, kept up to date. */
export type LiveResource = {
  resource: any;
  action: IAction | null | undefined;
  resourceType: Resource;
  isResolved: boolean;
};

/**
 * Follows the label source of a record id or a page action slug: the record,
 * kept live through its DataFn signal, or the action label and icon. One live
 * read by id both resolves the record and follows its edits. A record counts
 * as missing only once its signal holds a settled result (or failed): a fresh
 * signal's first value is emitted before it has fetched anything. A record
 * that a later settled result no longer holds is cleared; a failed refresh
 * keeps the last one. Fields derived from legacy ones (an event's label and
 * times) are derived from each new record, not carried over.
 */
export function liveResource(item: IRecordId | string): Readable<LiveResource> {
  const initial: LiveResource = {
    resource: undefined,
    action: undefined,
    resourceType: Resource.unknown,
    isResolved: false
  };
  return readable(initial, (set) => {
    let state = initial;
    const update = (patch: Partial<LiveResource>) => {
      state = { ...state, ...patch };
      set(state);
    };
    if (!isRecordId(item)) {
      const action = requireCommandHost().resolveAction(item.toString());
      update({
        action,
        resource: action
          ? { label: action.label, icon: action.icon }
          : undefined,
        isResolved: true
      });
      return;
    }
    const resourceType = determineResourceType(item) as Resource;
    update({
      resourceType,
      action: requireCommandHost().resolveAction(resourceType)
    });
    if (resourceType === Resource.unknown) {
      update({ isResolved: true });
      return;
    }
    const signal = datafn.table(resourceType).signal({
      filters: { id: item },
      limit: 1,
      metadata: { includeTrashed: true, includeArchived: true }
    });
    const unsubscribe = toSvelteStore<unknown[]>(signal, {
      initialData: []
    }).subscribe((value) => {
      const record = value.data?.[0];
      if (record && typeof record === "object") {
        update({
          resource: {
            ...state.resource,
            ...normalizeResourceRecord(resourceType, record)
          },
          isResolved: true
        });
      } else if (value.loading && signal.get() === undefined) {
        if (state.isResolved || state.resource !== undefined) {
          update({ resource: undefined, isResolved: false });
        }
      } else if (
        value.loading ||
        (signal.get() === undefined && !value.error)
      ) {
        return;
      } else if (value.error) {
        if (!state.isResolved) {
          logger.error({ at: "liveResource", item, error: value.error });
          update({ isResolved: true });
        }
      } else if (!state.isResolved || state.resource !== undefined) {
        update({ resource: undefined, isResolved: true });
      }
    });
    return unsubscribe;
  });
}

/** Icon every generic page shares in type-icon lists such as the navigator. */
export const PAGE_TYPE_ICON = "file";

const markdownLinePrefix = /^(#{1,6}|>|[-*+]|\d+\.|\[[ xX]\])(\s+|$)/;
const markdownRule = /^([-*_])(\s*\1){2,}$/;

function stripMarkdownLine(line: string) {
  let value = line.trim();
  if (markdownRule.test(value)) return "";
  let next = value.replace(markdownLinePrefix, "").trim();
  while (next !== value) {
    value = next;
    next = value.replace(markdownLinePrefix, "").trim();
  }
  return value;
}

/**
 * Plain label of a record or page: its label, otherwise the first line of a
 * record's text without Markdown markers, otherwise "Untitled".
 */
export function resolvePlainResourceLabel(
  resource: { label?: unknown; text?: unknown } | undefined
) {
  if (typeof resource?.label === "string" && resource.label.trim()) {
    return resource.label.trim();
  }
  if (typeof resource?.text === "string") {
    const line = resource.text
      .split("\n")
      .map(stripMarkdownLine)
      .find((value) => value.length > 0);
    if (line) return line;
  }
  return "Untitled";
}

/**
 * Type icon of a live record or page: the resource type's icon for records,
 * the shared page icon for generic pages.
 */
export function resolveResourceTypeIcon(
  source: Pick<LiveResource, "resourceType">,
  resolveIcon: (resource: Resource) => string
) {
  return source.resourceType === Resource.unknown
    ? PAGE_TYPE_ICON
    : resolveIcon(source.resourceType);
}
