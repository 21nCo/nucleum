import "@tests/fixtures/match-media";
import { cleanup, render, screen } from "@testing-library/svelte";
import { get } from "svelte/store";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TimeScaleUnit } from "@21n/shared-utils/datetime/period.type";
import { nucleumDatafnStatus } from "@nucleum/datafn/datafn.store";
import { resolveCalendarNotesId } from "@nucleum/features/calendar/calendar.utils";
import { BlockAction } from "@nucleum/features/memory/markdown/md.type";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import { pass, useDirectDatafn } from "../../../../tests/fixtures/direct-datafn";

type Editor = Record<"onAction" | "onRestructure", (e: { detail: object }) => void>;

const editor = vi.hoisted(() => ({ props: undefined as unknown }));

vi.mock("@nucleum/features/memory/markdown/NodularMarkdown.svelte", () => ({
  default: (anchor: Node, props: unknown) => {
    editor.props = props;
    anchor.parentNode?.insertBefore(document.createElement("textarea"), anchor);
  }
}));

import CalendarNotesPanel from "./CalendarNotesPanel.svelte";

const date = new Date(2026, 0, 5);
const noteId = resolveCalendarNotesId(date, TimeScaleUnit.DAY);
const keptId = "node:kept";
const pasted = ["node:paste-a", "node:paste-b"];
const unavailable = /not available while sync is in progress/;

const direct = useDirectDatafn(({ records }) => {
  const add = (id: string, value: object) =>
    records.set(id, { id, createdAt: 1, updatedAt: 1, ...value });
  add(noteId, { text: "", contentType: NodeType.NODULAR_MARKDOWN, mdChildOrder: [keptId] });
  add(keptId, { body: "Kept", contentType: NodeType.SIMPLE_TEXT, parent: noteId });
});

const findEditor = () => vi.waitFor(() => screen.getByRole<HTMLTextAreaElement>("textbox"));

beforeEach(() => {
  render(CalendarNotesPanel, { props: { date, scale: TimeScaleUnit.DAY, mdId: "test" } });
});

afterEach(cleanup);

/** Stores pasted lines, and holds the pull that follows until the returned call ends it. */
function holdPullAfterPaste() {
  let endPull = (_answer: Response) => {};
  const pull = new Promise<Response>((resolve) => (endPull = resolve));
  direct.server.intercept = ({ endpoint, body }) => {
    if (endpoint === "pull") return pull;
    if (endpoint !== "transact") return undefined;
    for (const { mutation } of body.steps)
      direct.server.records.set(mutation.id, {
        ...direct.server.records.get(mutation.id),
        ...mutation.record,
        id: mutation.id
      });
    return Response.json({ ok: true, result: { ok: true, results: body.steps.map(() => ({ ok: true })) } });
  };
  const blocks = pasted.map((id) => ({ id, contentType: NodeType.SIMPLE_TEXT, body: id }));
  const { onAction, onRestructure } = editor.props as Editor;
  onAction({ detail: { action: BlockAction.INSERT_MANY, blocks } });
  onRestructure({ detail: { root: [keptId, ...pasted], children: [] } });
  return endPull;
}

it.each([
  ["succeeds", "ready", () =>
    Response.json({ ok: true, result: { ok: true, records: { node: [] }, deleted: {}, cursors: { node: 1 } } })],
  ["fails", "error", () =>
    Response.json({ ok: false, error: { code: "INTERNAL", message: "No" } }, { status: 500 })]
])("keeps the open editor through the pull after a paste, which then %s", async (_name, status, answer) => {
  const open = await findEditor();
  open.focus();
  const endPull = holdPullAfterPaste();
  await pass(100);
  expect(pasted.filter((id) => direct.server.records.has(id))).toEqual(pasted);
  expect(get(nucleumDatafnStatus).status).toBe("syncing");
  expect(screen.queryByText(unavailable)).toBeNull();
  expect(screen.getByRole("textbox")).toBe(open);
  expect(document.activeElement).toBe(open);
  (document.activeElement as HTMLTextAreaElement).setRangeText("Typed");

  endPull(answer());
  await pass(1_000);
  expect(get(nucleumDatafnStatus).status).toBe(status);
  expect(screen.getByRole("textbox")).toBe(open);
  expect(document.activeElement).toBe(open);
  expect(open.value).toBe("Typed");
});

it.each([
  ["starting", "sync-direct"],
  ["starting", "sync"],
  ["syncing", "sync"]
] as const)("closes the editor while the status is %s in the mode %s", async (status, nucleumMode) => {
  await findEditor();
  nucleumDatafnStatus.update((current) => ({ ...current, status, nucleumMode }));
  await vi.waitFor(() => screen.getByText(unavailable));
  expect(screen.queryByRole("textbox")).toBeNull();
});
