import { appEvents } from "@nucleum/shared-state/events/app-events.store";

import { writable } from "svelte/store";
import {
  AlertType,
  type Toast,
  type InlineToast
} from "@nucleum/shared-state/notifications/notification.type";
import type { ConfirmationNotification } from "./confirmation.type";

import { GlobalEvent } from "@nucleum/shared-state/events/event.enum";

import { logger } from "@nucleum/client/runtime/logging/logger";
import { generateSimpleRandomId } from "@21n/shared-utils/crypto.utils";
import { ErrorMessage } from "@nucleum/shared-state/notifications/error.enum";
import { dispatchCustomEvent } from "@21n/shared-utils/dom-events";

export const toastDefaultDuration = 3500;
export const toasts = initToastStore();

type ToastTimer = {
  handle: ReturnType<typeof setTimeout> | undefined;
  deadline: number;
  remaining: number;
};

function initToastStore() {
  const timers = new Map<string, ToastTimer>();
  const { subscribe, set, update } = writable<Toast[]>([]);

  const remove = (id: string) => {
    const timer = timers.get(id);
    if (timer) clearTimeout(timer.handle);
    timers.delete(id);
    update((n: Toast[]) => n.filter((x) => x.id !== id));
  };

  const schedule = (id: string, duration: number) => {
    const existing = timers.get(id);
    if (existing) clearTimeout(existing.handle);
    timers.set(id, {
      handle: setTimeout(() => remove(id), duration),
      deadline: Date.now() + duration,
      remaining: duration
    });
  };

  const clearTimers = () => {
    for (const timer of timers.values()) clearTimeout(timer.handle);
    timers.clear();
  };

  /**
   * Triggers a toast notification
   * @param event Toast event with message and type
   */
  const trigger = (event: Toast) => {
    logger.log({ at: "toast", event });
    let isAlreadyPresent = false;
    let dropped: Toast | undefined;
    update((n: Toast[]) => {
      isAlreadyPresent = n.some((x) => x.id === event.id);
      if (isAlreadyPresent) return n;
      if (n.length > 3) dropped = n.shift();
      n.push(event);
      return n;
    });
    if (dropped) {
      clearTimeout(timers.get(dropped.id)?.handle);
      timers.delete(dropped.id);
    }
    if (
      isAlreadyPresent ||
      event.isPersistent ||
      event.type === AlertType.PROGRESS
    )
      return;
    schedule(event.id, toastDefaultDuration);
  };

  /**
   * Stops the auto-dismiss countdown of the given toasts, for example while
   * the pointer rests on them, keeping the time each one has left.
   */
  const pause = (ids: string[]) => {
    const now = Date.now();
    for (const id of ids) {
      const timer = timers.get(id);
      if (timer?.handle === undefined) continue;
      clearTimeout(timer.handle);
      timer.handle = undefined;
      timer.remaining = Math.max(timer.deadline - now, 0);
    }
  };

  /** Restarts the countdown of paused toasts with the time they had left. */
  const resume = (ids: string[]) => {
    for (const id of ids) {
      const timer = timers.get(id);
      if (!timer || timer.handle !== undefined) continue;
      schedule(id, timer.remaining);
    }
  };
  const setProgress = (progress: number) => {
    update((n: Toast[]) => {
      const toast = n.find((x) => x.type === AlertType.PROGRESS);
      if (toast) {
        toast.progress = progress;
      }
      return n;
    });
  };

  const closeProgress = (id: string) => {
    update((n: Toast[]) => {
      return n.filter((x) => x.id !== id);
    });
  };

  return {
    subscribe,
    set: (m: Toast[]) => {
      set(m);
    },
    reset: () => {
      clearTimers();
      update(() => {
        return [];
      });
    },
    success: (
      message: string,
      params?: {
        title?: string;
        closeProgressId?: string;
      }
    ) => {
      if (params?.closeProgressId) {
        closeProgress(params.closeProgressId);
      }
      const id = generateSimpleRandomId();
      trigger({
        title: params?.title,
        message,
        type: AlertType.SUCCESS,
        id
      });
      return id;
    },
    error: (
      message?: string | ErrorMessage,
      params?: {
        title?: string;
        closeProgressId?: string;
      }
    ) => {
      if (params?.closeProgressId) {
        closeProgress(params.closeProgressId);
      }
      if (!message) {
        message = ErrorMessage.DEFAULT;
      }
      const id = generateSimpleRandomId();
      trigger({ title: params?.title, message, type: AlertType.ERROR, id });
      return id;
    },
    showProgress: (id: string, message: string) => {
      trigger({ message, type: AlertType.PROGRESS, id });
      return id;
    },
    closeProgress,
    setProgress,
    /** Removes one toast the user dismissed and clears its timer. */
    dismiss: (id: string) => {
      remove(id);
    },
    pause,
    resume,
    trigger: trigger
  };
}

export const confirmationNotification = initConfirmationStore();

function initConfirmationStore() {
  const { subscribe, set, update } = writable<
    ConfirmationNotification | undefined
  >(undefined);
  return {
    subscribe,
    set: (m: any) => {
      set(m);
    },
    reset: () => {
      setTimeout(() => {
        update(() => {
          return undefined;
        });
      }, 100);
      appEvents.nav("confirmation");
    },
    notify: (event: ConfirmationNotification) => {
      update(() => {
        return { ...event };
      });
    }
  };
}
export const fullPageLoadingScreen = initFullPageLoadingScreen();

function initFullPageLoadingScreen() {
  const { subscribe, set, update } = writable<{
    isShow: boolean;
    text: string;
  }>({ isShow: false, text: "loading..." });
  return {
    subscribe,
    set: (m: any) => {
      set(m);
    },
    reset: () => {
      update(() => {
        return { isShow: false, text: "loading..." };
      });
    },
    show: (text: string) => {
      update(() => {
        return { isShow: true, text };
      });
    },
    hide: () => {
      update(() => {
        return { isShow: false, text: "loading..." };
      });
    }
  };
}

export const inlineToasts = initInlineToastStore();

function initInlineToastStore() {
  const { subscribe, set, update } = writable<InlineToast[]>([]);

  const trigger = (toast: InlineToast) => {
    logger.log({ at: "inlineToast", toast });

    update((toasts: InlineToast[]) => {
      const filtered = toasts.filter((t) => t.id !== toast.id);
      return [...filtered, toast];
    });

    if (typeof window !== "undefined") {
      dispatchCustomEvent(GlobalEvent.INLINE_TOAST, toast);
    }
  };

  const remove = (id: string) => {
    update((toasts: InlineToast[]) => {
      return toasts.filter((t) => t.id !== id);
    });
  };

  return {
    subscribe,
    set,
    trigger,
    remove,
    success: (params: Omit<InlineToast, "type">) => {
      trigger({
        ...params,
        type: AlertType.SUCCESS
      });
    },

    error: (params: Omit<InlineToast, "type">) => {
      trigger({
        ...params,
        type: AlertType.ERROR
      });
    },

    info: (params: Omit<InlineToast, "type">) => {
      trigger({
        ...params,
        type: AlertType.INFO
      });
    }
  };
}
