<script lang="ts">
  import type {
    IBlock,
    IMarkdownStore
  } from "@nucleum/features/memory/markdown/md.type";
  import { onMount } from "svelte";
  import { headingTextFromHtml } from "@nucleum/features/memory/markdown/markdown.utils";
  import { getMdStore } from "@nucleum/features/memory/markdown/markdown.store";
  import Text from "@21n/ui/elements/text/Text.svelte";
  import { TextStyle } from "@21n/ui/elements/text/text.enum";
  import { cn } from "@21n/ui/environment/presentation";
  import { headingNodeTypes } from "@nucleum/features/memory/node/node.type";
  import EmptyStatusView from "@21n/ui/elements/feedback/EmptyStatusView.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import { tooltip } from "@21n/ui/actions/popover.action";
  import { Placement } from "@21n/ui/elements/direction.enum";
  import {
    isPageScrollKey,
    resolveCurrentHeadingId,
    TOC_READING_LINE
  } from "@nucleum/features/memory/markdown/toc-position";
  import TableOfContentsList from "@nucleum/features/memory/markdown/TableOfContentsList.svelte";
  import { hoverable } from "@21n/ui/actions/hover.action";
  let {
    mdId,
    isHideEmptyPlaceholder = false,
    isExpandOnHover = false,
    side = "right"
  }: {
    mdId: string;
    isHideEmptyPlaceholder?: boolean;
    isExpandOnHover?: boolean;
    /**
     * Which side of the content the minimap sits on; the hover list opens
     * toward the content from there.
     */
    side?: "left" | "right";
  } = $props();
  const mdStore = getMdStore(mdId);
  let headingBlocks = $state<any>([]);
  /** Hidden while the page has no headings, including after they are deleted. */
  const isHeadingAvailable = $derived(headingBlocks.length > 0);
  /** The section being read, highlighted in the list. */
  let currentId = $state<string | undefined>();
  let isHovered = $state(false);
  let frame = 0;
  /**
   * The heading a click jumped to: it stays the current one, wherever the
   * jump leaves it, until the user scrolls again once the jump has settled.
   */
  let jumpedId: string | undefined;
  /** Whether the jump's own smooth scroll has finished. */
  let isJumpSettled = true;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  const JUMP_SETTLE_MS = 1000;

  function settleJump(event?: Event) {
    if (event && !isNoteScroll(event)) return;
    clearTimeout(settleTimer);
    isJumpSettled = true;
  }

  /**
   * A heading of this note's own editor. The same note can be open twice,
   * such as in a space and beside it, so headings are looked up inside this
   * editor rather than by id across the page.
   */
  function headingElement(id: string) {
    const editor = document.getElementById(`markDown-${mdId}`);
    return (
      editor?.querySelector<HTMLElement>(`[id="${CSS.escape(id)}"]`) ??
      (editor ? null : document.getElementById(id))
    );
  }

  /** The nearest element around `element` that scrolls, or the page. */
  function scrollerOf(element: Element | null) {
    for (let node = element; node; node = node.parentElement) {
      const overflow = getComputedStyle(node).overflowY;
      if (
        (overflow === "auto" || overflow === "scroll") &&
        node.scrollHeight > node.clientHeight
      ) {
        return node;
      }
    }
    return document.scrollingElement ?? document.documentElement;
  }

  /**
   * Whether a wheel, touch or key on `target` scrolls the note's headings:
   * it sits in the scroller holding the heading jumped to, not in a side
   * panel beside it.
   */
  function isInNoteScroller(target: EventTarget | null) {
    const heading = jumpedId ? headingElement(jumpedId) : null;
    if (!heading) return true;
    const element =
      target instanceof Element ? target : document.activeElement;
    return scrollerOf(element) === scrollerOf(heading);
  }

  /**
   * Whether a scroll moved the note's headings: the page itself, or a
   * scroller holding the heading jumped to, not a side panel beside it.
   */
  function isNoteScroll(event: Event) {
    const target = event.target;
    if (target === document || target === window) return true;
    const heading = jumpedId ? headingElement(jumpedId) : null;
    return !heading || (target instanceof Node && target.contains(heading));
  }

  onMount(() => {
    const sub = mdStore.subscribe((x: IMarkdownStore) => {
      refresh(x.blocks);
    });
    const onScroll = (event: Event) => {
      if (jumpedId && isJumpSettled && isNoteScroll(event)) {
        jumpedId = undefined;
      }
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(updateCurrent);
    };
    const onManualScroll = (event: Event) => {
      if (event instanceof KeyboardEvent && !isPageScrollKey(event)) return;
      if (isInNoteScroller(event.target)) jumpedId = undefined;
    };
    const manualScrollEvents = ["wheel", "touchmove", "keydown"] as const;
    window.addEventListener("scrollend", settleJump, { capture: true });
    window.addEventListener("scroll", onScroll, { capture: true, passive: true });
    window.addEventListener("resize", onScroll, { passive: true });
    for (const name of manualScrollEvents) {
      window.addEventListener(name, onManualScroll, {
        capture: true,
        passive: true
      });
    }
    return () => {
      sub();
      cancelAnimationFrame(frame);
      clearTimeout(settleTimer);
      window.removeEventListener("scrollend", settleJump, { capture: true });
      window.removeEventListener("scroll", onScroll, { capture: true });
      window.removeEventListener("resize", onScroll);
      for (const name of manualScrollEvents) {
        window.removeEventListener(name, onManualScroll, { capture: true });
      }
    };
  });

  function refresh(blocks: IBlock[]) {
    headingBlocks = blocks
      .filter((block: IBlock) => headingNodeTypes.includes(block.contentType))
      .map((block: IBlock) => ({
        content: headingTextFromHtml(String(block.label ?? block.body ?? "")),
        id: block.id,
        HEADING: Number(block.contentType.slice(-1)) - 1
      }));
    requestAnimationFrame(updateCurrent);
  }

  function updateCurrent() {
    if (jumpedId && headingBlocks.some((block: { id: string }) => block.id === jumpedId)) {
      currentId = jumpedId;
      return;
    }
    jumpedId = undefined;
    const tops = headingBlocks
      .map((block: { id: string }) => {
        const element = headingElement(block.id);
        return element
          ? { id: block.id, top: element.getBoundingClientRect().top }
          : undefined;
      })
      .filter(Boolean);
    currentId = resolveCurrentHeadingId(
      tops,
      window.innerHeight * TOC_READING_LINE
    );
  }

  function scrollToHeading(e: MouseEvent, id: string) {
    e.preventDefault();
    const element = headingElement(id);
    if (element) {
      jumpedId = id;
      currentId = id;
      isJumpSettled = false;
      clearTimeout(settleTimer);
      settleTimer = setTimeout(() => settleJump(), JUMP_SETTLE_MS);
      element.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }
</script>

{#if isHeadingAvailable}
  <div
    class={cn("w-full text-left transition-all", {
      "p-2": isExpandOnHover
    })}
    class:relative={isExpandOnHover}
    use:hoverable={{
      onHover: (val) => {
        isHovered = val;
      }
    }}
  >
    <div class="sticky top-10 pt-10">
      {#if isExpandOnHover}
        <div
          class={cn("flex flex-col gap-1.5 py-2", {
            "items-end": side === "right",
            "items-start": side === "left"
          })}
        >
          {#each headingBlocks as block}
            {@const isCurrent = block.id === currentId}
            {@const lineWidth = 24 - block.HEADING * 6}
            <a
              href="#{block.id}"
              onclick={(e) => scrollToHeading(e, block.id)}
              class="flex items-center py-0.5"
              use:tooltip={{
                text: block.content,
                isPlainText: true,
                direction: Placement.Right
              }}
            >
              <div
                class={cn("h-[1.5px] rounded-full transition-all", {
                  "bg-aps1": isCurrent,
                  "bg-fgs4": !isCurrent
                })}
                style="width: {isCurrent ? lineWidth + 6 : lineWidth}px;"
              ></div>
            </a>
          {/each}
        </div>
      {/if}
      {#if isExpandOnHover && isHovered}
        <div
          class={cn(
            "absolute top-10 z-10 bg-bgs1 border border-brs1 rounded-lg shadow-lg p-2 min-w-64",
            side === "left" ? "left-0" : "right-0"
          )}
        >
          <TableOfContentsList
            {headingBlocks}
            {scrollToHeading}
            {currentId}
          />
        </div>
      {:else if !isExpandOnHover}
        <TableOfContentsList
          {headingBlocks}
          {scrollToHeading}
          {currentId}
        />
      {/if}
    </div>
  </div>
{:else if !isHideEmptyPlaceholder}
  <EmptyStatusView mainText="No headings found" size={Size.sm} />
{/if}
