export type CustomUploadedAvatar = {
  name: string;
  frequency: number;
  type: AvatarType.CUSTOM_UPLOAD;
  file: string;
};

export type EmojiAvatar = {
  type: AvatarType.EMOJI;
  skinIndex?: number;
};

export type IconAvatar = {
  type: AvatarType.ICON;
  isFilled: boolean;
  color?: string;
};

export type AvatarWithCode<T = EmojiAvatar | IconAvatar> = {
  name?: string;
  frequency?: number;
  code: string;
} & T;

/**
 * An icon picked from the Phosphor set. `code` is the Material code of the
 * matching legacy icon so older clients still draw it, or null when none
 * matches.
 */
export type PhosphorIconAvatar = IconAvatar & {
  set: "ph";
  name: string;
  code?: string | null;
  frequency?: number;
};

export type IAvatar<T = EmojiAvatar | IconAvatar> =
  | AvatarWithCode<T>
  | PhosphorIconAvatar
  | CustomUploadedAvatar;

export enum AvatarType {
  EMOJI = "EMOJI",
  ICON = "ICON",
  CUSTOM_UPLOAD = "CUSTOM_UPLOAD"
}

export enum AvatarPickerContext {
  DEFAULT = "DEFAULT",
  RATING_AVATAR = "RATING_AVATAR",
  CALLOUT_AVATAR = "CALLOUT_AVATAR"
}
