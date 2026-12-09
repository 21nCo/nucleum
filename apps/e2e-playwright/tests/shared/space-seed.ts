import { expect, type Page } from "@playwright/test";
import type { DatafnSeedTransport } from "../fixtures/datafn-seed";
import { resolveRepoFsImportPath } from "../utils/repo-fs";

const datafnPath = resolveRepoFsImportPath("client/datafn/datafn.store.ts");
const appMenuPath = resolveRepoFsImportPath("client/shell/navigation/app-menu.store.ts");
const mutationUtilsPath = resolveRepoFsImportPath("client/datafn/mutation.utils.ts");

/** Seeds space preconditions and cleans up UI-created spaces and their pins. */
export class SpaceSeed {
  private readonly createdSpaces = new Set<string>();
  private createdSpaceId: string | undefined;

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

  /** Observes a successful UI insert before navigation can change the page URL. */
  async observeSpaceCreation() {
    await this.page.exposeFunction("trackE2ECreatedSpace", (id: string) => {
      this.transport.trackInserted("space", id);
      this.createdSpaces.add(id);
      this.createdSpaceId = id;
    });
    await this.page.evaluate(async (modulePath) => {
      const { datafn } = await import(modulePath);
      const release = datafn.subscribe((event: {
        ids?: string[];
        context?: unknown;
        fromRemoteTab?: boolean;
        record?: { label?: string; items?: unknown[] };
        system?: boolean;
      }) => {
        const id = event.ids?.[0];
        if (
          !id ||
          event.context !== "space" ||
          event.fromRemoteTab ||
          event.system ||
          event.record?.label !== "" ||
          event.record.items?.length !== 0
        ) return;
        release();
        const browser = window as Window & {
          trackE2ECreatedSpace: (spaceId: string) => Promise<void>;
        };
        void browser.trackE2ECreatedSpace(id);
      }, { type: "mutation_applied", resource: "space", action: "insert" });
    }, datafnPath);
  }

  /** Returns the tracked space ID once DataFn confirms the insert. */
  async waitForCreatedSpace() {
    await expect
      .poll(() => this.createdSpaceId, { message: "Creating a space saves its record" })
      .toMatch(/^space:/);
    return this.createdSpaceId as string;
  }

  /** Waits for the UI pin to reach the persisted app menu. */
  async waitForSavedPin(id: string) {
    await expect
      .poll(
        () => this.page.evaluate(
          async ({ appMenuPath, datafnPath, id }) => {
            const { appMenuStore } = await import(appMenuPath);
            const { datafn } = await import(datafnPath);
            const saved = await datafn.kv.get("appMenu");
            return appMenuStore.isSpacePinned(id, saved ?? {});
          },
          { appMenuPath, datafnPath, id }
        ),
        { message: `Space ${id} is pinned in the persisted app menu` }
      )
      .toBe(true);
  }

  /** Removes tracked pins before the DataFn transport removes the space records. */
  async cleanupPins() {
    const failures: string[] = [];
    for (const id of this.createdSpaces) {
      try {
        await expect
          .poll(
            () => this.page.evaluate(
              async ({ appMenuPath, datafnPath, id }) => {
                const { appMenuStore } = await import(appMenuPath);
                const { datafn } = await import(datafnPath);
                const saved = await datafn.kv.get("appMenu");
                return appMenuStore.isSpacePinned(id, saved ?? {}) ||
                  !appMenuStore.isSpacePinned(id, await appMenuStore.read());
              },
              { appMenuPath, datafnPath, id }
            ),
            { message: `The pin write for space ${id} has settled before cleanup` }
          )
          .toBe(true);
        await this.page.evaluate(
          async ({ datafnPath, mutationUtilsPath, id, product }) => {
            const { datafn } = await import(datafnPath);
            const { assertDatafnMutationSucceeded } = await import(mutationUtilsPath);
            const menu = await datafn.kv.get("appMenu") as Record<string, { spaces?: string[] }> | null;
            const currentProduct = menu?.[product];
            const pins = currentProduct?.spaces ?? [];
            if (!pins.includes(id)) return;
            const result = await datafn.kv.merge("appMenu", {
              [product]: { ...currentProduct, spaces: pins.filter((pin) => pin !== id) }
            });
            assertDatafnMutationSucceeded(result);
          },
          { datafnPath, mutationUtilsPath, id, product: this.transport.projectName }
        );
      } catch (error) {
        failures.push(`space pin ${id}: ${(error as Error).message}`);
      }
    }
    return failures;
  }
}
