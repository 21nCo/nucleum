import type { IAvatar } from "@21n/ui/elements/avatarPicker/avatar.type";
import type { IRecordId } from "@nucleum/schema/legacy/data.type";

/** Most collection avatars the identity slot stacks before a +N count. */
export const IDENTITY_AVATAR_LIMIT = 3;

/** A collection the resource belongs to, as the identity slot shows it. */
export type IdentityCollection = {
  id: IRecordId;
  label: string;
  avatar?: IAvatar;
};

/** What the identity slot and its popover need from the open resource. */
export type ResourceIdentityParams = {
  /** Collections the resource belongs to, read live. */
  getCollections: () => IdentityCollection[];
  typeIcon: string;
  /** The resource type, such as "Web page" or "Objective". */
  typeLabel: string;
  /** Opens Library filtered to this resource type. */
  onBrowseType: () => void;
  onOpenCollection: (event: MouseEvent, id: IRecordId) => void;
  onLink: (id: IRecordId) => Promise<unknown>;
  onUnlink: (id: IRecordId) => Promise<unknown>;
  isReadOnly?: boolean;
};

/** Splits the collections into the stacked avatars and the +N overflow. */
export function resolveIdentityStack(
  collections: IdentityCollection[],
  limit = IDENTITY_AVATAR_LIMIT
) {
  return {
    shown: collections.slice(0, limit),
    overflow: Math.max(0, collections.length - limit)
  };
}

/** Accessible name of the slot, which also serves as its tooltip. */
export function resolveIdentityLabel(
  collections: IdentityCollection[],
  typeLabel: string
) {
  if (collections.length === 0) return `${typeLabel}, not in a collection`;
  const names = collections.map((collection) => collection.label || "Untitled");
  const list =
    names.length === 1
      ? names[0]
      : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `In ${list} · ${typeLabel}`;
}

/** First letter of a collection label, for a collection without an avatar. */
export function resolveIdentityInitial(label: string) {
  return (label.trim()[0] ?? "?").toUpperCase();
}
