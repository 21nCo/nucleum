import assert from "node:assert/strict";
import { spawnSync, type SpawnSyncOptions } from "node:child_process";
import { randomBytes } from "node:crypto";
import { accessSync, constants, statSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

/** How long one run() command may take before it is killed, so a hung command cannot hold off interrupt cleanup for long. */
const RUN_TIMEOUT_MS = 300_000;

/** A run() option: values to mask in its error, on top of URL passwords and `*PASSWORD=` assignments. */
export interface RunOptions extends SpawnSyncOptions {
  secrets?: string[];
}

/**
 * Masks credentials in command text: every `secrets` value, the password of
 * any URL userinfo (`scheme://user:password@`) and the value of any
 * `<NAME>PASSWORD=` assignment.
 */
export function redactCredentials(text: string, secrets: string[] = []): string {
  const masked = secrets.filter(Boolean).reduce((current, secret) => current.replaceAll(secret, "***"), text);
  return masked
    .replace(/(:\/\/[^\s:/@]*:)[^\s@]+@/g, "$1***@")
    .replace(/(PASSWORD=)\S+/gi, "$1***");
}

/**
 * Runs a command to completion (killed after `RUN_TIMEOUT_MS` unless `timeout`
 * is given) and returns its trimmed stdout, or throws with its arguments and
 * output, credentials masked.
 */
export function run(command: string, args: string[], { secrets = [], ...options }: RunOptions = {}): string {
  const result = spawnSync(command, args, { encoding: "utf8", timeout: RUN_TIMEOUT_MS, killSignal: "SIGKILL", ...options });
  if (result.status !== 0) {
    const output = String(result.stderr || result.stdout || result.error?.message || "");
    throw new Error(redactCredentials(`${command} ${args.join(" ")} failed with status ${result.status}:\n${output}`, secrets));
  }
  return String(result.stdout).trim();
}

/** Whether `candidate` is an executable regular file. */
function isExecutable(candidate: string): boolean {
  try {
    accessSync(candidate, constants.X_OK);
    return statSync(candidate).isFile();
  } catch {
    return false;
  }
}

/**
 * Resolves the Docker CLI to an absolute path: each `PATH` entry in order,
 * with relative and empty entries resolved against the working directory as
 * the shell does, then the standard install locations.
 */
export function findDocker(): string | undefined {
  const executable = process.platform === "win32" ? "docker.exe" : "docker";
  return [
    ...(process.env.PATH ?? "").split(path.delimiter).map((directory) => path.resolve(directory, executable)),
    "/usr/bin/docker",
    "/usr/local/bin/docker",
    "/opt/homebrew/bin/docker",
    "/Applications/Docker.app/Contents/Resources/bin/docker",
    "C:/Program Files/Docker/Docker/resources/bin/docker.exe"
  ].find(isExecutable);
}

/** Polls `isReady` up to `attempts` more times, 250 ms apart, one probe at a time. */
export async function waitUntil(isReady: () => boolean, attempts: number): Promise<boolean> {
  if (isReady()) return true;
  if (attempts <= 0) return false;
  await delay(250);
  return waitUntil(isReady, attempts - 1);
}

const interruptCleanups = new Set<() => void>();
let interruptHandled = false;

/**
 * Registers `cleanup` to run if the process receives SIGINT or SIGTERM before
 * the returned function unregisters it. On the first such signal every
 * registered cleanup runs, newest first (so child sessions stop before the
 * container they use), and the process exits 130 or 143. Both listeners are
 * removed before the cleanups start, so a second signal takes the default
 * action. A signal that arrives while a synchronous `run()` command is going
 * is handled once that command returns, which `RUN_TIMEOUT_MS` bounds.
 */
export function onInterrupt(cleanup: () => void): () => void {
  if (!interruptHandled) {
    interruptHandled = true;
    const listeners = ([["SIGINT", 130], ["SIGTERM", 143]] as const).map(([signal, code]) => {
      const listener = () => {
        for (const [other, registered] of listeners) process.removeListener(other, registered);
        for (const step of [...interruptCleanups].reverse()) {
          try {
            step();
          } catch (error) {
            console.error(`cleanup after ${signal} failed: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
        process.exit(code);
      };
      return [signal, listener] as const;
    });
    for (const [signal, listener] of listeners) process.on(signal, listener);
  }
  interruptCleanups.add(cleanup);
  return () => interruptCleanups.delete(cleanup);
}

/** A disposable PostgreSQL container published only on loopback. */
export interface DisposablePostgres {
  docker: string;
  container: string;
  /** Connection URL for `database` in the container. */
  url(database: string): string;
  /** The per-run password, for masking it in command errors (`run`'s `secrets`). */
  password: string;
  /** Runs `input` with psql against `database` and returns its unaligned output. */
  sql(database: string, input: string): string;
  /** Removes the container; later calls do nothing. Also runs on SIGINT or SIGTERM (`onInterrupt`). */
  stop(): void;
}

/**
 * Starts `postgres:17-alpine` on an ephemeral loopback port with a per-run
 * random password and waits until it accepts connections. The container is
 * named before it is created and registered for interrupt cleanup first, so
 * it is removed if the process is interrupted at any point before `stop()`.
 */
export async function startDisposablePostgres(): Promise<DisposablePostgres> {
  const docker = findDocker();
  assert(docker, "Docker was not found on PATH or in a standard install location");
  const password = randomBytes(18).toString("hex");
  const container = `disposable-postgres-${randomBytes(6).toString("hex")}`;
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    unregister();
    run(docker, ["rm", "-f", container]);
  };
  const unregister = onInterrupt(stop);
  try {
    run(docker, ["run", "--rm", "-d", "--name", container, "-p", "127.0.0.1::5432", "-e", `POSTGRES_PASSWORD=${password}`, "postgres:17-alpine"],
      { secrets: [password] });
    const port = run(docker, ["port", container, "5432/tcp"]).split("\n")[0].split(":").pop();
    const ready = await waitUntil(
      () => spawnSync(docker, ["exec", container, "pg_isready", "-h", "127.0.0.1", "-U", "postgres"], { stdio: "ignore", timeout: 10_000, killSignal: "SIGKILL" }).status === 0,
      119
    );
    assert(ready, "Disposable PostgreSQL did not become ready");
    return {
      docker,
      container,
      url: (database) => `postgres://postgres:${password}@127.0.0.1:${port}/${database}`,
      password,
      sql: (database, input) =>
        run(docker, ["exec", "-i", container, "psql", "-U", "postgres", "-d", database, "-v", "ON_ERROR_STOP=1", "-At"], { input, secrets: [password] }),
      stop
    };
  } catch (error) {
    try {
      stop();
    } catch (cleanupError) {
      console.error(`removing the disposable PostgreSQL container failed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`);
    }
    throw error;
  }
}
