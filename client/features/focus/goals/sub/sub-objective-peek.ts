import { getContext, setContext } from "svelte";
import { writable, type Readable } from "svelte/store";

const PEEK_CONTEXT = Symbol("sub-objective-peek");

/**
 * The sub-objective shown in an objective's side panel instead of on its own
 * page. The parent keeps its top bar, tabs and tasks; only the side panel
 * swaps to the peeked sub-objective's summary and tasks.
 */
export type SubObjectivePeek = {
  /** Id of the peeked sub-objective, if any. */
  peekedId: Readable<string | undefined>;
  /** Whether clicks peek now: the page shows its three-column overview. */
  isEnabled: () => boolean;
  /** Peeks `id`, or closes the peek when `id` is already peeked. */
  toggle: (id: string) => void;
  /** Peeks `id`, replacing any peek. */
  peek: (id: string) => void;
  close: () => void;
};

/** Creates the peek for an objective page and shares it with its children. */
export function createSubObjectivePeek(
  isEnabled: () => boolean
): SubObjectivePeek {
  const peekedId = writable<string | undefined>(undefined);
  const peek: SubObjectivePeek = {
    peekedId,
    isEnabled,
    toggle: (id) => peekedId.update((current) => (current === id ? undefined : id)),
    peek: (id) => peekedId.set(id),
    close: () => peekedId.set(undefined)
  };
  setContext(PEEK_CONTEXT, peek);
  return peek;
}

/** The peek of the objective page this component sits in, if any. */
export function getSubObjectivePeek(): SubObjectivePeek | undefined {
  return getContext<SubObjectivePeek | undefined>(PEEK_CONTEXT);
}
