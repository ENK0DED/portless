import { createServer } from "node:net";
import { allocatePorts, projectLabel, type ComposeContainers } from "./compose.js";
import { RouteStore } from "./routes.js";
import { withTrustedStateDirAsync, type TrustedStateDir } from "./state-dir.js";

const FILE = "compose-ports.json";
const LOCK = "compose-ports.lock";
const MIN = 14000;
const MAX = 14999;

function isFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
  });
}

function readReservations(handle: TrustedStateDir): Map<string, Record<string, number>> {
  const raw = handle.readFile(FILE);
  if (!raw) return new Map();
  const data = JSON.parse(raw.toString("utf8"));
  if (
    !data ||
    typeof data !== "object" ||
    Array.isArray(data) ||
    !Object.values(data).every(
      (ports) =>
        ports &&
        typeof ports === "object" &&
        !Array.isArray(ports) &&
        Object.values(ports).every((port) => Number.isInteger(port) && port >= MIN && port <= MAX)
    )
  )
    throw new Error("Invalid Docker Compose port reservations.");
  return new Map(Object.entries(data));
}

/**
 * Serialize allocation across projects. Stopped containers may start again
 * without going through portless, so keep reservations until compose down.
 * Never persist the resolved Compose model, which may contain secrets.
 */
export async function reserveComposePorts(
  dir: string,
  project: string,
  keys: string[],
  ours: ReadonlySet<number>,
  reserved: Set<number>
): Promise<Map<string, number>> {
  return withTrustedStateDirAsync(dir, (handle) =>
    handle.withLockAsync(LOCK, async () => {
      const projects = readReservations(handle);
      const stored = projects.get(project) ?? {};
      projects.delete(project);
      for (const [other, ports] of projects) {
        if (projectLabel(other) === projectLabel(project)) {
          throw new Error(
            `Projects "${project}" and "${other}" use the same hostname suffix. Use -p to rename one project.`
          );
        }
        for (const port of Object.values(ports)) reserved.add(port);
      }
      const ports = await allocatePorts(keys, stored, {
        min: MIN,
        max: MAX,
        ours,
        reserved,
        isFree,
      });
      if (ports.size) projects.set(project, Object.fromEntries(ports));
      handle.writeAtomicFile(FILE, JSON.stringify(Object.fromEntries(projects)), 0o600);
      return ports;
    })
  );
}

/** Release routes before their reservations. A stopped service can restart on its saved port. */
export async function pruneComposeState(
  dir: string,
  project: string,
  remaining: ComposeContainers
): Promise<void> {
  await withTrustedStateDirAsync(dir, (handle) =>
    handle.withLockAsync(LOCK, () => {
      const projects = readReservations(handle);
      const bindings = projects.get(project) ?? {};
      const retained = new Set(remaining.ports.values());
      let changed = false;
      for (const [key, port] of Object.entries(bindings)) {
        // Docker omits Publishers for stopped containers. Use the original
        // service name in service:target, even if labels changed its hostname.
        if (remaining.services.has(key.slice(0, key.lastIndexOf(":")))) {
          retained.add(port);
        } else {
          delete bindings[key];
          changed = true;
        }
      }
      new RouteStore(dir).removeInactiveComposeRoutes(project, retained);
      if (!changed) return;
      if (!Object.keys(bindings).length) projects.delete(project);
      if (projects.size)
        handle.writeAtomicFile(FILE, JSON.stringify(Object.fromEntries(projects)), 0o600);
      else handle.removeFile(FILE);
    })
  );
}
