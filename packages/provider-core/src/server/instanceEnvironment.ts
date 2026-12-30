import type { ProviderInstanceEnvironment } from "@t3tools/contracts/providerInstance";
import { stripAppImageRuntimeEnv } from "@t3tools/shared/appImageRuntimeEnv";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { vendorCliInstallDirectories } from "@t3tools/shared/vendorCliInstall";
import * as Effect from "effect/Effect";

import { expandHomeVariable } from "./pathExpansion.ts";

/**
 * Appends the vendor CLI install folders after PATH's own entries, so a CLI T3 Code just installed
 * resolves by name without a restart and never shadows the user's copy. A PATH-less env stays so.
 * Only for envs that run those CLIs. `installEnv` locates the folders when `env` is an overlay.
 */
export const withVendorCliInstallPath = Effect.fnUntraced(function* (
  env: NodeJS.ProcessEnv,
  installEnv: NodeJS.ProcessEnv = env,
) {
  const platform = yield* HostProcess.Platform;
  const windows = platform === "win32";
  const key = windows
    ? Object.keys(env).findLast((name) => name.toUpperCase() === "PATH")
    : "PATH" in env
      ? "PATH"
      : undefined;
  const current = key === undefined ? undefined : env[key];
  if (key === undefined || current === undefined) return env;
  const delimiter = windows ? ";" : ":";
  const normalize = (entry: string) => {
    const trimmed = entry.replace(/[\\/]+$/u, "");
    return windows ? trimmed.toLowerCase() : trimmed;
  };
  const present = new Set(current.split(delimiter).map(normalize));
  const missing = vendorCliInstallDirectories({
    platform,
    home: yield* HostProcess.HomeDirectory,
    env: installEnv,
  }).filter((directory) => !present.has(normalize(directory)));
  if (missing.length === 0) return env;
  return { ...env, [key]: [current, ...missing].join(delimiter) };
});

const PROXY_ENV_NAMES: ReadonlySet<string> = new Set([
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
]);
const LOOPBACK_NO_PROXY_HOSTS = ["localhost", "127.0.0.1", "::1", "[::1]"] as const;

function ensureLoopbackNoProxyValue(current: string | undefined): string {
  const entries =
    current
      ?.split(",")
      .map((entry) => entry.trim())
      .filter(Boolean) ?? [];
  if (entries.includes("*")) return current!.trim();
  const present = new Set(entries.map((entry) => entry.toLowerCase()));
  const missing = LOOPBACK_NO_PROXY_HOSTS.filter((host) => !present.has(host));
  return [...entries, ...missing].join(",");
}

// Providers reach T3's authenticated MCP server over loopback HTTP; never route it through an HTTP proxy.
function withLoopbackNoProxy(env: NodeJS.ProcessEnv, windows: boolean): NodeJS.ProcessEnv {
  const hasProxy = Object.entries(env).some(
    ([key, value]) =>
      PROXY_ENV_NAMES.has(key.toUpperCase()) && typeof value === "string" && value.trim() !== "",
  );
  if (!hasProxy) return env;
  const next: NodeJS.ProcessEnv = { ...env };
  if (windows) {
    const existingValues: Array<string> = [];
    for (const [key, value] of Object.entries(next)) {
      if (key.toUpperCase() === "NO_PROXY") {
        if (typeof value === "string" && value.trim() !== "") existingValues.push(value);
        if (key !== "NO_PROXY") delete next[key];
      }
    }
    next.NO_PROXY = ensureLoopbackNoProxyValue(existingValues.join(","));
    return next;
  }
  if (typeof next.NO_PROXY === "string" && typeof next.no_proxy === "string") {
    next.NO_PROXY = ensureLoopbackNoProxyValue(next.NO_PROXY);
    next.no_proxy = ensureLoopbackNoProxyValue(next.no_proxy);
  } else {
    const merged = ensureLoopbackNoProxyValue(next.no_proxy ?? next.NO_PROXY);
    next.NO_PROXY = merged;
    next.no_proxy = merged;
  }
  return next;
}

export const mergeProviderInstanceEnvironment = Effect.fn(function* (
  environment: ProviderInstanceEnvironment | undefined,
  baseEnv: NodeJS.ProcessEnv = process.env,
) {
  // Commands the agent runs inherit this env; the AppImage mount's libraries would shadow the system's.
  const hostEnv = stripAppImageRuntimeEnv(baseEnv);
  const windows = (yield* HostProcess.Platform) === "win32";
  if (!environment || environment.length === 0) {
    return withLoopbackNoProxy(hostEnv, windows);
  }

  const home = yield* HostProcess.HomeDirectory;
  const next: NodeJS.ProcessEnv = { ...hostEnv };
  for (const variable of environment) {
    // Windows reads names without regard to case, and a child gets the first spelling in sort
    // order. Upper case sorts first, so the configured value wins even where a spawn merges the
    // parent environment back in.
    const name = windows ? variable.name.toUpperCase() : variable.name;
    if (windows) {
      for (const inherited of Object.keys(next)) {
        if (inherited.toUpperCase() === name) delete next[inherited];
      }
    }
    // An unresolved secret reference carries no value (the registry resolves it for the
    // provider), and an inherited value of the same name must not stand in for it.
    if (typeof variable.value !== "string") delete next[name];
    else next[name] = expandHomeVariable(name, variable.value, home);
  }
  const merged = withLoopbackNoProxy(next, windows);
  // Drivers keep this copy for the instance's lifetime, while the server re-reads its own PATH
  // when a CLI is installed. An inherited PATH stays live so the instance finds that CLI too.
  if (windows && !environment.some((variable) => variable.name.toUpperCase() === "PATH")) {
    const key = Object.keys(merged).find((name) => name.toUpperCase() === "PATH");
    if (key !== undefined) {
      Object.defineProperty(merged, key, {
        configurable: true,
        enumerable: true,
        get: () => hostEnv.PATH ?? hostEnv[key],
      });
    }
  }
  return merged;
});
