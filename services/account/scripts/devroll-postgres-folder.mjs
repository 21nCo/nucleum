import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const folder = process.argv[2] ?? fileURLToPath(new URL("../../../.local-postgres", import.meta.url));
const lock = `${folder}/.in-use`;

/** Whether a running container holds the lock that `devroll-postgres.sh` takes on the folder. */
function isLocked() {
  const probe = spawnSync("docker", [
    "run", "--rm", "--network", "none", "--entrypoint", "flock",
    "-v", `${folder}:/folder`, "postgres:16", "-n", "-E", "75", "/folder/.in-use", "true"
  ], { encoding: "utf8" });
  if (probe.error) throw probe.error;
  if (probe.status !== 0 && probe.status !== 75) throw new Error(`Could not check .local-postgres: ${probe.stderr}`);
  return probe.status === 75;
}

if (existsSync(lock) && readFileSync(lock, "utf8").trim() !== process.env.DEVFN_INSTANCE_ID && isLocked()) {
  console.error(
    "Another runtime of this checkout is using its Postgres folder (.local-postgres), and two servers on one folder can damage the data. " +
    "Stop that runtime first: `npx devroll dev runtimes` lists them, `npx devroll down --runtime <name>` stops one."
  );
  process.exitCode = 1;
}
