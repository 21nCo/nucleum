import { render, waitFor } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";

import PhosphorIcon from "./PhosphorIcon.svelte";

const bodies: Record<string, string> = {
  "regular:rocket": "<path d=\"rocket-regular\"/>"
};

vi.mock("@21n/ui/elements/avatarPicker/phosphor-icons", () => ({
  loadedPhosphorBody: (name: string, weight: string) => bodies[`${weight}:${name}`],
  loadPhosphorBody: () => new Promise<string | undefined>(() => {})
}));

afterEach(() => {
  document.body.replaceChildren();
});

describe("PhosphorIcon while new icon data loads", () => {
  it("keeps the drawn icon while another weight of it loads", async () => {
    const { container, rerender } = render(PhosphorIcon, { props: { name: "rocket" } });
    await waitFor(() => expect(container.querySelector("path")).not.toBeNull());
    await rerender({ name: "rocket", weight: "fill" });
    expect(container.querySelector("path")?.getAttribute("d")).toBe("rocket-regular");
  });

  it("never draws the previous icon under a new name", async () => {
    const { container, rerender } = render(PhosphorIcon, { props: { name: "rocket" } });
    await waitFor(() => expect(container.querySelector("path")).not.toBeNull());
    await rerender({ name: "acorn" });
    expect(container.querySelector("svg[data-phosphor-icon='acorn'] path")).toBeNull();
  });
});
