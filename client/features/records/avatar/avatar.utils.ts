import { isRecordId } from "@nucleum/datafn/resource.utils";
import type { IAvatar } from "@21n/ui/elements/avatarPicker/avatar.type";
import { isValidString } from "@21n/shared-utils/text.utils";
import { PHOSPHOR_ICON_SET } from "@21n/ui/elements/avatarPicker/icon-avatar";
import { isPhosphorName } from "@21n/ui/elements/avatarPicker/phosphor-data";

/**
 * Accepts an emoji or icon avatar (a Phosphor pick or a stored code) or a
 * file avatar that references a stored file record.
 */
export function isValidAvatar(avatar: IAvatar | undefined) {
  return (
    avatar &&
    typeof avatar === "object" &&
    (("set" in avatar &&
      avatar.set === PHOSPHOR_ICON_SET &&
      isPhosphorName(avatar.name)) ||
      ("code" in avatar && isValidString(avatar.code)) ||
      ("file" in avatar && isRecordId(avatar.file)))
  );
}
