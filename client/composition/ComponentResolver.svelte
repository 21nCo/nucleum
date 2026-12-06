<script module lang="ts">
  import type {
    ActionComponentLoader,
    IAction
  } from "@nucleum/shared-state/commands/action.type";

  const actionModules = new WeakMap<
    ActionComponentLoader,
    ReturnType<ActionComponentLoader>
  >();

  function loadActionComponent(load: ActionComponentLoader) {
    const cached = actionModules.get(load);
    if (cached) return cached;
    const pending = load();
    actionModules.set(load, pending);
    return pending;
  }
</script>

<script lang="ts">
  import { onMount } from "svelte";
  import ModalLayout from "@nucleum/shell/modal/ModalLayout.svelte";
  import context from "@nucleum/client/runtime/context.store";
  import { postMessageToParent } from "@nucleum/client/runtime/embed/embed.utils";
  import { EmbedMessage } from "@nucleum/client/runtime/embed/embedMessage.enum";
  import { appStore } from "@nucleum/shared-state/app-context/app.store";
  import PageError from "@nucleum/surfaces/help/errors/PageError.svelte";
  import { resizeListener } from "@21n/ui/actions/resize.action";
  import { setContext } from "svelte";
  import { writable, type Writable } from "svelte/store";
  import { Context } from "@nucleum/shared-state/app-context/app-store.type";
  import type { IContainer } from "@nucleum/shell/layout.type";
  import PageLoadingAnimation from "@21n/ui/elements/feedback/animations/PageLoadingAnimation.svelte";
  const containerStore = writable<IContainer | undefined>(undefined);
  setContext<Writable<IContainer | undefined>>(
    Context.CONTAINER,
    containerStore
  );
  let {
    action = null,
    path = "",
    params = {},
    isPreventErrorFeedback = false
  }: {
    action?: IAction | null;
    path?: string;
    params?: any;
    isPreventErrorFeedback?: boolean;
  } = $props();

  let containerElement: HTMLDivElement | undefined;
  const resolvedAction = $derived.by(() => {
    if (action) return action;
    if (!path) return null;
    let nextAction = appStore.resolveComponentFromPath(path);
    if (!nextAction && path.includes("/")) {
      const pathWithPrefixStripped = path.split("/")[1];
      nextAction = appStore.resolveComponentFromPath(pathWithPrefixStripped);
    }
    return nextAction;
  });
  const resolvedParams = $derived.by(() => ({
    ...(resolvedAction?.componentParams ?? {}),
    ...(params ?? {})
  }));
  const loadComponent = $derived(resolvedAction?.loadComponent);

  function measureContainer(element: HTMLDivElement) {
    const rect = element.getBoundingClientRect();
    containerStore.set({
      width: rect.width,
      height: rect.height,
      landscapiness: rect.width / rect.height,
      isPortrait: rect.width / rect.height < 1
    });
  }

  /** The bundled web view can only reload documents that exist in the bundle. */
  async function reloadActionView() {
    const location = window.location;
    if (location.protocol === "tauri:") {
      const entry = new URL(location.href);
      entry.pathname = "/index.html";
      location.replace(entry.href);
      return;
    }
    location.reload();
  }

  onMount(() => {
    if ($context.isSheet) postMessageToParent(EmbedMessage.SHEET_MOUNTED);
    if (containerElement) {
      measureContainer(containerElement);
    }
  });
</script>

{#snippet content()}
  {#if loadComponent}
    {#await loadActionComponent(loadComponent)}
      <div
        class="flex items-center justify-center w-full h-full"
        role="status"
        aria-label="Loading"
      >
        {#if resolvedAction?.loadingComponent}
          {@const LoadingComponent = resolvedAction.loadingComponent}
          <LoadingComponent />
        {:else}
          <PageLoadingAnimation />
        {/if}
      </div>
    {:then { default: ResolvedComponent }}
      <ResolvedComponent {...resolvedParams} />
    {:catch}
      {#if !isPreventErrorFeedback}
        <PageError
          message="This view couldn't load. Check your connection before reloading. Reloading closes open dialogs."
          actions={[
            {
              label: "Reload app",
              callback: reloadActionView
            }
          ]}
        />
      {/if}
    {/await}
  {:else if resolvedAction?.component}
    {@const ResolvedComponent = resolvedAction.component}
    <ResolvedComponent {...resolvedParams} />
  {/if}
{/snippet}

{#if resolvedAction && (resolvedAction.component || loadComponent)}
  {#if $context.isSheet}
    <ModalLayout
      path={resolvedAction.action}
      params={resolvedAction.modalParams ?? {}}
    >
      {@render content()}
    </ModalLayout>
  {:else}
    <div
      bind:this={containerElement}
      class="flex justify-center w-full h-full"
      use:resizeListener={(e) => {
        containerStore.set(e);
      }}
    >
      {@render content()}
    </div>
  {/if}
{:else if !isPreventErrorFeedback}
  <PageError isNotFoundPage={true} />
{/if}
