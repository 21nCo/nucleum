import { beforeEach, describe, expect, it, vi } from "vitest";
import { configurePersistenceLogger } from "@nucleum/persistence/logging-host";
import {
  migrateDeviceFileBytes,
  newDeviceFileId,
  type DeviceFileBytesMigrationHost,
  type DeviceFileBytesRecord
} from "@nucleum/persistence/migrations/device-file-bytes.migration";

const NAMESPACE = "guest:device-1";

/**
 * A namespace's `file` records and the OPFS queue the migration moves their
 * bytes to, kept across runs. `interruptAt` makes the matching step of one
 * record never finish, as when the tab closes there.
 */
function createDevice(records: DeviceFileBytesRecord[]) {
  const table = new Map(records.map((record) => [record.id, { ...record }]));
  const queue = new Map<string, unknown>();
  const stages: string[] = [];
  const never = new Promise<never>(() => undefined);
  const host = (
    options: {
      interruptAt?: { step: "stage" | "commit"; id: string };
      failCommitOf?: string;
    } = {}
  ): DeviceFileBytesMigrationHost => ({
    namespace: NAMESPACE,
    listRecordIds: async () => [...table.keys()],
    readRecord: async (id) => {
      const record = table.get(id);
      return record && { ...record };
    },
    stage: async (record, fileId) => {
      if (
        options.interruptAt?.step === "stage" &&
        options.interruptAt.id === record.id
      ) {
        return never;
      }
      stages.push(fileId);
      queue.set(fileId, record.data);
    },
    commit: async (record, fileId) => {
      if (
        options.interruptAt?.step === "commit" &&
        options.interruptAt.id === record.id
      ) {
        return never;
      }
      if (options.failCommitOf === record.id) throw new Error("save failed");
      table.set(record.id, {
        ...table.get(record.id)!,
        fileId,
        data: null,
        thumbnailData: null
      });
    },
    unstage: async (fileId) => {
      queue.delete(fileId);
    }
  });
  return { table, queue, stages, host };
}

function bytes(text: string) {
  return new TextEncoder().encode(text);
}

beforeEach(() => {
  configurePersistenceLogger({ error: vi.fn(), info: vi.fn() });
});

describe("migrateDeviceFileBytes", () => {
  it("moves every record's bytes to the queue, leaving records without bytes alone, and moves bytes put back on a record at a later run", async () => {
    const device = createDevice([
      { id: "file:a", data: bytes("a"), thumbnailData: bytes("ta") },
      { id: "file:b", data: bytes("b") },
      { id: "file:c", fileId: "file_alreadyMoved" },
      { id: "file:d", thumbnailData: bytes("legacy url thumbnail") },
      { id: "file:u", url: "https://files.example.test/u", data: bytes("u") }
    ]);

    expect(await migrateDeviceFileBytes(device.host())).toEqual({
      moved: 2,
      failed: 0
    });
    expect(device.table.get("file:a")).toMatchObject({
      fileId: expect.stringMatching(/^file_m[0-9a-f]{40}$/),
      data: null,
      thumbnailData: null
    });
    expect(device.table.get("file:d")).toEqual({
      id: "file:d",
      thumbnailData: bytes("legacy url thumbnail")
    });
    expect(device.table.get("file:u")?.fileId).toBeUndefined();
    expect(device.queue.size).toBe(2);

    device.table.set("file:e", { id: "file:e", data: bytes("e") });
    expect(await migrateDeviceFileBytes(device.host())).toEqual({
      moved: 1,
      failed: 0
    });
    expect(device.queue.has(device.table.get("file:e")?.fileId as string)).toBe(
      true
    );

    device.table.set("file:a", {
      ...device.table.get("file:a")!,
      fileId: null,
      data: bytes("a")
    });
    const first = [...device.queue.keys()];
    expect(await migrateDeviceFileBytes(device.host())).toEqual({
      moved: 1,
      failed: 0
    });
    expect(first).not.toContain(device.table.get("file:a")?.fileId);
  });

  it.each(["stage", "commit"] as const)(
    "finishes a run interrupted at a record's %s, every record referencing a staged file",
    async (step) => {
      const device = createDevice([
        { id: "file:a", data: bytes("a") },
        { id: "file:b", data: bytes("b") },
        { id: "file:c", data: bytes("c") }
      ]);
      void migrateDeviceFileBytes(
        device.host({ interruptAt: { step, id: "file:b" } })
      );
      await vi.waitFor(() =>
        expect(device.table.get("file:a")?.fileId).toBeTruthy()
      );

      expect(await migrateDeviceFileBytes(device.host())).toEqual({
        moved: 2,
        failed: 0
      });

      const fileIds = [...device.table.values()].map(
        (record) => record.fileId as string
      );
      expect(new Set(fileIds).size).toBe(3);
      for (const fileId of fileIds) expect(device.queue.has(fileId)).toBe(true);
      expect(device.queue.size).toBe(step === "commit" ? 4 : 3);
      expect(await migrateDeviceFileBytes(device.host())).toEqual({
        moved: 0,
        failed: 0
      });
    }
  );

  it("keeps a record whose save fails as it was, removes its staged file and runs again later", async () => {
    const device = createDevice([{ id: "file:a", data: bytes("a") }]);

    expect(
      await migrateDeviceFileBytes(device.host({ failCommitOf: "file:a" }))
    ).toEqual({ moved: 0, failed: 1 });
    expect(device.table.get("file:a")).toEqual({
      id: "file:a",
      data: bytes("a")
    });
    expect(device.queue.size).toBe(0);

    expect(await migrateDeviceFileBytes(device.host())).toEqual({
      moved: 1,
      failed: 0
    });
  });

  it("makes a new fileId FileFn accepts for every attempt", () => {
    const fileId = newDeviceFileId();

    expect(fileId).toMatch(/^file_[A-Za-z0-9_-]{8,64}$/);
    expect(newDeviceFileId()).not.toBe(fileId);
  });
});
