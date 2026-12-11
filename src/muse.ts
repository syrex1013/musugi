import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PROXY_FILE } from "./paths.ts";
import { writeFilePrivate } from "./util.ts";

export interface MuseTransportPatch {
  baseUrl?: string;
  proxy?: string;
  caBundle?: string;
}

export interface MusePatchResult {
  file: string;
  backup: string;
  previous: MuseTransportPatch;
}

export function museSettingsPath(): string {
  const xdg = process.env.XDG_CONFIG_HOME;
  if (xdg) return path.join(xdg, "muse", "settings.json");
  return path.join(os.homedir(), ".config", "muse", "settings.json");
}

function readSettings(file: string): {
  settings: Record<string, unknown>;
  mode: number;
  existed: boolean;
} {
  if (!fs.existsSync(file)) {
    return { settings: { schema_version: 1 }, mode: 0o644, existed: false };
  }
  const mode = fs.statSync(file).mode & 0o777;
  try {
    const settings = JSON.parse(fs.readFileSync(file, "utf8")) as Record<
      string,
      unknown
    >;
    if (
      settings === null ||
      typeof settings !== "object" ||
      Array.isArray(settings)
    ) {
      throw new Error(`top-level JSON is not an object`);
    }
    return { settings, mode, existed: true };
  } catch (error) {
    throw new Error(`cannot parse ${file}: ${String(error)}`);
  }
}

function transportOf(
  settings: Record<string, unknown>
): Record<string, unknown> {
  if (Array.isArray(settings.endpoint_transport)) {
    throw new Error(
      `endpoint_transport is not an object; fix Muse settings manually`
    );
  }
  if (
    typeof settings.endpoint_transport === "object" &&
    settings.endpoint_transport !== null
  ) {
    return settings.endpoint_transport as Record<string, unknown>;
  }
  return {};
}

function snapshotTransport(
  transport: Record<string, unknown>
): MuseTransportPatch {
  return {
    baseUrl:
      typeof transport.base_url === "string" ? transport.base_url : undefined,
    proxy: typeof transport.proxy === "string" ? transport.proxy : undefined,
    caBundle:
      typeof transport.ca_bundle === "string" ? transport.ca_bundle : undefined,
  };
}

function writeSettings(
  file: string,
  settings: Record<string, unknown>,
  mode: number
): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.musugi.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(settings, null, 2)}\n`, { mode });
  fs.renameSync(tmp, file);
}

/** Point Muse at the local musugi proxy. Returns previous transport values for restore. */
export function patchMuseSettings(
  next: MuseTransportPatch
): MusePatchResult {
  const file = museSettingsPath();
  const { settings, mode, existed } = readSettings(file);
  const transport = transportOf(settings);
  const previous = snapshotTransport(transport);

  const backup = `${file}.musugi-backup-${Date.now()}`;
  if (existed) {
    fs.copyFileSync(file, backup);
    fs.chmodSync(backup, 0o600);
  } else {
    writeFilePrivate(backup, `${JSON.stringify(settings, null, 2)}\n`);
  }

  if (next.baseUrl !== undefined) transport.base_url = next.baseUrl;
  if (next.proxy !== undefined) transport.proxy = next.proxy;
  if (next.caBundle !== undefined) transport.ca_bundle = next.caBundle;
  settings.endpoint_transport = transport;
  writeSettings(file, settings, mode);
  return { file, backup, previous };
}

/** Restore Muse transport keys captured before a patch. */
export function restoreMuseSettings(previous: MuseTransportPatch): string {
  const file = museSettingsPath();
  const { settings, mode, existed } = readSettings(file);
  if (!existed) return file;
  const transport = transportOf(settings);

  setOrDelete(transport, "base_url", previous.baseUrl);
  setOrDelete(transport, "proxy", previous.proxy);
  setOrDelete(transport, "ca_bundle", previous.caBundle);

  if (Object.keys(transport).length === 0) {
    delete settings.endpoint_transport;
  } else {
    settings.endpoint_transport = transport;
  }
  writeSettings(file, settings, mode);
  return file;
}

function setOrDelete(
  transport: Record<string, unknown>,
  key: string,
  value: string | undefined
): void {
  if (value === undefined) delete transport[key];
  else transport[key] = value;
}

export interface ProxyRuntime {
  pid: number;
  port: number;
  url: string;
  dashboardUrl: string;
  mitm: boolean;
  muse: { file: string; previous: MuseTransportPatch } | null;
}

export function writeProxyRuntime(runtime: ProxyRuntime): void {
  fs.mkdirSync(path.dirname(PROXY_FILE), { recursive: true, mode: 0o700 });
  writeFilePrivate(PROXY_FILE, `${JSON.stringify(runtime, null, 2)}\n`);
}

export function readProxyRuntime(): ProxyRuntime | null {
  if (!fs.existsSync(PROXY_FILE)) return null;
  try {
    return JSON.parse(fs.readFileSync(PROXY_FILE, "utf8")) as ProxyRuntime;
  } catch {
    return null;
  }
}

export function clearProxyRuntime(): void {
  fs.rmSync(PROXY_FILE, { force: true });
}

/** If a prior proxy left Muse pointed at a dead listener, restore it. */
export function reclaimStaleProxyRuntime(): ProxyRuntime | null {
  const runtime = readProxyRuntime();
  if (!runtime) return null;
  try {
    process.kill(runtime.pid, 0);
    return null; // still alive
  } catch {
    if (runtime.muse) {
      try {
        restoreMuseSettings(runtime.muse.previous);
      } catch {
        /* best effort */
      }
    }
    clearProxyRuntime();
    return runtime;
  }
}
