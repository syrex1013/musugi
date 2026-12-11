import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export function nowIso(): string {
  return new Date().toISOString();
}

export function sha1(input: string): string {
  return crypto.createHash("sha1").update(input).digest("hex");
}

export function shortHash(input: string): string {
  return sha1(input).slice(0, 12);
}

export function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
}

export function writeFilePrivate(file: string, data: string): void {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
}

export function writeJsonPrivate(file: string, value: unknown): void {
  writeFilePrivate(file, `${JSON.stringify(value, null, 2)}\n`);
}

export function appendJsonPrivate(file: string, value: unknown): void {
  ensureDir(path.dirname(file));
  fs.appendFileSync(file, `${JSON.stringify(value)}\n`, { mode: 0o600 });
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* best effort */
  }
}

export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function isOpaqueString(text: string): boolean {
  if (text.length < 64) return false;
  if (/^data:[^,]+,/i.test(text)) return true;
  // base64 / hex blobs and encrypted payloads: do not rewrite, do not scan deeply
  const sample = text.slice(0, 4096).replace(/\s+/g, "");
  if (sample.length < 256) return false;
  const base64ish = /^[A-Za-z0-9+/=_-]+$/.test(sample);
  if (base64ish) return true;
  const hexish = /^[0-9a-fA-F]+$/.test(sample);
  return hexish;
}

export function mask(value: string): string {
  if (value.length <= 6) return `${value.slice(0, 1)}***${value.slice(-1)}`;
  return `${value.slice(0, 3)}…${value.slice(-2)}`;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
