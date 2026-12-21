import type { IAvatar } from "@21n/ui/elements/avatarPicker/avatar.type";
import { isDrawableAvatar } from "@21n/ui/elements/avatarPicker/avatar-code";
import { Resource } from "@nucleum/datafn/resource.enum";
import { resolveResourceIcon } from "@nucleum/datafn/resource.utils";
import {
  resolveFilePreview,
  resolveNodeIcon,
  resolveUrlPreview
} from "@nucleum/features/memory/node/node.utils";
import {
  socialProfileWithImageUnavailable,
  type INodeThumb
} from "@nucleum/features/memory/node/node.type";
import type { IFile } from "@nucleum/shared-state/files/file.type";

/** One item a space or collection thumbnail previews. */
export type PreviewItem = {
  id: string;
  label: string;
  avatar?: IAvatar;
  icon: string;
  /** The record the item opens, when it opens one. */
  resourceId?: string;
  /** When the item's record last changed, when known. */
  updatedAt?: Date;
};

/** The image a previewed item shows in place of its icon. */
export type PreviewImage =
  | { kind: "cover"; cover: string }
  | { kind: "file"; file: IFile }
  | { kind: "fileId"; id: string }
  | { kind: "url"; src: string };

/** Images of previewed items, by preview item id. */
export type PreviewImages = Record<string, PreviewImage | undefined>;

const colourCoverPrefixes = ["hex_", "gradient_"];

/**
 * The image a previewed item shows: its cover (not a plain colour or
 * gradient), otherwise for a note its preview file or its link image, the
 * same ones the note's own thumbnail shows.
 */
export function resolvePreviewImage(
  record: Record<string, unknown> | undefined
): PreviewImage | undefined {
  if (!record || record.trashedAt) return undefined;
  const cover = record.cover;
  if (
    typeof cover === "string" &&
    cover &&
    !colourCoverPrefixes.some((prefix) => cover.includes(prefix))
  ) {
    return { kind: "cover", cover };
  }
  if (typeof record.contentType !== "string") return undefined;
  const node = record as unknown as INodeThumb;
  const file = resolveFilePreview(node);
  if (typeof file === "string" && file) return { kind: "fileId", id: file };
  if (file && typeof file === "object") {
    return { kind: "file", file: file as IFile };
  }
  if (socialProfileWithImageUnavailable.has(node.contentType)) return undefined;
  const src = resolveUrlPreview(node);
  return typeof src === "string" && src ? { kind: "url", src } : undefined;
}

/**
 * The avatar a previewed item draws: a note may store a list, of which the
 * first drawable one counts. Nothing when none draws, so the icon shows.
 */
export function resolvePreviewAvatar(value: unknown): IAvatar | undefined {
  const candidates = Array.isArray(value) ? value : [value];
  return candidates.find((avatar) => isDrawableAvatar(avatar)) as
    | IAvatar
    | undefined;
}

/** A record's name: its label or name, otherwise the first line of its text. */
export function resolvePreviewLabel(record: Record<string, unknown>) {
  for (const value of [record.label, record.name]) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  if (typeof record.text === "string") {
    const line = record.text
      .split("\n")
      .map((entry) => entry.trim())
      .find(Boolean);
    if (line) return line;
  }
  return "Untitled";
}

/** A previewed item for a record of `resource`, such as a collection's note. */
export function previewItemFromRecord(
  record: Record<string, unknown>,
  resource: Resource
): PreviewItem {
  const id = String(record.id);
  const updatedAt = record.updatedAt ? new Date(record.updatedAt as string) : undefined;
  return {
    id,
    label: resolvePreviewLabel(record),
    avatar: resolvePreviewAvatar(record.avatar),
    icon:
      (resource === Resource.node && typeof record.contentType === "string"
        ? resolveNodeIcon(
            record.contentType as INodeThumb["contentType"],
            typeof record.url === "string" ? record.url : undefined
          )
        : undefined) ?? resolveResourceIcon(resource),
    resourceId: id,
    updatedAt:
      updatedAt && !Number.isNaN(updatedAt.getTime()) ? updatedAt : undefined
  };
}

/** "1 item", "3 items". */
export function pluralize(count: number, noun: string) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}
