import { fireEvent, render, waitFor } from "@testing-library/svelte";
import { get } from "svelte/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import { navigatorSearch } from "@nucleum/shell/navigator/navigator-search";
import NavigatorSearchInput from "./NavigatorSearchInput.svelte";

vi.mock("@21n/ui/actions/popover.action", () => ({
  popover: () => ({ update: () => undefined, destroy: () => undefined }),
  tooltip: () => ({ update: () => undefined, destroy: () => undefined })
}));
vi.mock("@nucleum/shell/navigation/navigation", () => ({
  navigation: { toggleSearchParam: vi.fn() }
}));

async function renderFocusedInput() {
  const { getByRole } = render(NavigatorSearchInput);
  const input = getByRole("textbox", { name: "Search the navigator" });
  await waitFor(() => expect(document.activeElement).toBe(input));
  return input;
}

describe("NavigatorSearchInput", () => {
  afterEach(() => navigatorSearch.reset());

  it("takes focus when shown and writes the shared query", async () => {
    const input = await renderFocusedInput();
    await fireEvent.input(input, { target: { value: "plan" } });
    expect(get(navigatorSearch.query)).toBe("plan");
  });

  it("is a standalone field whose native events reach its ancestors", async () => {
    const input = await renderFocusedInput();
    expect(input.closest("button")).toBeNull();
    const seen: string[] = [];
    const types = ["keyup", "input", "change", "paste"];
    const record = (event: Event) => seen.push(event.type);
    types.forEach((type) => document.body.addEventListener(type, record));
    await fireEvent.keyUp(input, { key: "a" });
    await fireEvent.input(input, { target: { value: "a" } });
    await fireEvent.change(input);
    await fireEvent.paste(input);
    types.forEach((type) => document.body.removeEventListener(type, record));
    expect(seen).toEqual(types);
  });

  it("keeps focus after Escape, so a second Escape reaches the navigator", async () => {
    const onKey = vi.fn((_event: KeyboardEvent) => true);
    const release = navigatorSearch.handleKeys(onKey);
    const input = await renderFocusedInput();
    for (let press = 0; press < 2; press += 1) {
      await fireEvent.keyDown(input, { key: "Escape" });
      await fireEvent.keyUp(input, { key: "Escape" });
      expect(document.activeElement).toBe(input);
    }
    expect(onKey).toHaveBeenCalledTimes(2);
    release();
  });

  it("stops only the keys the navigator handled", async () => {
    const release = navigatorSearch.handleKeys((event) => event.key === "Enter");
    const input = await renderFocusedInput();
    const onWindowKey = vi.fn();
    window.addEventListener("keydown", onWindowKey);
    await fireEvent.keyDown(input, { key: "Enter" });
    expect(onWindowKey).not.toHaveBeenCalled();
    await fireEvent.keyDown(input, { key: "a" });
    expect(onWindowKey).toHaveBeenCalledOnce();
    window.removeEventListener("keydown", onWindowKey);
    release();
  });
});
