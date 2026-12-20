import { render, waitFor } from "@testing-library/svelte";
import { afterEach, describe, expect, it } from "vitest";

import AvatarRenderer from "./AvatarRenderer.svelte";
import { avatarEmojiText, avatarIconText } from "./avatar-code";
import { AvatarType } from "./avatar.type";
import { MATERIAL_SYMBOLS_FONT_URL } from "./material-symbols-font";

const markup = '<img src="x" onerror="window.__avatarProbe=1">';

function materialFontLinks() {
  return document.head.querySelectorAll(`link[href="${MATERIAL_SYMBOLS_FONT_URL}"]`);
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("AvatarRenderer with a stored avatar code", () => {
  it("renders an emoji code that contains markup as text", () => {
    const { container } = render(AvatarRenderer, {
      props: { avatar: { type: AvatarType.EMOJI, code: markup } }
    });
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent?.trim()).toBe(markup);
  });

  it("renders nothing for an icon code that is not a ligature or character reference", () => {
    const { container } = render(AvatarRenderer, {
      props: { avatar: { type: AvatarType.ICON, isFilled: true, code: markup } }
    });
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent?.trim()).toBe("");
  });

  it("still renders the emoji character references the picker stores", () => {
    const emoji = render(AvatarRenderer, {
      props: { avatar: { type: AvatarType.EMOJI, code: "&#X2764&#XFE0F&#X200D&#X1F525" } }
    });
    expect(emoji.container.textContent?.trim()).toBe("❤️‍\u{1F525}");
  });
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
      props: { avatar: { type: AvatarType.ICON, isFilled: false, code: "&#XE88E" } }
    });
    const svg = container.querySelector("svg[data-phosphor-icon='info']");
    expect(svg).not.toBeNull();
    await waitFor(() => expect(svg?.querySelector("path")).not.toBeNull());
    expect(container.textContent?.trim()).toBe("");
    expect(materialFontLinks().length).toBe(before);
  });

  it("loads the Material font once for an unmapped legacy icon", async () => {
    const first = render(AvatarRenderer, {
      props: { avatar: { type: AvatarType.ICON, isFilled: true, code: "&#XE56B" } }
    });
    render(AvatarRenderer, {
      props: { avatar: { type: AvatarType.ICON, isFilled: false, code: "zoom_out_map" } }
    });
    expect(first.container.textContent?.trim()).toBe("");
    await waitFor(() => expect(materialFontLinks().length).toBe(1));
  });
});

describe("avatar code text", () => {
  it("accepts icon ligature names and character references only", () => {
    expect(avatarIconText("zoom_out_map")).toBe("zoom_out_map");
    expect(avatarIconText("&#XE88E;")).toBe("");
    expect(avatarIconText("&#59534")).toBe("");
    expect(avatarIconText("Info")).toBe("");
    expect(avatarIconText("&#XE88E<b>")).toBe("");
    expect(avatarIconText(undefined)).toBe("");
  });

  it("drops references to invalid code points", () => {
    expect(avatarEmojiText("&#XD800;z&#X110000;")).toBe("z");
    expect(avatarEmojiText("&#0")).toBe("");
    expect(avatarEmojiText(42)).toBe("");
  });
});
