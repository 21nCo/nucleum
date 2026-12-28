import type { AccessMode } from "@nucleum/datafn/resource.type";
import type { Resource } from "@nucleum/datafn/resource.enum";
import type { IRecordId } from "@nucleum/schema/legacy/data.type";
import type { BulkEditStore } from "./bulkedit.store";

/** An item leaving the collection it is shown in, for a target the user picks. */
export type ResourceMoveRequest = {
  item: { id: IRecordId; label?: string; avatar?: unknown };
  collectionId: IRecordId;
};

/** Application interactions required by shared resource menu and bulk actions. */
export interface ResourceActionHost {
  /** Rejects when the link could not be copied. */
  copyLink(id: IRecordId): Promise<void>;
  open(
    id: IRecordId,
    mode: AccessMode | undefined,
    options?: { searchParams: Record<string, string | number | boolean | null> }
  ): void;
  close(
    options:
      | { id: IRecordId; accessMode?: AccessMode }
      | { id?: IRecordId; accessMode: AccessMode }
  ): void;
  maximize(mode: AccessMode | undefined, id: IRecordId): void;
  requestLink(options: {
    label?: string;
    resource?: Resource;
    items?: IRecordId[];
    multiSelectStore?: BulkEditStore;
  }): void;
  /** Asks where to move an item to; absent where moving is not available. */
  requestMove?(request: ResourceMoveRequest): void;
  afterNodeMutation(
    action: "archive" | "unarchive" | "trash",
    ids: IRecordId[]
  ): Promise<unknown>;
}

let resourceActionHost: ResourceActionHost | undefined;

/** Installs the composing shell's resource interactions before user actions run. */
export function configureResourceActionHost(host: ResourceActionHost) {
  resourceActionHost = host;
}

/** Requires an explicit host rather than silently discarding a user action. */
export function requireResourceActionHost(): ResourceActionHost {
  if (!resourceActionHost)
    throw new Error("Resource action host has not been configured");
  return resourceActionHost;
}
