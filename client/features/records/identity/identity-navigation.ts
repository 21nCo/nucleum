import { navigation } from "@nucleum/shell/navigation/navigation";
import { Resource } from "@nucleum/datafn/resource.enum";
import { AccessMode } from "@nucleum/datafn/resource.type";
import { Action } from "@nucleum/client/config/action.enum";
import type { IRecordId } from "@nucleum/schema/legacy/data.type";

/**
 * Opens a collection from the identity slot: a modified click opens it the
 * way the click asks (beside, new layer); a plain click closes the open
 * resource and shows the collection's page in Library.
 */
export function openIdentityCollection(event: MouseEvent, id: IRecordId) {
  if (navigation.determineClickAccessMode(event)) {
    navigation.resourceClickHandler(event, id);
    return;
  }
  const queryParams = {
    [AccessMode.PAGE]: id.toString(),
    [`${AccessMode.PAGE}At`]: new Date().getTime()
  };
  void navigation.closeResource({ accessMode: AccessMode.PAGE });
  setTimeout(() => {
    navigation.gotoPath(`/${Action.LIBRARY}/${Resource.collection}/all`, {
      queryParams
    });
  }, 0);
}
