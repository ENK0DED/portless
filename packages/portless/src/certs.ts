import * as fs from "node:fs";
import * as os from "node:os";
import {
  withTrustedStateDir,
  withTrustedStateDirAsync,
  type TrustedStateDir,
} from "./state-dir.js";
import * as path from "node:path";
import * as crypto from "node:crypto";
import * as tls from "node:tls";
import { execFile as execFileCb, execFileSync, spawn } from "node:child_process";
import { promisify } from "node:util";
import { fixOwnership, resolveUserHome } from "./utils.js";
import { SERVICE_OPENSSL_ENV } from "./openssl-path.js";
import {
  isWSL,
  isWindowsCATrusted,
  trustWindowsCA,
  untrustWindowsCA,
  wslWindowsCAStoreOptions,
} from "./windows-ca.js";

/** How long the CA certificate is valid (10 years, in days). */
const CA_VALIDITY_DAYS = 3650;

/** How long server certificates are valid (1 year, in days). */
const SERVER_VALIDITY_DAYS = 365;

/** Buffer (in ms) subtracted from expiry to trigger early regeneration. */
const EXPIRY_BUFFER_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

/** Common Name used for the portless local CA. */
const CA_COMMON_NAME = "portless Local CA";

/** openssl command timeout (ms). */
const OPENSSL_TIMEOUT_MS = 30_000;

/** The openssl executable to run: the service-pinned absolute path, or `openssl`. */
function opensslCommand(): string {
  const pinned = process.env[SERVICE_OPENSSL_ENV];
  if (!pinned) return "openssl";
  if (!path.isAbsolute(pinned)) {
    throw new Error(
      `${SERVICE_OPENSSL_ENV} must be an absolute path (got "${pinned}"). ` +
        "Re-run `portless service install`."
    );
  }
  return pinned;
}

/**
 * Timeout for non-interactive macOS `security` commands (verify-cert, etc.).
 * Needs generous headroom because the Keychain Services daemon (`securityd`)
 * can stall under load or after a macOS update.
 */
const MACOS_SECURITY_TIMEOUT_MS = 15_000;

/**
 * Timeout for macOS `security add-trusted-cert` (non-root).
 * This command triggers a system GUI authorization dialog (Touch ID or
 * password), so the user may need time to interact with it.
 */
const MACOS_SECURITY_AUTH_TIMEOUT_MS = 120_000;

/**
 * Timeout for macOS `security add-trusted-cert` as root.
 * The `-d` flag writes to the admin cert store without a GUI dialog,
 * but the keychain subsystem can still be slow.
 */
const MACOS_SECURITY_ROOT_TIMEOUT_MS = 60_000;

// ---------------------------------------------------------------------------
// File names
// ---------------------------------------------------------------------------

const CA_KEY_FILE = "ca-key.pem";
const CA_CERT_FILE = "ca.pem";
const SERVER_KEY_FILE = "server-key.pem";
const SERVER_CERT_FILE = "server.pem";
const CA_TRUST_MARKER = "ca.trusted";
const CA_TRUST_REFRESH_PENDING = "ca.trust-refresh-pending";
/** Directory within state dir where per-hostname certs are cached. */
const HOST_CERTS_DIR = "host-certs";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function fileExists(filePath: string): boolean {
  try {
    fs.accessSync(filePath, fs.constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

function caFingerprint(stateDir: string): string | null {
  const caCertPath = path.join(stateDir, CA_CERT_FILE);
  try {
    const pem = fs.readFileSync(caCertPath);
    return crypto.createHash("sha256").update(pem).digest("hex");
  } catch {
    return null;
  }
}

function readTrustMarker(stateDir: string): string | null {
  try {
    const value = fs.readFileSync(path.join(stateDir, CA_TRUST_MARKER), "utf-8").trim();
    return value || null;
  } catch {
    return null;
  }
}

// Both installation and removal must survive a failed or interrupted distro update.
function markTrustRefreshPending(stateDir: string): void {
  const pending = path.join(stateDir, CA_TRUST_REFRESH_PENDING);
  if (fs.existsSync(pending)) return;
  fs.writeFileSync(pending, "1\n", { flag: "wx", mode: 0o600 });
  fixOwnership(pending);
}

function clearTrustRefreshPending(stateDir: string): void {
  try {
    fs.unlinkSync(path.join(stateDir, CA_TRUST_REFRESH_PENDING));
  } catch {
    // A trust refresh may not be pending; ignore.
  }
}

function writeTrustMarker(stateDir: string): void {
  const fp = caFingerprint(stateDir);
  if (fp) {
    const marker = isWSL() ? `wsl:${fp}` : fp;
    fs.writeFileSync(path.join(stateDir, CA_TRUST_MARKER), marker + "\n");
    fixOwnership(path.join(stateDir, CA_TRUST_MARKER));
  }
}

function clearTrustMarker(stateDir: string): void {
  try {
    fs.unlinkSync(path.join(stateDir, CA_TRUST_MARKER));
  } catch {
    // Marker may not exist yet; ignore.
  }
}

// ---------------------------------------------------------------------------
// Windows OpenSSL configuration
// ---------------------------------------------------------------------------

/**
 * Some Windows OpenSSL builds (e.g. ShiningLight.OpenSSL.Dev) compile in a
 * bogus OPENSSLDIR such as `Z:/extlib/_5040__/ssl`, which causes every
 * `openssl req` invocation to fail with "Can't open openssl.cnf". We detect
 * the problem at startup and resolve it by finding the real openssl.cnf and
 * injecting OPENSSL_CONF into the child-process environment.
 */
let _opensslEnv: Record<string, string> | undefined;

function getOpensslEnv(): Record<string, string> | undefined {
  if (process.platform !== "win32") return undefined;
  if (_opensslEnv !== undefined) return _opensslEnv;

  // If the user already set OPENSSL_CONF, respect it.
  if (process.env.OPENSSL_CONF && fileExists(process.env.OPENSSL_CONF)) {
    _opensslEnv = {};
    return _opensslEnv;
  }

  const candidates = [
    // Git-for-Windows bundles OpenSSL here
    path.join("C:", "Program Files", "Git", "mingw64", "etc", "ssl", "openssl.cnf"),
    path.join("C:", "Program Files", "Git", "usr", "ssl", "openssl.cnf"),
    // Standalone OpenSSL installers
    path.join("C:", "Program Files", "OpenSSL-Win64", "bin", "cnf", "openssl.cnf"),
    path.join("C:", "Program Files", "OpenSSL-Win64", "openssl.cnf"),
    path.join("C:", "Program Files (x86)", "OpenSSL-Win32", "bin", "cnf", "openssl.cnf"),
    // Common winget/chocolatey install paths
    path.join("C:", "Program Files", "OpenSSL", "bin", "cnf", "openssl.cnf"),
  ];

  for (const candidate of candidates) {
    if (fileExists(candidate)) {
      _opensslEnv = { OPENSSL_CONF: candidate };
      return _opensslEnv;
    }
  }

  _opensslEnv = {};
  return _opensslEnv;
}

function opensslErrorMessage(): string {
  const pinned = process.env[SERVICE_OPENSSL_ENV];
  if (pinned) {
    return (
      `The installed service pins openssl to ${pinned}. ` +
      "If it was moved or removed, re-run `portless service install` to pin a new one."
    );
  }
  if (process.platform === "win32") {
    return (
      "Make sure openssl is installed and working.\n" +
      "Install via: winget install -e --id ShiningLight.OpenSSL.Dev\n" +
      "If already installed, set OPENSSL_CONF to the path of your openssl.cnf file."
    );
  }
  return "Make sure openssl is installed (ships with macOS and most Linux distributions).";
}

/**
 * Check whether a PEM certificate file has expired or will expire soon.
 * Returns true if the cert is still valid, false if it needs regeneration.
 */
function isCertValid(certPath: string): boolean {
  try {
    const pem = fs.readFileSync(certPath, "utf-8");
    const cert = new crypto.X509Certificate(pem);
    const expiry = new Date(cert.validTo).getTime();
    return Date.now() + EXPIRY_BUFFER_MS < expiry;
  } catch {
    return false;
  }
}

/**
 * Check whether a certificate includes all expected SANs (*.local).
 * Returns false if the cert is missing SANs that were added in later versions,
 * triggering regeneration so existing users get .local coverage.
 */
function isCertSansComplete(certPath: string): boolean {
  try {
    const text = openssl(["x509", "-in", certPath, "-noout", "-text"]);
    return /DNS:\*\.local\b/.test(text);
  } catch {
    return false;
  }
}

/**
 * Check whether a certificate uses a strong signature algorithm.
 * Reject SHA-1 signatures to avoid OpenSSL "ca md too weak" failures.
 *
 * Uses openssl rather than X509Certificate.signatureAlgorithm because that
 * property was only added in Node.js 24.9.0 and is undefined on older releases.
 */
function isCertSignatureStrong(certPath: string): boolean {
  try {
    const text = openssl(["x509", "-in", certPath, "-noout", "-text"]);
    const match = text.match(/Signature Algorithm:\s*(\S+)/i);
    if (!match) return false;
    const algo = match[1].toLowerCase();
    // SHA-1 variants: sha1WithRSAEncryption, ecdsa-with-SHA1, etc.
    // SHA-256+ variants do not contain "sha1" as a substring.
    return !algo.includes("sha1");
  } catch {
    return false;
  }
}

/**
 * Check whether a certificate lists the same X.509v3 extension more than once.
 * RFC 5280 requires extensions to be unique, and macOS's Security framework
 * rejects every chain through a CA that violates this ("Unknown critical cert
 * extension") regardless of trust settings.
 *
 * Earlier portless releases could emit such a CA when the ambient openssl.cnf
 * set `x509_extensions = v3_ca` for `req` (see #429). An existing CA that trips
 * this check is regenerated so affected users recover on upgrade.
 *
 * Parses the `openssl x509 -text` output: inside the `X509v3 extensions:`
 * block each extension name sits on its own line at a fixed indent, optionally
 * followed by `critical`, while values are indented one level deeper.
 */
function hasDuplicateExtensions(certPath: string): boolean {
  try {
    const text = openssl(["x509", "-in", certPath, "-noout", "-text"]);
    const block = text.split(/^\s*X509v3 extensions:\s*$/m)[1];
    if (!block) return false;
    const body = block.split(/^\s*Signature Algorithm:/m)[0];
    const names = [...body.matchAll(/^ {12}(\S.*?):(?: critical)?\s*$/gm)].map((m) => m[1]);
    return new Set(names).size !== names.length;
  } catch {
    return false;
  }
}

/**
 * Run openssl and return stdout. Throws on non-zero exit.
 */
function openssl(args: string[], options?: { input?: string }): string {
  try {
    const extraEnv = getOpensslEnv();
    return execFileSync(opensslCommand(), args, {
      encoding: "utf-8",
      timeout: OPENSSL_TIMEOUT_MS,
      input: options?.input,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      ...(extraEnv && Object.keys(extraEnv).length > 0
        ? { env: { ...process.env, ...extraEnv } }
        : {}),
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`openssl failed: ${message}\n\n${opensslErrorMessage()}`, { cause: err });
  }
}

const NOT_BEFORE_SKEW_MS = 5 * 60 * 1000;

let notBeforeSupported: boolean | undefined;

/** Whether `openssl x509 -req` accepts `-not_before` for the given `openssl version` output. */
export function opensslSupportsNotBefore(version: string): boolean {
  const match = /^OpenSSL (\d+)\.(\d+)/.exec(version.trim());
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return major > 3 || (major === 3 && minor >= 4);
}

/** `-not_before` args that backdate a signed cert, or none if unsupported. */
function backdatedNotBeforeArgs(): string[] {
  if (notBeforeSupported === undefined) {
    try {
      notBeforeSupported = opensslSupportsNotBefore(openssl(["version"]));
    } catch {
      notBeforeSupported = false;
    }
  }
  if (!notBeforeSupported) return [];
  const start = new Date(Date.now() - NOT_BEFORE_SKEW_MS).toISOString();
  return ["-not_before", start.replace(/[-:T]/g, "").slice(0, 14) + "Z"];
}

const execFileAsync = promisify(execFileCb);

/**
 * Run openssl asynchronously and return stdout. Throws on non-zero exit.
 * Used for on-demand cert generation in the SNI callback to avoid blocking
 * the event loop.
 */
async function opensslAsync(args: string[], stdinFd?: number): Promise<string> {
  try {
    const extraEnv = getOpensslEnv();
    if (stdinFd !== undefined) {
      // Supply the already verified CA key descriptor. The child never
      // reopens a path in the state directory, and the key stays there.
      return await new Promise<string>((resolve, reject) => {
        const child = spawn(opensslCommand(), args, {
          stdio: [stdinFd, "pipe", "pipe"],
          timeout: OPENSSL_TIMEOUT_MS,
          killSignal: "SIGKILL",
          windowsHide: true,
          env: extraEnv ? { ...process.env, ...extraEnv } : undefined,
        });
        let stdout = "";
        let stderr = "";
        child.stdout!.setEncoding("utf8").on("data", (chunk) => {
          stdout += chunk;
        });
        child.stderr!.setEncoding("utf8").on("data", (chunk) => {
          stderr += chunk;
        });
        child.on("error", reject);
        child.on("close", (code, signal) => {
          if (code === 0) resolve(stdout);
          else reject(new Error(stderr.trim() || `OpenSSL exited with ${signal ?? code}`));
        });
      });
    }
    const { stdout } = await execFileAsync(opensslCommand(), args, {
      encoding: "utf-8",
      timeout: OPENSSL_TIMEOUT_MS,
      windowsHide: true,
      ...(extraEnv && Object.keys(extraEnv).length > 0
        ? { env: { ...process.env, ...extraEnv } }
        : {}),
    });
    return stdout;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`openssl failed: ${message}\n\n${opensslErrorMessage()}`, { cause: err });
  }
}

/** Async version of backdatedNotBeforeArgs. */
async function backdatedNotBeforeArgsAsync(): Promise<string[]> {
  if (notBeforeSupported === undefined) {
    try {
      notBeforeSupported = opensslSupportsNotBefore(await opensslAsync(["version"]));
    } catch {
      notBeforeSupported = false;
    }
  }
  return backdatedNotBeforeArgs();
}

// ---------------------------------------------------------------------------
// CA generation
// ---------------------------------------------------------------------------

function validDnsName(name: string): boolean {
  return (
    name.length <= 253 &&
    name
      .split(".")
      .every((part) => part.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(part))
  );
}

function caDnsNames(suffixes: readonly string[]): string[] {
  const names = new Set(["localhost", "local"]);
  for (const suffix of suffixes) {
    const name = suffix.toLowerCase();
    if (!validDnsName(name))
      throw new Error(`Invalid certificate suffix ${JSON.stringify(suffix)}`);
    names.add(name);
  }
  return [...names];
}

function nameConstraints(names: readonly string[]): string {
  return [
    "nameConstraints=critical",
    ...names.map((name) => `permitted;DNS:${name}`),
    "permitted;IP:127.0.0.0/255.0.0.0",
    "permitted;IP:0:0:0:0:0:0:0:1/ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff",
  ].join(",");
}

/** Never silently replace a trusted root to expand its scope. Older
 * unconstrained roots keep their existing behavior until normal renewal. */
function checkPermittedSuffixes(caPath: string, suffixes: readonly string[]): void {
  if (suffixes.length === 0) return;
  const text = openssl(["x509", "-in", caPath, "-noout", "-text"]);
  const constraints = text.split("X509v3 Name Constraints:")[1];
  if (!constraints) return;
  const permitted = constraints
    .split("Permitted:")[1]
    ?.split(/Excluded:|X509v3 |Signature Algorithm:/)[0];
  if (!permitted) return;
  const dns = [...permitted.matchAll(/^\s*DNS:([^\s]+)\s*$/gim)].map((match) =>
    match[1].toLowerCase()
  );
  if (!dns.length) return;
  for (const suffix of suffixes) {
    if (!dns.some((name) => suffix === name || suffix.endsWith("." + name))) {
      throw new Error(
        `The existing portless CA does not permit .${suffix}. Use a separate PORTLESS_STATE_DIR with the desired suffixes or provide a custom certificate and key. The existing CA was left unchanged.`
      );
    }
  }
}

/**
 * Generate a local CA certificate and private key.
 * The CA is self-signed and used to sign server certificates.
 */
function generateCA(
  stateDir: string,
  names = caDnsNames([])
): { certPath: string; keyPath: string } {
  const keyPath = path.join(stateDir, CA_KEY_FILE);
  const certPath = path.join(stateDir, CA_CERT_FILE);
  const reqConfigPath = path.join(stateDir, `ca-req-${process.pid}-${crypto.randomUUID()}.cnf`);

  // Generate EC private key
  openssl(["ecparam", "-genkey", "-name", "prime256v1", "-noout", "-out", keyPath]);

  // Generate self-signed CA certificate.
  //
  // `-config` is passed explicitly (a minimal config with no
  // `x509_extensions` default) instead of relying on the environment's
  // ambient openssl.cnf. Some openssl builds ship the stock upstream
  // template, which sets `x509_extensions = v3_ca` under `[ req ]`; combined
  // with `-addext basicConstraints=...` below that produces a certificate
  // with the Basic Constraints extension listed twice. That's invalid per
  // RFC 5280 (extensions must be unique) and macOS's Security framework
  // rejects the whole chain with "Unknown critical cert extension",
  // regardless of trust settings, so every *.localhost site looks
  // untrusted even after `portless trust` succeeds.
  //
  // The subject lives in the config rather than in `-subj`: LibreSSL (the
  // openssl shipped with macOS) refuses a `prompt = no` request whose
  // distinguished_name section is empty, even when `-subj` is given.
  fs.writeFileSync(
    reqConfigPath,
    [
      "[req]",
      "distinguished_name = req_distinguished_name",
      "prompt = no",
      "[req_distinguished_name]",
      `CN = ${CA_COMMON_NAME}`,
      "",
    ].join("\n")
  );
  try {
    openssl([
      "req",
      "-new",
      "-x509",
      "-sha256",
      "-key",
      keyPath,
      "-out",
      certPath,
      ...backdatedNotBeforeArgs(),
      "-days",
      CA_VALIDITY_DAYS.toString(),
      "-config",
      reqConfigPath,
      "-addext",
      "basicConstraints=critical,CA:TRUE",
      "-addext",
      "keyUsage=critical,keyCertSign,cRLSign",
      "-addext",
      "subjectKeyIdentifier=hash",
      "-addext",
      "authorityKeyIdentifier=keyid:always",
      "-addext",
      nameConstraints(names),
    ]);
  } finally {
    fs.rmSync(reqConfigPath, { force: true });
  }

  fs.chmodSync(keyPath, 0o600);
  fs.chmodSync(certPath, 0o644);
  fixOwnership(keyPath, certPath);

  clearTrustMarker(stateDir);

  // Per-hostname certificates issued by the previous CA no longer chain to
  // this one, and the SNI callback serves cached certs from disk without
  // checking their issuer, so drop them to be re-issued on demand.
  fs.rmSync(path.join(stateDir, HOST_CERTS_DIR), { recursive: true, force: true });

  return { certPath, keyPath };
}

// ---------------------------------------------------------------------------
// Server certificate generation
// ---------------------------------------------------------------------------

/** Legacy serial files can inherit a group-writable umask or belong to
 * root. Repair the opened file only, without following a link. */
function repairSerial(serial: string): void {
  if (process.platform === "win32") return;
  let fd: number;
  try {
    fd = fs.openSync(
      serial,
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1) throw new Error("Invalid CA serial file");
    const uid = process.getuid?.();
    const sudoUid = Number(process.env.SUDO_UID);
    const sudoGid = Number(process.env.SUDO_GID);
    if (stat.uid !== uid && !(uid === 0 && stat.uid === sudoUid)) return;
    if (stat.mode & 0o022) fs.fchmodSync(fd, 0o644);
    if (
      uid === 0 &&
      Number.isSafeInteger(sudoUid) &&
      Number.isSafeInteger(sudoGid) &&
      sudoUid >= 0 &&
      sudoGid >= 0
    ) {
      fs.fchownSync(fd, sudoUid, sudoGid);
    }
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Generate a server certificate signed by the local CA.
 * Covers localhost, *.localhost, and *.local via Subject Alternative Names.
 */
function generateServerCert(stateDir: string): { certPath: string; keyPath: string } {
  const caKeyPath = path.join(stateDir, CA_KEY_FILE);
  const caCertPath = path.join(stateDir, CA_CERT_FILE);
  const serverKeyPath = path.join(stateDir, SERVER_KEY_FILE);
  const serverCertPath = path.join(stateDir, SERVER_CERT_FILE);
  const csrPath = path.join(stateDir, "server.csr");
  const extPath = path.join(stateDir, "server-ext.cnf");

  // Generate server private key
  openssl(["ecparam", "-genkey", "-name", "prime256v1", "-noout", "-out", serverKeyPath]);

  // Generate CSR
  openssl(["req", "-new", "-key", serverKeyPath, "-out", csrPath, "-subj", "/CN=localhost"]);

  // Write extension config for SANs
  const sans = ["DNS:localhost", "DNS:*.localhost", "DNS:*.local"];
  fs.writeFileSync(
    extPath,
    [
      "authorityKeyIdentifier=keyid,issuer",
      "basicConstraints=CA:FALSE",
      "keyUsage=digitalSignature,keyEncipherment",
      "extendedKeyUsage=serverAuth",
      `subjectAltName=${sans.join(",")}`,
    ].join("\n") + "\n"
  );

  // Sign with CA
  // Use -CAserial with an explicit path instead of -CAcreateserial.
  // -CAcreateserial derives the .srl path by stripping the CA cert's file
  // extension, but some OpenSSL/LibreSSL versions use the *last dot in the
  // full path*, so a dot in $HOME (e.g. /Users/ashish.jaiswal) causes it
  // to write "/Users/ashish.srl" instead of the intended location.
  const srlPath = path.join(stateDir, "ca.srl");
  if (!fileExists(srlPath)) {
    fs.writeFileSync(
      srlPath,
      crypto.randomUUID().replace(/-/g, "").slice(0, 16).toUpperCase() + "\n"
    );
  }
  // Publish only after OpenSSL has updated the serial successfully.
  try {
    const signed = openssl([
      "x509",
      "-req",
      "-sha256",
      "-in",
      csrPath,
      "-CA",
      caCertPath,
      "-CAkey",
      caKeyPath,
      "-CAserial",
      srlPath,
      ...backdatedNotBeforeArgs(),
      "-days",
      SERVER_VALIDITY_DAYS.toString(),
      "-extfile",
      extPath,
    ]);
    fs.writeFileSync(serverCertPath, signed);
  } finally {
    repairSerial(srlPath);
  }

  // Clean up temporary files (keep ca.srl for serial number tracking)
  for (const tmp of [csrPath, extPath]) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      // Non-fatal
    }
  }

  fs.chmodSync(serverKeyPath, 0o600);
  fs.chmodSync(serverCertPath, 0o644);
  fixOwnership(serverKeyPath, serverCertPath);

  return { certPath: serverCertPath, keyPath: serverKeyPath };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Ensure both a CA and server certificate exist in the state directory.
 * Generates the CA if missing. Regenerates the server cert if expired.
 * Returns paths to the server cert and key.
 */
export function ensureCerts(
  stateDir: string,
  suffixes: readonly string[] = []
): {
  certPath: string;
  keyPath: string;
  caPath: string;
  caGenerated: boolean;
} {
  return withTrustedStateDir(stateDir, (dir) =>
    dir.withLock("ca.lock", () => ensureCertsLocked(dir.canonical, suffixes))
  );
}

function ensureCertsLocked(stateDir: string, suffixes: readonly string[]) {
  const caCertPath = path.join(stateDir, CA_CERT_FILE);
  const caKeyPath = path.join(stateDir, CA_KEY_FILE);
  const serverCertPath = path.join(stateDir, SERVER_CERT_FILE);
  const serverKeyPath = path.join(stateDir, SERVER_KEY_FILE);

  const names = caDnsNames(suffixes);
  let caGenerated = false;
  const caMissing =
    !fileExists(caCertPath) ||
    !fileExists(caKeyPath) ||
    !isCertValid(caCertPath) ||
    !isCertSignatureStrong(caCertPath) ||
    hasDuplicateExtensions(caCertPath);

  if (caMissing) {
    generateCA(stateDir, names);
    caGenerated = true;
  } else {
    checkPermittedSuffixes(caCertPath, names.slice(2));
  }

  if (
    caGenerated ||
    !fileExists(serverCertPath) ||
    !fileExists(serverKeyPath) ||
    !isCertValid(serverCertPath) ||
    !isCertSignatureStrong(serverCertPath) ||
    !isCertSansComplete(serverCertPath)
  ) {
    generateServerCert(stateDir);
  } else {
    // Repair a serial left root-owned by an older privileged start.
    repairSerial(path.join(stateDir, "ca.srl"));
  }

  return {
    certPath: serverCertPath,
    keyPath: serverKeyPath,
    caPath: caCertPath,
    caGenerated,
  };
}

export type IsCATrustedOptions = {
  /**
   * On macOS, answer from the trust marker left by an earlier successful trust when it
   * matches (default true). Pass false to always ask the OS: the marker still
   * matches after the user removes the CA from a store.
   */
  useMarker?: boolean;
  /**
   * On WSL, require every store `trustCA` writes (the Linux store and the
   * Windows CurrentUser Root store) instead of either one. Elsewhere this is
   * the same as the default.
   */
  everyStore?: boolean;
};

/**
 * Check if the portless CA is already installed in the system trust store.
 *
 * On Linux this also covers the invoking user's Chrome/Chromium NSS database
 * when one exists (it is per-user and changes independently of the marker, so
 * the marker never answers on Linux). On WSL either the Linux store or the
 * Windows user store is enough by default, because that is the gap the WSL
 * integration closes for Windows browsers; `everyStore` asks for both.
 */
export function isCATrusted(
  stateDir: string,
  { useMarker = true, everyStore = false }: IsCATrustedOptions = {}
): boolean {
  const caCertPath = path.join(stateDir, CA_CERT_FILE);
  if (!fileExists(caCertPath)) return false;

  // The macOS keychain check can prompt or stall. On Linux and Windows
  // a marker is never authoritative for the active stores.
  const marker = useMarker && process.platform === "darwin" ? readTrustMarker(stateDir) : null;
  if (marker && marker === caFingerprint(stateDir)) return true;

  if (process.platform === "darwin") {
    return isCATrustedMacOS(caCertPath);
  } else if (process.platform === "linux") {
    // A copy in the source directory can outlive a failed refresh, even
    // when WSL successfully installed the CA on the Windows side.
    const trustedLinux =
      !fs.existsSync(path.join(stateDir, CA_TRUST_REFRESH_PENDING)) &&
      linuxBundleTrusts(stateDir, getLinuxCATrustConfig());
    if (!isWSL()) return trustedLinux && isCATrustedNSS(caCertPath);
    let trustedWindows = false;
    try {
      trustedWindows = isWindowsCATrusted(caCertPath, wslWindowsCAStoreOptions());
    } catch {
      // Treat an unreadable Windows store as untrusted.
    }
    const stores = everyStore ? trustedLinux && trustedWindows : trustedLinux || trustedWindows;
    return stores && isCATrustedNSS(caCertPath);
  } else if (process.platform === "win32") {
    return isWindowsCATrusted(caCertPath);
  }
  return false;
}

function isCATrustedMacOS(caCertPath: string): boolean {
  try {
    const isRoot = (process.getuid?.() ?? -1) === 0;
    const sudoUser = process.env.SUDO_USER;

    if (isRoot && sudoUser) {
      // When running as root via sudo, check trust from the *browser user's*
      // perspective. Root may have the CA in its own trust settings, but
      // Chrome runs as the real user and won't see those.
      execFileSync(
        "sudo",
        ["-u", sudoUser, "security", "verify-cert", "-c", caCertPath, "-L", "-p", "ssl"],
        {
          stdio: "pipe",
          timeout: MACOS_SECURITY_TIMEOUT_MS,
        }
      );
    } else {
      execFileSync("security", ["verify-cert", "-c", caCertPath, "-L", "-p", "ssl"], {
        stdio: "pipe",
        timeout: MACOS_SECURITY_TIMEOUT_MS,
      });
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Return the path to the current user's login keychain.
 */
function loginKeychainPath(): string {
  try {
    const result = execFileSync("security", ["default-keychain"], {
      encoding: "utf-8",
      timeout: MACOS_SECURITY_TIMEOUT_MS,
    }).trim();
    // Output is like:    "/Users/foo/Library/Keychains/login.keychain-db"
    const match = result.match(/"(.+)"/);
    if (match) return match[1];
  } catch {
    // Fall back to conventional path
  }
  const home = process.env.HOME || `/Users/${process.env.USER || "unknown"}`;
  return path.join(home, "Library", "Keychains", "login.keychain-db");
}

/**
 * Linux distro CA trust configuration.
 * Each entry maps a distro family to its CA certificate directory and update command.
 */
export interface LinuxCATrustConfig {
  certDir?: string;
  bundlePaths?: readonly string[];
  updateCommand?: string;
  manualSetupMessage?: string;
}

export interface LinuxCATrustRemovalOptions {
  configs?: LinuxCATrustConfig[];
  activeConfig?: LinuxCATrustConfig;
  runUpdate?: (command: string) => void;
}

const LINUX_CA_TRUST_CONFIGS: Record<string, LinuxCATrustConfig> = {
  debian: {
    certDir: "/usr/local/share/ca-certificates",
    updateCommand: "update-ca-certificates",
    bundlePaths: ["/etc/ssl/certs/ca-certificates.crt"],
  },
  arch: {
    certDir: "/etc/ca-certificates/trust-source/anchors",
    updateCommand: "update-ca-trust",
    bundlePaths: [
      "/etc/ca-certificates/extracted/tls-ca-bundle.pem",
      "/etc/ssl/certs/ca-certificates.crt",
    ],
  },
  fedora: {
    certDir: "/etc/pki/ca-trust/source/anchors",
    updateCommand: "update-ca-trust",
    bundlePaths: [
      "/etc/pki/tls/certs/ca-bundle.crt",
      "/etc/pki/ca-trust/extracted/pem/tls-ca-bundle.pem",
    ],
  },
  suse: {
    certDir: "/etc/pki/trust/anchors",
    updateCommand: "update-ca-certificates",
    bundlePaths: ["/var/lib/ca-certificates/ca-bundle.pem", "/etc/ssl/certs/ca-certificates.crt"],
  },
  nixos: {
    bundlePaths: ["/etc/ssl/certs/ca-certificates.crt"],
    manualSetupMessage:
      'NixOS does not support automatic CA trust updates via update-ca-certificates. Add the generated CA file to your NixOS config (for example: `security.pki.certificateFiles = ["{CERT_PATH}"];`) and run `sudo nixos-rebuild switch`.',
  },
};

/**
 * Detect the Linux distro family by reading /etc/os-release.
 * Returns the matching config key, or undefined if unrecognized.
 */
function detectLinuxDistro(): string | undefined {
  try {
    const release = fs.readFileSync("/etc/os-release", "utf-8").toLowerCase();
    // Only IDs indicate distro families. Other fields may mention aarch64.
    const ids = [...release.matchAll(/^(?:id|id_like)=(.*)$/gm)].flatMap((match) =>
      match[1].replace(/["']/g, "").split(/\s+/)
    );
    if (ids.includes("nixos")) return "nixos";
    if (ids.includes("arch")) return "arch";
    if (ids.some((id) => ["fedora", "rhel", "centos"].includes(id))) return "fedora";
    if (ids.some((id) => id.includes("suse"))) return "suse";
    if (ids.includes("debian") || ids.includes("ubuntu")) return "debian";
  } catch {
    // /etc/os-release missing
  }

  // Fallback: probe for known update commands
  for (const [distro, config] of Object.entries(LINUX_CA_TRUST_CONFIGS)) {
    if (!config.updateCommand || !config.certDir) continue;
    try {
      execFileSync("which", [config.updateCommand], { stdio: "pipe", timeout: 5000 });
      if (fs.existsSync(path.dirname(config.certDir))) return distro;
    } catch {
      // Not found, try next
    }
  }

  return undefined;
}

/**
 * Get the CA trust config for the current Linux distro.
 * Returns undefined when automatic trust is not available.
 */
function getLinuxCATrustConfig(): LinuxCATrustConfig | undefined {
  const distro = detectLinuxDistro();
  if (!distro) return undefined;
  return LINUX_CA_TRUST_CONFIGS[distro];
}

function linuxCATrustErrorMessage(caCertPath: string, config?: LinuxCATrustConfig): string {
  const customMessage = config?.manualSetupMessage?.replace("{CERT_PATH}", caCertPath);
  return (
    customMessage ||
    "Portless does not have automatic CA trust wiring for this Linux distribution. " +
      "Install and trust this CA manually in your distro trust store, then rebuild as needed."
  );
}

function linuxBundlePath(config: LinuxCATrustConfig | undefined): string | undefined {
  const paths = config?.bundlePaths ?? [
    "/etc/ssl/certs/ca-certificates.crt",
    "/etc/pki/tls/certs/ca-bundle.crt",
    "/etc/ssl/certs/ca-bundle.crt",
  ];
  return paths.find(fileExists);
}

/** Match the exact DER trust anchor in the active PEM bundle. The copied
 * source can exist even if the updater succeeded without rebuilding it. */
function linuxBundleTrusts(stateDir: string, config: LinuxCATrustConfig | undefined): boolean {
  const bundle = linuxBundlePath(config);
  if (!bundle) return false;
  try {
    const ca = new crypto.X509Certificate(fs.readFileSync(path.join(stateDir, CA_CERT_FILE)));
    const expected = ca.raw.toString("base64");
    const pem = fs.readFileSync(bundle, "utf8");
    for (const match of pem.matchAll(
      /-----BEGIN CERTIFICATE-----([A-Za-z0-9+/=\s]+)-----END CERTIFICATE-----/g
    )) {
      if (match[1].replace(/\s/g, "") === expected) return true;
    }
  } catch {
    // Missing or unreadable local CA or bundle cannot establish trust.
  }
  return false;
}

export function getCATrustCapabilities(): {
  systemStore: string;
  automatic: boolean;
  bundlePath?: string;
  nssDatabase?: string;
  windowsStore: boolean;
} {
  if (process.platform === "linux") {
    const config = getLinuxCATrustConfig();
    return {
      systemStore: config?.updateCommand ?? "manual Linux trust",
      automatic: !!config?.updateCommand,
      bundlePath: linuxBundlePath(config),
      nssDatabase: linuxNSSDatabase(),
      windowsStore: isWSL(),
    };
  }
  const mac = process.platform === "darwin";
  const windowsStore = process.platform === "win32";
  return {
    systemStore: mac ? "macOS Keychain" : windowsStore ? "Windows CurrentUser Root" : "unsupported",
    automatic: mac || windowsStore,
    windowsStore,
  };
}

function installLinuxCA(stateDir: string, config: LinuxCATrustConfig): void {
  const { certDir, updateCommand } = config;
  if (!certDir || !updateCommand) throw new Error("Missing Linux trust configuration");
  if (!fs.existsSync(certDir)) fs.mkdirSync(certDir, { recursive: true });
  markTrustRefreshPending(stateDir);
  fs.copyFileSync(path.join(stateDir, CA_CERT_FILE), path.join(certDir, "portless-ca.crt"));
  execFileSync(updateCommand, [], { stdio: "pipe", timeout: 30_000 });
  if (!linuxBundleTrusts(stateDir, config)) {
    throw new Error(
      `The active CA bundle does not contain the portless CA after ${updateCommand}. Check the system trust configuration and retry portless trust.`
    );
  }
  fs.unlinkSync(path.join(stateDir, CA_TRUST_REFRESH_PENDING));
}

/** Removal must check the actual source even while a refresh is pending. */
function linuxSourceMatches(
  stateDir: string,
  config: LinuxCATrustConfig | undefined = getLinuxCATrustConfig()
): boolean {
  if (!config?.certDir) return false;
  const systemCertPath = path.join(config.certDir, "portless-ca.crt");
  if (!fileExists(systemCertPath)) return false;

  // Compare our CA with the installed one
  try {
    const ours = fs.readFileSync(path.join(stateDir, CA_CERT_FILE), "utf-8").trim();
    const installed = fs.readFileSync(systemCertPath, "utf-8").trim();
    return ours === installed;
  } catch {
    return false;
  }
}

/** Chromium prefers the legacy DB when present, otherwise the M146+ location. */
function linuxNSSDatabase(): string | undefined {
  const home = resolveUserHome();
  const legacy = path.join(home, ".pki", "nssdb");
  if (fs.existsSync(legacy)) return legacy;
  const current = path.join(home, ".local", "share", "pki", "nssdb");
  return fs.existsSync(current) ? current : undefined;
}

/** Thrown when the NSS `certutil` tool is not installed. */
class NssCertutilMissingError extends Error {
  constructor(database: string, cause: unknown) {
    super(
      `Chrome/Chromium keep their certificates in an NSS database (${database}) and need ` +
        "`certutil` to trust the portless CA, but `certutil` is not installed. " +
        "Install it (Debian/Ubuntu: sudo apt install libnss3-tools; " +
        "Fedora/RHEL: sudo dnf install nss-tools; Arch: sudo pacman -S nss; " +
        "openSUSE: sudo zypper install mozilla-nss-tools), then run `portless trust`.",
      { cause }
    );
    this.name = "NssCertutilMissingError";
  }
}

function nssCertutil(database: string, args: string[], input?: string): string {
  const commandArgs = ["-d", `sql:${database}`, ...args];
  const sudoUser = process.getuid?.() === 0 ? process.env.SUDO_USER : undefined;
  const dropPrivileges = Boolean(sudoUser && sudoUser !== "root");
  try {
    // Drop privileges, not just HOME, so NSS never creates root-owned user files.
    // Pass the public CA on stdin because the state directory may be root-only.
    return execFileSync(
      dropPrivileges ? "sudo" : "certutil",
      dropPrivileges ? ["-u", sudoUser!, "--", "certutil", ...commandArgs] : commandArgs,
      { encoding: "utf-8", stdio: "pipe", timeout: 15_000, input }
    );
  } catch (err) {
    // Directly, a missing certutil is ENOENT. Under `sudo -u`, sudo itself
    // reports "command not found" on stderr and exits non-zero.
    const missing = dropPrivileges
      ? /command not found/i.test(String((err as { stderr?: unknown } | undefined)?.stderr ?? ""))
      : (err as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
    if (missing) throw new NssCertutilMissingError(database, err);
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Chrome/Chromium NSS trust failed (${database}): ${message}\n` +
        "Ensure NSS certutil is installed (Debian/Ubuntu: sudo apt install libnss3-tools; " +
        "Fedora/RHEL: sudo dnf install nss-tools; Arch: sudo pacman -S nss; " +
        "openSUSE: sudo zypper install mozilla-nss-tools), then retry.",
      { cause: err }
    );
  }
}

/**
 * A warning when the user's Chrome/Chromium NSS database exists but `certutil`
 * is not installed, so portless cannot read or write that database. Callers
 * only warn: it is never incomplete trust (see isCATrustedNSS).
 */
export function nssCertutilMissingWarning(): string | undefined {
  if (process.platform !== "linux") return undefined;
  const database = linuxNSSDatabase();
  if (!database) return undefined;
  try {
    nssCertutil(database, ["-L"]);
  } catch (err) {
    if (err instanceof NssCertutilMissingError) return err.message;
  }
  return undefined;
}

function nssNickname(fingerprint: string): string {
  // NSS interprets colons in nicknames as token separators.
  return `${CA_COMMON_NAME} ${fingerprint.replace(/:/g, "")}`;
}

function nssEntries(database: string): Map<string, string> {
  const entries = new Map<string, string>();
  for (const line of nssCertutil(database, ["-L"]).split("\n")) {
    const match = line.trim().match(/^(.*?)\s+([^\s,]*,[^\s,]*,[^\s,]*)$/);
    if (match) entries.set(match[1], match[2]);
  }
  return entries;
}

function nssMatches(database: string, nickname: string, fingerprint: string): boolean {
  const pem = nssCertutil(database, ["-L", "-n", nickname, "-a"]);
  try {
    return new crypto.X509Certificate(pem).fingerprint256 === fingerprint;
  } catch {
    // An unreadable certificate cannot establish trust for this nickname.
    return false;
  }
}

function hasTrustedNSSCertificate(database: string, fingerprint: string): boolean {
  const entries = nssEntries(database);
  const preferred = nssNickname(fingerprint);
  // NSS may keep a pre-existing nickname on import. Try the usual name first.
  for (const name of new Set([preferred, ...entries.keys()])) {
    if (!entries.get(name)?.split(",")[0].includes("C")) continue;
    if (nssMatches(database, name, fingerprint)) return true;
  }
  return false;
}

/**
 * Whether the user's Chrome/Chromium NSS database trusts the CA for SSL.
 * True when no database exists (portless never creates one). Also true when a
 * database exists but `certutil` is missing: trust cannot be checked or fixed
 * from here, and counting it as untrusted would defeat the `trust` skip and
 * retry trust on every `proxy start`. That state is a warning instead
 * (nssCertutilMissingWarning).
 */
function isCATrustedNSS(caCertPath: string): boolean {
  if (process.platform !== "linux") return true;
  const database = linuxNSSDatabase();
  if (!database) return true;
  try {
    const fingerprint = new crypto.X509Certificate(fs.readFileSync(caCertPath)).fingerprint256;
    return hasTrustedNSSCertificate(database, fingerprint);
  } catch (err) {
    return err instanceof NssCertutilMissingError;
  }
}

/** Add (or remove) the CA in the user's existing NSS database. Throws on failure. */
function updateCATrustNSS(caCertPath: string, remove = false): void {
  const database = linuxNSSDatabase();
  if (!database) return;
  const pem = fs.readFileSync(caCertPath, "utf-8");
  const fingerprint = new crypto.X509Certificate(pem).fingerprint256;
  const nickname = nssNickname(fingerprint);
  if (remove) {
    // Other nicknames belong to the user. Never delete by nickname alone.
    if (nssEntries(database).has(nickname) && nssMatches(database, nickname, fingerprint)) {
      nssCertutil(database, ["-D", "-n", nickname]);
    }
  } else if (!hasTrustedNSSCertificate(database, fingerprint)) {
    nssCertutil(database, ["-A", "-n", nickname, "-t", "C,,"], pem);
    if (!hasTrustedNSSCertificate(database, fingerprint)) {
      throw new Error("Chrome/Chromium did not report TLS trust for the portless CA after import.");
    }
  }
}

function nssWarning(err: unknown): string {
  if (err instanceof NssCertutilMissingError) return err.message;
  return (
    "Chrome/Chromium may still show certificate warnings. " +
    (err instanceof Error ? err.message : String(err))
  );
}

// ---------------------------------------------------------------------------
// Per-hostname certificate generation (SNI)
// ---------------------------------------------------------------------------

/**
 * Longest suffix appended to a sanitized host when composing a cert cache
 * filename (`-key.pem` and `-ext.cnf` are both 8 bytes). The sanitized base
 * must leave room for it under the filesystem's per-component limit.
 */
const CERT_FILENAME_SUFFIX_LEN = "-key.pem".length;

/**
 * Conservative per-component filename limit. Most POSIX filesystems cap
 * NAME_MAX at 255 bytes; the sanitized base is bounded so the longest
 * composed filename (`${base}-key.pem`) never exceeds it.
 */
const MAX_FILENAME_BASE = 255 - CERT_FILENAME_SUFFIX_LEN;

/**
 * Sanitize a hostname for use as a filename.
 * Replaces dots with underscores and removes non-alphanumeric chars (except - and _).
 *
 * Multi-segment TLDs allow hostnames up to the 253-char DNS limit, whose
 * composed cert filenames would exceed NAME_MAX and fail generation with
 * ENAMETOOLONG. When the sanitized base would overflow, its readable prefix is
 * truncated and a hash of the full hostname is appended, keeping the mapping
 * deterministic (same host -> same file, so the cache still hits) and
 * collision-resistant (distinct hosts -> distinct files).
 */
export function sanitizeHostForFilename(hostname: string): string {
  const safe = hostname.replace(/\./g, "_").replace(/[^a-z0-9_-]/gi, "");
  // A suffix ending in -key must not collide with another hostname’s key file.
  if (safe.length <= MAX_FILENAME_BASE && !safe.endsWith("-key")) {
    return safe;
  }
  const hash = crypto.createHash("sha256").update(hostname).digest("hex").slice(0, 16);
  const prefix = safe.slice(0, MAX_FILENAME_BASE - hash.length - 1);
  return `${prefix}_${hash}`;
}

/**
 * Maximum length of the X.509 Common Name (CN) field, per RFC 5280 §4.1.2.6.
 * Modern TLS uses Subject Alternative Names (SAN) for hostname matching, so
 * truncating the CN is safe because SANs always take precedence.
 */
const MAX_CN_LENGTH = 64;

const MAX_PENDING_CERTIFICATES = 32;
const MAX_DYNAMIC_CONTEXTS = 8;
const DYNAMIC_BURST = 4;
const DYNAMIC_REFILL_MS = 15_000;
const CERT_FILE_BYTES = 64 * 1024;

type CertificatePair = { cert: Buffer; key: Buffer };

/** Generate the leaf in a private working directory. Unknown names never
 * leave a key or certificate in the persistent cache. */
async function signHostCertificate(
  dir: TrustedStateDir,
  ca: Buffer,
  hostname: string,
  registered: boolean
): Promise<CertificatePair> {
  const stage = await fs.promises.mkdtemp(path.join(os.tmpdir(), "portless-leaf-"));
  const keyPath = path.join(stage, "leaf-key.pem");
  const csrPath = path.join(stage, "leaf.csr");
  const extPath = path.join(stage, "leaf-ext.cnf");
  const serialPath = path.join(stage, "ca.srl");
  const caPath = path.join(stage, CA_CERT_FILE);
  try {
    await fs.promises.writeFile(caPath, ca);
    const serial = dir.readFile("ca.srl", 1024) ?? crypto.randomBytes(16).toString("hex") + "\n";
    await fs.promises.writeFile(serialPath, serial);
    await opensslAsync(["ecparam", "-genkey", "-name", "prime256v1", "-noout", "-out", keyPath]);
    const cn = hostname.slice(0, MAX_CN_LENGTH);
    await opensslAsync(["req", "-new", "-key", keyPath, "-out", csrPath, "-subj", `/CN=${cn}`]);
    const sans = [`DNS:${hostname}`];
    const parts = hostname.split(".");
    if (registered && parts.length >= 3) sans.push(`DNS:*.${parts.slice(1).join(".")}`);
    await fs.promises.writeFile(
      extPath,
      [
        "authorityKeyIdentifier=keyid,issuer",
        "basicConstraints=CA:FALSE",
        "keyUsage=digitalSignature,keyEncipherment",
        "extendedKeyUsage=serverAuth",
        `subjectAltName=${sans.join(",")}`,
        "",
      ].join("\n")
    );

    const fd = dir.openReadFile(CA_KEY_FILE, CERT_FILE_BYTES);
    if (fd === null) throw new Error("Missing CA private key");
    try {
      const windows = process.platform === "win32";
      const signed = await opensslAsync(
        [
          "x509",
          "-req",
          "-sha256",
          "-in",
          csrPath,
          "-CA",
          caPath,
          "-CAkey",
          windows ? dir.entryPath(CA_KEY_FILE) : "/dev/stdin",
          "-CAserial",
          serialPath,
          ...(await backdatedNotBeforeArgsAsync()),
          "-days",
          SERVER_VALIDITY_DAYS.toString(),
          "-extfile",
          extPath,
        ],
        windows ? undefined : fd
      );
      const cert = Buffer.from(signed);
      if (
        !dir.readFile(CA_CERT_FILE, CERT_FILE_BYTES)?.equals(ca) ||
        !new crypto.X509Certificate(cert).verify(new crypto.X509Certificate(ca).publicKey)
      ) {
        throw new Error("The CA changed during signing. Restart the proxy.");
      }
      dir.writeAtomicFile("ca.srl", await fs.promises.readFile(serialPath));
      return { cert, key: await fs.promises.readFile(keyPath) };
    } finally {
      fs.closeSync(fd);
    }
  } finally {
    await fs.promises.rm(stage, { recursive: true, force: true }).catch(() => undefined);
  }
}

function loadHostCertificate(
  cache: TrustedStateDir,
  basename: string,
  hostname: string,
  ca: Buffer
): CertificatePair | null {
  const cert = cache.readFile(basename + ".pem", CERT_FILE_BYTES);
  const key = cache.readFile(basename + "-key.pem", CERT_FILE_BYTES);
  if (!cert || !key) return null;
  try {
    const leaf = new crypto.X509Certificate(cert);
    if (
      Date.parse(leaf.validTo) <= Date.now() + EXPIRY_BUFFER_MS ||
      !leaf.checkHost(hostname, { wildcards: false, subject: "never" }) ||
      /DNS:\*\.[^.,\s]+(,|$)/.test(leaf.subjectAltName ?? "") ||
      !leaf.verify(new crypto.X509Certificate(ca).publicKey) ||
      !leaf.checkPrivateKey(crypto.createPrivateKey(key))
    )
      return null;
    // Older supported Node releases cannot expose the signature algorithm.
    // Reissue old entries there rather than running a synchronous subprocess.
    const algorithm = leaf.signatureAlgorithm;
    if (!algorithm || algorithm.toLowerCase().includes("sha1")) return null;
    return { cert, key };
  } catch {
    return null;
  }
}

/** Evict only generated pairs, leaving unrelated files alone. */
function persistHostCertificate(
  cache: TrustedStateDir,
  basename: string,
  pair: CertificatePair,
  limit: number
): void {
  const entries = cache
    .listEntries()
    .filter(
      (file) =>
        file !== basename + ".pem" &&
        /^[a-z0-9_-]+_[a-z0-9_-]+\.pem$/i.test(file) &&
        !file.endsWith("-key.pem") &&
        cache.hasRegularFile(file) &&
        cache.hasRegularFile(file.slice(0, -4) + "-key.pem")
    );
  if (entries.length >= limit) {
    const oldest = entries
      .map((file) => ({ file, mtime: fs.statSync(cache.entryPath(file)).mtimeMs }))
      .sort((a, b) => a.mtime - b.mtime);
    for (const { file } of oldest.slice(0, oldest.length - limit + 1)) {
      cache.removeFile(file);
      cache.removeFile(file.slice(0, -4) + "-key.pem");
    }
  }
  cache.writeAtomicFile(basename + "-key.pem", pair.key, 0o600);
  cache.writeAtomicFile(basename + ".pem", pair.cert);
}

type IssuanceOptions = {
  /** Exact active hostnames only. Wildcard descendants share the unknown-name budget. */
  isRegistered?: (name: string) => boolean;
  maxMemoryEntries?: number;
  maxDiskEntries?: number;
  now?: () => number;
};

/** Per-hostname contexts use a separate cache and issuance budget for
 * dynamic names. Only exact routes and internal pages persist on disk. */
export function createSNICallback(
  stateDir: string,
  defaultCert: Buffer,
  defaultKey: Buffer,
  tlds: string | readonly string[] = "localhost",
  caCert?: Buffer,
  options: IssuanceOptions = {}
): (servername: string, cb: (err: Error | null, ctx?: tls.SecureContext) => void) => void {
  const cache = new Map<string, tls.SecureContext>();
  const dynamic = new Map<string, tls.SecureContext>();
  const pending = new Map<string, Promise<tls.SecureContext>>();
  const configured = (typeof tlds === "string" ? [tlds] : tlds).map((suffix) =>
    suffix.toLowerCase()
  );
  const defaultCtx = tls.createSecureContext({
    cert: caCert ? Buffer.concat([defaultCert, caCert]) : defaultCert,
    key: defaultKey,
  });
  const now = options.now ?? Date.now;
  let tokens = DYNAMIC_BURST;
  let refill = now();
  function takeToken(): boolean {
    const intervals = Math.floor((now() - refill) / DYNAMIC_REFILL_MS);
    if (intervals > 0) {
      tokens = Math.min(DYNAMIC_BURST, tokens + intervals);
      refill += intervals * DYNAMIC_REFILL_MS;
    }
    if (!tokens) return false;
    tokens--;
    return true;
  }

  async function prepare(name: string, registered: boolean): Promise<tls.SecureContext> {
    return withTrustedStateDirAsync(stateDir, (dir) =>
      dir.withLockAsync("ca.lock", async () => {
        const ca = dir.readFile(CA_CERT_FILE, CERT_FILE_BYTES);
        if (!ca || (caCert && !ca.equals(caCert)))
          throw new Error("The CA changed. Restart the proxy.");
        const basename = sanitizeHostForFilename(name);
        const disk = registered
          ? dir.openSubdir(HOST_CERTS_DIR, { create: true, mode: 0o755 })
          : null;
        try {
          const saved = disk && loadHostCertificate(disk, basename, name, ca);
          const pair = saved || (await signHostCertificate(dir, ca, name, registered));
          const ctx = tls.createSecureContext({
            cert: Buffer.concat([pair.cert, ca]),
            key: pair.key,
          });
          if (disk && !saved)
            persistHostCertificate(
              disk,
              basename,
              pair,
              Math.max(1, options.maxDiskEntries ?? 128)
            );
          return ctx;
        } finally {
          disk?.close();
        }
      })
    );
  }

  // Serial updates are ordered across hostnames. A failed operation must
  // release its slot and leave the queue usable for the next request.
  let queue: Promise<void> = Promise.resolve();
  return (servername, cb) => {
    const name = servername.toLowerCase();
    if (name === "localhost") return cb(null, defaultCtx);
    if (!validDnsName(name) || !configured.some((suffix) => name.endsWith("." + suffix))) {
      return cb(new Error(`Refusing certificate for ${servername}: not under a configured TLD`));
    }
    const registered =
      configured.some((suffix) => name === "portless." + suffix || name === "cert." + suffix) ||
      !!options.isRegistered?.(name);
    const contexts = registered ? cache : dynamic;
    const cached = contexts.get(name);
    if (cached) {
      contexts.delete(name);
      contexts.set(name, cached);
      return cb(null, cached);
    }
    let job = pending.get(name);
    if (!job) {
      if (pending.size >= MAX_PENDING_CERTIFICATES)
        return cb(new Error("Pending certificate limit exceeded"));
      if (!registered && !takeToken())
        return cb(new Error("Dynamic certificate rate limit exceeded"));
      job = queue.then(() => prepare(name, registered));
      pending.set(name, job);
      queue = job.then(
        (ctx) => {
          pending.delete(name);
          contexts.set(name, ctx);
          const limit = registered
            ? Math.max(1, options.maxMemoryEntries ?? 128)
            : MAX_DYNAMIC_CONTEXTS;
          if (contexts.size > limit) contexts.delete(contexts.keys().next().value!);
        },
        () => {
          pending.delete(name);
        }
      );
    }
    job.then(
      (ctx) => cb(null, ctx),
      (err) => cb(err instanceof Error ? err : new Error(String(err)))
    );
  };
}

export type TrustCAResult = { trusted: boolean; error?: string; warning?: string };

function formatTrustError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  if (message.includes("ETIMEDOUT")) {
    if (process.platform === "darwin") {
      return (
        "The macOS security command timed out. This can happen when the " +
        "Keychain Services daemon is unresponsive or a system authorization " +
        "dialog was not dismissed in time. Try restarting Keychain Access " +
        "(or run: sudo killall securityd) and then: portless trust"
      );
    }
    return "The trust command timed out. Try: portless trust";
  }
  if (
    message.includes("authorization") ||
    message.includes("permission") ||
    message.includes("EACCES")
  ) {
    return "Permission denied. Try: portless trust";
  }
  return message;
}

export function trustCA(stateDir: string): TrustCAResult {
  const caCertPath = path.join(stateDir, CA_CERT_FILE);
  if (!fileExists(caCertPath)) {
    try {
      generateCA(stateDir);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        trusted: false,
        error: `Failed to generate CA certificate: ${message}`,
      };
    }
  }

  if (process.platform === "linux" && isWSL()) {
    const warnings: string[] = [];
    const errors: string[] = [];
    let trustedWindows = false;
    let trustedLinux = false;

    try {
      const windowsOptions = wslWindowsCAStoreOptions();
      trustWindowsCA(caCertPath, windowsOptions);
      trustedWindows = isWindowsCATrusted(caCertPath, windowsOptions);
      if (!trustedWindows) {
        errors.push("Windows CurrentUser Root store did not report the portless CA as trusted");
      }
    } catch (err: unknown) {
      errors.push("Could not add CA to the Windows trust store from WSL. " + formatTrustError(err));
    }

    try {
      const config = getLinuxCATrustConfig();
      if (!config?.certDir || !config.updateCommand) {
        const linuxMessage = linuxCATrustErrorMessage(caCertPath, config);
        if (trustedWindows) {
          warnings.push("Could not add CA to the WSL Linux trust store. " + linuxMessage);
        } else {
          errors.push("Could not add CA to the WSL Linux trust store. " + linuxMessage);
        }
      } else {
        installLinuxCA(stateDir, config);
        trustedLinux = true;
      }
    } catch (err: unknown) {
      const linuxMessage = formatTrustError(err);
      if (trustedWindows) {
        warnings.push(
          "Could not add CA to the WSL Linux trust store. Windows browsers should trust portless, and child Node.js processes receive NODE_EXTRA_CA_CERTS. " +
            linuxMessage
        );
      } else {
        errors.push("Could not add CA to the WSL Linux trust store. " + linuxMessage);
      }
    }

    if (trustedWindows || trustedLinux) {
      warnings.push(...errors);
      // Browsers inside WSL (WSLg) read the Linux user's NSS database, which
      // has no relation to which of the two stores above succeeded.
      try {
        updateCATrustNSS(caCertPath);
      } catch (err: unknown) {
        warnings.push(nssWarning(err));
      }
      writeTrustMarker(stateDir);
      return warnings.length > 0
        ? { trusted: true, warning: warnings.join(" ") }
        : { trusted: true };
    }

    return { trusted: false, error: errors.join(" ") || "Failed to trust CA from WSL" };
  }

  try {
    if (process.platform === "darwin") {
      const isRoot = (process.getuid?.() ?? -1) === 0;
      if (isRoot) {
        execFileSync(
          "security",
          [
            "add-trusted-cert",
            "-d",
            "-r",
            "trustRoot",
            "-p",
            "ssl",
            "-k",
            "/Library/Keychains/System.keychain",
            caCertPath,
          ],
          { stdio: "pipe", timeout: MACOS_SECURITY_ROOT_TIMEOUT_MS }
        );
      } else {
        const keychain = loginKeychainPath();
        execFileSync(
          "security",
          ["add-trusted-cert", "-r", "trustRoot", "-p", "ssl", "-k", keychain, caCertPath],
          { stdio: "pipe", timeout: MACOS_SECURITY_AUTH_TIMEOUT_MS }
        );
      }
      writeTrustMarker(stateDir);
      return { trusted: true };
    } else if (process.platform === "linux") {
      const config = getLinuxCATrustConfig();
      if (!config?.certDir || !config.updateCommand) {
        return { trusted: false, error: linuxCATrustErrorMessage(caCertPath, config) };
      }
      installLinuxCA(stateDir, config);
      let warning: string | undefined;
      try {
        updateCATrustNSS(caCertPath);
      } catch (err: unknown) {
        warning = nssWarning(err);
      }
      writeTrustMarker(stateDir);
      return warning ? { trusted: true, warning } : { trusted: true };
    } else if (process.platform === "win32") {
      trustWindowsCA(caCertPath);
      if (!isWindowsCATrusted(caCertPath))
        return {
          trusted: false,
          error: "The Windows CurrentUser Root store did not report the portless CA as trusted.",
        };
      writeTrustMarker(stateDir);
      return { trusted: true };
    }
    return { trusted: false, error: `Unsupported platform: ${process.platform}` };
  } catch (err: unknown) {
    return { trusted: false, error: formatTrustError(err) };
  }
}

/**
 * Remove the portless CA from the system trust store (inverse of trustCA).
 * No-op when the CA is not trusted or ca.pem is missing in stateDir.
 */
export function untrustCA(stateDir: string): { removed: boolean; error?: string } {
  const caCertPath = path.join(stateDir, CA_CERT_FILE);
  if (!fileExists(caCertPath)) {
    clearTrustMarker(stateDir);
    return { removed: true };
  }

  const runningInWSL = isWSL();
  try {
    let result: { removed: boolean; error?: string };
    if (process.platform === "darwin") {
      result = untrustCAMacOS(caCertPath);
    } else if (process.platform === "linux") {
      result = runningInWSL ? untrustCAWSL(stateDir, caCertPath) : untrustCALinux(stateDir);
      try {
        updateCATrustNSS(caCertPath, true);
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        result = { removed: false, error: [result.error, message].filter(Boolean).join("; ") };
      }
    } else if (process.platform === "win32") {
      result = untrustWindowsCA(caCertPath);
    } else {
      result = { removed: false, error: `Unsupported platform: ${process.platform}` };
    }
    if (result.removed) clearTrustMarker(stateDir);
    return result;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return { removed: false, error: message };
  }
}

function untrustCAMacOS(caCertPath: string): { removed: boolean; error?: string } {
  const errors: string[] = [];

  const tryExec = (args: string[]): boolean => {
    try {
      execFileSync("security", args, { stdio: "pipe", timeout: MACOS_SECURITY_ROOT_TIMEOUT_MS });
      return true;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      errors.push(message);
      return false;
    }
  };

  // Every state directory uses the same common name. Resolve the exact
  // certificate before changing any trust settings and never fall back to a name.
  const hash = new crypto.X509Certificate(fs.readFileSync(caCertPath)).fingerprint256.replaceAll(
    ":",
    ""
  );
  tryExec(["remove-trusted-cert", caCertPath]);
  for (const keychain of new Set([loginKeychainPath(), "/Library/Keychains/System.keychain"])) {
    tryExec(["delete-certificate", "-Z", hash, keychain]);
  }

  return isCATrustedMacOSAfterAttempt(caCertPath)
    ? { removed: false, error: errors.join("; ") || "Could not remove CA from keychain (try sudo)" }
    : { removed: true };
}

/** Re-run verify-cert without throwing; returns true if still trusted for SSL. */
function isCATrustedMacOSAfterAttempt(caCertPath: string): boolean {
  try {
    const isRoot = (process.getuid?.() ?? -1) === 0;
    const sudoUser = process.env.SUDO_USER;
    if (isRoot && sudoUser) {
      execFileSync(
        "sudo",
        ["-u", sudoUser, "security", "verify-cert", "-c", caCertPath, "-L", "-p", "ssl"],
        { stdio: "pipe", timeout: MACOS_SECURITY_TIMEOUT_MS }
      );
    } else {
      execFileSync("security", ["verify-cert", "-c", caCertPath, "-L", "-p", "ssl"], {
        stdio: "pipe",
        timeout: MACOS_SECURITY_TIMEOUT_MS,
      });
    }
    return true;
  } catch {
    return false;
  }
}

export function untrustCALinux(
  stateDir: string,
  options: LinuxCATrustRemovalOptions = {}
): { removed: boolean; error?: string } {
  const errors: string[] = [];
  const pendingRefreshPath = path.join(stateDir, CA_TRUST_REFRESH_PENDING);
  let refreshNeeded = fs.existsSync(pendingRefreshPath);
  const configs = options.configs ?? Object.values(LINUX_CA_TRUST_CONFIGS);
  const activeConfig = options.activeConfig ?? getLinuxCATrustConfig();
  const runUpdate =
    options.runUpdate ??
    ((command: string) => {
      execFileSync(command, [], { stdio: "pipe", timeout: 30_000 });
    });

  for (const config of configs) {
    if (!config.certDir) continue;
    const dest = path.join(config.certDir, "portless-ca.crt");
    try {
      if (fileExists(dest)) {
        const ours = fs.readFileSync(path.join(stateDir, CA_CERT_FILE), "utf-8").trim();
        const installed = fs.readFileSync(dest, "utf-8").trim();
        if (ours === installed) {
          if (!refreshNeeded) {
            markTrustRefreshPending(stateDir);
            refreshNeeded = true;
          }
          fs.unlinkSync(dest);
        }
      }
    } catch (err: unknown) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  if (refreshNeeded) {
    if (!activeConfig?.updateCommand) {
      errors.push(linuxCATrustErrorMessage(path.join(stateDir, CA_CERT_FILE), activeConfig));
    } else {
      try {
        runUpdate(activeConfig.updateCommand);
      } catch (err: unknown) {
        errors.push(err instanceof Error ? err.message : String(err));
      }
    }
  }

  if (
    errors.length > 0 ||
    linuxSourceMatches(stateDir, activeConfig) ||
    linuxBundleTrusts(stateDir, activeConfig)
  ) {
    return {
      removed: false,
      error:
        errors.join("; ") ||
        "CA still trusted (remove portless-ca.crt and run the distro CA update command, often with sudo)",
    };
  }

  clearTrustRefreshPending(stateDir);
  return { removed: true };
}

function untrustCAWSL(stateDir: string, caCertPath: string): { removed: boolean; error?: string } {
  const linuxResult = untrustCALinux(stateDir);
  let windowsResult: { removed: boolean; error?: string };

  try {
    windowsResult = untrustWindowsCA(caCertPath, wslWindowsCAStoreOptions());
  } catch (err: unknown) {
    windowsResult = {
      removed: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  if (linuxResult.removed && windowsResult.removed) return { removed: true };

  const errors = [linuxResult.error, windowsResult.error].filter(Boolean);
  return {
    removed: false,
    error: errors.join("; ") || "Could not remove the portless CA from every WSL trust store",
  };
}
