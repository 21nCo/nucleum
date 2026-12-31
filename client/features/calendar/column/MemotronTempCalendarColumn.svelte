<script lang="ts">
  import { navigation } from "@nucleum/shell/navigation/navigation";

  import Button from "@21n/ui/elements/button/Button.svelte";
  import Text from "@21n/ui/elements/text/Text.svelte";
  import InlineFeedbackText from "@nucleum/shell/notifications/InlineFeedbackText.svelte";

  import { Action } from "@nucleum/client/config/action.enum";
  import { AppSearchParam } from "@nucleum/shared-state/app-context/app-store.type";
  import { TextStyle } from "@21n/ui/elements/text/text.enum";
  import { TimeScaleUnit } from "@21n/shared-utils/datetime/period.type";
  import { parseAndFormatDate } from "@21n/shared-utils/datetime/date-formatting";
  import { AccessMode } from "@nucleum/datafn/resource.type";
  import CalendarNotesPanel from "@nucleum/features/calendar/column/CalendarNotesPanel.svelte";
  import {
    AlertType,
    type IInlineStatus
  } from "@nucleum/shared-state/notifications/notification.type";
  import { onDestroy, setContext } from "svelte";
  import { Context } from "@nucleum/shared-state/app-context/app-store.type";
  import { Size } from "@21n/ui/elements/size.enum";
  import { debouncer } from "@21n/shared-utils/debounce";
  import { generateSimpleRandomId } from "@21n/shared-utils/crypto.utils";
  import { resolveCalendarNotesId } from "@nucleum/features/calendar/calendar.utils";
  import { properCase } from "@21n/shared-utils/text.utils";
  import { noteSaveMessages } from "@nucleum/features/memory/node/held-note-saves";

  let { date, scale }: { date: Date; scale: TimeScaleUnit } = $props();
  let mdId = generateSimpleRandomId();
  let feedback = $state<IInlineStatus | undefined>(undefined);
  let savedTimer: ReturnType<typeof setTimeout> | undefined;

  function handleContentEvent(event: string) {
    clearTimeout(savedTimer);
    debouncedShowFeedback.cancel();
    if (event === "closed" || feedback?.type === AlertType.SUCCESS)
      feedback = undefined;
    if (event === "closed") return;
    if (event === "retrying" || event === "error") showFeedback(event);
    else debouncedShowFeedback(event);
  }

  const debouncedShowFeedback = debouncer(showFeedback, 1000);

  function showFeedback(event: string) {
    if (event === "start") {
      feedback = {
        message: "",
        type: AlertType.PROGRESS
      };
    } else if (event === "success") {
      feedback = {
        message: "",
        type: AlertType.PROGRESS
      };
      savedTimer = setTimeout(() => {
        feedback = {
          message: "Saved!",
          type: AlertType.SUCCESS
        };
      }, 600);
    } else if (event === "retrying" || event === "error") {
      feedback = {
        message:
          event === "retrying"
            ? noteSaveMessages.retrying
            : noteSaveMessages.refused,
        type: AlertType.ERROR
      };
    }
  }

  const calendarContentContext = {
    publish: handleContentEvent
  };

  setContext(Context.CALENDAR_CONTENT, calendarContentContext);
  onDestroy(() => {
    debouncedShowFeedback.cancel();
    clearTimeout(savedTimer);
  });

  function openNotesInFullScreen() {
    const id = resolveCalendarNotesId(date, scale);
    if (!id) return;
    navigation.openResource(id, AccessMode.PAGE);
  }
</script>

<div
  class="flex flex-col gap-2 h-full flex-grow w-full"
  id="mdcontainer-{mdId}"
>
  <div class="flex justify-between px-12 pt-3">
    <div class="flex items-center gap-2 whitespace-nowrap">
      <Text
        content={parseAndFormatDate(
          date,
          scale === TimeScaleUnit.DAY
            ? "verbose"
            : scale === TimeScaleUnit.MONTH
              ? "mmm-yyyy"
              : scale === TimeScaleUnit.WEEK
                ? "week-yyyy"
                : "yyyy"
        )}
        style={TextStyle.PANEL_HEADING_SMALL}
        isPreventProperCasing={scale === TimeScaleUnit.WEEK}
      />
      <span class="text-b2 text-fgs3">| {properCase(scale)} Notes </span>
      {#if feedback?.type !== AlertType.ERROR}
        <InlineFeedbackText bind:feedback size={Size.sm} />
      {/if}
    </div>
    <div class="flex items-center">
      <Button
        icon="fullscreen"
        tooltip="Open notes in full screen"
        onclick={openNotesInFullScreen}
      />
      <Button
        icon="history"
        tooltip="History"
        onclick={() => {
          navigation.openResource(Action.HISTORY, AccessMode.PAGE, {
            searchParams: { [AppSearchParam.DATE]: date.toISOString() }
          });
        }}
      />
    </div>
  </div>
  {#if feedback?.type === AlertType.ERROR}
    <div class="px-4">
      <InlineFeedbackText
        bind:feedback
        isAutoDissappear={feedback.message !== noteSaveMessages.retrying}
        size={Size.sm}
      />
    </div>
  {/if}
  <div class="px-1 flex-grow">
    <CalendarNotesPanel {date} {scale} {mdId} />
  </div>
</div>
