import { fireEvent, render, screen } from "@testing-library/svelte";
import { tick } from "svelte";
import { get } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Orientation } from "@21n/ui/elements/direction.enum";
import { keepPickedTypeface } from "@nucleum/shell/layers/themeLayer/font-loader";
import { showDeviceFonts } from "./device-fonts";
import TypefaceSelector from "./TypefaceSelector.svelte";
import account from "@nucleum/client/runtime/account/account.store";
import { UserDataMode, UserSessionType } from "@nucleum/client/runtime/account/account.type";
import appearance from "@nucleum/shared-state/appearance/appearance.store";
import type { TypefacePreference } from "@nucleum/shared-state/appearance/appearance.type";

vi.mock("@nucleum/shell/layers/themeLayer/font-loader", () => ({
  keepPickedTypeface: vi.fn(),
  requestTypeface: vi.fn()
}));

const deviceFont = "Example Serif";

function signIn(userId?: string) {
  account.set({
    userId,
    dataMode: userId ? UserDataMode.CLOUD : UserDataMode.NONE,
    sessionType: userId ? UserSessionType.RETURNING : UserSessionType.UNDETERMINED
  });
}

function holdPick() {
  let finish!: () => void;
  vi.mocked(keepPickedTypeface).mockReturnValueOnce(new Promise<void>((resolve) => {
    finish = resolve;
  }));
  return finish;
}

function holdWrite() {
  let finish!: (result: { ok: boolean }) => void;
  const promise = new Promise<{ ok: boolean }>((resolve) => { finish = resolve; });
  return { promise, finish };
}

async function openPicker(preference?: TypefacePreference) {
  const onSelect = vi.fn<(event: CustomEvent<string>) => void | Promise<{ ok: boolean }>>();
  const picker = render(TypefaceSelector, {
    value: "Inter",
    label: { label: "Font", orientation: Orientation.Vertical },
    preference,
    onSelect
  });
  onSelect.mockImplementation((event) => { void picker.rerender({ value: event.detail }); });
  await fireEvent.click(screen.getByRole("button", { name: "Font: Inter" }));
  return { confirm: onSelect, rerender: picker.rerender, unmount: picker.unmount };
}

describe("font pick confirmation", () => {
  beforeEach(async () => {
    vi.stubGlobal("isSecureContext", true);
    vi.stubGlobal("queryLocalFonts", vi.fn());
    await showDeviceFonts({ listFamilies: async () => [deviceFont] });
    document.body.innerHTML = '<div id="popovers"></div>';
    vi.resetAllMocks();
    appearance.update((state) => ({ ...state, pendingTypefaces: undefined }));
    signIn("test-user-a");
  });

  afterEach(() => vi.unstubAllGlobals());

  it("keeps the selected row and the label until the cache attempt settles", async () => {
    const finish = holdPick();
    const { confirm } = await openPicker();

    await fireEvent.click(await screen.findByRole("button", { name: "Sora" }));
    expect(confirm).not.toHaveBeenCalled();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Sora" }).disabled).toBe(true);
    expect(screen.getByRole("button", { name: "Font: Inter" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Inter, selected" })).toBeTruthy();

    finish();
    expect(await screen.findByRole("button", { name: "Sora, selected" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Font: Sora" })).toBeTruthy();
    expect(confirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ detail: "Sora" }));
  });

  it.each([
    ["Sora", "is saved", true],
    ["Sora", "has failed", false],
    [deviceFont, "is saved", true],
    [deviceFont, "has failed", false]
  ])("keeps the %s row pending and the old choice marked until the preference %s", async (font, _name, ok) => {
    const { confirm, rerender } = await openPicker();
    const write = holdWrite();
    confirm.mockImplementationOnce((event) => {
      void rerender({ value: event.detail });
      return write.promise;
    });

    await fireEvent.click(await screen.findByRole("button", { name: font }));
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce());
    await tick();
    expect(keepPickedTypeface).toHaveBeenCalledTimes(font === deviceFont ? 0 : 1);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: font }).disabled).toBe(true);
    expect(screen.getByRole("button", { name: "Font: Inter" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Inter, selected" })).toBeTruthy();

    if (!ok) await rerender({ value: "Inter" });
    write.finish({ ok });
    const kept = ok ? font : "Inter";
    await vi.waitFor(() => expect(get(appearance).pendingTypefaces?.typeface).toBeUndefined());
    expect(await screen.findByRole("button", { name: `${kept}, selected` })).toBeTruthy();
    expect(screen.getByRole("button", { name: `Font: ${kept}` })).toBeTruthy();
  });

  it.each(["Lexend", deviceFont])("marks each choice only once it is saved when %s replaces the first pick", async (second) => {
    const { confirm, rerender } = await openPicker();
    const writes = [holdWrite(), holdWrite()];
    for (const { promise } of writes) {
      confirm.mockImplementationOnce((event) => {
        void rerender({ value: event.detail });
        return promise;
      });
    }

    await fireEvent.click(await screen.findByRole("button", { name: "Sora" }));
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    await fireEvent.click(screen.getByRole("button", { name: second }));
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
    await tick();
    expect(screen.getByRole("button", { name: "Font: Inter" })).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: second }).disabled).toBe(true);

    writes[0].finish({ ok: true });
    expect(await screen.findByRole("button", { name: "Sora, selected" })).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: second }).disabled).toBe(true);

    writes[1].finish({ ok: true });
    expect(await screen.findByRole("button", { name: `${second}, selected` })).toBeTruthy();
    expect(screen.getByRole("button", { name: `Font: ${second}` })).toBeTruthy();
  });

  it("stays open with the focus inside when a font name is clicked", async () => {
    const finish = holdPick();
    await openPicker();
    const picker = await screen.findByRole("dialog", { name: "Font choices" });
    const outside = vi.fn();
    document.addEventListener("click", outside);

    try {
      const row = screen.getByRole("button", { name: "Lexend" });
      row.focus();
      await fireEvent.click(screen.getByText("Lexend"));
      expect(outside).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(picker);

      finish();
      const confirmed = await screen.findByRole("button", { name: "Lexend, selected" });
      await vi.waitFor(() => expect(document.activeElement).toBe(confirmed));
      expect(picker.isConnected).toBe(true);
    } finally {
      document.removeEventListener("click", outside);
    }
  });

  it("confirms picks for light and dark independently when switching pickers", async () => {
    const finishLight = holdPick();
    const finishDark = holdPick();
    const light = await openPicker("typeface");
    await fireEvent.click(await screen.findByRole("button", { name: "Sora" }));
    light.unmount();
    light.confirm.mockImplementation(() => undefined);

    const dark = await openPicker("darkTypeface");
    await fireEvent.click(await screen.findByRole("button", { name: "Lexend" }));
    finishDark();
    expect(await screen.findByRole("button", { name: "Lexend, selected" })).toBeTruthy();

    finishLight();
    await vi.waitFor(() => expect(light.confirm).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ detail: "Sora" })
    ));
  });

  it.each([false, true])("gives the latest pick priority when the picker is rebuilt: %s", async (reopen) => {
    const finishSora = holdPick();
    const finishLexend = holdPick();
    const first = await openPicker();

    await fireEvent.click(await screen.findByRole("button", { name: "Sora" }));
    if (reopen) first.unmount();
    const latest = reopen ? await openPicker() : first;
    await fireEvent.click(screen.getByRole("button", { name: "Lexend" }));
    finishLexend();
    expect(await screen.findByRole("button", { name: "Lexend, selected" })).toBeTruthy();
    finishSora();
    await Promise.resolve();
    if (reopen) expect(first.confirm).not.toHaveBeenCalled();
    expect(latest.confirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ detail: "Lexend" }));
  });

  it.each([
    ["another account signs in", ["test-user-b"]],
    ["the session ends and another account signs in", [undefined, "test-user-b"]],
    ["the session ends and the same account signs in", [undefined, "test-user-a"]]
  ])("drops an unconfirmed pick when %s", async (_name, sessions) => {
    const finish = holdPick();
    const { confirm, unmount } = await openPicker();
    await fireEvent.click(await screen.findByRole("button", { name: "Sora" }));
    unmount();
    for (const userId of sessions) signIn(userId);
    expect(get(appearance).pendingTypefaces?.typeface).toBeUndefined();

    finish();
    await vi.mocked(keepPickedTypeface).mock.results[0].value;
    await Promise.resolve();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("confirms a pick after the picker closed and the account was refreshed", async () => {
    const finish = holdPick();
    const { confirm, unmount } = await openPicker();
    confirm.mockImplementation(() => undefined);
    await fireEvent.click(await screen.findByRole("button", { name: "Sora" }));
    unmount();
    account.update((current) => ({ ...current, plan: undefined }));

    finish();
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ detail: "Sora" })
    ));
  });
});
