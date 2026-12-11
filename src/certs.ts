import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { CA_DIR, LEAF_DIR } from "./paths.ts";
import { ensureDir, writeFilePrivate } from "./util.ts";

const CA_KEY = path.join(CA_DIR, "ca.key");
const CA_CERT = path.join(CA_DIR, "ca.pem");
const CA_SERIAL = path.join(CA_DIR, "ca.srl");

export interface CAFiles {
  keyPath: string;
  certPath: string;
}

export interface KeyPair {
  key: string;
  cert: string;
}

function openssl(args: string[]): void {
  try {
    execFileSync("openssl", args, { stdio: "pipe" });
  } catch (error) {
    const stderr =
      (error as { stderr?: Buffer }).stderr?.toString("utf8") ?? String(error);
    throw new Error(`openssl failed: ${stderr.trim()}`);
  }
}

export function caCertPath(): string {
  ensureCA();
  return CA_CERT;
}

export function ensureCA(): CAFiles {
  ensureDir(CA_DIR);
  if (fs.existsSync(CA_KEY) && fs.existsSync(CA_CERT)) {
    return { keyPath: CA_KEY, certPath: CA_CERT };
  }
  for (const file of [CA_KEY, CA_CERT, CA_SERIAL]) {
    if (fs.existsSync(file)) fs.rmSync(file, { force: true });
  }
  openssl([
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-sha256",
    "-days",
    "3650",
    "-nodes",
    "-keyout",
    CA_KEY,
    "-out",
    CA_CERT,
    "-subj",
    "/CN=Musugi Local CA/O=Musugi",
    "-addext",
    "basicConstraints=critical,CA:TRUE",
    "-addext",
    "keyUsage=critical,keyCertSign,cRLSign",
  ]);
  fs.chmodSync(CA_KEY, 0o600);
  return { keyPath: CA_KEY, certPath: CA_CERT };
}

export function ensureLeaf(host: string): KeyPair {
  ensureCA();
  ensureDir(LEAF_DIR);
  const safe = host.replace(/[^A-Za-z0-9._-]/g, "_");
  const keyPath = path.join(LEAF_DIR, `${safe}.key`);
  const certPath = path.join(LEAF_DIR, `${safe}.pem`);
  if (fs.existsSync(keyPath) && fs.existsSync(certPath)) {
    return {
      key: fs.readFileSync(keyPath, "utf8"),
      cert: fs.readFileSync(certPath, "utf8"),
    };
  }

  const csrPath = path.join(LEAF_DIR, `${safe}.csr`);
  const extPath = path.join(LEAF_DIR, `${safe}.ext`);
  const isIp =
    /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(":");
  writeFilePrivate(
    extPath,
    [
      "basicConstraints=CA:FALSE",
      "keyUsage=digitalSignature,keyEncipherment",
      "extendedKeyUsage=serverAuth",
      `subjectAltName=${isIp ? "IP" : "DNS"}:${host}`,
      "",
    ].join("\n")
  );

  openssl([
    "req",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    keyPath,
    "-out",
    csrPath,
    "-subj",
    `/CN=${host}`,
  ]);
  openssl([
    "x509",
    "-req",
    "-in",
    csrPath,
    "-CA",
    CA_CERT,
    "-CAkey",
    CA_KEY,
    "-CAcreateserial",
    "-out",
    certPath,
    "-days",
    "825",
    "-sha256",
    "-extfile",
    extPath,
  ]);
  fs.chmodSync(keyPath, 0o600);
  fs.rmSync(csrPath, { force: true });
  fs.rmSync(extPath, { force: true });

  return {
    key: fs.readFileSync(keyPath, "utf8"),
    cert: fs.readFileSync(certPath, "utf8"),
  };
}
