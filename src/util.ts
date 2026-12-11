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
  const fd = fs.openSync(tmp, "w", 0o600);
  try {
    fs.writeFileSync(fd, data, "utf8");
    fs.fchmodSync(fd, 0o600);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
  try {
    const dirFd = fs.openSync(path.dirname(file), "r");
    try {
      fs.fsyncSync(dirFd);
    } finally {
      fs.closeSync(dirFd);
    }
  } catch {
    /* dir fsync unsupported on some platforms */
  }
}

export function writeJsonPrivate(file: string, value: unknown): void {
  writeFilePrivate(file, `${JSON.stringify(value, null, 2)}\n`);
}

const LOG_MAX_BYTES = 10 * 1024 * 1024;

export function appendJsonPrivate(file: string, value: unknown): void {
  ensureDir(path.dirname(file));
  try {
    if (fs.statSync(file).size > LOG_MAX_BYTES) {
      fs.renameSync(file, `${file}.1`);
    }
  } catch {
    /* no existing log yet */
  }
  const fd = fs.openSync(file, "a", 0o600);
  try {
    fs.fchmodSync(fd, 0o600);
    fs.writeFileSync(fd, `${JSON.stringify(value)}\n`, "utf8");
  } finally {
    fs.closeSync(fd);
  }
}

export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function isOpaqueString(text: string): boolean {
  if (text.length < 64) return false;
  if (/^data:[^,]+,/i.test(text)) return true;
  // Base64 / hex blobs and encrypted payloads: do not rewrite. Classify over
  // the whole string (head+tail samples only for very large inputs) so a
  // blob prefix followed by instructions is not treated as opaque.
  const stripped =
    text.length <= 262144
      ? text.replace(/\s+/g, "")
      : text.slice(0, 4096).replace(/\s+/g, "") +
        text.slice(-4096).replace(/\s+/g, "");
  if (stripped.length < 256) return false;
  if (/^[0-9a-fA-F]+$/.test(stripped) && stripped.length % 2 === 0) return true;
  // Require plausible base64 structure, not just slug charset.
  return (
    /^[A-Za-z0-9+/=_-]+$/.test(stripped) &&
    (stripped.length % 4 === 0 || stripped.includes("="))
  );
}

export function mask(value: string): string {
  if (value.length <= 6) return `${value.slice(0, 1)}***${value.slice(-1)}`;
  return `${value.slice(0, 3)}…${value.slice(-2)}`;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
