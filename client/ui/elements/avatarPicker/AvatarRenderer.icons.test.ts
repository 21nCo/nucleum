import { render, waitFor } from "@testing-library/svelte";
import { tick } from "svelte";
import { afterEach, describe, expect, it } from "vitest";

import AvatarRenderer from "./AvatarRenderer.svelte";
import { AvatarType } from "./avatar.type";
import { MATERIAL_SYMBOLS_FONT_URL } from "./material-symbols-font";

function materialFontLinks() {
  return document.head.querySelectorAll(`link[href="${MATERIAL_SYMBOLS_FONT_URL}"]`);
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("AvatarRenderer with icon avatars", () => {
  it("draws a Phosphor pick in the chosen weight and colour", async () => {
    const { container } = render(AvatarRenderer, {
      props: {
        avatar: {
          type: AvatarType.ICON,
          set: "ph",
          name: "rocket",
          isFilled: true,
          color: "#FF6F61"
        }
      }
    });
    const svg = container.querySelector("svg[data-phosphor-icon='rocket']");
    expect(svg).not.toBeNull();
    await waitFor(() => expect(svg?.querySelector("path")).not.toBeNull());
    expect((svg?.parentElement as HTMLElement).style.color).toBe("rgb(255, 111, 97)");
  });

  it("draws a mapped legacy Material icon with Phosphor and no font", async () => {
    const before = materialFontLinks().length;
    const { container } = render(AvatarRenderer, {
      props: { avatar: { type: AvatarType.ICON, isFilled: false, code: "&#XEA19" } }
    });
    const svg = container.querySelector("svg[data-phosphor-icon='book-open']");
    expect(svg).not.toBeNull();
    await waitFor(() => expect(svg?.querySelector("path")).not.toBeNull());
    expect(container.textContent?.trim()).toBe("");
    expect(materialFontLinks().length).toBe(before);
  });

  it("draws an unknown Phosphor name as an empty icon, and a conflicting code as Material text", async () => {
    const { container } = render(AvatarRenderer, {
      props: {
        avatar: { type: AvatarType.ICON, set: "ph", name: "not-an-icon", code: null, isFilled: false }
      }
    });
    await waitFor(() =>
      expect(container.querySelector("[data-phosphor-icon]")).not.toBeNull()
    );
    const fallback = render(AvatarRenderer, {
      props: {
        avatar: { type: AvatarType.ICON, set: "ph", name: "not-an-icon", code: "&#XE56B", isFilled: false }
      }
    });
    await waitFor(() =>
      expect(fallback.container.textContent?.trim()).toBe(String.fromCodePoint(0xE56B))
    );
  });

  it("loads the Material font once for an unmapped legacy icon", async () => {
    const first = render(AvatarRenderer, {
      props: { avatar: { type: AvatarType.ICON, isFilled: true, code: "&#XE56B" } }
    });
    render(AvatarRenderer, {
      props: { avatar: { type: AvatarType.ICON, isFilled: false, code: "zoom_out_map" } }
    });
    expect(first.container.textContent?.trim()).toBe(String.fromCodePoint(0xE56B));
    await waitFor(() => expect(materialFontLinks().length).toBe(1));
  });

  it("adds no stylesheet for emoji avatars, whose font the host already loads", async () => {
    const before = document.head.querySelectorAll("link").length;
    for (let index = 0; index < 20; index++) {
      render(AvatarRenderer, {
        props: { avatar: { type: AvatarType.EMOJI, code: "&#X1F600" } }
      });
    }
    await tick();
    expect(document.head.querySelectorAll("link").length).toBe(before);
  });
});
