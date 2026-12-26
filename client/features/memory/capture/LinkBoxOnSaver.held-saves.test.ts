import "@tests/fixtures/match-media";
import { cleanup, fireEvent, render } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import { datafnRuntime } from "@nucleum/datafn/datafn.store";
import {
  isAskedBeforeLeaving,
  pass,
  useDirectDatafn
} from "../../../../tests/fixtures/direct-datafn";

type LinkItemsProps = { onPropertyChange: (event: CustomEvent) => void };

const linkItems = vi.hoisted(() => ({ props: undefined as unknown }));

vi.mock("@nucleum/features/memory/common/linkbox/LinkSearch.svelte", () => ({
  default: () => {}
}));
vi.mock("@nucleum/features/memory/common/linkbox/LinkItems.svelte", () => ({
  default: (_anchor: unknown, props: unknown) => {
    linkItems.props = props;
  }
}));

import PropertyItem from "@nucleum/features/collections/properties/PropertyItem.svelte";
import LinkBoxOnSaver from "./LinkBoxOnSaver.svelte";

const noteId = "node:saved";
const collectionId = "collection:one";
const propertyId = "property:one";

let saver: ReturnType<typeof render>;
let input: HTMLInputElement;

const test = useDirectDatafn(async (server) => {
  server.records.set(noteId, { id: noteId, collections: [collectionId] });
  saver = render(LinkBoxOnSaver, { props: { savedNodeId: noteId as never } });
  await vi.waitFor(() => expect(linkItems.props).toBeDefined());
  const field = render(PropertyItem, {
    props: {
      property: { id: propertyId, label: "Field", type: "text" } as never,
      onChange: ({ detail }: CustomEvent) =>
        (linkItems.props as LinkItemsProps).onPropertyChange(
          new CustomEvent("propertyChange", {
            detail: { id: propertyId, value: detail, collectionId }
          })
        )
    }
  });
  input = field.container.querySelector("input")!;
});

afterEach(() => {
  cleanup();
  linkItems.props = undefined;
});

const savedValue = () => test.server.records.get(noteId)?.properties?.[propertyId];

async function type(text: string) {
  input.focus();
  for (let length = 1; length <= text.length; length++) {
    await fireEvent.input(input, { target: { value: text.slice(0, length) } });
    await pass(100);
  }
}

describe("a property of a note just saved from a paste or share", () => {
  it("holds the typing, and calls only its last text saved once confirmed", async () => {
    const confirm = test.server.holdNextSave();
    await type("Older");
    expect(test.server.mutations()).toHaveLength(0);
    expect(isAskedBeforeLeaving()).toBe(true);
    expect(saver.container.textContent).toContain("Saving property...");
    await pass(1_500);
    await type("Newer");
    confirm();
    await pass(0);

    expect(savedValue()).toBe("Older");
    expect(saver.container.textContent).not.toContain("Property saved.");
    await pass(1_500);
    expect(test.server.mutations()).toHaveLength(2);
    expect(savedValue()).toBe("Newer");
    expect(saver.container.textContent).toContain("Property saved.");
    expect(isAskedBeforeLeaving()).toBe(false);
  });

  it("keeps one delay of 1.5 seconds with offline storage", async () => {
    datafnRuntime.update((runtime) => runtime && { ...runtime, mode: "sync" });
    await type("Typed");
    expect(test.server.mutations()).toHaveLength(0);
    await pass(1_400);

    expect(test.server.mutations()).toHaveLength(1);
    expect(savedValue()).toBe("Typed");
  });
});
