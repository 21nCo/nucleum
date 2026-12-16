import type * as G6 from "@antv/g6";

/** Runs the first render after G6 loads, and disposes the graph on unmount. */
export function mountG6Graph(
  render: (module: typeof G6) => void | Promise<void>,
  onError: ((error: unknown) => void) | undefined,
  dispose: () => void
) {
  let mounted = true;
  import("@antv/g6")
    .then((module) => {
      if (mounted) return render(module);
    })
    .catch((error) => {
      if (mounted) onError?.(error);
    });
  return () => {
    mounted = false;
    dispose();
  };
}

/** Reports a render failure only while its instance still owns the graph. */
export async function renderG6Graph(
  graph: G6.Graph,
  isCurrent: () => boolean,
  onError: ((error: unknown) => void) | undefined
) {
  try {
    await graph.render();
  } catch (error) {
    if (isCurrent()) onError?.(error);
  }
}

/** Keeps both graph surfaces on the same retry and reload policy. */
export function createGraphLoadState() {
  let isFailed = $state(false);
  let attempt = $state(0);
  return {
    get isFailed() {
      return isFailed;
    },
    get attempt() {
      return attempt;
    },
    fail() {
      isFailed = true;
    },
    reset() {
      isFailed = false;
      attempt = 0;
    },
    retry() {
      if (attempt > 0) {
        window.location.reload();
        return;
      }
      isFailed = false;
      attempt += 1;
    }
  };
}
