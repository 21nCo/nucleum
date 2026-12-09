import type { Page } from "@playwright/test";
import type { DatafnSeedTransport } from "../fixtures/datafn-seed";
import { resolveRepoFsImportPath } from "../utils/repo-fs";

const appMenuPath = resolveRepoFsImportPath("client/shell/navigation/app-menu.store.ts");
const mutationUtilsPath = resolveRepoFsImportPath("client/datafn/mutation.utils.ts");

/** Seeds space preconditions and cleans up UI-created spaces and their pins. */
export class SpaceSeed {
  private readonly createdSpaces = new Set<string>();

  constructor(
    private readonly page: Page,
    private readonly transport: DatafnSeedTransport
  ) {}

  /** Seeds an empty space that can be added as a child item. */
  async space(label: string) {
    const id = this.transport.createId("space");
    await this.transport.mutate("space", {
      operation: "insert",
      id,
      record: { id, label, view: "sidenav", items: [] }
    });
    return { id, label };
  }

  /** Tracks a space created by the UI, which may also be pinned by the test. */
  trackCreatedSpace(id: string) {
    this.transport.trackInserted("space", id);
    this.createdSpaces.add(id);
  }

  /** Removes tracked pins before the DataFn transport removes the space records. */
  async cleanupPins() {
    const failures: string[] = [];
    for (const id of this.createdSpaces) {
      try {
        await this.page.evaluate(
          async ({ appMenuPath, mutationUtilsPath, id }) => {
            const { appMenuStore } = await import(appMenuPath);
            const { assertDatafnMutationSucceeded } = await import(mutationUtilsPath);
            const pins = appMenuStore.pinnedSpaces(await appMenuStore.read()) as string[];
            if (!pins.includes(id)) return;
            const result = await appMenuStore.setPinnedSpaces(pins.filter((pin) => pin !== id));
            assertDatafnMutationSucceeded(result);
          },
          { appMenuPath, mutationUtilsPath, id }
        );
      } catch (error) {
        failures.push(`space pin ${id}: ${(error as Error).message}`);
      }
    }
    return failures;
  }
}
