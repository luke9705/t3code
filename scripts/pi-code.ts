#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalDate:off globalTimers:off
// L3 against one profile: the same data directory and origin for dev, start and ship.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeHttp from "node:http";

const repoRoot = NodePath.resolve(import.meta.dirname, "..");
const home = NodeOS.homedir();
const profileDir = NodePath.join(home, "Library", "Application Support", "Pi code");
const releaseDir = NodePath.join(profileDir, "release", "server");
const serverLog = NodePath.join(profileDir, "server.log");
const ownerFile = NodePath.join(profileDir, "launcher-owner.json");

const host = "127.0.0.1";
const webPort = 3773;
const serverPort = 13773;
const origin = `http://${host}:${webPort}`;

const node = NodeChildProcess.execSync("command -v node", { encoding: "utf8" }).trim();
const vp = NodePath.join(repoRoot, "node_modules", ".bin", "vp");

const modes = [
  "desktop",
  "desktop:build",
  "desktop:dev",
  "dev",
  "start",
  "ship",
  "stop",
  "status",
] as const;
type Mode = (typeof modes)[number];
const mode = process.argv[2] as Mode | undefined;
if (mode === undefined || !modes.includes(mode)) {
  console.log(`Usage: node scripts/l3.ts <${modes.join("|")}>`);
  process.exit(2);
}

// L3 shares ~/.pi/agent/sessions with the Pi CLI; PI_CODING_AGENT_SESSION_DIR stays unset.
const profileEnv = (): NodeJS.ProcessEnv => ({
  HOME: home,
  USER: NodeOS.userInfo().username,
  LOGNAME: NodeOS.userInfo().username,
  PATH: `${NodePath.join(repoRoot, "node_modules", ".bin")}:${home}/.local/bin:${NodePath.dirname(node)}:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin`,
  TMPDIR: NodePath.join(home, ".pi", "tmp"),
  T3CODE_TELEMETRY_ENABLED: "false",
});

const portOwner = (port: number): number | undefined => {
  const result = NodeChildProcess.spawnSync(
    "lsof",
    ["-nP", "-t", `-iTCP:${port}`, "-sTCP:LISTEN"],
    { encoding: "utf8" },
  );
  if (result.error || (result.status !== 0 && (result.status !== 1 || result.stderr.trim())))
    throw result.error ?? new Error(`Could not inspect port ${port}: ${result.stderr}`);
  const found = result.stdout.trim();
  return found === "" ? undefined : Number(found.split("\n")[0]);
};

type Owner = { pid: number; started: string; checkout: string };

const startedAt = (pid: number) => {
  if (!Number.isSafeInteger(pid) || pid <= 1) throw new Error("Invalid launcher PID");
  const result = NodeChildProcess.spawnSync("ps", ["-p", String(pid), "-o", "lstart="], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
  });
  if (result.error || (result.status !== 0 && result.status !== 1))
    throw result.error ?? new Error(`Could not inspect PID ${pid}`);
  return result.stdout.trim();
};

const recordChild = (child: NodeChildProcess.ChildProcess): Owner => {
  if (child.pid === undefined) throw new Error("Could not spawn launcher child");
  const owner = { pid: child.pid, started: startedAt(child.pid), checkout: repoRoot };
  if (!owner.started) throw new Error(`Child ${owner.pid} exited during startup`);
  try {
    NodeFS.writeFileSync(ownerFile, JSON.stringify(owner), { flag: "wx", mode: 0o600 });
  } catch (error) {
    child.kill();
    throw error;
  }
  return owner;
};

const stopOwner = async (owner: Owner) => {
  if (!owner.started) throw new Error("Invalid launcher receipt");
  if (startedAt(owner.pid) !== owner.started) return;
  if (owner.checkout !== repoRoot) throw new Error(`Already running from ${owner.checkout}`);
  process.kill(owner.pid, "SIGTERM");
  for (let i = 0; i < 100 && startedAt(owner.pid) === owner.started; i++)
    await NodeTimersPromises.setTimeout(200);
  if (startedAt(owner.pid) === owner.started) throw new Error(`PID ${owner.pid} did not stop`);
};

const checkOwner = async (stop: boolean) => {
  if (NodeFS.existsSync(ownerFile)) {
    const owner: Owner = JSON.parse(NodeFS.readFileSync(ownerFile, "utf8"));
    if (!owner.started) throw new Error("Invalid launcher receipt");
    if (stop) await stopOwner(owner);
    else if (startedAt(owner.pid) === owner.started)
      throw new Error(`Already running from ${owner.checkout}`);
    NodeFS.unlinkSync(ownerFile);
  }
  for (const port of [webPort, serverPort]) {
    const pid = portOwner(port);
    if (pid !== undefined) throw new Error(`Port ${port} in use by PID ${pid}; stop it manually.`);
  }
};

const activeRunCount = (): number => {
  const db = new NodeSqlite.DatabaseSync(NodePath.join(profileDir, "userdata", "statev2.sqlite"), {
    readOnly: true,
  });
  try {
    return db
      .prepare(
        "select 1 from orchestration_v2_projection_runs where status in ('preparing','starting','running','waiting') limit 1",
      )
      .all().length;
  } finally {
    db.close();
  }
};

const waitForIdle = async (): Promise<void> => {
  if (!NodeFS.existsSync(NodePath.join(profileDir, "userdata", "statev2.sqlite"))) return;
  if (activeRunCount() === 0) return;
  console.log("Waiting for the active turns to finish...");
  while (activeRunCount() > 0) await NodeTimersPromises.setTimeout(1000);
};

const httpOk = (url: string): Promise<number | undefined> =>
  new Promise((resolve) => {
    const req = NodeHttp.request(url, { timeout: 1000 }, (response) => {
      response.resume();
      resolve(response.statusCode);
      req.destroy();
    });
    req.on("error", () => resolve(undefined));
    req.on("timeout", () => {
      req.destroy();
      resolve(undefined);
    });
    req.end();
  });

const waitForOrigin = async (path: string): Promise<void> => {
  for (let i = 0; i < 150; i++) {
    if ((await httpOk(`${origin}${path}`)) === 200) return;
    await NodeTimersPromises.setTimeout(200);
  }
  throw new Error(`${origin}${path} did not answer`);
};

const status = () => {
  const web = portOwner(webPort);
  const api = portOwner(serverPort);
  if (web === undefined && api === undefined) return console.log("L3 is not running.");
  const command = (pid: number | undefined) =>
    pid === undefined
      ? "-"
      : NodeChildProcess.spawnSync("ps", ["-o", "command=", "-p", String(pid)], {
          encoding: "utf8",
        })
          .stdout.trim()
          .slice(0, 110);
  console.log(`profile: ${profileDir}`);
  console.log(`web  ${webPort}: ${web ?? "-"} ${command(web)}`);
  console.log(`api ${serverPort}: ${api ?? "-"} ${command(api)}`);
};

const dev = async (runnerMode: "dev" | "dev:desktop" = "dev"): Promise<void> => {
  await waitForIdle();
  await checkOwner(true);
  NodeFS.mkdirSync(profileDir, { recursive: true });
  const child = NodeChildProcess.spawn(
    node,
    [
      NodePath.join(repoRoot, "scripts", "dev-runner.ts"),
      runnerMode,
      "--home-dir",
      profileDir,
      "--host",
      host,
      "--port",
      String(serverPort),
      "--web-port",
      String(webPort),
    ],
    { cwd: repoRoot, env: profileEnv(), stdio: "inherit" },
  );
  recordChild(child);
  const stop = () => {
    child.kill("SIGINT");
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  await new Promise<void>((resolve) => child.on("exit", () => resolve()));
};

const start = async (): Promise<void> => {
  await checkOwner(false);
  NodeFS.mkdirSync(profileDir, { recursive: true });
  const log = NodeFS.openSync(serverLog, "a");
  const child = NodeChildProcess.spawn(
    node,
    [
      NodePath.join(releaseDir, "bin.mjs"),
      "serve",
      "--host",
      host,
      "--port",
      String(webPort),
      "--base-dir",
      profileDir,
    ],
    {
      cwd: profileDir,
      env: { ...profileEnv(), NODE_ENV: "production" },
      stdio: ["ignore", log, log],
      detached: true,
    },
  );
  NodeFS.closeSync(log);
  const owner = recordChild(child);
  child.unref();
  try {
    await waitForOrigin("/");
    if (startedAt(owner.pid) !== owner.started || portOwner(webPort) !== owner.pid)
      throw new Error(`Release ${owner.pid} is not serving ${origin}`);
  } catch (error) {
    await stopOwner(owner);
    throw error;
  }
  console.log(`Started L3 release ${child.pid} on ${origin}`);
};

const ship = async (): Promise<void> => {
  console.log("Building web and server...");
  NodeChildProcess.execFileSync(vp, ["run", "--filter", "@t3tools/web", "build"], {
    cwd: repoRoot,
    stdio: "inherit",
  });
  NodeChildProcess.execFileSync(vp, ["run", "--filter", "t3", "build:bundle"], {
    cwd: repoRoot,
    stdio: "inherit",
  });
  const parent = NodePath.dirname(releaseDir);
  NodeFS.mkdirSync(parent, { recursive: true });
  const stage = NodeFS.mkdtempSync(NodePath.join(parent, "l3-ship-"));
  const next = NodePath.join(stage, "next");
  NodeFS.cpSync(NodePath.join(repoRoot, "apps", "server", "dist"), next, { recursive: true });
  NodeFS.cpSync(NodePath.join(repoRoot, "apps", "web", "dist"), NodePath.join(next, "client"), {
    recursive: true,
  });
  NodeFS.accessSync(NodePath.join(next, "bin.mjs"));
  NodeFS.accessSync(NodePath.join(next, "client", "index.html"));
  await waitForIdle();
  await checkOwner(true);
  const previous = NodePath.join(stage, "previous");
  let moved = false;
  let activated = false;
  try {
    if (NodeFS.existsSync(releaseDir)) {
      NodeFS.renameSync(releaseDir, previous);
      moved = true;
    }
    NodeFS.renameSync(next, releaseDir);
    activated = true;
    await start();
  } catch (error) {
    if (activated) NodeFS.renameSync(releaseDir, next);
    if (moved) NodeFS.renameSync(previous, releaseDir);
    if (NodeFS.existsSync(releaseDir)) await start();
    throw error;
  }
  if (moved) console.log(`Previous release kept at ${previous}`);
};

const desktopDir = NodePath.join(repoRoot, "apps", "desktop");
const desktopMain = NodePath.join(desktopDir, "dist-electron", "main.cjs");

// The built desktop app is the production flavor (T3 Code (Beta), t3code://) on this profile, so it
// holds the same threads, settings and ports as the dev runner. The dev flavor exists only behind
// Vite (`pnpm dev:desktop`).
const desktop = async (): Promise<void> => {
  if (!NodeFS.existsSync(desktopMain)) {
    throw new Error("No desktop build. Run `node scripts/l3.ts desktop:build` first.");
  }
  await waitForIdle();
  await checkOwner(true);
  NodeFS.mkdirSync(profileDir, { recursive: true });
  const env = {
    ...profileEnv(),
    T3CODE_PORT: String(serverPort),
    T3CODE_HOME: profileDir,
  };
  const executable = NodeChildProcess.execFileSync(
    node,
    [
      "-e",
      `import(${JSON.stringify(NodePath.join(desktopDir, "scripts", "electron-launcher.mjs"))}).then((m) => process.stdout.write("\\n" + JSON.stringify(m.resolveElectronLaunchCommand().electronPath)))`,
    ],
    { cwd: desktopDir, env, encoding: "utf8" },
  );
  const electronPath: string = JSON.parse(executable.slice(executable.lastIndexOf("\n") + 1));
  const child = NodeChildProcess.spawn(electronPath, [desktopMain], {
    cwd: desktopDir,
    env,
    detached: true,
    stdio: "ignore",
  });
  recordChild(child);
  child.unref();
  for (let i = 0; i < 150 && portOwner(serverPort) === undefined; i++)
    await NodeTimersPromises.setTimeout(200);
  if (portOwner(serverPort) === undefined)
    throw new Error("The desktop app did not start its backend.");
  console.log(`L3 desktop is running with profile ${profileDir} (API on ${serverPort})`);
};

const actions: Record<Mode, () => Promise<void>> = {
  desktop,
  // The desktop app with Vite hot reload, on the same profile; foreground like `dev`.
  "desktop:dev": () => dev("dev:desktop"),
  "desktop:build": async () => {
    NodeChildProcess.execFileSync(
      vp,
      ["run", "--filter", "@t3tools/desktop", "--filter", "t3", "build"],
      {
        cwd: repoRoot,
        stdio: "inherit",
      },
    );
  },
  dev,
  start,
  ship,
  stop: () => checkOwner(true),
  status: async () => status(),
};

await actions[mode]();
