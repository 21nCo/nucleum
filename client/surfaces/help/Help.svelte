<script lang="ts">
  import { requireCommandHost } from "@nucleum/shared-state/commands/command-host";

  import Text from "@21n/ui/elements/text/Text.svelte";
  import { Orientation } from "@21n/ui/elements/direction.enum";
  import { TextStyle } from "@21n/ui/elements/text/text.enum";
  import SettingThumbnail from "@nucleum/surfaces/settings/SettingThumbnail.svelte";
  import AppNameWithVersion from "@nucleum/surfaces/settings/about/AppNameWithVersion.svelte";
  import ProductInfoFooter from "@nucleum/surfaces/settings/about/ProductInfoFooter.svelte";
  import { requireActionRenderer } from "@nucleum/shared-state/resources/action-renderer";
  import type { IAction } from "@nucleum/shared-state/commands/action.type";
  import NavigationHeader from "@nucleum/shell/navigation/components/NavigationHeader.svelte";
  import { appStore } from "@nucleum/shared-state/app-context/app.store";
  import { parseAndFormatDate } from "@21n/shared-utils/datetime/date-formatting";
  import { Size } from "@21n/ui/elements/size.enum";

  import account from "@nucleum/client/runtime/account/account.store";
  import { PlanType } from "@nucleum/schema/account/subscription";
  import { setContext } from "svelte";
  import { DIAGNOSTIC_DRAFT_CONTEXT } from "./diagnostics/Troubleshoot.svelte";
  import { resolveHelpSections } from "./help-sections";
  const ComponentResolver = requireActionRenderer();
  const diagnosticDraft = $state({ note: "", isSending: false });
  setContext(DIAGNOSTIC_DRAFT_CONTEXT, diagnosticDraft);
  let pageAction = $state<IAction | null>(null);
  let updatedDate: string | undefined = resolveUpdatedDate();
  let sections = $derived(
    resolveHelpSections(
      $appStore?.appData?.help,
      $account.plan?.plan === PlanType.NUCLEUS
    )
  );
  async function runAction(slug: string) {
    if (!slug) return;
    const result = await requireCommandHost().runAction(slug, {
      isReturnIfComponent: true
    });
    if (!result) return;
    if (result.modalParams?.layout?.size === Size.xxl) {
      requireCommandHost().runAction(slug);
      return;
    }
    pageAction = result;
  }

  function resolveUpdatedDate() {
    const release = $appStore?.appData?.release;
    if (!release || !$appStore.version) return;
    const updated = release[$appStore.version];
    if (!updated) return;
    return parseAndFormatDate(new Date(updated));
  }
</script>

<div class="flex flex-col gap-6 w-full h-full p-8">
  {#if pageAction}
    <div class="flex flex-col gap-1 h-full">
      <NavigationHeader
        label={pageAction.label ?? ""}
        backCallback={() => {
          pageAction = null;
        }}
      />
      <ComponentResolver
        action={pageAction}
        params={pageAction?.componentParams ??
          pageAction.modalParams?.componentParams}
      />
    </div>
  {:else}
    <div class="flex w-full justify-between">
      <Text content="Help center" style={TextStyle.PAGE_HEADING} />
      <span class="flex flex-col items-end text-b3 text-fgs3">
        <AppNameWithVersion />
        <div>
          {updatedDate ? "Updated: " + updatedDate : ""}
        </div>
      </span>
    </div>
    <div class="flex flex-col gap-12 w-full flex-grow overflow-auto py-6">
      {#each sections as section}
        <div class="flex flex-col gap-2 items-start">
          {#if section.heading}
            <div class="text-fgs3 text-b2 font-medium">
              {section.heading}
            </div>
          {/if}
          <div class="flex flex-wrap gap-3">
            {#each section.items as item}
              <SettingThumbnail
                orientation={Orientation.Vertical}
                action={item}
                width="w-40"
                onclick={() => {
                  runAction(item);
                }}
              />
            {/each}
          </div>
        </div>
      {/each}
    </div>
    <ProductInfoFooter isShowSystemStatus={true} isHideAppVersion={true} />
  {/if}
</div>
