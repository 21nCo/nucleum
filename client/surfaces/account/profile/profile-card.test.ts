import { fireEvent, render, screen } from "@testing-library/svelte";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const { writable } = require("svelte/store") as typeof import("svelte/store");
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined
    })
  });
  return { account: writable<Record<string, unknown>>({}) };
});

vi.mock("@nucleum/client/runtime/account/account.store", () => ({
  default: mocks.account
}));
vi.mock("@nucleum/surfaces/account/account-session", () => ({
  accountSession: { signOut: vi.fn() }
}));

import { UserDataMode } from "@nucleum/client/runtime/account/account.type";
import ProfileCPSection from "./ProfileCPSection.svelte";
import ProfilePicture from "./ProfilePicture.svelte";

beforeEach(() => {
  mocks.account.set({
    dataMode: UserDataMode.CLOUD,
    userInfo: { nickName: "Fake User", email: "fake@example.test" }
  });
});

describe("signed-in profile card", () => {
  it("is one button that the avatar and chevron share", async () => {
    const onclick = vi.fn();
    render(ProfileCPSection, { props: { onclick } });

    const card = screen.getByRole("button", { name: /Fake User/ });
    expect(screen.getAllByRole("button")).toEqual([card]);
    expect(card.querySelector("button, a, input, [tabindex]")).toBeNull();

    const decorations = card.querySelectorAll("[aria-hidden=true]");
    const avatar = screen.getByText("FA");
    const chevron = decorations[decorations.length - 1];
    expect(avatar.closest("[aria-hidden=true]")).not.toBeNull();
    expect(chevron.contains(avatar)).toBe(false);
    await fireEvent.click(avatar);
    await fireEvent.click(chevron);
    expect(onclick).toHaveBeenCalledTimes(2);
  });

  it("keeps Space from shortcuts outside the card and lets other keys through", async () => {
    render(ProfileCPSection, { props: { onclick: vi.fn() } });
    const card = screen.getByTestId("account-profile-section");
    const onKeydown = vi.fn();
    window.addEventListener("keydown", onKeydown);

    await fireEvent.keyDown(card, { key: " " });
    expect(onKeydown).not.toHaveBeenCalled();
    await fireEvent.keyDown(card, { key: "k", metaKey: true });
    expect(onKeydown).toHaveBeenCalledTimes(1);

    window.removeEventListener("keydown", onKeydown);
  });
});

describe("profile picture outside the card", () => {
  it("stays a button that runs its action", async () => {
    const onclick = vi.fn();
    render(ProfilePicture, {
      props: { context: "mobile-topbar", onclick }
    });

    await fireEvent.click(screen.getByRole("button"));

    expect(onclick).toHaveBeenCalledTimes(1);
  });
});
