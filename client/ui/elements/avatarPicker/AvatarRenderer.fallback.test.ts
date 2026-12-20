import { render, waitFor } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";

import AvatarRenderer from "./AvatarRenderer.svelte";
import { AvatarType } from "./avatar.type";

vi.mock("@21n/ui/elements/avatarPicker/phosphor-icons", () => ({
  loadedPhosphorBody: () => undefined,
  loadPhosphorBody: () => Promise.reject(new Error("offline"))
}));

afterEach(() => {
  document.body.replaceChildren();
});

describe("AvatarRenderer when Phosphor icon data cannot load", () => {
  it("draws the stored Material code and hides the empty icon", async () => {
    const { container } = render(AvatarRenderer, {
      props: {
        avatar: { type: AvatarType.ICON, set: "ph", name: "rocket", code: "&#XEBA5", isFilled: false }
      }
    });
    await waitFor(() =>
      expect(container.querySelector(".material-symbols-rounded")?.textContent?.trim()).toBe(
        String.fromCodePoint(0xeba5)
      )
    );
    expect(container.querySelector("svg[data-phosphor-icon='rocket']")?.classList.contains("hidden")).toBe(true);
  });

  it("leaves a pick with no Material code as an empty icon", async () => {
    const { container } = render(AvatarRenderer, {
      props: {
        avatar: { type: AvatarType.ICON, set: "ph", name: "acorn", code: null, isFilled: false }
      }
    });
    await waitFor(() =>
      expect(container.querySelector("svg[data-phosphor-icon='acorn']")).not.toBeNull()
    );
    expect(container.querySelector(".material-symbols-rounded")).toBeNull();
  });
});
