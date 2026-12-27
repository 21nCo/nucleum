import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("start-caddy.sh", import.meta.url));

const fakes = {
  sudo: 'exec "$@"',
  curl: `case "$*" in
  */stop) echo stop >>"$FAKE_DIR/stops" ;;
  *) [ -f "$FAKE_DIR/ready" ] ;;
esac`,
  caddy: `echo $$ >"$FAKE_DIR/pid"
echo "fake caddy log: $FAKE_CADDY"
case "$FAKE_CADDY" in
  exits) exit 1 ;;
  slow) sleep 2; touch "$FAKE_DIR/ready" ;;
esac
exec sleep 30`
};

/**
 * Sources the script like a workflow step does, with fake commands, and reports what was left behind.
 * The step may not signal Caddy, as with a `sudo` process that is fully root for a moment.
 */
function runStep(t, behaviour, limit) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "start-caddy-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [name, body] of Object.entries(fakes)) {
    fs.writeFileSync(path.join(dir, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
  }
  const step = `kill() { return 1; }
source "$1" Caddyfile "$FAKE_DIR/log" "$2"
ps -p "$CADDY_PID" >/dev/null
echo "tests ran while Caddy served"`;
  const started = Date.now();
  const result = spawnSync("bash", ["-e", "-c", step, "step", script, String(limit)], {
    env: {
      PATH: `${dir}:${process.env.PATH}`,
      FAKE_DIR: dir,
      FAKE_CADDY: behaviour,
      E2E_LOGIN_PASSWORD: "test-password"
    },
    encoding: "utf8",
    timeout: 20000
  });
  const output = `${result.stdout}${result.stderr}`;
  assert.doesNotMatch(output, /test-password/);
  const pid = Number(fs.readFileSync(path.join(dir, "pid"), "utf8"));
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" }, "Caddy was left running");
  assert.ok(fs.existsSync(path.join(dir, "stops")), "the clean-up did not run");
  return { status: result.status, output, seconds: (Date.now() - started) / 1000 };
}

test("waits for a slow Caddy, keeps it for the tests and stops it afterwards", (t) => {
  const { status, output } = runStep(t, "slow", 15);
  assert.equal(status, 0, output);
  assert.match(output, /Caddy was ready after \d+ seconds\ntests ran while Caddy served/);
});

test("stops waiting as soon as Caddy has exited and prints its log", (t) => {
  const { status, output, seconds } = runStep(t, "exits", 30);
  assert.equal(status, 1, output);
  assert.match(output, /The Caddy process has exited\. Caddy log:\nfake caddy log: exits/);
  assert.doesNotMatch(output, /tests ran/);
  assert.ok(seconds < 15, `took ${seconds} seconds`);
});

test("fails at the limit when Caddy never gets ready and prints its log", (t) => {
  const { status, output, seconds } = runStep(t, "never", 2);
  assert.equal(status, 1, output);
  assert.match(output, /The Caddy process still runs after 2 seconds\. Caddy log:\nfake caddy log: never/);
  assert.doesNotMatch(output, /tests ran/);
  assert.ok(seconds >= 1 && seconds < 15, `took ${seconds} seconds`);
});

/** Adds or replaces fake commands for one test. */
function useFakes(t, commands) {
  const before = { ...fakes };
  t.after(() => {
    for (const name of Object.keys(fakes)) delete fakes[name];
    Object.assign(fakes, before);
  });
  Object.assign(fakes, commands);
}

test("serves the given Caddyfile on 127.0.0.1 only", (t) => {
  const cwd = process.cwd();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "start-caddy-config-"));
  t.after(() => {
    process.chdir(cwd);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  fs.writeFileSync(path.join(dir, "Caddyfile"), "smoke.example {\n  tls internal\n}\n");
  process.chdir(dir);
  useFakes(t, { caddy: `echo "arguments: $*"\ncat\n${fakes.caddy}` });
  const { status, output } = runStep(t, "exits", 30);
  assert.equal(status, 1, output);
  assert.match(
    output,
    /arguments: run --config - --adapter caddyfile\n\{\n {2}default_bind 127\.0\.0\.1\n\}\nsmoke\.example \{\n {2}tls internal\n\}\n/
  );
});

test("names the process that holds a port when Caddy does not start", (t) => {
  useFakes(t, { ss: `case "$*" in *"sport = :443"*) echo "LISTEN 127.0.0.1:443 fake-port-holder" ;; esac` });
  const { status, output } = runStep(t, "exits", 30);
  assert.equal(status, 1, output);
  assert.match(output, /Listeners on the ports Caddy needs:\nLISTEN 127\.0\.0\.1:443 fake-port-holder/);
});

test("still fails with Caddy's log when the listeners cannot be read", (t) => {
  useFakes(t, { ss: "exit 1" });
  const { status, output } = runStep(t, "exits", 30);
  assert.equal(status, 1, output);
  assert.match(output, /Caddy log:\nfake caddy log: exits/);
});

test("does not start Caddy when the Caddyfile cannot be read", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "start-caddy-missing-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "sudo"), '#!/usr/bin/env bash\ntouch "$FAKE_DIR/started"\n', { mode: 0o755 });
  const missing = path.join(dir, "Caddyfile");
  const step = 'source "$1" "$2" "$FAKE_DIR/log" 2; echo "tests ran"';
  const result = spawnSync("bash", ["-c", step, "step", script, missing], {
    env: { PATH: `${dir}:${process.env.PATH}`, FAKE_DIR: dir },
    encoding: "utf8",
    timeout: 20000
  });
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /No such file or directory/);
  assert.ok(result.stdout.includes(`The Caddyfile ${missing} could not be read, so Caddy was not started.`));
  assert.doesNotMatch(result.stdout, /tests ran/);
  assert.ok(!fs.existsSync(path.join(dir, "started")), "Caddy was started");
});
