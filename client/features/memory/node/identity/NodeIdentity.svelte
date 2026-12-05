<script lang="ts">
  import { getContext } from "svelte";
  import view from "@21n/ui/environment/view.store";
  import { navigation } from "@nucleum/shell/navigation/navigation";
  import { Resource } from "@nucleum/datafn/resource.enum";
  import { createTypedCollection } from "@nucleum/features/collections/collection.utils";
  import { resourceAction } from "@nucleum/datafn/resource.utils";
  import { ResourceActionType } from "@nucleum/schema/legacy/resource-action.enum";
  import { Action } from "@nucleum/client/config/action.enum";
  import { AppSearchParam } from "@nucleum/shared-state/app-context/app-store.type";
  import { appStore } from "@nucleum/shared-state/app-context/app.store";
  import { PRODUCT_NAV_CONTEXT } from "@nucleum/shell/navigation/product-nav-context";
  import {
    getProductNavConfig,
    type IProductNavConfig
  } from "@nucleum/client/config/product-nav.config";
  import type { IActiveNodeStore } from "@nucleum/features/memory/node/node.store";
  import {
    resolveNodeContentLabel,
    resolveNodeIcon
  } from "@nucleum/features/memory/node/node.utils";
  import ResourceIdentity from "@nucleum/features/records/identity/ResourceIdentity.svelte";
  import { openIdentityCollection } from "@nucleum/features/records/identity/identity-navigation";

  let {
    node,
    isReadOnly = false,
    size = undefined
  }: {
    node: IActiveNodeStore;
    isReadOnly?: boolean;
    /** Larger tiles for the slot above the body title. */
    size?: "lg";
  } = $props();

  const productNavigation = getContext<IProductNavConfig>(PRODUCT_NAV_CONTEXT);

  /** Opens Library filtered to this node's content type. */
  function browseNodeType() {
    navigation.closeResource();
    const subType = $node.contentType.toLowerCase();
    const path = $view.isPortrait
      ? resourceAction(Resource.node, ResourceActionType.BROWSE)
      : `${Action.LIBRARY}/${Resource.node}/${subType}`;
    navigation.gotoPath(`/${path}`, {
      queryParams: {
        ...($view.isPortrait ? { [AppSearchParam.TYPE]: subType } : {}),
        [AppSearchParam.RETURN_TO]:
          productNavigation?.homePathPt ??
          getProductNavConfig($appStore.product).homePathPt
      }
    });
  }
</script>

<ResourceIdentity
  collectionIds={$node.collections ?? []}
  typeIcon={resolveNodeIcon($node.contentType) ?? "book"}
  typeLabel={resolveNodeContentLabel($node.contentType)}
  collectionResource={Resource.node}
  onBrowseType={browseNodeType}
  onOpenCollection={openIdentityCollection}
  onLink={(id) => node.linkCollection(id)}
  onUnlink={(id) => node.unlinkCollection(id)}
  onCreateCollection={createTypedCollection}
  {isReadOnly}
  {size}
/>
