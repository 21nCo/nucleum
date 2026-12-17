import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  APP_MENU_CONTROL_IDS,
  APP_MENU_GROUP,
  registerIterbarDevControls
} from "../../apps/nucleus/src/iterbar-dev-controls.ts";
import { isIterbarDevServe } from "../../apps/nucleus/iterbar-gate.ts";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);

/**
 * A registrar that keeps registrations the way `@iterbar/controls` does for this scenario: actions run their handler,
 * a value control starts its source on registration and stops it on unregister.
 */
function createFakeRegistrar() {
  const controls = new Map();
  const log = [];
  /** Registers one control and returns its unregister function. */
  function register(definition, handler) {
    const entry = { definition, handler, state: null, stop: undefined };
    if (definition.kind === "value") {
      const stop = handler((value) => {
        entry.state = value;
        entry.emits = (entry.emits ?? 0) + 1;
      });
      entry.stop = typeof stop === "function" ? stop : undefined;
    }
    controls.set(definition.id, entry);
    return () => {
      if (controls.get(definition.id) !== entry) return;
      controls.delete(definition.id);
      entry.stop?.();
    };
  }
  /** Runs an action control the way the registry's `run(id)` does. */
  function run(id) {
    const entry = controls.get(id);
    assert.ok(entry, `control ${id} is registered`);
    assert.equal(entry.definition.kind, "action");
    const result = entry.handler(undefined);
    log.push({ id, result });
    return result;
  }
  return { register, run, controls, log };
}

/** A menu store with the app store's `toggleMenuVisibility` semantics and Svelte store subscriptions. */
function createFakeMenuStore(initial = false) {
  let state = { isMenuHidden: initial, currentPath: "/home" };
  const subscribers = new Set();
  const calls = [];
  const set = (next) => {
    state = next;
    for (const run of subscribers) run(state);
  };
  return {
    calls,
    subscriberCount: () => subscribers.size,
    subscribe(run) {
      subscribers.add(run);
      run(state);
      return () => subscribers.delete(run);
    },
    toggleMenuVisibility(isHidden) {
      calls.push(isHidden);
      set({
        ...state,
        isMenuHidden:
          isHidden !== undefined && isHidden !== null
            ? isHidden
            : !state.isMenuHidden
      });
    },
    navigate(currentPath, isMenuHidden) {
      set({ ...state, currentPath, isMenuHidden });
    },
    touch(currentPath) {
      set({ ...state, currentPath });
    }
  };
}

test("registers the app-menu actions and readout under one group", () => {
  const registrar = createFakeRegistrar();
  const store = createFakeMenuStore();
  registerIterbarDevControls(registrar.register, store);

  assert.deepEqual(
    [...registrar.controls.values()].map(({ definition }) => ({
      id: definition.id,
      kind: definition.kind,
      group: definition.group
    })),
    [
      { id: "nucleum.menu.hide", kind: "action", group: "App menu" },
      { id: "nucleum.menu.show", kind: "action", group: "App menu" },
      { id: "nucleum.menu.hidden", kind: "value", group: "App menu" }
    ]
  );
  assert.equal(APP_MENU_GROUP, "App menu");
  assert.deepEqual(APP_MENU_CONTROL_IDS, {
    hide: "nucleum.menu.hide",
    show: "nucleum.menu.show",
    hidden: "nucleum.menu.hidden"
  });
});

test("Hide and Show pass explicit values and repeat to the same result", () => {
  const registrar = createFakeRegistrar();
  const store = createFakeMenuStore();
  registerIterbarDevControls(registrar.register, store);
  const hidden = () => registrar.controls.get("nucleum.menu.hidden").state;

  assert.equal(hidden(), false);
  registrar.run("nucleum.menu.hide");
  assert.equal(hidden(), true);
  registrar.run("nucleum.menu.hide");
  assert.equal(hidden(), true);
  registrar.run("nucleum.menu.show");
  assert.equal(hidden(), false);
  registrar.run("nucleum.menu.show");
  assert.equal(hidden(), false);
  assert.deepEqual(store.calls, [true, true, false, false]);
  assert.ok(
    registrar.log.every(({ result }) => result === undefined),
    "actions record no handler data"
  );
});

test("the readout follows navigation and emits only boolean changes", () => {
  const registrar = createFakeRegistrar();
  const store = createFakeMenuStore();
  registerIterbarDevControls(registrar.register, store);
  const readout = registrar.controls.get("nucleum.menu.hidden");

  assert.equal(readout.emits, 1);
  store.navigate("/mobilehome", true);
  assert.equal(readout.state, true);
  store.touch("/mobilehome/today");
  assert.equal(readout.emits, 2, "a store change that keeps the boolean does not emit");
  store.navigate("/home", false);
  assert.equal(readout.state, false);
  assert.equal(readout.emits, 3);
});

test("the readout starts from a hidden menu", () => {
  const registrar = createFakeRegistrar();
  registerIterbarDevControls(registrar.register, createFakeMenuStore(true));
  assert.equal(registrar.controls.get("nucleum.menu.hidden").state, true);
});

test("cleanup unregisters every control and stops the store subscription", () => {
  const registrar = createFakeRegistrar();
  const store = createFakeMenuStore();
  const dispose = registerIterbarDevControls(registrar.register, store);
  assert.equal(store.subscriberCount(), 1);

  dispose();
  assert.equal(registrar.controls.size, 0);
  assert.equal(store.subscriberCount(), 0);

  const again = registerIterbarDevControls(registrar.register, store);
  assert.equal(registrar.controls.size, 3);
  assert.equal(store.subscriberCount(), 1);
  again();
  again();
  assert.equal(store.subscriberCount(), 0);
});

test("only opted-in vite dev enables the bar and the dev controls", () => {
  const cases = [
    [{ command: "serve", isPreview: false, env: { ITERBAR: "1" } }, true],
    [{ command: "serve", env: { ITERBAR: "1" } }, true],
    [{ command: "serve", isPreview: false, env: {} }, false],
    [{ command: "serve", isPreview: false, env: { ITERBAR: "0" } }, false],
    [{ command: "serve", isPreview: false, env: { ITERBAR: "true" } }, false],
    [{ command: "serve", isPreview: true, env: { ITERBAR: "1" } }, false],
    [{ command: "serve", isPreview: true, env: {} }, false],
    [{ command: "build", isPreview: false, env: { ITERBAR: "1" } }, false],
    [{ command: "build", isPreview: false, env: {} }, false]
  ];
  for (const [input, expected] of cases) {
    assert.equal(isIterbarDevServe(input), expected, JSON.stringify(input));
  }
});

test("the Vite config and client hook use the tested gate", () => {
  const config = fs.readFileSync(
    path.join(root, "apps/nucleus/vite.config.ts"),
    "utf8"
  );
  assert.match(config, /import \{ isIterbarDevServe \} from "\.\/iterbar-gate";/);
  assert.match(
    config,
    /const iterbarDev = isIterbarDevServe\(\{ command, isPreview, env: process\.env \}\);/
  );
  assert.match(config, /__ITERBAR_DEV_CONTROLS__: JSON\.stringify\(iterbarDev\)/);
  assert.match(config, /\.\.\.\(iterbarDev\s*\?\s*\[\s*iterbar\(/);
  assert.equal(
    config.match(/iterbar\(\{/g)?.length,
    1,
    "the config adds the Iterbar plugin in one place"
  );
  assert.doesNotMatch(config, /process\.env\.ITERBAR/);

  const hook = fs.readFileSync(
    path.join(root, "apps/nucleus/src/hooks.client.ts"),
    "utf8"
  );
  assert.match(hook, /^import "@iterbar\/vite\/client";/);
  const guarded = hook.indexOf("if (__ITERBAR_DEV_CONTROLS__) {");
  assert.ok(guarded > 0, "the dev controls load behind the compile-time flag");
  for (const specifier of [
    "@iterbar/controls",
    "@nucleum/shared-state/app-context/app.store",
    "./iterbar-dev-controls"
  ]) {
    const at = hook.indexOf(`import("${specifier}")`);
    assert.ok(at > guarded, `${specifier} is imported only inside the guard`);
  }
  assert.doesNotMatch(hook, /^import .*(@iterbar\/controls|iterbar-dev-controls)/m);
  assert.match(hook, /registerIterbarDevControls\(registerDevControl, appStore\)/);
  assert.match(hook, /import\.meta\.hot\?\.dispose\(dispose\)/);
});
