import { expect, test as base } from "@playwright/test";

import { FocusSeed } from "../focus/focus-seed";
import { MemorySeed } from "../memory/memory-seed";
import { CollectionSeed } from "../shared/collection/collection-seed";
import { SpaceSeed } from "../shared/space-seed";
import { DatafnSeedTransport } from "./datafn-seed";

export type E2ESeed = {
  collections: CollectionSeed;
  focus: FocusSeed;
  /** Whether DataFn fixture imports fall back to the static app shell. */
  isStaticBuild: () => Promise<boolean>;
  memory: MemorySeed;
  spaces: SpaceSeed;
};

type E2EFixtures = {
  seed: E2ESeed;
};

/** Playwright test extended with domain-owned DataFn seed builders. */
export const test = base.extend<E2EFixtures>({
  seed: async ({ page }, use, testInfo) => {
    const transport = new DatafnSeedTransport(page, testInfo);
    const spaces = new SpaceSeed(page, transport);
    await use({
      collections: new CollectionSeed(transport),
      focus: new FocusSeed(transport),
      isStaticBuild: () => transport.isStaticBuild(),
      memory: new MemorySeed(transport),
      spaces
    });
    const cleanupFailures = [...await spaces.cleanupPins(), ...await transport.cleanup()];
    if (cleanupFailures.length > 0) {
      await testInfo.attach("datafn-seed-cleanup-failures", {
        body: Buffer.from(cleanupFailures.join("\n")),
        contentType: "text/plain"
      });
    }
  }
});

export { expect };
