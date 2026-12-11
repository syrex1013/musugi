import os from "node:os";
import path from "node:path";

const envHome = process.env.MUSUGI_HOME?.trim();

export const CONFIG_HOME = envHome
  ? path.resolve(envHome)
  : path.join(os.homedir(), ".config", "musugi");

export const STATE_FILE = path.join(CONFIG_HOME, "state.json");
export const PROXY_FILE = path.join(CONFIG_HOME, "proxy.json");
export const CA_DIR = path.join(CONFIG_HOME, "ca");
export const LOG_DIR = path.join(CONFIG_HOME, "logs");
export const LEAF_DIR = path.join(CA_DIR, "leaves");

export const DEFAULT_PORT = 18080;
export const DEFAULT_UPSTREAM = "https://api.meta.ai";

export const DEFAULT_IGNORE_DOMAINS = [
  "anthropic.com",
  "claude.ai",
  "claude.com",
  "meta.ai",
  "facebook.com",
  "fb.com",
  "instagram.com",
  "whatsapp.com",
  "openai.com",
  "api.openai.com",
  "github.com",
  "githubusercontent.com",
  "github.io",
  "gitlab.com",
  "npmjs.com",
  "npmjs.org",
  "registry.npmjs.org",
  "nodejs.org",
  "python.org",
  "pypi.org",
  "golang.org",
  "rust-lang.org",
  "crates.io",
  "google.com",
  "googleapis.com",
  "gstatic.com",
  "cloudflare.com",
  "mozilla.org",
  "w3.org",
  "json-schema.org",
  "schema.org",
  "stackoverflow.com",
  "wikipedia.org",
  "socket.io",
  "jquery.com",
  "unpkg.com",
  "jsdelivr.net",
  "cdnjs.com",
  "sentry.io",
  "vercel.com",
  "netlify.com",
  "heroku.com",
  "docker.com",
  "docker.io",
  "kubernetes.io",
  "amazon.com",
  "aws.amazon.com",
  "microsoft.com",
  "apple.com",
  "mozilla.com",
  "chromium.org",
  "owasp.org",
  "portswigger.net",
  "mitre.org",
  "nvd.nist.gov",
  "cve.org",
  "cve.mitre.org",
  "first.org",
  "hackerone.com",
  "bugcrowd.com",
  "intigriti.com",
  "yeswehack.com",
  "synack.com",
  "localhost",
  "example.com",
  "example.org",
  "example.net",
];
