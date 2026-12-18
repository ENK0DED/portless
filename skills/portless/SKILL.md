---
name: portless
description: Set up and use portless for named local dev server URLs (e.g. https://myapp.localhost instead of http://localhost:3000). Use when integrating portless into a project, configuring dev server names, setting up the local proxy, working with .localhost domains, or troubleshooting port/proxy issues.
---

# Portless

Replace port numbers with stable, named .localhost URLs. For humans and agents.

## Why portless

- **Port conflicts**: `EADDRINUSE` when two projects default to the same port
- **Memorizing ports**: which app is on 3001 vs 8080?
- **Refreshing shows the wrong app**: stop one server, start another on the same port, stale tab shows wrong content
- **Monorepo multiplier**: every problem scales with each service in the repo
- **Agents test the wrong port**: AI agents guess or hardcode the wrong port
- **Cookie/storage clashes**: cookies on `localhost` bleed across apps; localStorage lost when ports shift
- **Hardcoded ports in config**: CORS allowlists, OAuth redirects, `.env` files break when ports change
- **Sharing URLs with teammates**: "what port is that on?" becomes a Slack question
- **Browser history is useless**: `localhost:3000` history is a mix of unrelated projects

## Installation

Install globally (recommended) or as a project dev dependency. Do NOT use `npx` or `pnpm dlx` for one-off execution.

```bash
# Global (available everywhere)
npm install -g @enk0ded/portless

# Or per-project dev dependency
npm install -D @enk0ded/portless
```

When installed per-project, invoke via package.json scripts or `npx portless` (since the package is local, npx will not download anything).

## Quick Start

```bash
# Install globally (or add -D to a project)
npm install -g @enk0ded/portless

# Run your app (auto-starts the HTTPS proxy on port 443)
portless run next dev
# -> https://<project>.localhost

# Or with an explicit name
portless myapp next dev
# -> https://myapp.localhost
```

The proxy auto-starts when you run an app. You can also start it explicitly with `portless proxy start`. Auto-start reuses the configuration (port, TLS, suffix) from the most recent proxy run, so a restart or reboot does not silently revert to defaults. Generated CA and server certificates are stored in the resolved state directory and reused across restarts. Explicit env vars always take priority.

In non-interactive environments (no TTY, or `CI=1`), portless exits with a descriptive error instead of prompting. Task runners like turborepo should pre-start the proxy.

## Integration Patterns

### Zero-config (recommended)

Bare `portless` works out of the box. It runs the `"dev"` script from `package.json` through the proxy, inferring the app name from the package name, git root, or directory:

```bash
portless        # -> runs "dev" script, https://<project>.localhost
bun dev         # -> works without portless, plain "next dev"
```

Use an optional `portless.json` or `.config/portless.json` to override defaults (name, script, port):

```json
{ "name": "myapp" }
```

```bash
portless        # -> runs "dev" script, https://myapp.localhost
```

### Monorepo

One portless config file at the repo root. Portless discovers packages from `pnpm-workspace.yaml`, or the `"workspaces"` field in `package.json` (npm, yarn, bun):

```json
{
  "apps": {
    "apps/web": { "name": "myapp" },
    "apps/api": { "name": "api.myapp" }
  }
}
```

```bash
portless                  # from repo root: start all packages with a "dev" script
cd apps/web && portless   # start just one package
portless --script start   # run "start" instead of "dev"
```

The `apps` map is optional and only provides name overrides. Unlisted packages auto-discover with inferred names. Paths in `apps` are always relative to the repo root, even if the config file lives in `.config/`.

Without an `apps` map, hostnames follow `<package>.<project>.localhost`. The project name comes from the most common npm scope (e.g. `@myorg/web` and `@myorg/api` produce `myorg`), falling back to the workspace root directory name. If a package's short name matches the project name, it uses the bare `<project>.localhost`.

In linked git worktrees, workspace URLs also get the branch prefix. For example, `apps/web` on branch `fix-ui` becomes `fix-ui.web.myorg.localhost`, and an `apps` override such as `api.myapp` becomes `fix-ui.api.myapp.localhost`.

### Turborepo

For turborepo projects, use portless as the `dev` script with the real command in a separate script:

```json
{
  "scripts": { "dev": "portless", "dev:app": "next dev" },
  "portless": { "name": "myapp", "script": "dev:app" }
}
```

`bun dev` runs turbo, which runs `portless` in each package. Portless detects the package manager and runs `bun run dev:app` through the proxy.

When `portless` runs from a workspace root, it uses the existing Turbo integration to preserve task ordering when either `turbo.json` or `turbo.jsonc` is readable. Set `"turbo": false` in the root portless configuration to use direct spawning instead.

Each Turbo run uses its own private environment loader in the state directory and removes it on exit. Allow `NODE_OPTIONS` through Turbo's environment filter. Avoid calling portless recursively from the root script. When HTTPS is enabled, portless combines the local CA with a readable `NODE_EXTRA_CA_CERTS` bundle without changing the original file.

Set `"proxy": false` for a non-server task. In single-app default mode and `portless run`, this runs the command directly without starting the proxy, registering a route or injecting proxy variables. Explicit named launches still use the proxy.

### package.json scripts

You can still use portless directly in scripts:

```json
{
  "scripts": {
    "dev": "portless run next dev"
  }
}
```

The proxy auto-starts when you run an app. Or start it explicitly: `portless proxy start`.

### Multi-app setups with subdomains

```bash
portless myapp next dev          # https://myapp.localhost
portless api.myapp bun start    # https://api.myapp.localhost
portless docs.myapp next dev     # https://docs.myapp.localhost
```

By default, only explicitly registered subdomains are routed (strict mode). Start the proxy with `--wildcard` to allow any subdomain of a registered route to fall back to that app (e.g. `tenant1.myapp.localhost` routes to the `myapp` app). Exact matches always take priority over wildcards. Wildcard routing is local proxy behavior only; mDNS LAN mode cannot resolve wildcard subdomains on other devices. When several registered hostnames could answer a wildcard request, the longest (most specific) parent hostname wins, then the longest path prefix within it. To change wildcard mode for a running proxy, stop it and start it again with the desired mode.

### Git worktrees

`portless run` automatically detects git worktrees. In a linked worktree, the branch name is prepended as a subdomain prefix so each worktree gets a unique URL:

```bash
# Main worktree (no prefix)
portless run next dev   # -> https://myapp.localhost

# Linked worktree on branch "fix-ui"
portless run next dev   # -> https://fix-ui.myapp.localhost
```

No config changes needed. Put `portless run` in `package.json` once and it works in all worktrees.

Monorepo workspace apps use the same prefixing rule, including names set through the root `apps` map.

Set `worktreeFlat` to `true` in `portless.json` when a single-level wildcard certificate is required. Flat mode joins the worktree and app labels into one DNS label and adds a short hash when the source labels could otherwise collide:

```json
{ "worktreeFlat": true }
```

```bash
PORTLESS_WORKTREE_FLAT=1 portless run next dev
# -> https://fix-ui-myapp.localhost
```

Use `PORTLESS_WORKTREE_FLAT=0` to override the project setting for a shell. The environment setting applies to both the CLI and `getUrl()`.

Set `worktreeBranch` to `"directory"` to use the sanitized folder name of a linked worktree, including a detached checkout. Only the derived label goes into the route.

By default the prefix is the last segment of the branch (`team-a/login` becomes `login`). Set `worktreeBranch` to `"full"` (top level or per app) to sanitize the whole branch (`team-a-login`). `main` and `master` never get a derived prefix; `feature/main` does. In flat mode a prefix containing a hyphen gets the short collision hash.

Set the prefix explicitly with `--worktree-prefix <value>` on `portless run`, bare `portless`, and `portless get` (also `PORTLESS_WORKTREE_PREFIX=<value>` for a shell). An explicit prefix applies everywhere: linked worktree, main checkout, default branch, outside git. Turn the prefix off with `--no-worktree` (same three places) or `PORTLESS_WORKTREE_PREFIX=` (empty). Precedence: flag, then environment, then git detection; a flag beats the variable in both directions. `--worktree-prefix ""`, a value that sanitizes to nothing, and `--no-worktree` together with `--worktree-prefix` are errors. `portless bg start` saves the resolved decision so `bg restart` replays it. Upstream's `--prefix` and `PORTLESS_PREFIX` are not accepted; `--path` stays the route path prefix.

```bash
portless run --worktree-prefix qa next dev   # -> https://qa.myapp.localhost
portless run --no-worktree next dev          # -> https://myapp.localhost in any worktree
portless get myapp --worktree-prefix qa
```

### Referencing another app

A monorepo run gives every proxied app the URL of every proxied app, itself included, as `PORTLESS_URL_<APP>`. The name is the app name before any worktree prefix, uppercased, with dots and dashes as underscores (`api.myrepo` becomes `PORTLESS_URL_API_MYREPO`). It is the same in every worktree while its value carries the branch prefix, so a cross-service reference can live in committed config instead of a hardcoded hostname:

```ts
const api = process.env.PORTLESS_URL_API_MYREPO ?? "https://api.myrepo.localhost";
```

Apps that share one hostname at different paths each get their own variable: the root-path app keeps the plain name and the others append their path (`PORTLESS_URL_SITE_MYREPO_API` for `/api`), and the value includes the path. An app alone on its hostname keeps the plain name. Names that still collapse to one variable keep the first app and portless warns about the rest. An app whose dev script is itself `portless` gets no variable. Outside a monorepo run, use `portless get <name>`, e.g. `API_URL=$(portless get api.myrepo)`.

### Multiplexed hostnames

Use `--multiplex` when several apps should share one stable hostname instead of getting unique URLs — for example multiple worktrees of the same app, all reachable at `https://myapp.localhost`:

```bash
portless myapp --multiplex -- npm run dev                  # worktree A
portless myapp --multiplex --label hotfix -- npm run dev   # worktree B
```

Each member gets a `--label` (default: the current directory name; `PORTLESS_LABEL` is the env equivalent, `PORTLESS_MULTIPLEX=1` enables it). Visiting the shared hostname in a browser shows a portless app picker; the choice is stored in a host-scoped cookie and can be changed at `<host>/__portless/switch`. portless never rewrites the app's HTML or headers — only its own picker/redirect responses carry the selection, so auth and cookies are untouched. Single-owner routing is unchanged when `--multiplex` is absent; the two modes cannot be mixed without `--force`.

### Bypassing portless

Set `PORTLESS=0` to run the command directly without the proxy:

```bash
PORTLESS=0 bun dev    # Bypasses proxy, uses default port
```

### Persistent background apps

Prefer `portless bg start` when an agent needs a dev server to keep running after the setup command returns:

```bash
portless bg start --name web bun run dev
portless bg status web --json
portless bg logs web --tail 200
portless bg stop web
```

Background app management currently supports macOS and Linux. Do not use it on Windows until portless has a Windows process-group design.

`bg stop` sends SIGTERM and waits up to 12 seconds (portless escalates to SIGKILL after 10 seconds on its own). `bg stop --force` sends SIGKILL to the app and to the command it started.

If portless itself is killed without cleanup, the command it started can keep running. portless records that command's process group and start time on the route, and the next `portless run` or `portless prune` stops it (Unix only). The proxy sweep never kills: it keeps the route, and `portless list` and the dashboard show it as orphaned (`kind: "orphan"` in `list --json`). The proxy stops serving an orphaned route within about a second of its owner dying (the hostname answers 404) and writes nothing to do so. In the same check it stops the route's sharing (managed tunnel, Tailscale serve, NetBird) once, so a public URL closes within about a second; the dev server is never killed. Run `portless prune` to stop the dev server.

`bg start` waits up to 30 seconds for route readiness by default. Use `--wait <seconds>` for a longer known startup, `--no-wait` only when fire-and-forget behavior is acceptable, and `--keep` only when a timed-out process should be left running for inspection. Logs are private files under `PORTLESS_STATE_DIR/bg/logs`; use `portless bg logs` instead of scraping paths directly.

Background mode is not a public sharing feature. It keeps the same loopback-first binding behavior as foreground `portless run`. Public exposure still requires explicit flags such as `--tunnel`, `--tailscale-service`, `--ngrok`, or `--netbird`, and the same `--path` and `--h2c` route semantics apply.

## How It Works

1. `portless proxy start` starts an HTTPS reverse proxy on port 443 as a background daemon. Probes the listeners first and elevates only for bind permissions or enabled hosts sync with a suffix that needs hosts entries. A failed sudo exits without changing the port. Use `--no-tls` for plain HTTP on port 80. Configurable with `-p` / `--port` or the `PORTLESS_PORT` env var. The proxy also auto-starts when you run an app.
2. `portless <name> <cmd>` assigns a port in the 4000 to 4999 range that is free on `127.0.0.1` (random by default; `appPortStrategy` can make it `stable` per app name and path or `sequential`) via the `PORT` env var and registers the app with the proxy
3. The browser hits `https://<name>.localhost`; the proxy forwards to the app's assigned port

By default, outside LAN mode, the proxy and its HTTP redirect listener bind only to the IPv4 and IPv6 loopback addresses, `127.0.0.1` and `::1`. They do not accept connections through LAN, VPN, or other network interfaces.

With `--unprivileged` (or `PORTLESS_UNPRIVILEGED=1`) the proxy takes a port below 1024 without `sudo`: it binds the wildcard addresses, which macOS allows for non-root processes, and refuses every non-loopback peer itself. It serves plain HTTP on port 80 unless `--https` is given, because installing the CA would be a prompt; with `--https` the CA is generated but not installed, so run `portless trust` once yourself. It never writes the hosts file: automatic hosts sync is off, `PORTLESS_SYNC_HOSTS=1` together with it is refused, and Safari or a custom TLD need `sudo portless hosts sync` run once by you. Linux needs `net.ipv4.ip_unprivileged_port_start` to cover the port; portless checks and prints the sysctl command instead of falling back to another port. The mode is remembered for auto-start; use `PORTLESS_UNPRIVILEGED=0` for a start to switch back. LAN mode takes precedence over the loopback peer guard and permits remote peers. Unprivileged mode never triggers a sudo prompt, so it suits scripts, agents and managed machines.

When a registered app has a live owner but refuses the connection, Portless returns HTTP 503 with `Retry-After: 1` and the JSON error `starting` for API clients. This is a startup hint. A persistent refusal can also mean the app failed to start. Static aliases still return 502 on refusal.

Portless marks its local unknown-host 404 and starting 503 responses with `X-Portless-Waiting: 1` and `Cache-Control: no-store`. For a browser GET without a body, the page checks the same URL with HEAD every one to five seconds for up to two minutes and reloads when the waiting state changes. Checks pause in hidden tabs. Portless never automatically resubmits a form or retries a POST.

When portless itself returns an error (404 for an unknown host, 421 for a misdirected request, 502 for other upstream failures, 503 while starting, 508 for a request loop), the body depends on the `Accept` header, and both forms send `Vary: Accept`. Browsers (`text/html`) get an HTML page. curl, `fetch`, and other clients get JSON such as `{"error":"bad_gateway","upstream":"myapp.localhost","message":"..."}`, with `error` set to `not_found`, `misdirected_request`, `bad_gateway`, `starting`, or `loop_detected`; `message` holds the hint, such as the target port and `portless list` for a 502. Parse that JSON instead of scraping HTML. Responses from the app itself are forwarded unchanged. Hostnames outside the configured suffixes, for example a site a DNS blocklist points at 127.0.0.1, get 421 Misdirected Request with no app list. A tunnel or Tailscale hostname whose path matches no route gets a 404 without the app list. The 404 page for an unknown name under a configured suffix lists active apps with their uptime and, above five apps, adds a hostname filter and a "Newest first" toggle.

`.localhost` domains resolve to `127.0.0.1` natively in Chrome, Firefox, and Edge. Safari relies on the system DNS resolver, which may not handle `.localhost` subdomains on all configurations. Run `portless hosts sync` to add entries to `/etc/hosts` if needed.

Most frameworks (Next.js, Express, Nuxt, etc.) respect the `PORT` env var automatically. Portless skips browser-blocked ports during auto-assignment and rejects them for fixed app ports. For frameworks that ignore `PORT` (Vite, VitePlus, VitePress, Astro, React Router, Angular, Laravel, Expo, React Native, Wrangler, vinext), portless auto-injects the correct `--port` flag and, when needed, a matching `--host` CLI flag, Wrangler's `--ip` flag, or `--hostname` for `vinext start`. Injection looks through package runners (`npx`, `bunx`, `pnpm exec`, `yarn dlx`, `npm exec`, `npm x`). For `npm exec` the flags go after a `--` so npm does not read them itself, and a command where npm might take the next word as an option value is left alone. `vitepress` is treated as a dev server for `dev`, `serve`, `preview` and a bare invocation, and `astro --root apps/web dev` finds its subcommand after leading global options. Commands run with your `PATH` first, the project's `node_modules/.bin` ahead of it, and portless's own Node directory last as a fallback for Windows `.cmd` wrappers, so a Node chosen by a version manager is never shadowed.

The same injection applies when a safe `bun run`, `npm run`, `pnpm run`, or `yarn run` script resolves directly to a recognized framework or package runner. Only server commands receive flags. Builds, checks, comments, compound commands, scripts with their own `--` terminator, environment-prefixed or delegated commands, and runner flags before the script name are left unchanged. Exact `{PORT}`, `{HOST}`, and `{PORTLESS_URL}` placeholders still take precedence and disable automatic framework flag injection.

For other tools, command args can use exact placeholders:

```bash
portless run my-server --port {PORT} --host {HOST} --url {PORTLESS_URL}
```

Portless replaces only whole arguments matching `{PORT}`, `{HOST}`, or `{PORTLESS_URL}` after assigning the app port. When any placeholder is present, automatic framework flag injection is skipped.

If a wrapped command self-daemonizes (its launcher exits, often with code 0, while a server it started keeps listening on the assigned port), portless keeps the route pointed at that server and prints its PID instead of removing the route. `astro dev` does this when it detects an agent. A clean exit waits up to 2 seconds for a server that binds late. The route belongs to that server from then on and goes away when it stops, so the dev server is not stopped for you: stop it with `kill <pid>`. A listener that already held the port before the command ran is never adopted, a command stopped by a signal (Ctrl+C) removes its route as usual, and `portless bg start` runs keep their bg-managed route. Sharing (Tailscale, ngrok, NetBird, tunnels) ends with the command, so a kept route is local only.

### State directory

Portless stores its state in `~/.portless`: routes, PID and port files, TLS markers, the generated local CA, server certificates, and cached per-host certificates. Override with the `PORTLESS_STATE_DIR` environment variable.

Auto-elevated proxy starts pass the resolved `PORTLESS_STATE_DIR` and proxy flags such as `--skip-trust` through `sudo`, so a root-owned proxy uses the same per-user state, suffix settings, and trust choice as the command that started it. Direct `sudo portless ...` invocations resolve `SUDO_USER` back to the invoking user's home for the same reason. Set `PORTLESS_STATE_DIR` explicitly before running portless if a separate proxy state directory is required. A state directory without a port file counts as having no proxy: portless does not fall back to probing the default port, so a fresh isolated directory never reaches another proxy running on this machine. This holds for every command: `proxy stop` without `-p` reports "Proxy is not running.", `doctor` reports the proxy as not running, and the restart hint after `trust` regenerates the CA stays silent, all without opening a connection. A state directory tracks one proxy: `proxy start -p <other port>` exits 1 while a live proxy is tracked there (give a second proxy its own `PORTLESS_STATE_DIR`), and `proxy stop -p <port>` stops only the proxy on that port without clearing the state of the tracked one.

### Custom suffixes

Use repeatable `--suffix <suffix>` flags for one-off proxy starts and a comma-separated `PORTLESS_SUFFIX=<list>` for shell, CI, or service configuration:

```bash
portless proxy start --suffix test --suffix local.example.com
PORTLESS_SUFFIX=test,server01.acme.com portless proxy start
```

Each suffix may be a single label such as `test` or a dotted suffix such as `server01.acme.com`. Values are trimmed, lowercased, deduplicated in order, and validated as DNS names. Each label is limited to 63 characters, and every full suffix and generated hostname is limited to 253 characters. `PORTLESS_SUFFIX` is preferred over the legacy `PORTLESS_TLD` variable, and repeatable `--tld <tld>` remains accepted as a compatibility alias. In LAN mode, explicit suffixes are preserved and `local` is appended; plain LAN mode uses only `local`, and mDNS publishes only those `.local` routes.

The proxy periodically removes route records whose owning process is dead. The sweep runs every 300 seconds by default, can be tuned with `--routes-cleanup-interval <seconds>` or `PORTLESS_ROUTES_CLEANUP_INTERVAL=<seconds>`, and is disabled by setting either value to `0`. It removes stale route and sharing metadata without terminating the app process behind the route's port.

### Environment variables

| Variable                          | Description                                                                 |
| --------------------------------- | --------------------------------------------------------------------------- |
| `NO_COLOR`                        | Set to `1` to disable terminal colors and emphasis. MCP does this for you.  |
| `PORTLESS_PORT`                   | Override the default proxy port (default: 443 with HTTPS, 80 without)       |
| `PORTLESS_APP_PORT`               | Use a fixed app port; browser-blocked ports are rejected                    |
| `PORTLESS_APP_PORT_STRATEGY`      | How to pick an app port: `random` (default), `stable` or `sequential`       |
| `PORTLESS_APP_PORT_RANGE`         | Range to pick from as `min-max`, e.g. `4200-4999` (default `4000-4999`)     |
| `PORTLESS_H2C`                    | Set to `1` to forward app routes to HTTP/2 cleartext upstreams              |
| `PORTLESS_MULTIPLEX`              | Set to `1` to share the hostname with other apps (same as `--multiplex`)    |
| `PORTLESS_LABEL`                  | Label for this multiplexed app (same as `--label`)                          |
| `PORTLESS_DASHBOARD`              | Set to `0` to disable the dashboard at `portless.<suffix>`                  |
| `PORTLESS_PATH`                   | Scope app routes to a path prefix                                           |
| `PORTLESS_HTTPS`                  | HTTPS on by default; set to `0` to disable (same as `--no-tls`)             |
| `PORTLESS_LAN`                    | Set to `1` to always enable LAN mode (auto-detects LAN IP)                  |
| `PORTLESS_LAN_IP`                 | Pin a specific LAN IP for LAN mode                                          |
| `PORTLESS_SUFFIX`                 | Use comma-separated suffixes (e.g. test, acme.com)                          |
| `PORTLESS_TLD`                    | Compatibility alias for `PORTLESS_SUFFIX`                                   |
| `PORTLESS_WILDCARD`               | Set to `1` to allow unregistered subdomains to fall back to parent          |
| `PORTLESS_SYNC_HOSTS`             | Set to `0` to disable auto-sync of /etc/hosts (on by default)               |
| `PORTLESS_WORKTREE_FLAT`          | Set to `1` to join worktree and app names into one DNS label                |
| `PORTLESS_WORKTREE_PREFIX`        | Use this value as the worktree prefix (empty turns the prefix off)          |
| `PORTLESS_TAILSCALE`              | Set to `1` to share apps on your Tailscale network (same as `--tailscale`)  |
| `PORTLESS_TAILSCALE_HTTP`         | Set to `1` for plain-HTTP tailnet sharing (same as `--tailscale-http`)      |
| `PORTLESS_TAILSCALE_SERVICE`      | Set to `1` to share apps as stable Tailscale Services                       |
| `PORTLESS_TAILSCALE_SERVICE_NAME` | Use an explicit Tailscale Service name                                      |
| `PORTLESS_FUNNEL`                 | Set to `1` to share apps publicly via Tailscale Funnel (same as `--funnel`) |
| `PORTLESS_NGROK`                  | Set to `1` to share apps publicly via ngrok (same as `--ngrok`)             |
| `PORTLESS_TUNNEL`                 | Managed public tunnel provider selector (`cloudflare` or `ngrok`)           |
| `PORTLESS_TUNNEL_HOSTNAME`        | Request a provider-specific stable tunnel hostname                          |
| `PORTLESS_CLOUDFLARE`             | Set to `1` to share via a Cloudflare tunnel (same as `--cloudflare`)        |
| `PORTLESS_UNPRIVILEGED`           | Set to `1` to bind without sudo (`0` switches back); see Unprivileged mode  |
| `PORTLESS_NETBIRD`                | Set to `1` to share apps publicly via NetBird (same as `--netbird`)         |
| `PORTLESS_NETBIRD_PASSWORD`       | Require a password for the NetBird public URL                               |
| `PORTLESS_NETBIRD_PIN`            | Require a PIN for the NetBird public URL                                    |
| `PORTLESS_NETBIRD_GROUPS`         | Restrict the NetBird public URL to comma-separated user groups              |
| `PORTLESS_STATE_DIR`              | Override the state directory                                                |
| `PORTLESS_URL_<APP>`              | Set by portless, not read: URL of each app in a monorepo run                |
| `PORTLESS=0`                      | Bypass the proxy, run the command directly                                  |

`PORTLESS_ROUTES_CLEANUP_INTERVAL` sets the dead-route sweep interval in seconds. The default is 300; `0` disables the sweep.

### HTTP/2 + HTTPS

HTTPS with HTTP/2 is enabled by default (faster page loads for dev servers with many files). First run generates a local CA and adds it to the system trust store. Generated certificates are stored under the resolved state directory and reused across proxy restarts. They are regenerated only when removed or cleaned. After trust succeeds, there are no prompts and no browser warnings.

Modern browser HMR WebSockets over HTTPS use HTTP/2 Extended CONNECT. Current portless supports that path, including negotiated subprotocols such as Vite's `vite-hmr`. Do not work around HMR failures by disabling TLS first; check route state, proxy logs, the negotiated WebSocket subprotocol, and whether the app is actually running before changing TLS settings.

```bash
portless proxy start --cert ./c.pem --key ./k.pem  # Use custom certs
portless proxy start --skip-trust                   # Do not add the CA to trust
portless proxy start --no-tls                       # Disable HTTPS (plain HTTP)
portless trust                                      # Add CA to trust store later
```

On Linux, `portless trust` supports Debian/Ubuntu, Arch, Fedora/RHEL/CentOS, and openSUSE (via `update-ca-certificates` or `update-ca-trust`). NixOS and unrecognized Linux distributions receive manual setup guidance instead of being written to an unsupported trust layout. On Windows, it uses `certutil` to add the CA to the system trust store. In WSL, portless also installs the CA into the Windows CurrentUser Root store so Windows browsers trust WSL-served portless HTTPS URLs. Linux containers on a WSL2 host use only the Linux trust store.

New local CAs allow `localhost`, `local`, the suffixes configured at creation and loopback addresses. Set `PORTLESS_SUFFIX` before the first `portless trust` or HTTPS start to include all your suffixes. To use a suffix outside that set later, choose a separate `PORTLESS_STATE_DIR` or supply a custom certificate and key. Portless keeps existing unconstrained CAs and custom certificates in place.

Before trusting a downloaded CA, check that it contains one certificate and compare its SHA-256 fingerprint with the local copy over an independent channel. If updating the Linux trust bundle fails, rerun `portless trust` to finish the pending refresh.

On macOS, `portless clean` selects the local CA by its SHA-256 fingerprint. Certificates with the same name from other state directories are left in place.

On Linux, portless also trusts the CA in the invoking user's existing Chrome/Chromium NSS database (also under `sudo`): `~/.pki/nssdb` if present, otherwise `~/.local/share/pki/nssdb` (Chromium M146+). This needs NSS `certutil`: install `libnss3-tools` on Debian/Ubuntu, `nss-tools` on Fedora/RHEL, `nss` on Arch, or `mozilla-nss-tools` on openSUSE, then run `portless trust` and restart the browser. No NSS database is created; if neither path exists, open Chrome once and rerun `portless trust`. In WSL the NSS database is updated as well, whichever of the Linux and Windows stores succeeded. Portless recognizes an existing NSS entry under any nickname if its SHA-256 fingerprint matches the CA and it has TLS CA trust. `portless clean` removes only the matching certificate under the Portless nickname. Entries under custom nicknames stay in the database.

If NSS registration fails, the system trust that succeeded is kept and `portless trust` exits successfully with a browser-trust warning, and `portless doctor` reports incomplete trust until the NSS entry verifies. A missing `certutil` is different: when an NSS database exists but `certutil` is not installed, portless cannot read or write it, so it only warns that Chrome needs `certutil` to trust the CA (from `portless trust`, from the first trust attempt, and from `portless doctor`). That warning never counts as incomplete trust, so it does not block the `portless trust` skip below, make `proxy start` retry trust every time, or fail `doctor`. Install the NSS tools and rerun `portless trust` to finish. If NSS removal fails during `portless clean`, the CA certificate and key are kept for a retry.

`portless trust` does nothing when every store it writes already has the CA (both the Linux and Windows stores on WSL, plus the NSS database on Linux when one exists), so setup scripts can run it every time without a prompt. It checks the stores themselves and repairs a removed CA. If the Linux trust-store refresh fails after the CA is copied, rerun `portless trust` to retry the refresh. This also applies when Windows trust succeeded on WSL.

To trust the CA on another device (a phone over LAN mode, a second machine, or a browser with its own store), open `https://cert.localhost` (`cert.<suffix>`) in that browser. It serves the **public** CA only (`/portless-ca.pem`, with its SHA-256 fingerprint) plus per-OS install steps; the private key is never exposed. On the host machine, `portless trust` already does this.

### Dashboard

While the proxy runs, `https://portless.localhost` (`portless.<suffix>`) serves a read-only dashboard of every running app — hostnames, ports, public-exposure state, and CA trust. It never controls processes from the browser; each row opens the app or copies its URL. The hostname is reserved; disable with `PORTLESS_DASHBOARD=0`.

The HTTP/1.1 backend pool limits concurrent connection attempts to 16 per app and keeps up to 64 idle sockets. Established streams do not consume dial slots. Connects have a 10-second deadline; established streams have no proxy timeout. Shutdown rejects queued requests with status 503.

### h2c and gRPC upstreams

Portless forwards to local apps with HTTP/1.1 by default. Use `--h2c` only for routes whose upstream app expects HTTP/2 cleartext, such as a local gRPC service:

```bash
portless grpc --h2c bun run grpc-server
portless alias grpc 50051 --h2c
PORTLESS_H2C=1 portless run bun run grpc-server
```

`--h2c` affects only the loopback hop from portless to the app. Browser-facing HTTPS/HTTP/2, route names, sharing modes, and loopback-only child app binding keep their defaults. Do not assume h2c automatically. There is no protocol probing.

### Path-based routes

Use `--path <prefix>` only when a route should match a path prefix instead of the whole hostname:

```bash
portless myapp --path /api bun run api
portless myapp --path /docs bun run docs
portless alias myapp 4100 --path /legacy
PORTLESS_PATH=/api portless run bun run api
```

Path matching is boundary-aware: `/api` matches `/api` and `/api/users`, not `/api-v2`. Portless forwards the full path unchanged to the upstream app. Do not strip the prefix unless the upstream app is configured to do that itself.

Authoring is strict: prefixes must begin with `/` and use RFC 3986 path characters. Reject spaces, backslashes, empty or dot-only segments, malformed percent escapes, and percent-encoded slashes or dots. Trailing slashes normalize away. Incoming request paths are matched and forwarded by their raw spelling; do not decode or resolve dot segments in an agent workflow.

### LAN mode

```bash
portless proxy start --lan
portless proxy start --lan --https
portless proxy start --lan --ip 192.168.1.42
```

`--lan` explicitly binds the proxy to the IPv4 and IPv6 unspecified addresses, `0.0.0.0` and `::`, and advertises `<name>.local` hostnames over mDNS so devices on the same Wi-Fi can reach your apps. Portless auto-detects your LAN IP and follows network changes automatically, but you can pin a specific address with `--ip <address>` or the `PORTLESS_LAN_IP` environment variable. Set `PORTLESS_LAN=1` to default to LAN mode every time the proxy starts.

Portless stores proxy settings together in `proxy.state.json` and reads older marker files when migrating. An idle exit preserves the LAN session. An explicit `portless proxy stop` clears it. Use `PORTLESS_LAN=0` to override LAN mode. An explicit choice of HTTPS in unprivileged mode survives a stop. If publication fails on a running LAN proxy, `portless doctor` reports the error and the proxy retries.

LAN mode depends on the system mDNS helpers that portless launches: macOS includes `dns-sd`, while Linux uses `avahi-publish-address` from `avahi-utils` (install via `sudo apt install avahi-utils` or your distro’s tooling).

- **Next.js**: add your `.local` hostnames to `allowedDevOrigins`:

  ```js
  // next.config.js
  module.exports = {
    allowedDevOrigins: ["myapp.local", "*.myapp.local"],
  };
  ```

- **Expo / React Native**: portless always injects `--port`. React Native also gets `--host 127.0.0.1`. Expo gets `--host localhost` outside LAN mode, but in LAN mode portless leaves Metro on its default LAN host behavior instead of forcing `--host` or `HOST`.

### Tailscale sharing

Share dev servers with teammates on your Tailscale network using `--tailscale` (or `--tailscale-http` on tailnets without MagicDNS), give them stable Tailscale Service names with `--tailscale-service`, or expose to the public internet with `--funnel`:

```bash
portless myapp --tailscale next dev
# -> https://myapp.localhost           (local)
# -> https://devbox.yourteam.ts.net    (tailnet)

portless myapp --tailscale-http next dev
# -> https://myapp.localhost           (local)
# -> http://100.101.102.103            (tailnet, plain HTTP, no MagicDNS needed)

portless myapp --tailscale-service next dev
# -> https://myapp.localhost           (local)
# -> https://myapp.yourteam.ts.net     (tailnet service)

portless myapp --tailscale-service --tailscale-service-name api next dev
# -> https://api.yourteam.ts.net       (tailnet service)

portless myapp --funnel next dev
# -> https://myapp.localhost           (local)
# -> https://devbox.yourteam.ts.net    (public internet)
```

MagicDNS and Tailscale HTTPS certificates must be enabled before `--tailscale`, `--tailscale-service`, or `--funnel` can register HTTPS URLs. Funnel must also be enabled for the tailnet and node before `--funnel` can register the public URL. If either setting is missing, portless exits before starting the child process. When the tailnet reports MagicDNS as off, portless exits early for the same reason and points at `--tailscale-http`.

`--tailscale-http` forwards a raw TCP port (80, then 8080, 8081, etc.) straight to the app, addressed by the node's tailnet IP (or its MagicDNS name when the tailnet has one), so no certificate is needed. Traffic stays inside WireGuard, but browsers treat the plain-HTTP URL as an insecure context (no service workers or `crypto.subtle`, no `Secure` cookies), and the app does not receive `Tailscale-User-*` or `X-Forwarded-*` headers. It cannot be combined with `--funnel` or `--tailscale-service`. Background apps keep it across `bg restart`.

Each `--tailscale` app is root-mounted on its own Tailscale HTTPS port (443, then 8443, 8444, etc.) so no framework `basePath` configuration is needed. Set `PORTLESS_TAILSCALE=1` to share every app by default. `portless list` shows both local and tailnet URLs. Tailscale serve registrations are cleaned up when the app exits. Requires `tailscale` CLI installed and connected, with MagicDNS and Tailscale HTTPS certificates enabled on the active tailnet.

The proxy routes requests with a route's persisted Serve, Funnel, or Service hostname to that route. Matching is exact. Unrelated public Host values and wildcard `.ts.net` hostnames are rejected.

`--tailscale-service` is tailnet-scoped and does not imply public Funnel exposure. Tailscale Services require tagged device identity and may need admin approval before MagicDNS resolves. Portless records pending approval in `portless list`.

### ngrok sharing

Expose a dev server to the public internet with ngrok using `--ngrok`:

```bash
portless myapp --ngrok next dev
# -> https://myapp.localhost           (local)
# -> https://abc123.ngrok.app          (public internet)
```

Set `PORTLESS_NGROK=1` to enable ngrok by default when portless runs an app. `portless list` shows both local and ngrok URLs. The ngrok tunnel is cleaned up when the app exits. Requires the `ngrok` CLI to be installed and authenticated with `ngrok config add-authtoken <token>`.

### Public tunnel aliases

Use managed tunnels to send public internet traffic directly to the selected app:

```bash
portless myapp --tunnel cloudflare next dev
portless myapp --tunnel ngrok next dev
```

Managed tunnels are public. Portless keeps the child app bound to `127.0.0.1` and targets its app port directly, rewriting Host to the route hostname. Public requests bypass the portless proxy. A path-prefixed route still exposes the whole app, including paths outside the prefix; portless prints a notice when starting it. Manual aliases remain exact proxy routes; unknown public Host headers are rejected.

`--cloudflare` and `PORTLESS_CLOUDFLARE=1` are aliases of `--tunnel cloudflare`. Cloudflare children receive both `PORTLESS_TUNNEL_URL` and `PORTLESS_CLOUDFLARE_URL`. Cloudflare startup waits for a registered connection and uses an empty config in the portless state directory.

Use manual aliases when another tunnel tool already owns the external hostname:

```bash
portless tunnel map myapp abc.trycloudflare.com
portless tunnel map myapp public.example.com --path /api
portless tunnel list
portless tunnel unmap abc.trycloudflare.com
```

`--tunnel cloudflare` uses Cloudflare Quick Tunnels through `cloudflared`. `--tunnel ngrok` requires the `ngrok` CLI and authentication. Child commands receive `PORTLESS_TUNNEL_URL` when managed tunnel startup succeeds. Cloudflare also sets `PORTLESS_CLOUDFLARE_URL`.

### NetBird sharing

Expose a dev server to the public internet with NetBird Peer Expose using `--netbird`:

```bash
portless myapp --netbird next dev
# -> https://myapp.localhost            (local)
# -> https://myapp-a1b2c3.netbird.cloud (public internet)
```

NetBird URLs are public reverse proxy URLs. Prefer restricted exposure for public prod-like servers:

```bash
portless myapp --netbird --netbird-groups team next dev
portless myapp --netbird-password secret --netbird-pin 123456 next dev
```

Set `PORTLESS_NETBIRD=1` to enable NetBird by default when portless runs an app. Setting `PORTLESS_NETBIRD_PASSWORD`, `PORTLESS_NETBIRD_PIN`, or `PORTLESS_NETBIRD_GROUPS` also enables NetBird sharing. `portless list` shows both local and NetBird URLs. The NetBird expose process is cleaned up when the app exits.

Portless keeps the child app bound to `127.0.0.1` by default, even when NetBird sharing is active. Do not broaden the bind address unless the user has explicitly chosen that tradeoff.

Requires the `netbird` CLI to be installed, connected, and allowed to use Peer Expose.

## Docker Compose

Run these commands from a project with Docker Compose v2 and a `web` service that publishes an HTTP port.

```bash
portless compose -p shop up -d   # https://web.shop.localhost
portless compose -p shop logs web
portless compose -p shop down
```

Put Compose options such as `-f`, `-p`, `--profile` and `--env-file` before the subcommand. Use `portless compose up` each time you create containers. It maps published HTTP ports to stable loopback ports in the 14000 to 14999 range without editing your Compose file. Portless passes the resolved configuration to Compose over standard input, so `up` cannot accept interactive input. Plain `docker compose up` can undo these mappings. A routed service supports one replica. In the foreground, routes last until Compose exits. Press Ctrl+C once for a graceful shutdown. With `-d` or `--wait` they survive container restarts. Detached startup briefly retries missing bindings. If a service is still restarting, check it and retry with `portless compose up --wait`. Use `portless compose down` to remove the routes. Taking down one service preserves stopped siblings and their port reservations. The `alias --remove` command leaves Compose routes intact. Other subcommands pass through to Docker Compose. Set `PORTLESS=0` to bypass routing.

The first routed port gets `<service>.<project>.<suffix>`. With several ports, each also gets `<container-port>.<service>.<project>.<suffix>`. Common database and cache ports, UDP and host networking stay unchanged. Set service labels to customize routing. Use `portless.name: site` to rename the service in URLs, `portless.ports: "3000,8080"` to select published container ports or `portless.enable: "0"` to opt out. Use `portless --name compose <cmd>` for an app named `compose`.

## OS startup service

Use the service command when users want the proxy to start automatically after reboot:

```bash
portless service install
portless service install --lan
portless service install --wildcard
PORTLESS_STATE_DIR=~/.portless-lan PORTLESS_LAN=1 portless service install
portless service status
portless service uninstall
```

The service uses portless defaults unless install options or `PORTLESS_*` environment variables are provided: HTTPS on port 443 with `.localhost` names. `service install` accepts proxy options including `--port`, `--no-tls`, `--lan`, `--ip`, `--suffix`, `--tld`, `--wildcard`, `--cert`, and `--key`. Use `--state-dir <path>` or `PORTLESS_STATE_DIR=<path>` to choose where service state and logs are written.

The chosen service configuration is written into launchd, systemd, or Task Scheduler and reused after reboot. Suffix lists are persisted through `PORTLESS_SUFFIX`. `portless service status` reports the installed port, HTTPS mode, configured suffixes, LAN mode, wildcard mode, state directory, and the Node binary the service pins, flagging it when that binary no longer exists (re-run `portless service install` to repair). macOS and system-wide Linux installations use a root-owned service. On Linux, Node installations under your home use a systemd user unit. Before installing, Portless checks that the systemd user manager searches the unit directory. If the check fails, match `XDG_CONFIG_HOME` to the manager’s configuration and retry. Install without sudo and choose `--port 8443` if low ports require privileges. User units disable automatic hosts sync and start at login. To start at boot, run `loginctl enable-linger <username>`. Windows installs a Task Scheduler startup task that runs as SYSTEM. Installation and removal may require administrator privileges. `portless clean` automatically removes the service.

## CLI Reference

Use `portless proxy start --idle-exit 60` to stop the proxy 60 seconds after the last app exits. Idle exit is disabled by default. The flag alone selects 5 seconds. Set `PORTLESS_IDLE_EXIT` to a number of seconds or pass `--idle-exit 0` to turn it off. The delay is saved across starts. A new proxy gets at least 30 seconds to acquire its first app. Foreground, background and multiplexed apps keep it running, as do static aliases. Installed services disable idle exit. If a launch overlaps an idle shutdown, Portless retries once. An explicit stop cancels that retry.

For scripts, `portless --quiet --no-stdin run <command>` suppresses progress and disconnects the child's stdin. Child output, warnings and errors remain visible. These flags apply only to foreground launches. Use `--script` only without an explicit child command, even when `PORTLESS=0`. Bun shorthand such as `bun vite` respects a package script named `vite` when Portless decides whether to add framework flags. Options that take values accept `--flag=value` before the child command. Arguments after the child command go to the child unchanged.

- `portless get web --active` requires a registered route. Add `--path /api` for a specific path. `--port` prints the backend port and implies `--active`. Active JSON results add `target_port`. A registered route can still be starting.
- `portless alias admin 8443 --https` uses verified TLS to the local backend with the name `localhost`. Use a certificate trusted by the proxy. A 502 mentioning the certificate means you should check its issuer, validity and `localhost` name. This option conflicts with `--h2c`. Use `--force` to replace a conflicting alias. To remove an alias after changing suffixes, pass its exact former hostname and path to `portless alias --remove`.
- `portless doctor --json` prints machine-readable diagnostics. If state cannot be read, the report lists affected registries in `snapshot.state.unavailableRegistries`. Check the reported directory ownership and permissions.
- `portless clean --dry-run` previews cleanup without making changes. If a state directory is unsafe or locked, `portless clean` skips it, keeps the startup service, active proxies and hosts block, and exits with status 1 after cleaning other verified directories. If the hosts markers are ambiguous, repair `# portless-start` and `# portless-end` manually and retry. A hosts permission prompt runs only the hosts command with elevated privileges.
- `portless list --json` includes a `providers` array with names and URLs for tunnels and NetBird alongside the existing provider fields. Failed sharing cleanup reserves the affected port until cleanup succeeds. Portless tries each sharing provider independently and keeps failed cleanup records for retry. If the Tailscale CLI is missing, restore it on `PATH`, then run `portless prune`. A live helper whose identity cannot be verified is left running and recorded for a later retry.

| Command                                          | Description                                                    |
| ------------------------------------------------ | -------------------------------------------------------------- |
| `portless`                                       | Run dev script through proxy                                   |
| `portless`                                       | From monorepo root: run all workspace packages                 |
| `portless --script <name>`                       | Run a specific package.json script (default: dev)              |
| `portless run [cmd] [args...]`                   | Infer name from project, run through proxy (auto-starts)       |
| `portless run --name <name> <cmd>`               | Override inferred base name (worktree prefix still applies)    |
| `portless <name> <cmd> [args...]`                | Run app at `https://<name>.localhost` (auto-starts proxy)      |
| `portless <name> <cmd> --multiplex`              | Share the hostname with other apps (browser app picker)        |
| `portless <name> <cmd> --multiplex --label <l>`  | Multiplex with an explicit label (default: directory name)     |
| `portless get <name>`                            | Print URL for a service (for cross-service wiring)             |
| `portless url <name>`                            | Alias for `portless get <name>`                                |
| `portless get <name> --no-worktree`              | Print URL without worktree prefix                              |
| `portless get <name> --worktree-prefix <p>`      | Print URL with an explicit worktree prefix                     |
| `portless run --worktree-prefix <p> <cmd>`       | Use an explicit worktree prefix (also bare mode, `bg start`)   |
| `portless run --no-worktree <cmd>`               | Skip the worktree prefix (also bare mode, `bg start`)          |
| `portless get <name> --json`                     | Print service info as JSON                                     |
| `portless list`                                  | Show active routes                                             |
| `portless ls`                                    | Alias for `portless list`                                      |
| `portless status`                                | Alias for `portless list`                                      |
| `portless list --json`                           | Show active routes as JSON, including `registered_at`          |
| `portless doctor`                                | Run read-only diagnostics across local portless state          |
| `portless trust`                                 | Add local CA to system trust store (for HTTPS)                 |
| `portless clean`                                 | Remove state, CA trust entry, and /etc/hosts block             |
| `portless prune`                                 | Kill orphaned dev servers from crashed sessions                |
| `portless prune --force`                         | Kill orphans with SIGKILL instead of SIGTERM                   |
| `portless completion <shell>`                    | Print shell completion script for bash, zsh, or fish           |
| `portless proxy start`                           | Start HTTPS proxy as a daemon (port 443, auto-elevates)        |
| `portless proxy start --no-tls`                  | Start without HTTPS (plain HTTP on port 80)                    |
| `portless proxy start --lan`                     | Start in LAN mode (mDNS `.local`, auto-follows LAN IP changes) |
| `portless proxy start -p <number>`               | Start the proxy on a custom port                               |
| `portless proxy start --skip-trust`              | Generate or reuse certs without adding the CA to trust         |
| `portless proxy start --suffix test`             | Add .test; repeat the flag for more suffixes                   |
| `portless proxy start --tld test`                | Compatibility alias for `--suffix`                             |
| `portless proxy start --foreground`              | Start the proxy in foreground (for debugging)                  |
| `portless proxy start --wildcard`                | Allow unregistered subdomains to fall back locally             |
| `portless proxy status [--json]`                 | Show whether the proxy is running and its settings (read-only) |
| `portless proxy stop`                            | Stop the proxy (`-p <port>`; other arguments are rejected)     |
| `portless service install`                       | Start the HTTPS proxy when the OS starts                       |
| `portless service install --lan`                 | Start the service in LAN mode                                  |
| `portless service install --wildcard`            | Persist wildcard routing in the startup service                |
| `portless service status`                        | Show service and proxy status                                  |
| `portless service uninstall`                     | Remove the startup service                                     |
| `portless bg start [cmd]`                        | Start an app in the background                                 |
| `portless bg status [name] --json`               | Show background app status for scripts and agents              |
| `portless bg list`                               | List background apps                                           |
| `portless bg logs [name] --tail 200`             | Print recent background app logs                               |
| `portless bg stop [name]`                        | Stop a background app                                          |
| `portless bg restart [name]`                     | Restart a background app from stored command intent            |
| `portless bg clean [name]`                       | Remove dead background entries and their private logs          |
| `portless alias <name> <port>`                   | Register a static route (e.g. for Docker containers)           |
| `portless alias <name> <port> --force`           | Overwrite an existing route                                    |
| `portless alias <name> <port> --h2c`             | Register an HTTP/2 cleartext upstream route                    |
| `portless alias <name> <port> --path /api`       | Register a path-scoped route                                   |
| `portless alias --remove <name>`                 | Remove a static route                                          |
| `portless tunnel map <route> <host>`             | Map an exact public tunnel hostname to a route                 |
| `portless tunnel map <route> <host> --path /api` | Map a public tunnel hostname to a path-scoped route            |
| `portless tunnel list`                           | Show public tunnel aliases                                     |
| `portless tunnel unmap <host>`                   | Remove a public tunnel alias                                   |
| `portless hosts sync`                            | Add routes to /etc/hosts (fixes Safari)                        |
| `portless hosts clean`                           | Remove portless entries from /etc/hosts                        |
| `portless <name> --app-port <n> <cmd>`           | Use a fixed app port; browser-blocked ports are rejected       |
| `portless <name> --h2c <cmd>`                    | Forward this route to an HTTP/2 cleartext upstream             |
| `portless <name> --path /api <cmd>`              | Scope this route to a path prefix                              |
| `portless <name> --tunnel cloudflare <cmd>`      | Share publicly via a managed Cloudflare Quick Tunnel           |
| `portless <name> --tunnel ngrok <cmd>`           | Share publicly via a managed ngrok tunnel directly to the app  |
| `portless <name> --tailscale <cmd>`              | Share the app on your Tailscale network (tailnet)              |
| `portless <name> --tailscale-http <cmd>`         | Share on the tailnet over plain HTTP (no MagicDNS needed)      |
| `portless <name> --tailscale-service <cmd>`      | Share the app as a stable Tailscale Service                    |
| `portless <name> --funnel <cmd>`                 | Share the app publicly via Tailscale Funnel                    |
| `portless <name> --ngrok <cmd>`                  | Share the app publicly via ngrok                               |
| `portless <name> --netbird <cmd>`                | Share the app publicly via NetBird Peer Expose                 |
| `portless <name> --force <cmd>`                  | Kill the existing process and take over its route              |
| `portless --name <name> <cmd>`                   | Force `<name>` as app name (bypasses subcommand dispatch)      |
| `portless <name> KEY=value <cmd>`                | Pass `KEY` only to the child command                           |
| `portless <name> -- <cmd> [args...]`             | Stop flag parsing; everything after `--` is passed to child    |
| `portless compose [options] up [args...]`        | Start a Docker Compose project with local routes               |
| `portless compose [options] down`                | Stop the project and remove its routes                         |
| `portless mcp [--tools <profiles>]`              | Start a stdio MCP server for agents                            |
| `portless --help` / `-h`                         | Show help                                                      |
| `portless run --help`                            | Show help for a subcommand (also: alias, hosts, doctor, clean) |
| `portless --version` / `-v`                      | Show version                                                   |

**Reserved names:** `run`, `get`, `url`, `alias`, `compose`, `tunnel`, `hosts`, `list`, `ls`, `status`, `doctor`, `trust`, `clean`, `prune`, `proxy`, `bg`, `service`, `mcp`, and `completion` are subcommands and cannot be used as app names directly. Use `portless run <cmd>` to infer the name, or `portless --name <name> <cmd>` to force any name including reserved ones.

### Shell completion

```bash
source <(portless completion bash)
eval "$(portless completion zsh)"
portless completion fish > ~/.config/fish/completions/portless.fish
```

Generate completions from the installed portless binary so agents and humans get the flags supported by that version.

### MCP server

`portless mcp [--tools <profiles>]` starts a stdio MCP server. Tools accept `cwd` and `timeoutMs`. CLI wrappers also accept `extraArgs`.

- `core` (default): `list`, `get`, `wait_for_app`, `alias_add`, `alias_remove`, read-only `bg_list`, `bg_status`, `bg_logs`, `proxy_status`, and `tools_profiles`.
- `background` (opt in): `bg_start`, `bg_stop`, `bg_restart`. Use `--tools core,background`.
- `proxy`: `proxy_start` (`suffix`, `unprivileged`, `skipTrust`, `routesCleanupInterval`, `wildcard`, `lan`, `noTls`, `port`), `proxy_stop`, `proxy_status` (also in `core`).
- `diagnostics`: `doctor`, `prune`, `version`. `all` enables everything.

Use `wait_for_app` with `name` and optionally `path`, `cwd`, `worktreePrefix` or `noWorktree` to wait for a registered backend to accept a loopback TCP connection. This checks connectivity only. The wait supports cancellation and a `timeoutMs` of 30000 by default, up to 120000. It does not accept `extraArgs`. Reads can run concurrently while mutations run in order. Other typed options include `get.active`, `get.port`, `alias_add.https`, `alias_remove.path`, `proxy_start.idleExit` and `doctor.json`.

`list`, `get`, and the `bg` tools take `json`; `get`, `alias_add`, and the `bg` tools take `path`; `get` and `bg_start` take `worktreePrefix` (same as `--worktree-prefix`) and `noWorktree` (same as `--no-worktree`). `extraArgs` rejects the sharing flags, so an MCP agent cannot open a public URL. `list --json` marks routes whose owner died but whose dev server still runs as `kind: "orphan"`; `prune` stops them. Not exposed: foreground `run`, `trust`, `clean`, `hosts`, `service`, `bg clean`, `bg logs --follow`, and every sharing mode (tunnels, Tailscale including `--tailscale-http`, ngrok, NetBird). Start shared apps from a shell.

**Confirming changes.** By default, clients that support form prompts ask before removing or forcibly replacing an alias, pruning, stopping the proxy, stopping or restarting a background app, or forcing a background start. Use `portless mcp --tools core,proxy --elicit all --require-elicitation` to include LAN proxy starts and reject gated calls when the client cannot prompt. Without `--require-elicitation`, such clients can still run the call. Confirmations expire after 60 seconds. Start a new tool call to request another confirmation. Late approvals are ignored or rejected. `--elicit` accepts `destructive` (default), `network`, both separated by a comma, `all` or `none`. The environment settings are `PORTLESS_MCP_ELICIT` and `PORTLESS_MCP_REQUIRE_ELICITATION=1`. Docker Compose is available only in the CLI.

**Reading skills.** Every profile exposes `skill://portless/SKILL.md` and `skill://oauth/SKILL.md` through `resources/list` and `resources/read`. The server bundles both at build time. Clients using MCP `2025-11-25` or `2026-07-28` can discover the skills extension and use `skills/list`, `skills/get` and `resources/directory/read` for manifests, file sizes and SHA-256 digests.

**Watching apps.** On MCP `2026-07-28`, use `server/discover` and `events/list` for the schemas of `route_changed` and `app_readiness_changed`. A first `events/poll` without a cursor returns a cursor and no events. Save the cursor, check current routes with `list` or TCP readiness with `wait_for_app`, then pass the cursor to `events/poll` or `events/stream` for subsequent changes. A stream without a cursor also reports only future changes. Send `notifications/cancelled` with its request ID to stop it. Readiness takes an app `name` and checks TCP by default. Supply a safe, read-only `path` to send GET requests through the local proxy. HTTP 2xx and 3xx count as ready unless you set `expectedStatus`.

## Programmatic API

For Node-based config files such as Playwright, Vite proxy config, or `next.config.js`, import `getUrl` to resolve service URLs without spawning the CLI:

```ts
import { getUrl } from "@enk0ded/portless";

const cms = await getUrl("cms");
// cms.url      -> "https://cms.localhost"
// cms.hostname -> "cms.localhost"
// cms.port     -> 443
// cms.tls      -> true

await fetch(`${cms}/api/health`);

// Skip worktree prefixes for stable callback URLs.
const stable = await getUrl("cms", { worktree: false });
```

`getUrl()` uses the same hostname and worktree logic as `portless get`, reading port, TLS, and suffix from the active proxy's persisted state. The returned object JSON-serializes to `{ url, hostname, port, tls, tld }`.

Pass `{ worktreeFlat: true }` for a one-lookup override. When omitted, `getUrl()` reads `worktreeFlat` from the project config and honors the `PORTLESS_WORKTREE_FLAT` environment override.

Pass `{ worktreePrefix: "qa" }` for an explicit prefix (it applies outside linked worktrees too) and `{ worktreeBranch: "full" }` to derive the prefix from the whole branch. Without them, `getUrl()` reads `worktreeBranch` from the project config and honors `PORTLESS_WORKTREE_PREFIX`. `worktree: false` combined with `worktreePrefix`, or an empty `worktreePrefix`, throws.

## portless config

Optional config file. Portless looks for `portless.json` in the current directory, then `.config/portless.json`.

| Field             | Type                                        | Default                    | Description                                                    |
| ----------------- | ------------------------------------------- | -------------------------- | -------------------------------------------------------------- |
| `name`            | string                                      | inferred from package.json | Base app name (worktree prefix still applies)                  |
| `script`          | string                                      | `"dev"`                    | Name of a package.json script to run                           |
| `appPort`         | number                                      | auto-assigned              | Fixed app port; browser-blocked ports are rejected             |
| `appPortStrategy` | `"random"`, `"stable"`, `"sequential"`      | `"random"`                 | How to pick the port when `appPort` is not set                 |
| `appPortRange`    | `[min, max]`                                | `[4000, 4999]`             | Inclusive range the strategy picks from; min is 1024 or higher |
| `path`            | string                                      | `"/"`                      | Route path prefix                                              |
| `proxy`           | boolean                                     | auto-detected              | Whether to route through the proxy (`false` for tasks)         |
| `worktreeFlat`    | boolean                                     | `false`                    | Join worktree and app labels into one DNS label                |
| `worktreeBranch`  | `"last-segment"`, `"full"` or `"directory"` | `"last-segment"`           | How a branch name becomes the worktree prefix                  |
| `apps`            | object                                      |                            | Overrides for workspace packages, keyed by relative path       |
| `turbo`           | boolean                                     | `true`                     | Set `false` to use direct spawning instead of turborepo        |

Each `apps` entry has the same shape (`name`, `script`, `appPort`, `appPortStrategy`, `appPortRange`, `path`, `proxy`, `worktreeFlat`, `worktreeBranch`). Apps can share a `name` when they use distinct `path` values. When `apps` is present, top-level fields apply only in single-app mode, except `appPortStrategy` and `appPortRange`, which are the default for every app that does not fix `appPort`.

Concurrent launches in the same state directory claim automatically selected ports when they register their routes. If another launch claims the same port first, Portless tries another available port in the configured range. This applies across suffixes, paths and multiplex labels. Fixed ports and static aliases can still share a backend.

App port strategy: `random` (default), `stable` (derived from the app name including the worktree prefix, plus the route path, so a checkout keeps its port when it is free) or `sequential` (lowest free port). `PORTLESS_APP_PORT_STRATEGY` and `PORTLESS_APP_PORT_RANGE` override the files. A fixed port (`--app-port`, then `PORTLESS_APP_PORT`, then `appPort`) always wins, and `appPort` next to `appPortStrategy` or `appPortRange` in one object is an error. `portless bg start` saves the exported variables and `bg restart` replays them.

### package.json "portless" key

Instead of a separate config file, you can add a `"portless"` key to your `package.json`. A string value is shorthand for setting the name:

```json
{ "portless": "myapp" }
```

An object supports all per-app fields (`name`, `script`, `appPort`, `appPortStrategy`, `appPortRange`, `path`, `proxy`, `worktreeFlat`, `worktreeBranch`):

```json
{ "portless": { "name": "myapp", "script": "dev:app" } }
```

Lookup order:

1. `portless.json`
2. `.config/portless.json`
3. `package.json` `"portless"` key

For workspace package overrides, package `package.json` `"portless"` values take precedence over the root config `apps` entry. Path precedence is `--path` > `PORTLESS_PATH` > per-app config > `/`. A set `PORTLESS_PATH` applies to every workspace app; unset it to use distinct configured paths.

## Troubleshooting

### Run diagnostics first

Run `portless doctor` before changing state. It is read-only and checks the resolved state directory and sudo handoff, ordered and dotted suffixes, local, guarded unprivileged, or LAN proxy bind mode, route and background-app liveness, generated or custom certificates, `cert.<suffix>` pages, hosts sync, mDNS tooling, the Node binary pinned by an installed startup service, tunnel provider binaries, Tailscale, and NetBird. Follow its printed hints only after reviewing the reported state.

### Proxy not running

The proxy auto-starts when you run an app with `portless <name> <cmd>`. If it doesn't start (e.g. port conflict), start it manually:

```bash
portless proxy start
```

To check whether it is running and how it is configured without changing anything, use `portless proxy status`. With `--json` it prints one line, `{"running":true,"pid":1841,"port":443,"tls":true,"tlds":["localhost"],"lan":false,"unprivileged":false,"stateDir":"/Users/me/.portless","wildcard":false,"lanIp":null,"idleExit":null}`, with every field always present. Everything except `running` and `stateDir` is `null` while the proxy is not running. `idleExit` is the delay in seconds or `null` when disabled or stopped. The first eight keys match upstream portless; `wildcard` and `lanIp` are fork fields. It exits 0 either way, so read `running` instead of the exit code. `portless status` is different: it is an alias of `portless list` and shows routes.

### Port already in use

Another process is bound to the proxy port. Either stop it first, or use a different port:

```bash
portless proxy start -p 8080
```

### Framework not respecting PORT

Portless auto-injects the right `--port` flag and, when needed, a matching `--host` flag for frameworks that ignore the `PORT` env var: **Vite**, **VitePlus** (`vp`), **VitePress**, **Rsbuild**, **Astro**, **React Router**, **Angular**, **Laravel**, **Expo**, **React Native**, **Wrangler**, and **vinext** (`dev` and `start`). Wrangler gets `--ip` because its `--host` flag means route hostname, and `vinext start` gets `--hostname` because it binds `0.0.0.0` otherwise. SvelteKit uses Vite internally and is handled automatically. The injection also works through a safe `bun run`, `npm run`, `pnpm run`, or `yarn run` script that resolves directly to a recognized server command. Exact whole-argument placeholders remain the escape hatch for custom flag shapes.

While sharing is active, portless puts the exact sharing hostnames (and any configured suffix beyond `localhost`) in `__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS`. Vite 8.1 and later read it as a comma list. Older Vite reads one host, so with more than one entry portless passes a single host (a sharing hostname first) and prints a notice naming the rest; add them to `server.allowedHosts` or use Vite 8.1 or later.

If a tool needs a custom flag shape, use exact command placeholders instead:

```bash
portless run my-server --listen {HOST} --port {PORT}
```

Only exact whole-argument placeholders are replaced. `{PORT}` is replaced, but `--port={PORT}` is not. Supported placeholders are `{PORT}`, `{HOST}`, and `{PORTLESS_URL}`.

For other frameworks that don't read `PORT`, pass the assigned values with placeholders:

- **Webpack Dev Server**: use `--port {PORT}`
- **Custom servers**: read `process.env.PORT` and listen on it

### Permission errors

Portless probes the default ports (80 for HTTP, 443 for HTTPS) and auto-elevates only when binding needs permission or enabled hosts sync needs root for a configured suffix. A failed sudo exits without changing the port. On Windows, no elevation is required. `-p 1355` removes the port reason only: with a custom suffix and hosts sync on, the proxy still asks for sudo to write `/etc/hosts`. To skip it, set `PORTLESS_SYNC_HOSTS=0`, pass `--unprivileged`, or keep the default `.localhost` suffix.

```bash
portless proxy start --https           # Auto-elevates with sudo for port 443
portless proxy start -p 1355 --https   # No port sudo (URLs include :1355)
portless proxy start --unprivileged    # Plain HTTP on port 80, no sudo, clean URLs
portless proxy stop                    # Stop (use sudo if started with sudo)
```

### Safari can't find .localhost URLs

Safari relies on the system DNS resolver for `.localhost` subdomains, which may not resolve them on all macOS configurations. Chrome, Firefox, and Edge have built-in handling.

Fix:

```bash
portless hosts sync    # Reconcile current routes with /etc/hosts
portless hosts clean   # Remove entries later
```

Auto-syncs `/etc/hosts` for route hostnames by default. Set `PORTLESS_SYNC_HOSTS=0` to disable. If a route hostname will not resolve, the command that registered it warns and points you to `portless hosts sync`.

Manual sync reconciles portless-managed entries with current routes and removes stale entries, including a leftover block when there are no routes. A missing hosts file is created holding only the portless block; a file that exists but cannot be read is never rewritten. Writes are in place, so permissions and symlinks are kept. A registering command asks the running proxy to sync through an authenticated loopback request (a token in the state directory), falling back to waiting for an older proxy's route watcher; the request is a no-op with `PORTLESS_SYNC_HOSTS=0` or `--unprivileged`. It requires a successful initial hosts-file read before writing and verifies each write. A read or verification failure follows the normal sync error path.

If a route hostname will not resolve, the command that registered it warns instead of failing silently and points you to `portless hosts sync`.

### Browser shows certificate warning with --https

The local CA may not be trusted yet. Run:

```bash
portless trust
```

This adds the portless local CA to your system trust store. After that, restart the browser. If the user intentionally does not want trust changes, use `portless proxy start --skip-trust` and expect browser warnings until the CA is trusted manually.

### Remove portless from the machine

```bash
portless clean
```

Stops the proxy if needed, removes the portless CA from the trust store (when portless added it), deletes known files under state directories, and removes the portless `/etc/hosts` block. If trust-store removal fails, portless retains its CA certificate and key so a later `portless clean` can safely retry. After successful cleanup, the next HTTPS proxy start generates a new local CA. May require `sudo` on macOS/Linux.

### Proxy loop (508 Loop Detected)

If your dev server proxies requests to another portless app (e.g. Vite proxying `/api` to `api.myapp.localhost`), the proxy must rewrite the `Host` header. Without this, portless routes the request back to the original app, creating an infinite loop.

Fix: set `changeOrigin: true` in the proxy config (Vite, webpack-dev-server, etc.):

```ts
// vite.config.ts
proxy: {
  "/api": {
    target: "https://api.myapp.localhost",
    changeOrigin: true,
    ws: true,
  },
}
```

Portless automatically sets `NODE_EXTRA_CA_CERTS` in child processes so Node.js trusts the portless CA. If you run a separate Node.js process outside portless, point it at the CA manually: `NODE_EXTRA_CA_CERTS=~/.portless/ca.pem`. Alternatively, use `--no-tls` for plain HTTP.

### Tailscale not working

If `--tailscale`, `--tailscale-http`, `--tailscale-service`, or `--funnel` fails:

```bash
tailscale status     # Check if connected
tailscale up         # Connect to your tailnet
```

Requires the Tailscale CLI to be installed (https://tailscale.com/download) and on PATH, with MagicDNS and Tailscale HTTPS certificates enabled on the active tailnet (not needed for `--tailscale-http`). Tailscale Service mode also requires a tagged device identity and may need admin approval before the service URL resolves.

### ngrok not working

If `--ngrok` fails:

```bash
ngrok version                         # Check if installed
ngrok config add-authtoken <token>    # Configure authentication
```

Requires the ngrok CLI to be installed (https://ngrok.com/download) and on PATH.

### NetBird not working

If `--netbird` fails:

```bash
netbird status --json                  # Check if installed and connected
netbird expose 3000                    # Check whether Peer Expose is allowed
```

Requires the NetBird CLI to be installed (https://netbird.io/download), connected, and allowed to expose services.

### Requirements

- Node.js 24+
- Bun 1.4.4+, only when you run portless under Bun. Earlier Bun versions ignore SNI callbacks, so every hostname receives the default `localhost` certificate. Portless adds no runtime check for this.
- macOS, Linux, or Windows
- `openssl` (for `--https` cert generation; ships with macOS and most Linux distributions; on Windows, install via `winget install -e --id ShiningLight.OpenSSL.Dev` or use the copy bundled with Git for Windows)
- `tailscale` CLI (optional, for `--tailscale`, `--tailscale-http`, `--tailscale-service`, and `--funnel`)
- `ngrok` CLI (optional, for `--ngrok`)
- `netbird` CLI (optional, for `--netbird`)
