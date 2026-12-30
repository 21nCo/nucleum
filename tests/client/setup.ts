import { afterEach, expect } from "vitest";
import { cleanup } from "@testing-library/svelte";
import * as matchers from "@testing-library/jest-dom/matchers";
import type {} from "@testing-library/jest-dom/vitest";

expect.extend(matchers);

afterEach(() => {
  cleanup();
});
