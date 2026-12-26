import { cleanup, fireEvent, render } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  datafnRuntime,
  destroyNucleumDatafn
} from "@nucleum/datafn/datafn.store";
import { Resource } from "@nucleum/datafn/resource.enum";
import {
  flushHeldSaves,
  saveNoteMutation
} from "@nucleum/features/memory/node/held-note-saves";
import {
  createDirectServer,
  openDirectDatafn,
  refuseOverRateLimit
} from "../../../../tests/fixtures/direct-datafn";

vi.hoisted(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {}
  })) as unknown as typeof window.matchMedia;
});

import PropertyItem from "./PropertyItem.svelte";

const noteId = "node:note";

let server: ReturnType<typeof createDirectServer>;
let onChange: ReturnType<typeof vi.fn>;

function pass(ms: number) {
  return vi.advanceTimersByTimeAsync(ms);
}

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
  return server.records.get(noteId)?.properties?.["property:one"];
}

beforeEach(async () => {
  server = createDirectServer();
  await openDirectDatafn();
  server.requests.length = 0;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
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

afterEach(async () => {
  server.intercept = undefined;
  cleanup();
  await pass(60_000);
  vi.useRealTimers();
  await destroyNucleumDatafn();
  vi.unstubAllGlobals();
});

describe("a property field without offline storage", () => {
  it.each([
    ["text", "Typed"],
    ["number", "42"],
    ["email", "someone@example.com"],
    ["url", "https://example.com"]
  ])("sends a typed %s at once when the field is left", async (type, text) => {
    const field = renderField(type, null);
    await field.type(text);
    await pass(100);
    expect(server.mutations()).toHaveLength(0);

    field.input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    await pass(0);

    expect(server.mutations()).toHaveLength(1);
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

  it("has the browser ask before the page closes from the first keystroke", async () => {
    const field = renderField();
    await field.type("T");
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
  });

  it("holds one save while the typing goes on", async () => {
    const field = renderField();
    for (const text of ["h", "he", "hel", "hell", "hello"]) {
      await field.type(text);
      await pass(200);
    }
    await pass(1_500);

    expect(server.mutations()).toHaveLength(1);
    expect(savedValue()).toBe("hello");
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
    await field.store("hello");
    expect(field.input.value).toBe("hello world");
    await field.store("hello world");
    expect(savedValue()).toBe("hello world");
  });

  it("keeps the typed text while its save is refused, also once left", async () => {
    server.intercept = ({ endpoint }) =>
      endpoint === "mutation" ? refuseOverRateLimit(5) : undefined;
    const field = renderField();
    await field.type("hello");
    await pass(1_500);
    field.input.blur();
    await field.store("Older");

    expect(field.input.value).toBe("hello");
  });

  it("shows the unsaved text when the field is opened again", async () => {
    server.intercept = ({ endpoint }) =>
      endpoint === "mutation" ? refuseOverRateLimit(5) : undefined;
    const field = renderField();
    await field.type("hello");
    await pass(1_500);
    field.view.unmount();

    expect(renderField().input.value).toBe("hello");
  });

  it("shows a change from elsewhere once the field is left and saved", async () => {
    const field = renderField();
    await field.type("hello");
    field.input.blur();
    await pass(1_500);
    await field.store("From another device");

    expect(field.input.value).toBe("From another device");
  });
});

describe("a property field with offline storage", () => {
  it("keeps its own delay", async () => {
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
