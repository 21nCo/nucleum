import "@tests/fixtures/match-media";
import { cleanup, fireEvent, render } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { datafnRuntime, destroyNucleumDatafn } from "@nucleum/datafn/datafn.store";
import { Resource } from "@nucleum/datafn/resource.enum";
import {
  flushHeldSaves,
  saveNoteMutation
} from "@nucleum/features/memory/node/held-note-saves";
import {
  isAskedBeforeLeaving,
  openDirectDatafn,
  pass,
  useDirectDatafn
} from "../../../../tests/fixtures/direct-datafn";

import PropertyItem from "./PropertyItem.svelte";

const noteId = "node:note";

const test = useDirectDatafn();
afterEach(cleanup);
let onChange: ReturnType<typeof vi.fn>;

function renderField(type = "text", value: unknown = "Old") {
  const props = {
    value,
    property: { id: "property:one", label: "Field", type },
    item: { id: noteId },
    onChange
  };
  const view = render(PropertyItem, { props: props as never });
  const input = view.container.querySelector("input")!;
  return {
    view,
    input,
    type: async (text: string) => {
      input.focus();
      input.value = text;
      await fireEvent.input(input);
    },
    /** What the note's own read of the property brings back. */
    store: (stored: unknown) => view.rerender({ value: stored } as never)
  };
}

function savedValue() {
  return test.server.records.get(noteId)?.properties?.["property:one"];
}

beforeEach(() => {
  onChange = vi.fn((event: CustomEvent) => {
    void saveNoteMutation(Resource.node, {
      operation: "relate",
      id: noteId,
      relations: {
        propertyValues: [{ $ref: "property:one", value: event.detail }]
      },
      debounceMs: 1_500
    });
  });
});

describe("a property field", () => {
  it.each([
    ["text", "Typed"],
    ["number", "42"],
    ["email", "someone@example.com"],
    ["url", "https://example.com"]
  ])("sends a typed %s at once when the field is left", async (type, text) => {
    const field = renderField(type, null);
    await field.type(text);
    expect(isAskedBeforeLeaving()).toBe(true);
    await pass(100);
    expect(test.server.mutations()).toHaveLength(0);

    field.input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    await pass(0);
    expect(test.server.mutations()).toHaveLength(1);
    expect(String(savedValue())).toBe(text);
  });

  it.each([
    ["its note closes", (field: ReturnType<typeof renderField>) => field.view.unmount()],
    ["the route changes", () => flushHeldSaves()],
    ["the page closes", () => window.dispatchEvent(new Event("pagehide"))]
  ])("sends the typed text at once when %s", async (_name, leave) => {
    const field = renderField();
    await field.type("Typed");
    leave(field);
    await pass(0);
    expect(savedValue()).toBe("Typed");
    window.dispatchEvent(new Event("pageshow"));
  });

  it("holds one save while the typing goes on, then follows changes from elsewhere", async () => {
    const field = renderField();
    for (const text of ["h", "he", "hel", "hell", "hello"]) {
      await field.type(text);
      await pass(200);
    }
    await pass(1_500);
    expect(test.server.mutations()).toHaveLength(1);
    expect(savedValue()).toBe("hello");
    field.input.blur();
    await field.store("From another device");
    expect(field.input.value).toBe("From another device");
  });

  it("keeps newer typing while an older save is confirmed", async () => {
    const field = renderField();
    await field.type("hello");
    await pass(1_500);
    expect(savedValue()).toBe("hello");
    await field.type("hello world");
    await field.store("hello");
    expect(field.input.value).toBe("hello world");
    await pass(1_500);
    await field.store("Old");
    expect(field.input.value).toBe("hello world");
    expect(savedValue()).toBe("hello world");
  });

  it("keeps the typed text while its save is refused, also when opened again", async () => {
    test.server.refuseForNow();
    const field = renderField();
    await field.type("hello");
    await pass(1_500);
    field.input.blur();
    await field.store("Older");
    expect(field.input.value).toBe("hello");

    field.view.unmount();
    expect(renderField().input.value).toBe("hello");
  });

  it("is saved over its own earlier text after signing out and in again", async () => {
    const field = renderField("text", undefined);
    await field.type("First");
    await pass(1_500);
    await field.view.rerender({ value: undefined, item: { id: noteId } } as never);
    test.server.refuseForNow();
    await field.type("First and later");
    await pass(1_500);
    await destroyNucleumDatafn();
    test.server.intercept = undefined;
    await openDirectDatafn();
    await pass(10);
    expect(savedValue()).toBe("First and later");
    expect(isAskedBeforeLeaving()).toBe(false);
  });

  it("keeps its own delay with offline storage", async () => {
    datafnRuntime.update((runtime) => runtime && { ...runtime, mode: "sync" });
    onChange = vi.fn();
    const field = renderField();
    await field.type("Typed");
    await pass(1_400);
    expect(onChange).not.toHaveBeenCalled();
    await pass(100);
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});
