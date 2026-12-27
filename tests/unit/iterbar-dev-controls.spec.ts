import { readFile } from "node:fs/promises";
import path from "node:path";
import { setImmediate } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { loadConfigFromFile, transformWithEsbuild } from "vite";
import { afterEach, expect, test, vi } from "vitest";

const nucleus = fileURLToPath(new URL("../../apps/nucleus/", import.meta.url));

afterEach(() => vi.unstubAllEnvs());

test.each([
  { command: "serve", mode: "development", isPreview: false, optIn: "1", enabled: true },
  { command: "serve", mode: "pre", isPreview: false, optIn: "1", enabled: true },
  { command: "serve", mode: "development", isPreview: false, optIn: undefined, enabled: false },
  { command: "serve", mode: "development", isPreview: false, optIn: "0", enabled: false },
  { command: "serve", mode: "development", isPreview: false, optIn: "true", enabled: false },
  { command: "serve", mode: "production", isPreview: true, optIn: undefined, enabled: false },
  { command: "serve", mode: "production", isPreview: true, optIn: "0", enabled: false },
  { command: "serve", mode: "production", isPreview: true, optIn: "1", enabled: false },
  { command: "serve", mode: "production", isPreview: true, optIn: "true", enabled: false },
  { command: "build", mode: "production", isPreview: false, optIn: undefined, enabled: false },
  { command: "build", mode: "production", isPreview: false, optIn: "0", enabled: false },
  { command: "build", mode: "production", isPreview: false, optIn: "1", enabled: false },
  { command: "build", mode: "production", isPreview: false, optIn: "true", enabled: false }
] as const)(
  "Vite $command in $mode mode with preview=$isPreview and ITERBAR=$optIn sets Iterbar to $enabled",
  async ({ command, mode, isPreview, optIn, enabled }) => {
    vi.stubEnv("ITERBAR", optIn);
    vi.stubEnv("VITE_PRODUCT", process.env.VITE_PRODUCT);
    vi.stubEnv("VITE_DEV_FS_ALLOW", "");
    const cwd = process.cwd();
    process.chdir(nucleus);
    try {
      const loaded = await loadConfigFromFile(
        { command, mode, isPreview },
        path.join(nucleus, "vite.config.ts"),
        nucleus
      );
      const plugins = loaded?.config.plugins?.flat().filter(
        (plugin) => plugin && "name" in plugin && plugin.name === "iterbar"
      );
      expect(plugins).toHaveLength(enabled ? 1 : 0);
      expect(loaded?.config.define?.__ITERBAR_DEV_CONTROLS__).toBe(JSON.stringify(enabled));
    } finally {
      process.chdir(cwd);
    }
  }
);

/** Compiles an app module to CommonJS without the generated SvelteKit tsconfig, which a clean checkout lacks. */
async function compileAppModule(file: string, define: Record<string, string> = {}) {
  const filename = path.join(nucleus, file);
  const { code } = await transformWithEsbuild(await readFile(filename, "utf8"), filename, {
    tsconfigRaw: "{}",
    format: "cjs",
    define,
    supported: { "dynamic-import": false }
  });
  return { code, filename };
}

/** Evaluates the real dev controls module and returns its exports. */
async function loadDevControls(): Promise<object> {
  const { code, filename } = await compileAppModule("src/iterbar-dev-controls.ts");
  const module = { exports: {} };
  runInNewContext(code, { module, exports: module.exports }, filename);
  return module.exports;
}

/** Compiles the real hook for synchronous evaluation with test doubles for HMR and imports. */
async function compileClientHook(enabled: boolean) {
  return {
    ...(await compileAppModule("src/hooks.client.ts", {
      __ITERBAR_DEV_CONTROLS__: JSON.stringify(enabled),
      "import.meta.hot": "hot"
    })),
    devControls: await loadDevControls()
  };
}

/** Evaluates the hook before its imports settle; like Vite, `hot` keeps only the last registered dispose callback. */
function runClientHook({
  code,
  filename,
  devControls
}: Awaited<ReturnType<typeof compileClientHook>>) {
  const unsubscribe = vi.fn();
  const subscribe = vi.fn(() => unsubscribe);
  const unregister = vi.fn();
  const register = vi.fn((
    definition: { kind: string },
    startValue: (emit: (value: boolean) => void) => (() => void) | undefined
  ) => {
    const stop = definition.kind === "value" ? startValue(vi.fn()) : undefined;
    return () => {
      unregister();
      stop?.();
    };
  });
  const modules = new Map<string, object>([
    ["@iterbar/vite/client", {}],
    ["@iterbar/controls", { registerDevControl: register }],
    [
      "@nucleum/shared-state/app-context/app.store",
      { appStore: { subscribe, toggleMenuVisibility: vi.fn() } }
    ],
    ["./iterbar-dev-controls", devControls]
  ]);
  const imports: string[] = [];
  const hot = {
    current: undefined as (() => void) | undefined,
    dispose(callback: () => void) {
      hot.current = callback;
    }
  };

  runInNewContext(code, {
    hot,
    require(specifier: string) {
      const module = modules.get(specifier);
      if (!module) throw new Error(`Unexpected hook import ${specifier}`);
      imports.push(specifier);
      return module;
    }
  }, filename);

  return { hot, imports, register, subscribe, unregister, unsubscribe };
}

test("the disabled client hook loads only the Iterbar client entry point", async () => {
  const { hot, imports, register, subscribe } = runClientHook(await compileClientHook(false));
  await setImmediate();

  expect(imports).toEqual(["@iterbar/vite/client"]);
  expect(hot.current).toBeUndefined();
  expect(register).not.toHaveBeenCalled();
  expect(subscribe).not.toHaveBeenCalled();
});

test("the enabled client hook unregisters the controls and store subscription on HMR disposal", async () => {
  const { hot, imports, register, subscribe, unregister, unsubscribe } = runClientHook(
    await compileClientHook(true)
  );
  expect(hot.current, "HMR disposal is registered synchronously").toBeTypeOf("function");
  await setImmediate();

  expect(imports[0]).toBe("@iterbar/vite/client");
  expect(register).toHaveBeenCalledTimes(3);
  expect(subscribe).toHaveBeenCalledOnce();
  hot.current?.();
  expect(unregister).toHaveBeenCalledTimes(3);
  expect(unsubscribe).toHaveBeenCalledOnce();
});

test("the client hook ignores imports that resolve after HMR disposal", async () => {
  const { hot, imports, register, subscribe } = runClientHook(await compileClientHook(true));
  expect(hot.current, "HMR disposal is registered synchronously").toBeTypeOf("function");
  hot.current?.();
  await setImmediate();

  expect(imports).toContain("@nucleum/shared-state/app-context/app.store");
  expect(register).not.toHaveBeenCalled();
  expect(subscribe).not.toHaveBeenCalled();
});
