import * as fs from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { discoverState, killTree } from "./cli-utils.js";
import colors from "./colors.js";
import { RouteConflictError, RouteStore } from "./routes.js";
import { formatUrl, isErrnoException } from "./utils.js";
import { formatViteAllowedHosts } from "./vite.js";
import {
  buildUpArgs,
  composeGlobalError,
  explicitProject,
  isDetachedUp,
  isGlobalFlagSet,
  parseContainers,
  planCompose,
  readsComposeFromStdin,
  routePort,
  splitComposeArgs,
  upFlagEnabled,
  type ComposeContainers,
  type ComposeModel,
} from "./compose.js";
import { reserveComposePorts, pruneComposeState } from "./compose-state.js";

interface ComposeDependencies {
  prepareProxy(): Promise<{
    dir: string;
    port: number;
    tls: boolean;
    tlds: readonly string[];
    lanMode: boolean;
  }>;
  buildHostnames(name: string, tlds: readonly string[]): string[];
  assertNotReservedHostname(hostname: string, tld: string): void;
  reportHostsSyncHere(
    hostnames: string[],
    port: number,
    tls: boolean,
    lanMode: boolean
  ): Promise<void>;
}

function printComposeHelp(): void {
  console.log(`
${colors.bold("portless compose")} - Run a Docker Compose project behind portless.

Each service that publishes an HTTP port gets ${colors.accent("<service>.<project>.localhost")}.
Database and cache ports such as 5432, 3306, 6379, and 27017 keep their
published port.

${colors.bold("Usage:")}
  ${colors.accent("portless compose up [args...]")}       Start the project and register routes
  ${colors.accent("portless compose up -d [args...]")}    Keep routes until down
  ${colors.accent("portless compose down [args...]")}     Stop the project and remove its routes
  ${colors.accent("portless compose <command> [args]")}   Any other compose command, unchanged

Global compose flags (-f, -p, --profile, --env-file, --project-directory) go
before the command, as with docker compose.

${colors.bold("Examples:")}
  portless compose up                  # -> https://web.myapp.localhost
  portless compose -f compose.dev.yml up -d
  portless compose down

${colors.bold("Service labels:")}
  portless.enable: "0"         Leave the service and its ports unchanged
  portless.name: <name>        Use <name> instead of the service name
  portless.ports: 3000,9229    Route only these container ports

${colors.bold("Notes:")}
  portless picks a free port on 127.0.0.1 for each HTTP port and reuses it,
  so routes keep working after restart, after stop and start, and when Docker
  restarts the container. A routed service can't scale past one container.
  Press Ctrl+C once to stop foreground services gracefully.
  Detached starts retry missing bindings briefly and report unavailable routes.
  Use up --wait to wait for services. A partial down keeps stopped siblings.
  A service with several HTTP ports also gets <port>.<service>.<project>.
  Each routed service gets __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS, so a Vite
  dev server in a container accepts its portless hostname.
  Set PORTLESS=0 to run Docker Compose unchanged. The resolved model is
  piped to up on stdin so environment values are never saved in portless state.
  Start the project with portless compose up, because a plain docker compose
  up recreates the containers with their original ports.
`);
}

/** Run docker compose and capture its output. */
function dockerCompose(
  args: string[],
  input?: string
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync("docker", ["compose", ...args], {
    encoding: "utf8",
    timeout: 30000,
    maxBuffer: 64 * 1024 * 1024,
    ...(input === undefined ? {} : { input }),
  });
  if (result.error) throw new Error(`could not run docker compose: ${result.error.message}`);
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** Run docker compose attached to this terminal. */
function spawnDockerCompose(
  args: string[],
  input?: string,
  forwardSignals = false
): {
  child: ReturnType<typeof spawn>;
  exited: Promise<number>;
} {
  const child = spawn("docker", ["compose", ...args], {
    stdio: [input === undefined ? "inherit" : "pipe", "inherit", "inherit"],
    // Attached up reads the model from a pipe. Isolate its Unix process group
    // so only Portless receives the terminal interrupt and forwards it once.
    detached: forwardSignals && process.platform !== "win32",
  });
  if (input !== undefined) {
    // Docker can reject arguments and close stdin before reading the model.
    child.stdin?.on("error", (error) => {
      if (!isErrnoException(error) || error.code !== "EPIPE") console.error(error.message);
    });
    child.stdin?.end(input);
  }
  const exited = new Promise<number>((resolve) => {
    child.on("error", (err) => {
      console.error(colors.red(`Error: could not run docker compose: ${err.message}`));
      resolve(1);
    });
    child.on("exit", (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
  return { child, exited };
}

/** Containers of a compose invocation, or null when `ps` fails. */
function readComposeContainers(
  globals: string[],
  opts: { all?: boolean; input?: string } = {}
): ComposeContainers | null {
  const result = dockerCompose(
    [...globals, "ps", "--format", "json", ...(opts.all ? ["--all"] : [])],
    opts.input
  );
  if (result.status !== 0) return null;
  try {
    return parseContainers(result.stdout);
  } catch {
    return null;
  }
}

/** Project name from the compose file, or undefined when there is none to read. */
function readComposeProjectName(globals: string[], input?: string): string | undefined {
  const config = dockerCompose([...globals, "config", "--format", "json"], input);
  if (config.status !== 0) return undefined;
  try {
    return (JSON.parse(config.stdout) as ComposeModel).name;
  } catch {
    return undefined;
  }
}

async function composeDown(args: string[], globals: string[], input?: string): Promise<never> {
  // An explicit name wins. Otherwise read it from the containers, so down
  // works without the compose file and after services were renamed, and
  // fall back to the file when no container is left.
  const project =
    explicitProject(globals) ??
    process.env.COMPOSE_PROJECT_NAME ??
    readComposeContainers(globals, { all: true, input })?.projects[0] ??
    readComposeProjectName(globals, input);
  const code = await spawnDockerCompose(args, input).exited;
  // A failed down leaves the containers running, so their routes stay.
  if (code !== 0 || !project) process.exit(code);
  const after = readComposeContainers(["-p", project], { all: true });
  if (!after) {
    console.warn(
      colors.yellow("Could not read the project's containers. Routes were left in place.")
    );
    process.exit(code);
  }
  const { dir } = await discoverState();
  if (fs.existsSync(dir)) await pruneComposeState(dir, project, after);
  process.exit(code);
}

export async function handleCompose(args: string[], deps: ComposeDependencies): Promise<void> {
  const composeArgs = args.slice(1);
  const { globals, subcommand, rest, dockerArgs } = splitComposeArgs(composeArgs);
  const childHelp = rest.includes("--help") || rest.includes("-h");
  const globalHelp = isGlobalFlagSet(globals, ["--help", "-h"]);

  if (["0", "false", "skip"].includes(process.env.PORTLESS ?? "")) {
    process.exit(await spawnDockerCompose(dockerArgs).exited);
  }
  const error = composeGlobalError(globals);
  if (!globalHelp && error) throw new Error(error);
  if (!subcommand) {
    printComposeHelp();
    process.exit(0);
  }

  if (
    globalHelp ||
    childHelp ||
    isGlobalFlagSet(globals, ["--dry-run"]) ||
    (subcommand !== "up" && subcommand !== "down")
  ) {
    process.exit(await spawnDockerCompose(dockerArgs).exited);
  }

  // stdin can be read once; keep it for every compose call that needs the file.
  const input = readsComposeFromStdin(globals) ? fs.readFileSync(0, "utf8") : undefined;
  if (subcommand === "down") await composeDown(dockerArgs, globals, input);

  // Include every profile so `up <service>` can start a service from an
  // inactive profile; compose still applies the user's --profile flags at up.
  const config = dockerCompose([...globals, "--profile", "*", "config", "--format", "json"], input);
  if (config.status !== 0) {
    process.stderr.write(config.stderr);
    throw new Error("docker compose config failed.");
  }
  await composeUp(JSON.parse(config.stdout) as ComposeModel, globals, rest, deps);
}

async function composeUp(
  source: ComposeModel,
  globals: string[],
  rest: string[],
  deps: ComposeDependencies
): Promise<never> {
  const project = source.name;
  if (!project || !/^[a-z0-9][a-z0-9_-]*$/.test(project)) {
    throw new Error("Missing or invalid Docker Compose project name. Specify one with -p.");
  }
  const { dir, port: proxyPort, tls, tlds, lanMode } = await deps.prepareProxy();
  const store = new RouteStore(dir);
  const planOpts = {
    hostnamesFor: (name: string) => {
      const hostnames = deps.buildHostnames(name, tlds);
      hostnames.forEach((hostname, index) =>
        deps.assertNotReservedHostname(hostname, tlds[index]!)
      );
      return hostnames;
    },
    urlFor: (hostname: string) => formatUrl(hostname, proxyPort, tls),
    viteAllowedHosts: formatViteAllowedHosts(tlds),
  };
  const preliminary = planCompose(source, planOpts);
  const keyOf = (service: string, target: number): string => `${service}:${target}`;
  const keys = [...new Set(preliminary.routes.map((r) => keyOf(r.service, r.target)))];
  const reserved = new Set(
    store
      .loadRoutesRaw(true)
      .filter((route) => route.composeProject !== project)
      .map((route) => route.port)
  );
  for (const binding of preliminary.kept) {
    if (!binding.dropped && binding.published) reserved.add(Number(binding.published));
  }
  const before = readComposeContainers(["-p", project], { all: true });
  const ports = await reserveComposePorts(
    dir,
    project,
    keys,
    new Set(before?.ports.values()),
    reserved
  );
  const plan = planCompose(source, {
    ...planOpts,
    portFor: (service, target) => ports.get(keyOf(service, target)),
  });

  console.error(colors.bold(`\nportless compose ${plan.project}\n`));
  for (const k of plan.kept) {
    const where = k.published ? `host port ${k.published}` : "an ephemeral port";
    const verb = k.dropped ? "drops" : "keeps";
    console.error(colors.gray(`  ${k.service}:${k.target} ${verb} ${where} (${k.reason})`));
  }
  if (plan.routes.length === 0) {
    console.error(colors.yellow("No published HTTP ports found. Nothing to route."));
  }

  const upArgs = buildUpArgs({
    globals,
    rest,
    project: plan.project,
    modelPath: "-",
    cwd: process.cwd(),
    composeFileEnv: process.env.COMPOSE_FILE,
    pathSeparator: process.env.COMPOSE_PATH_SEPARATOR,
  });
  const detached = isDetachedUp(rest);
  const expectBindings = detached && !upFlagEnabled(rest, "--no-start");
  const ownerPid = detached ? 0 : process.pid;
  const registered = new Map<string, number>();
  // Conflicts are retried on every sync (the owner may exit) but reported once.
  const conflicts = new Set<string>();
  const missing = new Set<string>();

  // Compose interpolates string values on input. Escape dollars in the
  // resolved model so an environment variable is never expanded twice.
  const input = JSON.stringify(plan.model, (_, value) =>
    typeof value === "string" ? value.replaceAll("$", () => "$$") : value
  );
  const sync = async (): Promise<boolean> => {
    const containers = readComposeContainers(["-p", project], { all: detached });
    if (!containers) return false;
    const added: string[] = [];
    for (const route of plan.routes) {
      const port = routePort(route, containers);
      const primary = route.hostnames[0]!;
      if (port === undefined) {
        // The plan includes every profile. Only expect bindings from services
        // Docker started, excluding stopped siblings left by earlier runs.
        const state = containers.services.get(route.service);
        if (
          expectBindings &&
          !registered.has(primary) &&
          state &&
          (state === "running" ||
            state === "restarting" ||
            before?.services.get(route.service) !== state)
        )
          missing.add(primary);
        continue;
      }
      missing.delete(primary);
      if (registered.get(primary) === port) continue;
      if (port !== ports.get(keyOf(route.service, route.target))) {
        if (detached && !conflicts.has(primary)) {
          console.warn(
            colors.yellow(
              `Skipped ${primary}: Docker did not apply the planned loopback port. Recreate the service with portless compose up -d.`
            )
          );
          conflicts.add(primary);
        }
        continue;
      }
      try {
        await store.registerRoutes(route.hostnames, port, ownerPid, false, {
          composeProject: project,
        });
      } catch (err) {
        if (!(err instanceof RouteConflictError)) throw err;
        if (!conflicts.has(primary)) console.error(colors.red(err.message));
        conflicts.add(primary);
        continue;
      }
      conflicts.delete(primary);
      registered.set(primary, port);
      added.push(...route.hostnames);
      console.error(colors.accent(`  -> ${route.url}  (${route.service}:${route.target})`));
    }
    if (added.length) await deps.reportHostsSyncHere(added, proxyPort, tls, lanMode);
    return true;
  };

  const { child, exited } = spawnDockerCompose(upArgs, input, !detached);
  if (detached) {
    const code = await exited;
    if (code !== 0) process.exit(code);
    for (const wait of [0, 100, 300, 600]) {
      if (wait) await delay(wait);
      if (!(await sync()))
        throw new Error("Cannot read running containers. Retry portless compose up -d.");
      if (!missing.size) break;
    }
    if (missing.size) {
      console.error(
        colors.red(
          `No running loopback binding for ${[...missing].join(", ")}. Check the service and retry portless compose up --wait.`
        )
      );
    }
    process.exit(conflicts.size || missing.size ? 1 : 0);
  }

  // Register foreground services as they start. Wait for in-flight work to
  // finish before dropping only routes still owned by this invocation.
  let pending: Promise<boolean | void> | undefined;
  const timer = setInterval(() => {
    if (pending) return;
    pending = sync()
      .catch((error: Error) => {
        console.warn(colors.yellow(error.message));
      })
      .finally(() => {
        pending = undefined;
      });
  }, 1000);
  if (process.platform === "win32") {
    // Both processes already receive Ctrl+C through the shared console.
    process.on("SIGINT", () => {});
    process.on("SIGTERM", () => child.kill("SIGTERM"));
  } else {
    // Docker can rely on terminal delivery to its Compose plugin. Signal the
    // isolated group so the plugin receives the same interrupt as its parent.
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
      process.on(signal, () => {
        if (child.exitCode === null && child.signalCode === null) killTree(child, signal);
      });
    }
  }
  const code = await exited;
  clearInterval(timer);
  await pending;
  for (const route of plan.routes) {
    for (const hostname of route.hostnames) store.removeRoute(hostname, process.pid);
  }
  process.exit(code);
}
