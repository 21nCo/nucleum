import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within
} from "@testing-library/svelte";
import { get } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import account from "@nucleum/client/runtime/account/account.store";
import {
  UserDataMode,
  UserSessionType
} from "@nucleum/client/runtime/account/account.type";
import { clearStoredCloudAuthState } from "@nucleum/client/runtime/account/auth";
import { logger } from "@nucleum/client/runtime/logging/logger";
import { clientStorage } from "@nucleum/persistence/client-storage";
import { ClientStorageKey } from "@nucleum/persistence/persistence.type";
import { appStore } from "@nucleum/shared-state/app-context/app.store";
import { toasts } from "@nucleum/shared-state/notifications/notification.store";
import Troubleshoot from "./Troubleshoot.svelte";

const REGION = "useast";
const SENT_URL = "https://useast.fake.test/support/diagnostics";
const SESSION_URL = "https://useast.fake.test/auth/session";
const OVER_LIMIT_TEXT = /over the limit of 2,000 characters/;
const fetchMock = vi.fn<typeof fetch>();
const sessionFetch = vi.fn<typeof fetch>();
const writeText = vi.fn<(text: string) => Promise<void>>();
const originalAccount = account.get();
let testAccountIndex = 0;

const accepted = () => Response.json({ ok: true }, { status: 201 });
const refused = (status: number) => () =>
  Response.json({ ok: false }, { status });

function sessionResponse(userId = account.get()?.userId) {
  return Response.json({
    ok: true,
    requestId: "test-session-request",
    data: { session: userId ? { actorId: `user:${userId}` } : null }
  });
}

function useAccount(userId?: string) {
  account.set({
    userId,
    dataMode: userId ? UserDataMode.CLOUD : UserDataMode.LOCAL,
    sessionType: UserSessionType.RETURNING
  });
}

function open() {
  const view = render(Troubleshoot);
  const scope = within(view.container);
  const field = scope.getByPlaceholderText(
    "Add a note (optional)"
  ) as HTMLTextAreaElement;
  return {
    ...view,
    ...scope,
    field,
    sendButton: scope.getByTestId(
      "send-diagnostic-information"
    ) as HTMLButtonElement,
    copyButton: scope.getByTestId("copy-diagnostic-information"),
    type: (value: string) => fireEvent.input(field, { target: { value } })
  };
}

function sentRequest() {
  const [url, init] = fetchMock.mock.calls[0];
  return {
    url,
    init,
    headers: new Headers(init?.headers),
    body: JSON.parse(String(init?.body)) as Record<string, unknown>
  };
}

beforeEach(async () => {
  useAccount(`test-account-${++testAccountIndex}`);
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-01T00:00:00Z") });
  vi.stubEnv("VITE_ACCOUNT_BASE_URL_TEMPLATE", "https://{region}.fake.test");
  vi.stubEnv("VITE_ACCOUNT_COOKIE_PREFIX", "fake");
  document.cookie = "fake.csrf=fake-csrf";
  vi.stubGlobal(
    "fetch",
    (input: Parameters<typeof fetch>[0], init?: RequestInit) =>
      (input === SESSION_URL ? sessionFetch : fetchMock)(input, init)
  );
  fetchMock.mockReset().mockImplementation(async () => accepted());
  sessionFetch.mockReset().mockImplementation(async () => sessionResponse());
  writeText.mockReset().mockResolvedValue();
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText }
  });
  vi.spyOn(toasts, "success").mockReturnValue("fake-toast");
  vi.spyOn(toasts, "error").mockReturnValue("fake-toast");
  vi.spyOn(logger, "error").mockImplementation(() => undefined);
  appStore.setVersion("9.9.9", 99);
  await clearStoredCloudAuthState();
  await clientStorage.set(ClientStorageKey.REGION, REGION);
});

afterEach(async () => {
  cleanup();
  account.set(originalAccount);
  document.cookie = "fake.csrf=; max-age=0";
  await clientStorage.remove(ClientStorageKey.REGION);
  await clientStorage.remove(ClientStorageKey.OFFLINE_MODE);
  await clearStoredCloudAuthState();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("submitted diagnostic drafts", () => {
  const note = "Fake note\n  Keep this line as typed. ";

  function deferResponse() {
    let resolve!: (response: Response) => void;
    fetchMock.mockReturnValue(
      new Promise<Response>((done) => {
        resolve = done;
      })
    );
    return resolve;
  }

  it.each([
    {
      name: "refusal",
      response: refused(403),
      toast: "error" as const,
      value: note
    },
    {
      name: "success",
      response: accepted,
      toast: "success" as const,
      value: ""
    }
  ])("keeps one request across reopening and handles $name while closed", async ({
    response,
    toast,
    value
  }) => {
    const resolve = deferResponse();
    const first = open();
    await first.type(note);
    await fireEvent.click(first.sendButton);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    first.unmount();

    try {
      const reopened = open();
      expect(reopened.field.value).toBe(note);
      expect(reopened.field.disabled).toBe(true);
      expect(reopened.sendButton.disabled).toBe(true);
      await fireEvent.click(reopened.sendButton);
      reopened.unmount();
    } finally {
      resolve(response());
      await waitFor(() => expect(toasts[toast]).toHaveBeenCalledOnce());
    }
    expect(open().field.value).toBe(value);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("recovers a note refused before leaving and forgets it when emptied", async () => {
    fetchMock.mockImplementation(async () => refused(403)());
    const first = open();
    await first.type(note);
    await fireEvent.click(first.sendButton);
    await waitFor(() => expect(toasts.error).toHaveBeenCalledOnce());
    first.unmount();

    const reopened = open();
    expect(reopened.field.value).toBe(note);
    await reopened.type("");
    await reopened.type("Unsent replacement");
    reopened.unmount();
    expect(open().field.value).toBe("");
  });

  it("discards a note that was never submitted", async () => {
    const first = open();
    await first.type(note);
    first.unmount();
    expect(open().field.value).toBe("");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shares one editable note across stacked Troubleshoot windows and retry", async () => {
    const help = open();
    await help.type(note);
    const standalone = open();
    expect(standalone.field.value).toBe(note);

    const edited = `${note}\nEdited from the standalone window.`;
    await standalone.type(edited);
    expect(help.field.value).toBe(edited);
    fetchMock.mockResolvedValueOnce(refused(403)());
    await fireEvent.click(standalone.sendButton);
    await waitFor(() => expect(toasts.error).toHaveBeenCalledOnce());
    standalone.unmount();
    expect(help.field.value).toBe(edited);

    await fireEvent.click(help.sendButton);
    await waitFor(() => expect(toasts.success).toHaveBeenCalledOnce());
    expect(help.field.value).toBe("");
    expect(
      fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).note)
    ).toEqual([edited, edited]);
  });

  it("keeps an unsent note until the last Troubleshoot window closes", async () => {
    const help = open();
    const standalone = open();
    await help.type(note);
    help.unmount();
    expect(standalone.field.value).toBe(note);
    standalone.unmount();
    expect(open().field.value).toBe("");
  });

  it.each(["another account", "no signed-in account"])(
    "isolates a pending draft and a later refusal from %s",
    async (viewer) => {
      const owner = account.get().userId;
      const resolve = deferResponse();
      const first = open();
      await first.type(note);
      await fireEvent.click(first.sendButton);
      await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());

      try {
        useAccount(viewer === "another account" ? `${owner}-other` : undefined);
        await waitFor(() => {
          expect(first.field.value).toBe("");
          expect(first.sendButton.disabled).toBe(false);
        });
        await first.type("New viewer's unsent note");
      } finally {
        resolve(refused(403)());
        await waitFor(() => expect(toasts.error).toHaveBeenCalledOnce());
      }
      expect(first.field.value).toBe("New viewer's unsent note");
      first.unmount();
      const reopened = open();
      expect(reopened.field.value).toBe("");
      useAccount(owner);
      await waitFor(() => expect(reopened.field.value).toBe(note));
    }
  );
});

describe("Send diagnostic information", () => {
  it.each([
    "another cookie session",
    "another bearer session",
    "a signed-out session"
  ])(
    "keeps the note when the tab account differs from %s",
    async (session) => {
      document.cookie = "fake.csrf=fake-csrf";
      if (session === "another bearer session") {
        vi.stubEnv("VITE_NATIVE_EMBED", "true");
        await clientStorage.set(ClientStorageKey.AUTHFN_TOKEN, "fake-token");
      }
      sessionFetch.mockResolvedValueOnce(
        sessionResponse(
          session === "a signed-out session" ? "" : "test-other-account"
        )
      );

      const original = open();
      await original.type("Fake private note");
      await fireEvent.click(original.sendButton);
      await waitFor(() => expect(toasts.error).toHaveBeenCalledOnce());
      expect(sessionFetch).toHaveBeenCalledOnce();
      expect(fetchMock).not.toHaveBeenCalled();
      original.unmount();
      expect(open().field.value).toBe("Fake private note");
    }
  );

  it("withholds a note when the session cookie changes during verification", async () => {
    document.cookie = "fake.csrf=fake-csrf";
    sessionFetch.mockImplementationOnce(async () => {
      document.cookie = "fake.csrf=fake-replacement-csrf";
      return sessionResponse();
    });
    const view = open();
    await view.type("Fake private note");
    await fireEvent.click(view.sendButton);
    await waitFor(() => expect(toasts.error).toHaveBeenCalledOnce());
    expect(fetchMock).not.toHaveBeenCalled();
    expect(view.field.value).toBe("Fake private note");
  });

  it("sends a signed-out note without session credentials", async () => {
    useAccount();
    const view = open();
    await view.type("Fake signed-out note");
    await fireEvent.click(view.sendButton);
    await waitFor(() => expect(toasts.success).toHaveBeenCalledOnce());
    const { init, headers, body } = sentRequest();
    expect(init?.credentials).toBe("omit");
    expect(headers.has("authorization")).toBe(false);
    expect(headers.has("x-authfn-csrf")).toBe(false);
    expect(body.note).toBe("Fake signed-out note");
  });

  it.each(["cookie", "bearer"])(
    "keeps the note when the service refuses a report whose %s session has ended",
    async (session) => {
      if (session === "bearer") {
        vi.stubEnv("VITE_NATIVE_EMBED", "true");
        await clientStorage.set(ClientStorageKey.AUTHFN_TOKEN, "fake-token");
      }
      fetchMock.mockImplementation(async (_url, init) =>
        JSON.parse(String(init?.body)).signedIn === true
          ? refused(403)()
          : accepted()
      );
      const view = open();
      await view.type("Fake private note");
      await fireEvent.click(view.sendButton);
      await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
      await waitFor(() => expect(view.sendButton.disabled).toBe(false));
      expect(toasts.error).toHaveBeenCalledExactlyOnceWith(
        "Unable to send diagnostic information"
      );
      expect(toasts.success).not.toHaveBeenCalled();
      expect(view.field.value).toBe("Fake private note");
      const { init, headers } = sentRequest();
      expect(
        JSON.stringify([[...headers], init?.body])
      ).not.toContain(account.get()?.userId);
    }
  );

  it("does not mark a signed-out report as begun signed in", async () => {
    useAccount();
    await fireEvent.click(open().sendButton);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    expect(sentRequest().body).not.toHaveProperty("signedIn");
  });

  it.each(["no session", "a leftover session"])(
    "sends a local-mode note without asking for a session beside %s",
    async (session) => {
      useAccount();
      if (session === "no session") {
        document.cookie = "fake.csrf=; max-age=0";
      }
      sessionFetch.mockImplementation(async () =>
        sessionResponse(session === "no session" ? "" : "test-other-account")
      );
      const view = open();
      await view.type("Fake local note");
      await fireEvent.click(view.sendButton);
      await waitFor(() => expect(toasts.success).toHaveBeenCalledOnce());
      expect(sessionFetch).not.toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalledOnce();
      const { init, headers } = sentRequest();
      expect(init?.credentials).toBe("omit");
      expect([...headers.keys()]).toEqual(["content-type"]);
      expect(view.field.value).toBe("");
    }
  );

  it.each([
    ["is not known yet", undefined],
    ["has no owner outside local mode", UserDataMode.CLOUD]
  ])("asks for a session while the account %s", async (_name, dataMode) => {
    if (dataMode) {
      account.set({ dataMode, sessionType: UserSessionType.RETURNING });
    } else {
      account.set(undefined as unknown as typeof originalAccount);
    }
    sessionFetch.mockImplementation(async () =>
      sessionResponse("test-other-account")
    );
    const view = open();
    await view.type("Fake early note");
    await fireEvent.click(view.sendButton);
    await waitFor(() => expect(toasts.error).toHaveBeenCalledOnce());
    expect(sessionFetch).toHaveBeenCalledOnce();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(view.field.value).toBe("Fake early note");
  });

  it.each(["signs in", "leaves local mode"])(
    "keeps a local-mode note when the account %s during the send",
    async (change) => {
      useAccount();
      const readStorage = clientStorage.get.bind(clientStorage);
      vi.spyOn(clientStorage, "get").mockImplementation(async (key) => {
        const value = await readStorage(key);
        if (key === ClientStorageKey.REGION) {
          if (change === "signs in") useAccount("test-new-account");
          else account.set({ ...account.get(), dataMode: UserDataMode.CLOUD });
        }
        return value;
      });
      const view = open();
      await view.type("Fake local note");
      await fireEvent.click(view.sendButton);
      await waitFor(() => expect(toasts.error).toHaveBeenCalledOnce());
      expect(sessionFetch).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
      useAccount();
      await waitFor(() => expect(view.field.value).toBe("Fake local note"));
    }
  );

  it("posts the text Copy produces once to the user's region", async () => {
    const { copyButton, sendButton } = open();
    await fireEvent.click(copyButton);
    await waitFor(() => expect(writeText).toHaveBeenCalledOnce());
    await fireEvent.click(sendButton);
    await waitFor(() =>
      expect(toasts.success).toHaveBeenLastCalledWith(
        "Diagnostic information sent"
      )
    );

    expect(fetchMock).toHaveBeenCalledOnce();
    const { url, init, headers, body } = sentRequest();
    expect(url).toBe(SENT_URL);
    expect(init?.method).toBe("POST");
    expect(headers.get("content-type")).toBe("application/json");
    expect(body).toEqual({
      report: writeText.mock.calls[0][0],
      product: expect.stringMatching(/\S/),
      environment: expect.stringMatching(/\S/),
      appVersion: "9.9.9",
      signedIn: true
    });
    expect(toasts.error).not.toHaveBeenCalled();
  });

  it("fills in an unknown environment and version, which the service requires", async () => {
    const { product, env } = get(appStore);
    appStore.initializeProductInformation({ product, env: "" });
    appStore.setVersion("", 0);
    await fireEvent.click(open().sendButton);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    appStore.initializeProductInformation({ product, env });

    expect(sentRequest().body).toMatchObject({
      environment: "unknown",
      appVersion: "unknown"
    });
  });

  it("adds the CSRF token of a cookie session", async () => {
    document.cookie = "fake.csrf=fake-csrf";
    await fireEvent.click(open().sendButton);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());

    const { init, headers } = sentRequest();
    expect(init?.credentials).toBe("include");
    expect(headers.get("x-authfn-csrf")).toBe("fake-csrf");
    expect(headers.has("authorization")).toBe(false);
  });

  it("sends only the token of a bearer session", async () => {
    vi.stubEnv("VITE_NATIVE_EMBED", "true");
    document.cookie = "fake.csrf=fake-csrf";
    await clientStorage.set(ClientStorageKey.AUTHFN_TOKEN, "fake-token");
    await fireEvent.click(open().sendButton);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());

    const { init, headers } = sentRequest();
    expect(init?.credentials).toBe("omit");
    expect(headers.get("authorization")).toBe("Bearer fake-token");
    expect(headers.has("x-authfn-csrf")).toBe(false);
  });

  it.each([
    {
      name: "a refused request",
      respond: refused(403),
      message: "Unable to send diagnostic information"
    },
    {
      name: "too many requests",
      respond: refused(429),
      message: "Too many reports sent. Try again in an hour"
    },
    {
      name: "a network failure",
      respond: () => Promise.reject(new Error("Fake network failure")),
      message: "Unable to send diagnostic information"
    }
  ])("reports $name and keeps the note", async ({ respond, message }) => {
    fetchMock.mockImplementation(async () => respond());
    const { field, sendButton, type } = open();
    await type("Fake note");
    await fireEvent.click(sendButton);
    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith(message));

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(toasts.error).toHaveBeenCalledOnce();
    expect(toasts.success).not.toHaveBeenCalled();
    expect(field.value).toBe("Fake note");
    expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toContain(
      "Fake note"
    );
    await waitFor(() => expect(sendButton.disabled).toBe(false));
  });

  it("rejects redirects before forwarding the report or note", async () => {
    const forwarded = vi.fn();
    fetchMock.mockImplementation(async (_url, init) => {
      if (init?.redirect === "error") throw new TypeError("Redirect rejected");
      forwarded(init?.body);
      return accepted();
    });
    const { field, sendButton, type } = open();
    await type("Fake private note");
    await fireEvent.click(sendButton);

    await waitFor(() =>
      expect(toasts.error).toHaveBeenCalledWith(
        "Unable to send diagnostic information"
      )
    );
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(forwarded).not.toHaveBeenCalled();
    expect(field.value).toBe("Fake private note");
  });

  it.each([
    { name: "a generic success", respond: () => Response.json({ ok: true }) },
    { name: "a refused receipt", respond: refused(201) },
    {
      name: "an HTML page",
      respond: () => new Response("<html></html>", { status: 201 })
    }
  ])("keeps the note after $name without acceptance", async ({ respond }) => {
    fetchMock.mockImplementation(async () => respond());
    const { field, sendButton, type } = open();
    await type("Fake note");
    await fireEvent.click(sendButton);

    await waitFor(() =>
      expect(toasts.error).toHaveBeenCalledWith(
        "Unable to send diagnostic information"
      )
    );
    expect(toasts.success).not.toHaveBeenCalled();
    expect(field.value).toBe("Fake note");
  });

  it.each([
    {
      name: "without a network",
      goOffline: async () => {
        vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
      }
    },
    {
      name: "in offline mode",
      goOffline: () => clientStorage.set(ClientStorageKey.OFFLINE_MODE, "true")
    }
  ])("sends nothing $name and keeps the note", async ({ goOffline }) => {
    await goOffline();
    const { field, sendButton, type } = open();
    await type("Fake note");
    await fireEvent.click(sendButton);
    await waitFor(() =>
      expect(toasts.error).toHaveBeenCalledWith(
        "Unable to send diagnostic information while offline"
      )
    );

    expect(fetchMock).not.toHaveBeenCalled();
    expect(field.value).toBe("Fake note");
  });

  it("keeps the note and sends nothing if offline mode starts during request preparation", async () => {
    const readStorage = clientStorage.get.bind(clientStorage);
    vi.spyOn(clientStorage, "get").mockImplementation(async (key) => {
      const value = await readStorage(key);
      if (key === ClientStorageKey.REGION) {
        await clientStorage.set(ClientStorageKey.OFFLINE_MODE, "true");
      }
      return value;
    });
    const { field, sendButton, type } = open();
    await type("Fake note");
    await fireEvent.click(sendButton);

    await waitFor(() =>
      expect(toasts.error).toHaveBeenCalledWith(
        "Unable to send diagnostic information while offline"
      )
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(field.value).toBe("Fake note");
  });

  it("does nothing on a second click while sending", async () => {
    let finish: (response: Response) => void = () => {};
    fetchMock.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    const { field, sendButton } = open();
    sendButton.click();
    sendButton.click();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    expect(sendButton.disabled).toBe(true);
    expect(field.disabled).toBe(true);
    await fireEvent.click(sendButton);

    finish(accepted());
    await waitFor(() => expect(sendButton.disabled).toBe(false));
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(toasts.success).toHaveBeenCalledOnce();
  });
});

describe("the note", () => {
  it("is inside a subtree excluded from session replay", () => {
    expect(open().field.closest(".ph-no-capture")).not.toBeNull();
  });

  it("is sent exactly as typed, and cleared after success", async () => {
    const note = "  First line\n\nReach me at someone@example.test  ";
    const { field, sendButton, type } = open();
    await type(note);
    await fireEvent.click(sendButton);
    await waitFor(() => expect(toasts.success).toHaveBeenCalledOnce());

    expect(sentRequest().body.note).toBe(note);
    expect(field.value).toBe("");
  });

  it("is left out when it is blank", async () => {
    const { sendButton, type } = open();
    await type(" \n ");
    await fireEvent.click(sendButton);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());

    expect(sentRequest().body).not.toHaveProperty("note");
  });

  it("can have 2,000 characters and not 2,001", async () => {
    const { queryByText, sendButton, type } = open();
    await type("a".repeat(2_001));
    expect(queryByText(OVER_LIMIT_TEXT)).not.toBeNull();
    expect(sendButton.disabled).toBe(true);
    await fireEvent.click(sendButton);
    expect(fetchMock).not.toHaveBeenCalled();

    await type("a".repeat(2_000));
    expect(queryByText(OVER_LIMIT_TEXT)).toBeNull();
    await fireEvent.click(sendButton);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    expect(sentRequest().body.note).toHaveLength(2_000);
  });

  it("is not part of what Copy produces", async () => {
    const { copyButton, field, type } = open();
    await type("Fake note");
    await fireEvent.click(copyButton);
    await waitFor(() => expect(writeText).toHaveBeenCalledOnce());

    expect(writeText.mock.calls[0][0]).not.toContain("Fake note");
    expect(field.value).toBe("Fake note");
  });

  it("comes with a sentence that it is sent as typed", () => {
    expect(
      open().queryByText(/Your note is sent exactly as you type it/)
    ).not.toBeNull();
  });
});
