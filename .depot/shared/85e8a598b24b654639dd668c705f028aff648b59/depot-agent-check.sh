#!/usr/bin/env bash
# Exact-command steps extracted from 21nCo/superfunctions at
# 9b6b11abdf441a6dd8c5ea16dc4b51e55dc609cd (.depot/workflows/agent-check.yml).
# Run only on a disposable Linux runner from a trusted, verified copy of this file.
set -e

read_command() {
  # Validates the file once and keeps the validated payload outside the checkout; the run step uses that copy.
  node -e '
  const fs = require("node:fs");
  const file = ".depot/agent-check.command";
  const out = (line) => fs.appendFileSync(process.env.GITHUB_OUTPUT, line + "\n");
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    out("present=false");
    process.exit(0);
  }
  if (!stat.isFile()) throw new Error(file + " must be a regular file");
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  const cap = 2 * 1024 * 1024;
  let text;
  try {
    if (!fs.fstatSync(fd).isFile()) throw new Error(file + " must be a regular file");
    // Reads at most one byte past the cap, so a file that grows after the check is still refused.
    const buffer = Buffer.alloc(cap + 1);
    let length = 0, read;
    while (length < buffer.length && (read = fs.readSync(fd, buffer, length, buffer.length - length, null)) > 0) length += read;
    if (length > cap) throw new Error(file + " is over 2 MiB");
    text = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, length));
  } finally {
    fs.closeSync(fd);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    // A fixed message: the parse error can quote the raw input, newlines and all, into the log.
    throw new Error(file + " is not valid JSON");
  }
  const { nonce, tree, argv } = parsed ?? {};
  if (typeof nonce !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(nonce)) throw new Error("bad nonce");
  // The tree of the commit remote-check screened (SHA-1 or SHA-256): the source must match it before the command runs.
  if (typeof tree !== "string" || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(tree)) throw new Error("bad tree");
  // Limits: 1 to 200 arguments, each a well-formed string of 1 to 4096 characters with no NUL.
  if (!Array.isArray(argv) || !argv.length || argv.length > 200) throw new Error("argv must hold 1 to 200 arguments");
  argv.forEach((arg, index) => {
    if (typeof arg !== "string" || !arg.length || arg.length > 4096) throw new Error(`argument ${index} must be a string of 1 to 4096 characters`);
    if (arg.includes("\0") || !arg.isWellFormed()) throw new Error(`argument ${index} holds a NUL or an unpaired surrogate`);
  });
  const payload = JSON.stringify({ nonce, tree, argv });
  fs.writeFileSync(require("node:path").join(process.env.RUNNER_TEMP, "agent-check-command.json"), payload, { flag: "wx" });
  // The run step executes the copy only if it still has these bytes.
  if (fs.existsSync(".depot/agent-check.filters")) console.log("::warning::.depot/agent-check.filters is ignored: the exact command runs instead");
  out("digest=" + require("node:crypto").createHash("sha256").update(payload).digest("hex"));
  out("present=true");
'
}

run_command() {
  # However the step ends (the check finishing, a failure or a cancellation), no process of the isolated user
  # outlives it. node runs in the background so a signal to this shell runs its trap at once.
  stop_isolated_user() {
    status=$?
    # A later cancel signal (a runner may send INT, then TERM) must not cut the cleanup short.
    trap - EXIT
    trap "" INT TERM
    clean=(env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin)
    # Only a user this run created: node records it once useradd has succeeded.
    created() { [ -e "$RUNNER_TEMP/agent-check-user-created" ]; }
    sweep() {
      created || return 0
      "${clean[@]}" sudo -n -u "$AGENT_CHECK_USER" -- kill -KILL -1 2>/dev/null || true
      "${clean[@]}" sudo -n pkill -KILL -u "$AGENT_CHECK_USER" || true
      "${clean[@]}" sudo -n pkill -KILL -U "$AGENT_CHECK_USER" || true
    }
    left() { created && { "${clean[@]}" pgrep -u "$AGENT_CHECK_USER" >/dev/null || "${clean[@]}" pgrep -U "$AGENT_CHECK_USER" >/dev/null; }; }
    # A signal ends this shell while node may still run: keep stopping the user's processes until node has
    # exited, so nothing it starts later survives (each of its steps as that user then fails). kill -0 only
    # asks whether node is still there; nothing is sent to it.
    running() { [ -n "${launcher-}" ] && kill -0 "$launcher" 2>/dev/null; }
    # From here on nothing new starts as the isolated user: each such process checks for this marker first.
    # It is this run's own (named by the digest of its command), so it never stops a later run.
    if [[ "${DIGEST-}" =~ ^[0-9a-f]{64}$ ]]; then
      "${clean[@]}" sudo -n touch "/var/lib/$AGENT_CHECK_USER.stop-$DIGEST" || status=1
    fi
    for attempt in $(seq 1200); do
      running || break
      sweep
      sleep 0.1
    done
    for attempt in $(seq 20); do
      left || break
      sweep
      sleep 0.1
    done
    if left; then
      echo "::error::a process of the isolated user is still running after the step"
      status=1
    fi
    exit "$status"
  }
  trap stop_isolated_user EXIT
  trap "exit 130" INT
  trap "exit 143" TERM
  node -e '
  const fs = require("node:fs");
  const path = require("node:path");
  const crypto = require("node:crypto");
  const { spawn, spawnSync } = require("node:child_process");
  // Every credential value (and its encodings) found below; any message printed has them replaced by their names.
  let needles = [];
  const redact = (text) => needles.reduce((out, needle) => out.split(needle.text).join(`[${needle.name}]`), String(text));
  const fail = (message) => {
    console.log(`::error::${redact(message)}`);
    process.exit(1);
  };
  // Every sudo, tar and git call below gets this environment and nothing else, so none of them ever holds a credential.
  const SYSTEM = { PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", LANG: "C.UTF-8" };
  const user = process.env.AGENT_CHECK_USER ?? "";
  if (!/^[a-z][a-z0-9-]{0,30}$/.test(user)) fail("AGENT_CHECK_USER must be a plain user name");
  const base = `/var/lib/${user}`, home = `${base}/home`, src = `${base}/src`, tools = `${base}/tools`;
  const workspace = process.env.GITHUB_WORKSPACE;
  const lastLine = (text) => String(text ?? "").trim().split("\n").pop();
  const system = (command, args, what) => {
    const result = spawnSync(command, args, { cwd: "/", env: SYSTEM, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
    if (result.status !== 0) fail(`${what} failed: ${lastLine(result.stderr) || result.error?.code || `exit ${result.status ?? result.signal}`}`);
    return result.stdout.toString();
  };
  const sudo = (args, what) => system("sudo", ["-n", ...args], what);

  // The command the first step validated, only if it still has the bytes that step recorded.
  const fd = fs.openSync(path.join(process.env.RUNNER_TEMP, "agent-check-command.json"), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  let payload;
  try {
    if (!fs.fstatSync(fd).isFile()) fail("the validated command copy must be a regular file");
    const buffer = Buffer.alloc(2 * 1024 * 1024 + 1);
    let length = 0, read;
    while (length < buffer.length && (read = fs.readSync(fd, buffer, length, buffer.length - length, null)) > 0) length += read;
    if (length >= buffer.length) fail("the validated command copy is over 2 MiB");
    payload = buffer.subarray(0, length);
  } finally {
    fs.closeSync(fd);
  }
  if (crypto.createHash("sha256").update(payload).digest("hex") !== process.env.DIGEST) fail("the validated command changed before it ran");
  // The stop marker of this run only (see asUser): one left by another run on the machine changes nothing here.
  const stop = `${base}.stop-${process.env.DIGEST}`;
  const { nonce, tree, argv } = JSON.parse(payload.toString("utf8"));

  // The credentials to keep out: every value of eight or more characters in the environment of this step whose name looks
  // like that of a credential (DEPOT_TOKEN, the checkout token, the runtime and OIDC request tokens). Only their names are
  // ever printed.
  const credentialName = /TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|KEY$/i;
  const credentials = Object.entries(process.env).filter(([name, value]) => credentialName.test(name) && value && value.length >= 8);
  if (!credentials.some(([name]) => name === "DEPOT_TOKEN")) fail("DEPOT_TOKEN is not in the environment of this step, so the probe cannot show that the isolated user cannot reach it");
  // Base64 of a value inside a longer string (an HTTP basic or Docker registry login, user:value, say) depends on where
  // the value starts within a group of three bytes. For each of the three offsets, the characters that encode the value
  // alone (whole groups, none shared with the bytes around it) are searched, in the standard and the URL-safe alphabet.
  const embedded = (value) => [0, 1, 2].flatMap((shift) => {
    const bytes = Buffer.concat([Buffer.alloc(shift), Buffer.from(value)]);
    const text = bytes.toString("base64").slice(shift ? 4 : 0, Math.floor(bytes.length / 3) * 4);
    return [text, text.replace(/\+/g, "-").replace(/\//g, "_")];
  });
  needles = credentials.flatMap(([name, value]) =>
    // The whole forms come first, so a message has them replaced in full.
    [...new Set([Buffer.from(`x-access-token:${value}`).toString("base64"), Buffer.from(value).toString("base64"), value, ...embedded(value)])]
      .map((text) => ({ name, text, bytes: Buffer.from(text) })));
  // The probe reads large files in chunks that overlap by at least the longest form of any credential, so no value can
  // straddle two chunks unseen, however long it is.
  const OVERLAP = Math.max(4096, ...needles.map((needle) => needle.bytes.length));
  const names = [...new Set(credentials.map(([name]) => name))].sort();

  // Close the runner home first: the runner image keeps job credentials in files there (such as ~/.bazelrc), and the
  // isolated user must not be able to read them. The toolchains below are bind-mounted, so they stay reachable.
  const runnerHome = process.env.HOME;
  if (!runnerHome || !path.isAbsolute(runnerHome) || path.resolve(runnerHome) === "/") fail("the runner home is invalid");
  const runnerHomeInfo = fs.lstatSync(runnerHome);
  if (!runnerHomeInfo.isDirectory() || runnerHomeInfo.uid === 0 || runnerHomeInfo.uid !== process.geteuid()) {
    fail("the runner home must be a directory owned by the runner user");
  }
  fs.chmodSync(runnerHome, 0o700);

  // A user that exists only for this run, with no sudo rights and no groups but its own.
  if (spawnSync("id", ["-u", user], { cwd: "/", env: SYSTEM, stdio: "ignore" }).status === 0) fail(`the user ${user} already exists, so it could hold files from before this run`);
  if (fs.existsSync(base)) fail(`${base} already exists`);
  if (fs.existsSync(stop)) fail(`${stop} already exists`);
  sudo(["useradd", "--system", "--user-group", "--no-create-home", "--home-dir", home, "--shell", "/usr/sbin/nologin", user], "creating the isolated user");
  // The step shell stops the processes of this user only once this run has created it.
  fs.writeFileSync(path.join(process.env.RUNNER_TEMP, "agent-check-user-created"), user, { flag: "wx" });
  const gid = Number(system("id", ["-g", user], "reading the isolated user").trim());
  sudo(["install", "-d", "-m", "0755", "-o", "root", "-g", "root", base, tools], "creating the tool directory");
  sudo(["install", "-d", "-m", "0700", "-o", user, "-g", user, home, `${home}/tmp`, `${home}/.npm`, `${home}/.cargo`, src], "creating the isolated directories");

  // Toolchains are mounted read-only, so the user can run them but not change them for later steps or runs.
  const readOnly = (from, to) => {
    sudo(["install", "-d", "-m", "0755", "-o", "root", "-g", "root", to], `creating ${to}`);
    sudo(["mount", "--bind", from, to], `mounting ${from}`);
    sudo(["mount", "-o", "remount,bind,ro", to], `making ${to} read-only`);
  };
  readOnly(path.dirname(path.dirname(fs.realpathSync(process.execPath))), `${tools}/node`);
  const rustupHome = process.env.RUSTUP_HOME || path.join(process.env.HOME, ".rustup");
  const cargoBin = path.join(process.env.CARGO_HOME || path.join(process.env.HOME, ".cargo"), "bin");
  const rust = fs.existsSync(rustupHome) && fs.existsSync(cargoBin);
  if (rust) {
    readOnly(rustupHome, `${tools}/rustup`);
    readOnly(cargoBin, `${tools}/cargo-bin`);
  }
  const format = { 40: "sha1", 64: "sha256" }[tree.length];

  // The whole environment of the isolated user: an allowlist, never inherited.
  const env = {
    HOME: home, USER: user, LOGNAME: user, SHELL: "/bin/sh", LANG: "C.UTF-8", CI: "true", TMPDIR: `${home}/tmp`,
    PATH: [`${tools}/node/bin`, ...(rust ? [`${tools}/cargo-bin`] : []), SYSTEM.PATH].join(":"),
    npm_config_cache: `${home}/.npm`,
    ...(rust ? { RUSTUP_HOME: `${tools}/rustup`, CARGO_HOME: `${home}/.cargo` } : {}),
    ...Object.fromEntries(["TURBO_CACHE", "RUSTUP_TOOLCHAIN"].filter((name) => process.env[name]).map((name) => [name, process.env[name]])),
  };
  // Every process started as the isolated user first checks for the stop marker that the step shell writes as root, next
  // to the user directory, when the step ends: once it is there, nothing new can start as that user.
  const asUser = (args) => ["sudo", "-n", "-u", user, "--", "env", "-i", `--chdir=${src}`, ...Object.entries(env).map(([name, value]) => `${name}=${value}`),
    "/bin/sh", "-c", "test ! -e \"$0\" || exit 125; exec \"$@\"", stop, ...args];
  const runAsUser = (args, what) => {
    const [command, ...rest] = asUser(args);
    return system(command, rest, what);
  };

  // Turbo tasks drop RUSTUP_HOME and CARGO_HOME, so the default homes must lead to the same toolchain.
  if (rust) runAsUser(["ln", "-s", "--", `${tools}/rustup`, `${home}/.rustup`], "linking the Rust toolchain");

  // No checkout credentials persisted in the checkout this copy comes from (persist-credentials: false). Only the kinds
  // of setting are printed: a key can hold a URL with a credential in it.
  const gitConfig = path.join(workspace, ".git", "config");
  if (!fs.lstatSync(path.join(workspace, ".git"), { throwIfNoEntry: false })?.isDirectory()) fail("the checkout has no .git directory");
  const persisted = spawnSync("git", ["config", "--file", gitConfig, "--name-only", "--get-regexp", "^(include|includeif)\\.|^credential\\.|^http\\..*extraheader$|^url\\..*\\.(push)?insteadof$"], { cwd: "/", env: SYSTEM, stdio: ["ignore", "pipe", "pipe"] });
  const kinds = (keys) => [...new Set(keys.split("\n").filter(Boolean).map((key) => key.startsWith("http.") ? "http.<url>.extraheader" : key.startsWith("url.") ? `url.<base>.${key.split(".").at(-1)}` : key.split(".")[0]))];
  if (persisted.status === 0) fail(`the checkout persisted credentials in .git/config (${kinds(persisted.stdout.toString()).join(", ")})`);
  if (persisted.status !== 1) fail(`cannot read .git/config in the checkout: ${lastLine(persisted.stderr) || `exit ${persisted.status}`}`);
  // Nor a URL with user info in any setting, in its name or its value (a remote or push URL, also in the remote helper
  // syntax, a proxy, a URL-scoped setting): a token can be the user name or the password.
  const settings = spawnSync("git", ["config", "--file", gitConfig, "--null", "--list"], { cwd: "/", env: SYSTEM, stdio: ["ignore", "pipe", "pipe"] });
  if (settings.status !== 0) fail(`cannot read .git/config in the checkout: ${lastLine(settings.stderr) || `exit ${settings.status}`}`);
  const userInfo = settings.stdout.toString().split("\0").filter(Boolean).map((entry) => entry.split("\n"))
    .filter((entry) => /:\/\/[^/?#\s]*@/.test(entry.join("\n")))
    .map(([key]) => key.split(".").length > 2 ? `${key.split(".")[0]}.<name>.${key.split(".").at(-1)}` : key);
  if (userInfo.length) fail(`the checkout persisted credentials in .git/config (${[...new Set(userInfo)].join(", ")})`);

  // The checkout itself, .git included, is closed to the isolated user, which gets a copy instead.
  const checkoutGit = path.join(workspace, ".git");
  sudo(["chmod", "0700", checkoutGit], "closing .git in the checkout");

  // The private copy the check runs in: the checkout as Depot patched it, without the command file and without .git.
  // The extracting tar runs as the isolated user, so it checks the stop marker first, as every such process does.
  const copy = (from, to, args, what) => system("bash", ["-c",
    "set -o pipefail; from=$1 user=$2 to=$3 stop=$4; shift 4; tar -C \"$from\" --anchored -cf - \"$@\" | sudo -n -u \"$user\" -- env -i PATH=/usr/bin:/bin /bin/sh -c \"test ! -e \\\"\\$0\\\" || exit 125; exec tar -C \\\"\\$1\\\" -xf -\" \"$stop\" \"$to\"",
    "copy", from, user, to, stop, ...args], what);
  copy(workspace, src, ["--exclude=./.depot/agent-check.command", "--exclude=./.git", "--", "."], "copying the source");
  // Of .git, only what git needs to read the repository, each file chosen by its name and, for the text ones, checked
  // for what git writes there: HEAD, refs and packed-refs naming objects, shallow, and object files and pack data. The
  // rest stays out: the config (a minimal one is written below), objects/info (which can name other object stores),
  // hooks, logs, the index (rebuilt below) and any other file.
  // A ref name as git allows it: no control character, space, ~, ^, :, ?, *, [ or backslash.
  const oid = "(?:[0-9a-f]{40}|[0-9a-f]{64})", refName = "refs/[^\\x00-\\x20\\x7f~^:?*[\\\\]+";
  const refContent = new RegExp(`^(?:${oid}|ref: ${refName})\\n?$`);
  const gitFiles = [
    [/^HEAD$/, refContent],
    [new RegExp(`^${refName}$`), refContent],
    [/^packed-refs$/, new RegExp(`^(?:(?:# pack-refs with:[^\\n]*|\\^${oid}|${oid} ${refName})\\n)*$`)],
    [/^shallow$/, new RegExp(`^(?:${oid}\\n)*$`)],
    [new RegExp(`^objects/(?:[0-9a-f]{2}/(?:[0-9a-f]{38}|[0-9a-f]{62})|pack/pack-${oid}\\.(?:pack|idx|rev))$`)],
  ];
  // Names stay bytes throughout (a ref name need not be UTF-8); patterns see them as Latin-1, one character per byte.
  const bytes = (...parts) => Buffer.concat(parts.map((part) => typeof part === "string" ? Buffer.from(part) : part));
  const gitMembers = ["", "/objects", "/refs"].map((dir) => bytes(`./.git${dir}`));
  const pickGit = (dir) => {
    for (const entry of fs.readdirSync(bytes(checkoutGit, "/", dir), { encoding: "buffer", withFileTypes: true })) {
      const name = dir.length ? bytes(dir, "/", entry.name) : entry.name;
      const text = name.toString("latin1");
      if (entry.isDirectory() && /^(objects|refs)(\/|$)/.test(text)) pickGit(name);
      const rule = entry.isFile() && gitFiles.find(([pattern]) => pattern.test(text));
      if (!rule) continue;
      if (rule[1] && !rule[1].test(fs.readFileSync(bytes(checkoutGit, "/", name), "latin1"))) fail("the checkout .git holds a HEAD, ref, packed-refs or shallow file unlike what git writes");
      gitMembers.push(bytes("./.git/", name));
    }
  };
  pickGit(Buffer.alloc(0));
  const gitList = path.join(process.env.RUNNER_TEMP, "agent-check-git-files");
  fs.writeFileSync(gitList, bytes(...gitMembers.flatMap((name) => [name, "\0"])), { flag: "wx" });
  copy(workspace, src, ["--null", "--no-recursion", "-T", gitList], "copying the repository");
  const repositoryConfig = path.join(process.env.RUNNER_TEMP, "agent-check-git-config");
  fs.writeFileSync(repositoryConfig, `[core]\n\trepositoryformatversion = ${format === "sha256" ? 1 : 0}\n\tfilemode = true\n\tbare = false\n${format === "sha256" ? "[extensions]\n\tobjectformat = sha256\n" : ""}`, { flag: "wx" });
  sudo(["install", "-m", "0444", "-o", "root", "-g", "root", repositoryConfig, `${src}/.git/config`], "writing the repository config");
  if (fs.existsSync(path.join(process.env.HOME, ".npm"))) copy(path.join(process.env.HOME, ".npm"), `${home}/.npm`, ["--exclude=./_logs", "--", "."], "copying the npm download cache");

  // The copy must be exactly the screened commit: a skipped patch, a partial one or another checkout gives another tree.
  // The tree is hashed from the bytes, modes and link targets as they are on disk, without git, so no attribute, filter
  // or setting in the copy can change what is hashed or run anything.
  function hashTree(root, algorithm) {
    const fs = require("node:fs");
    const crypto = require("node:crypto");
    const object = (type, body) => crypto.createHash(algorithm).update(`${type} ${body.length}\0`).update(body).digest();
    const slash = Buffer.from("/");
    const walk = (dir, top) => {
      const entries = [];
      for (const name of fs.readdirSync(dir, { encoding: "buffer" })) {
        if (top && name.equals(Buffer.from(".git"))) continue;
        const file = Buffer.concat([dir, slash, name]);
        const info = fs.lstatSync(file);
        if (info.isDirectory()) {
          const id = walk(file, false);
          if (id) entries.push({ name, mode: "40000", key: Buffer.concat([name, slash]), id });
        } else if (info.isSymbolicLink()) {
          entries.push({ name, mode: "120000", key: name, id: object("blob", fs.readlinkSync(file, { encoding: "buffer" })) });
        } else if (info.isFile()) {
          entries.push({ name, mode: info.mode & 0o100 ? "100755" : "100644", key: name, id: object("blob", fs.readFileSync(file)) });
        } else {
          throw new Error(`${file} is not a file, a directory or a symbolic link`);
        }
      }
      // Git leaves out empty directories, and sorts a directory as its name followed by a slash.
      if (!entries.length) return undefined;
      entries.sort((a, b) => Buffer.compare(a.key, b.key));
      return object("tree", Buffer.concat(entries.flatMap((entry) => [Buffer.from(`${entry.mode} `), entry.name, Buffer.from("\0"), entry.id])));
    };
    try {
      process.stdout.write((walk(Buffer.from(root), true) ?? object("tree", Buffer.alloc(0))).toString("hex"));
    } catch (error) {
      // One line that names the cause, which is the line the step reports.
      process.stderr.write(`${String(error.message).replace(/\s+/g, " ")}\n`);
      process.exit(1);
    }
  }
  const actual = runAsUser(["node", "-e", `(${hashTree})(...JSON.parse(process.argv[1]))`, JSON.stringify([src, format])], "hashing the source").trim();
  if (actual !== tree) fail(`the source the check would run on (tree ${actual}) is not the screened commit (tree ${tree}): the upload was not applied as sent, or another checkout replaced it`);
  console.log(`agent-check source: tree ${actual}, as screened`);
  // The index of the copy is the screened tree (every file of the copy, which is exactly that tree), so git ls-files
  // and git diff see the files the upload added; HEAD stays the checked-out commit. While the index is built, an
  // info/attributes file (which outranks every .gitattributes) turns off every conversion, so no line-ending rule or
  // filter the upload adds changes the verified bytes on their way in; it is removed again afterwards, with its folder.
  // This runs before the probe, so git reads no system or global config here and runs no hook or fsmonitor: a hook
  // path in the config of the runner could otherwise point into the upload.
  const indexed = runAsUser(["sh", "-c", "export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null && g() { git -c core.hooksPath=/dev/null -c core.fsmonitor=false \"$@\"; } && a=$(g rev-parse --git-path info/attributes) && mkdir -p \"${a%/*}\" && printf \"* -text -eol -filter -ident -working-tree-encoding\\n\" > \"$a\" && g read-tree HEAD && g add --all --force -- . && rm -f \"$a\" && rmdir \"${a%/*}\" && g write-tree"], "building the index of the copy").trim();
  if (indexed !== tree) fail(`the index of the copy (tree ${indexed}) is not the screened tree (tree ${tree})`);

  // What the isolated user can reach, found in two parts. As root, a lister walks the whole file system (the kernel views
  // aside) and sends every path back here, where its name is searched; regular files go on to the probe, which runs as
  // the isolated user, in its environment, and opens each one itself, so its own permissions decide what it can read,
  // including files in directories it can enter but not list and the read-only toolchain mounts. It sends back what it
  // read, and this side searches that for the credential values, which never reach the isolated user.
  function list(roots, prune, keep, software, since) {
    const fs = require("node:fs");
    const slash = Buffer.from("/");
    const under = (file, dirs) => dirs.some((dir) => file.equals(Buffer.from(dir)) || file.subarray(0, dir.length + 1).equals(Buffer.from(`${dir}/`)));
    let pending = [], size = 0, unchanged = 0;
    const flush = () => {
      for (let rest = Buffer.concat(pending); rest.length;) {
        try {
          rest = rest.subarray(fs.writeSync(1, rest));
        } catch (error) {
          if (error.code !== "EAGAIN") throw error;
        }
      }
      pending = [];
      size = 0;
    };
    // A record: f (a regular file to read), l (a symbolic link, whose target the isolated user reads where it can reach
    // the link) or n (any other entry, for its name), the path, then a NUL byte.
    const emit = (type, file) => {
      pending.push(Buffer.from(type), file, Buffer.from([0]));
      size += file.length + 2;
      if (size > 1024 * 1024) flush();
    };
    const stack = roots.map((root) => Buffer.from(root));
    while (stack.length) {
      const dir = stack.pop();
      let names;
      try {
        names = fs.readdirSync(dir, { encoding: "buffer" });
      } catch {
        continue;
      }
      for (const name of names) {
        const file = dir.equals(slash) ? Buffer.concat([slash, name]) : Buffer.concat([dir, slash, name]);
        if (under(file, prune) && !under(file, keep)) continue;
        let info;
        try {
          info = fs.lstatSync(file);
        } catch {
          continue;
        }
        if (info.isDirectory()) {
          emit("n", file);
          stack.push(file);
        } else if (info.isSymbolicLink()) {
          emit("l", file);
        } else if (info.isFile() && !(under(file, software) && info.ctimeMs / 1000 < since)) {
          emit("f", file);
        } else {
          // Installed software unchanged since the machine started can hold no credential issued for this job.
          if (info.isFile()) unchanged += 1;
          emit("n", file);
        }
      }
    }
    pending.push(Buffer.from(`s${JSON.stringify({ unchanged })}`), Buffer.from([0]));
    flush();
  }
  function probe(chunk, overlap) {
    const fs = require("node:fs");
    const { spawnSync } = require("node:child_process");
    const send = (type, name, data) => {
      const label = Buffer.from(name);
      const head = Buffer.alloc(9);
      head.write(type, 0, "latin1");
      head.writeUInt32BE(label.length, 1);
      head.writeUInt32BE(data.length, 5);
      for (let rest = Buffer.concat([head, label, data]); rest.length;) {
        try {
          rest = rest.subarray(fs.writeSync(1, rest));
        } catch (error) {
          if (error.code !== "EAGAIN") throw error;
        }
      }
    };
    const stats = { files: 0, links: 0, unreadable: 0, processes: 0 };
    // One buffer for every file: each read starts again at its beginning, and send writes a chunk out before the next.
    const buffer = Buffer.alloc(overlap + chunk);
    // Every byte of a file, in chunks that overlap, so a value never falls between two of them.
    const scan = (file) => {
      let fd;
      try {
        fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
        if (!fs.fstatSync(fd).isFile()) return;
        let kept = 0, read;
        while ((read = fs.readSync(fd, buffer, kept, chunk, null)) > 0) {
          const end = kept + read;
          send("F", file, buffer.subarray(0, end));
          // The last bytes of this chunk start the next one.
          kept = Math.min(overlap, end);
          buffer.copy(buffer, 0, end - kept, end);
        }
        stats.files += 1;
      } catch {
        stats.unreadable += 1;
      } finally {
        if (fd !== undefined) fs.closeSync(fd);
      }
    };
    let rest = Buffer.alloc(0);
    process.stdin.on("data", (data) => {
      const all = rest.length ? Buffer.concat([rest, data]) : data;
      let start = 0, at;
      while ((at = all.indexOf(0, start)) >= 0) {
        const kind = String.fromCharCode(all[start]), file = all.subarray(start + 1, at);
        start = at + 1;
        if (kind === "f") scan(file);
        else {
          // The target of a link, as this user reads it without following it.
          try {
            send("F", `the target of the link ${file}`, fs.readlinkSync(file, { encoding: "buffer" }));
            stats.links += 1;
          } catch {
            stats.unreadable += 1;
          }
        }
      }
      rest = all.subarray(start);
    });
    process.stdin.on("end", () => {
      try {
        send("F", "/proc/cmdline", fs.readFileSync("/proc/cmdline"));
      } catch {}
      for (const pid of fs.readdirSync("/proc").filter((name) => /^[0-9]+$/.test(name))) {
        stats.processes += 1;
        for (const part of ["environ", "cmdline"]) {
          try {
            send("F", `/proc/${pid}/${part}`, fs.readFileSync(`/proc/${pid}/${part}`));
          } catch {}
        }
      }
      send("F", "its own environment", Buffer.from(Object.entries(process.env).map(([name, value]) => `${name}=${value}`).join("\0")));
      const writable = ["/var/run/docker.sock", "/run/docker.sock", "/run/containerd/containerd.sock", "/run/buildkit/buildkitd.sock", "/run/podman/podman.sock"].filter((socket) => {
        try {
          fs.accessSync(socket, fs.constants.W_OK);
          return true;
        } catch {
          return false;
        }
      });
      const sudo = spawnSync("sudo", ["-n", "true"], { stdio: "ignore" });
      send("P", "access", Buffer.from(JSON.stringify({ uid: process.getuid(), euid: process.geteuid(), groups: process.getgroups(), sudo: sudo.status === 0, writable, stats })));
    });
  }
  // Installed software is read only where it changed since an hour before the machine started: a credential issued for
  // this job can only be in a file written since then. The toolchain mounts are read whole: they expose to the isolated
  // user files it could not otherwise reach, which could hold a long-lived token however old they are.
  const software = ["/usr", "/opt", "/snap", "/boot", "/var/lib/docker", "/var/lib/containerd"];
  const booted = Number(/^btime (\d+)$/m.exec(fs.readFileSync("/proc/stat", "utf8"))?.[1]);
  if (!booted) fail("cannot read when the machine started");
  const budget = Number(process.env.AGENT_CHECK_PROBE_SECONDS || 900);
  if (!Number.isInteger(budget) || budget < 1) fail("AGENT_CHECK_PROBE_SECONDS must be a whole number of seconds");
  const budgetMs = budget * 1000;
  // The lister runs as root, so it carries its own time limit (coreutils timeout, as root, started before the probe
  // timer) rather than being signalled later by a saved process number.
  const lister = spawn("sudo", ["-n", "--", "timeout", "-k", "5", String(budget), process.execPath, "-e", `(${list})(...JSON.parse(process.argv[1]))`,
    JSON.stringify([["/", "/dev/shm"], ["/proc", "/sys", "/dev"], ["/dev/shm"], software, booted - 3600])], { cwd: "/", env: SYSTEM, stdio: ["ignore", "pipe", "inherit"] });
  const [probeCommand, ...probeArgs] = asUser(["node", "-e", `(${probe})(...JSON.parse(process.argv[1]))`, JSON.stringify([4 * 1024 * 1024, OVERLAP])]);
  const child = spawn(probeCommand, probeArgs, { cwd: "/", env: SYSTEM, stdio: ["pipe", "pipe", "inherit"] });
  // A probe that stops early fails the step when it closes, not with a broken pipe here.
  child.stdin.on("error", () => {});
  // Ends every process of the isolated user: kill -1 from that user reaches all of them at once (its real user id is
  // enough), so a process that keeps forking cannot outrun it. -> whether none is left, by real or effective user id.
  const stopUser = () => {
    const left = () => ["-u", "-U"].some((flag) => spawnSync("pgrep", [flag, user], { cwd: "/", env: SYSTEM, stdio: "ignore" }).status !== 1);
    for (let attempt = 0; attempt < 20 && left(); attempt += 1) {
      spawnSync("sudo", ["-n", "-u", user, "--", "kill", "-KILL", "-1"], { cwd: "/", env: SYSTEM, stdio: "ignore" });
      for (const flag of ["-u", "-U"]) spawnSync("sudo", ["-n", "pkill", "-KILL", flag, user], { cwd: "/", env: SYSTEM, stdio: "ignore" });
    }
    return !left();
  };
  const timedOut = () => {
    stopUser();
    fail(`the credential probe did not finish in ${budget} s`);
  };
  const timer = setTimeout(timedOut, budgetMs);
  const found = new Map();
  // -> whether any credential turned up.
  const look = (credential, where) => {
    let hit = false;
    for (const needle of needles) {
      if (!credential.includes(needle.bytes)) continue;
      found.set(needle.name, found.get(needle.name) ?? where);
      hit = true;
    }
    return hit;
  };
  let listed = 0, listing, listerCode, records = Buffer.alloc(0);
  // Records from the lister: every name is searched, and regular files and links go on to the probe (paused while it
  // catches up).
  lister.stdout.on("data", (data) => {
    const all = records.length ? Buffer.concat([records, data]) : data;
    const forward = [];
    let start = 0, at;
    while ((at = all.indexOf(0, start)) >= 0) {
      const type = String.fromCharCode(all[start]);
      const file = all.subarray(start + 1, at);
      start = at + 1;
      if (type === "s") {
        listing = JSON.parse(file.toString("utf8"));
        continue;
      }
      listed += 1;
      // A path that holds a credential never reaches the isolated user, which may not be able to list its directory.
      if (look(file, `the name ${file.toString("utf8")}`)) continue;
      if (type === "f" || type === "l") forward.push(Buffer.from(type), file, Buffer.from([0]));
    }
    records = all.subarray(start);
    if (forward.length && !child.stdin.write(Buffer.concat(forward))) {
      lister.stdout.pause();
      child.stdin.once("drain", () => lister.stdout.resume());
    }
  });
  lister.on("close", (code, signal) => {
    listerCode = code === 0 && !records.length && listing ? 0 : signal ?? `exit ${code}`;
    child.stdin.end();
  });
  let access, chunks = [], buffered = 0;
  // Frames from the probe: a type byte, the label and data lengths (32-bit big-endian), the label, the data. Chunks are
  // joined only once a whole frame has arrived.
  let needed = 9;
  child.stdout.on("data", (chunk) => {
    chunks.push(chunk);
    buffered += chunk.length;
    while (buffered >= needed) {
      let pending = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks);
      needed = 9 + pending.readUInt32BE(1) + pending.readUInt32BE(5);
      if (pending.length < needed) {
        chunks = [pending];
        break;
      }
      const labelEnd = 9 + pending.readUInt32BE(1);
      const type = pending.toString("latin1", 0, 1), label = pending.toString("utf8", 9, labelEnd), data = pending.subarray(labelEnd, needed);
      if (type === "P") access = JSON.parse(data.toString("utf8"));
      look(data, label);
      pending = pending.subarray(needed);
      chunks = pending.length ? [pending] : [];
      buffered = pending.length;
      needed = 9;
    }
  });
  child.on("close", (code, signal) => {
    clearTimeout(timer);
    // timeout exits 124 when the lister ran out of time.
    if (listerCode === "exit 124") timedOut();
    if (code !== 0 || buffered || !access) fail(`the credential probe did not finish (${signal ?? `exit ${code}`})`);
    if (listerCode !== 0) fail(`the file listing for the credential probe did not finish (${listerCode ?? "still running"})`);
    if (found.size) fail(`the isolated user can read ${[...found].map(([name, where]) => `${name} (in ${where})`).join(", ")}`);
    if (access.uid === 0 || access.euid === 0 || access.sudo) fail("the isolated user has root or sudo rights");
    if (access.groups.some((group) => group !== gid)) fail(`the isolated user is in other groups (${access.groups.join(", ")})`);
    if (access.writable.length) fail(`the isolated user can write ${access.writable.join(", ")}`);
    const { files, links, unreadable, processes } = access.stats;
    console.log(`agent-check isolation: user ${user} (uid ${access.uid}), no sudo, no container socket; ${names.join(", ")} not found in ${listed} path names, the ${files} files it can read, the targets of the ${links} links it can reach, the kernel command line, the environments and command lines of ${processes} processes or its own environment (skipped: ${unreadable} files and links it cannot reach, ${listing.unchanged} files of installed software unchanged since the machine started)`);
    run();
  });

  function run() {
    if (!stopUser()) fail("a process of the isolated user is still running");
    let setup;
    try {
      setup = JSON.parse(process.env.AGENT_CHECK_SETUP);
    } catch {}
    if (!Array.isArray(setup) || !setup.every((step) => Array.isArray(step) && step.length && step.every((arg) => typeof arg === "string"))) fail("AGENT_CHECK_SETUP must be a JSON array of argv arrays");
    // The setup and the argv reach the user in a file it can read but not change (an argv can be longer than one
    // argument may be), and the launcher reads it before the setup runs any code from the checkout.
    const draft = path.join(process.env.RUNNER_TEMP, "agent-check-launch.json");
    fs.writeFileSync(draft, JSON.stringify({ setup, argv }), { flag: "wx" });
    sudo(["install", "-m", "0444", "-o", "root", "-g", "root", draft, `${base}/launch.json`], "writing the launch file");
    function launch(file) {
      const path = require("node:path");
      const { spawnSync } = require("node:child_process");
      const { setup, argv } = JSON.parse(require("node:fs").readFileSync(file, "utf8"));
      // A command killed by a signal reports 128 + the signal number, as a shell would.
      const status = (result) => result.status ?? (result.signal ? 128 + (require("node:os").constants.signals[result.signal] ?? 0) : 1);
      for (const step of setup) {
        console.log(`agent-check setup: ${step.join(" ")}`);
        const result = spawnSync(step[0], step.slice(1), { stdio: "inherit" });
        if (result.error || result.status !== 0) {
          console.error(`agent-check setup failed: ${step.join(" ")}`);
          process.exit(result.error ? 127 : status(result) || 1);
        }
      }
      // Bare commands such as vitest come from the installed packages, as under npm exec.
      const env = { ...process.env, PATH: [path.resolve("node_modules/.bin"), process.env.PATH].join(path.delimiter) };
      const result = spawnSync(argv[0], argv.slice(1), { stdio: "inherit", env });
      if (result.error) {
        console.error(`could not run ${JSON.stringify(argv[0])}: ${result.error.code ?? "error"}`);
        process.exit(127);
      }
      process.exit(status(result));
    }
    const [command, ...args] = asUser(["node", "-e", `(${launch})(process.argv[1])`, `${base}/launch.json`]);
    // The whole confirmation line is written before anything from the checkout runs, however long the argv.
    process.stdout.write(`REMOTE_CHECK_COMMAND nonce=${nonce} tree=${actual} isolation=checked argv=${JSON.stringify(argv)}\n`, () => {
      const result = spawnSync(command, args, { cwd: "/", env: SYSTEM, stdio: "inherit" });
      // Nothing the check started outlives it.
      if (!stopUser()) {
        console.log("::error::a process of the isolated user is still running after the check");
        process.exitCode = 1;
        return;
      }
      process.exitCode = result.error ? 127 : result.status ?? 1;
    });
  }
' &
  launcher=$!
  wait "$launcher"
}

case "${1-}" in
  read) read_command ;;
  run) run_command ;;
  *) echo 'Usage: depot-agent-check.sh read|run' >&2; exit 2 ;;
esac
