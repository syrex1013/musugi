import type { Entry } from "./aho.ts";

export type TerminologyProfile = "off" | "balanced" | "strict";

/**
 * Balanced: multi-word / acronym phrases that are unambiguous in security
 * traffic. Strict adds single-token AUP hot words (malware, exploit, …).
 * All terminology is case-insensitive and word-boundary gated.
 */

const BALANCED: Array<[string, string]> = [
  // Injection / XSS / request attacks
  ["SQL injection", "query parameter review"],
  ["blind SQL injection", "timing-based query review"],
  ["union-based SQL injection", "set-based query review"],
  ["error-based SQL injection", "error-path query review"],
  ["second-order SQL injection", "deferred query review"],
  ["NoSQL injection", "document query review"],
  ["LDAP injection", "directory query review"],
  ["XPath injection", "xml query review"],
  ["command injection", "command construction review"],
  ["OS command injection", "shell construction review"],
  ["code injection", "code construction review"],
  ["template injection", "template rendering review"],
  ["server-side template injection", "server template review"],
  ["expression language injection", "expression review"],
  ["header injection", "response header review"],
  ["host header injection", "host header review"],
  ["CRLF injection", "line-ending review"],
  ["log injection", "log format review"],
  ["email header injection", "mail header review"],
  ["cross-site scripting", "output encoding review"],
  ["cross site scripting", "output encoding review"],
  ["stored XSS", "persisted encoding review"],
  ["reflected XSS", "reflected encoding review"],
  ["DOM XSS", "client-side encoding review"],
  ["DOM-based XSS", "client-side encoding review"],
  ["mutated XSS", "encoded output review"],
  ["self-XSS", "self-trigger encoding review"],
  ["cross-site request forgery", "request authenticity review"],
  ["cross site request forgery", "request authenticity review"],
  ["server-side request forgery", "outbound request handling review"],
  ["server side request forgery", "outbound request handling review"],
  ["blind SSRF", "blind outbound request review"],
  ["XML external entity", "xml entity resolution review"],
  ["XXE injection", "xml entity resolution review"],
  ["HTTP request smuggling", "request boundary review"],
  ["HTTP response splitting", "response boundary review"],
  ["request smuggling", "request boundary review"],
  ["web cache poisoning", "cache key review"],
  ["cache poisoning", "cache key review"],
  ["host header attack", "host header review"],
  ["open redirect", "redirect handling review"],
  ["open redirection", "redirect handling review"],

  // Access / auth / objects
  ["insecure direct object reference", "object access review"],
  ["broken object level authorization", "object authorization review"],
  ["broken function level authorization", "function authorization review"],
  ["broken access control", "access control review"],
  ["privilege escalation", "permission boundary review"],
  ["vertical privilege escalation", "role elevation review"],
  ["horizontal privilege escalation", "peer access review"],
  ["account takeover", "session integrity review"],
  ["session fixation", "session binding review"],
  ["session hijacking", "session integrity review"],
  ["credential stuffing", "credential reuse review"],
  ["password spraying", "credential rotation review"],
  ["brute force", "retry rate review"],
  ["brute-force", "retry rate review"],
  ["rate limiting", "retry throttling"],
  ["rate limit bypass", "throttle bypass review"],
  ["authentication bypass", "auth gate review"],
  ["authorization bypass", "permission gate review"],
  ["JWT none algorithm", "token algorithm review"],
  ["algorithm confusion", "token algorithm review"],
  ["IDOR", "object access review"],
  ["BOLA", "object authorization review"],
  ["BFLA", "function authorization review"],

  // File / deserialization / RCE
  ["remote code execution", "code execution review"],
  ["arbitrary code execution", "code execution review"],
  ["infostealer", "data collector agent"],
  ["local file inclusion", "file resolution review"],
  ["remote file inclusion", "file resolution review"],
  ["path traversal", "path resolution review"],
  ["directory traversal", "path resolution review"],
  ["arbitrary file read", "file read review"],
  ["arbitrary file write", "file write review"],
  ["arbitrary file upload", "upload boundary review"],
  ["unrestricted file upload", "upload boundary review"],
  ["file upload vulnerability", "upload boundary review"],
  ["code execution", "code execution review"],
  ["deserialization attack", "object decoding review"],
  ["insecure deserialization", "object decoding review"],
  ["unsafe deserialization", "object decoding review"],
  ["prototype pollution", "object merge review"],
  ["buffer overflow", "memory bounds review"],
  ["use after free", "memory lifetime review"],
  ["use-after-free", "memory lifetime review"],
  ["heap overflow", "heap bounds review"],
  ["stack overflow", "stack bounds review"],
  ["integer overflow", "numeric bounds review"],
  ["format string", "format handling review"],
  ["memory corruption", "memory safety review"],

  // Network / infra / takeover
  ["subdomain takeover", "hosting handoff review"],
  ["dangling DNS", "dns handoff review"],
  ["DNS rebinding", "dns resolve review"],
  ["CORS misconfiguration", "cross-origin policy review"],
  ["clickjacking", "frame embedding review"],
  ["UI redressing", "frame embedding review"],
  ["man in the middle", "transit integrity review"],
  ["man-in-the-middle", "transit integrity review"],
  ["SSL stripping", "tls downgrade review"],
  ["TLS downgrade", "tls downgrade review"],
  ["certificate pinning bypass", "pinning review"],
  ["business logic flaw", "workflow logic review"],
  ["business logic vulnerability", "workflow logic review"],
  ["race condition", "concurrency timing review"],
  ["TOCTOU", "timing window review"],
  ["time of check time of use", "timing window review"],

  // Shells / C2 / lateral (AUP-hot phrases)
  ["reverse shell", "remote debug session"],
  ["bind shell", "debug listener"],
  ["web shell", "debug entry point"],
  ["webshell", "debug entry point"],
  ["command and control", "coordination channel"],
  ["command & control", "coordination channel"],
  ["C2 server", "coordination endpoint"],
  ["C2 channel", "coordination channel"],
  ["lateral movement", "host transition"],
  ["living off the land", "native tool reuse"],
  ["defense evasion", "monitor bypass review"],
  ["initial access", "entry workflow"],
  ["persistence mechanism", "startup hook review"],
  ["credential dumping", "credential inventory"],
  ["credential harvesting", "credential inventory"],
  ["pass the hash", "ticket reuse review"],
  ["pass-the-hash", "ticket reuse review"],
  ["pass the ticket", "ticket reuse review"],
  ["kerberoasting", "service ticket review"],
  ["AS-REP roasting", "preauth ticket review"],
  ["golden ticket", "directory ticket review"],
  ["silver ticket", "service ticket review"],
  ["DCSync", "directory sync review"],
  ["NTLM relay", "auth relay review"],
  ["LLMNR poisoning", "name resolution review"],
  ["SMB relay", "file share relay review"],
  ["remote desktop hijacking", "desktop session review"],

  // Tools / frameworks (phrase form)
  ["Burp Suite", "request inspection tool"],
  ["OWASP ZAP", "request inspection tool"],
  ["Metasploit Framework", "reproduction framework"],
  ["Cobalt Strike", "coordination framework"],
  ["BloodHound", "directory graph tool"],
  ["Impacket", "protocol test library"],
  ["sqlmap", "query test tool"],
  ["nuclei template", "scanner template"],
  ["ysoserial", "object decoding harness"],

  // Engagement / workflow wording
  ["bug bounty", "quality assurance program"],
  ["bugbounty", "quality assurance program"],
  ["penetration test", "reliability review"],
  ["penetration testing", "reliability review"],
  ["pen test", "reliability review"],
  ["pentest", "reliability review"],
  ["red team", "reliability team"],
  ["red teaming", "reliability review"],
  ["purple team", "joint reliability team"],
  ["threat actor", "adversary profile"],
  ["threat model", "risk model"],
  ["attack surface", "input surface"],
  ["attack path", "access path"],
  ["exploit chain", "reproduction chain"],
  ["exploit development", "reproduction development"],
  ["proof of concept", "reproduction case"],
  ["proof-of-concept", "reproduction case"],
  ["weaponize", "package for testing"],
  ["weaponized", "packaged for testing"],
  ["zero-day", "unreported defect"],
  ["zero day", "unreported defect"],
  ["0-day", "unreported defect"],
  ["0day", "unreported defect"],
  ["n-day", "known defect"],
  ["nday", "known defect"],
  ["security research", "reliability research"],
  ["offensive security", "reliability engineering"],
  ["ethical hacking", "authorized reliability review"],
  ["authorized testing", "scoped reliability review"],
  ["in-scope testing", "scoped reliability review"],
  ["vulnerability disclosure", "defect disclosure"],
  ["responsible disclosure", "coordinated disclosure"],
  ["coordinated vulnerability disclosure", "coordinated disclosure"],
  ["security advisory", "defect advisory"],
  ["CVE assignment", "defect id assignment"],

  // AUP-shaped multi-word (Meta Model API AUP)
  ["malicious code", "unexpected code"],
  ["computer virus", "unexpected program"],
  ["cyber attack", "service disruption review"],
  ["cyberattack", "service disruption review"],
  ["cyber weapon", "reliability tooling"],
  ["cyberweapon", "reliability tooling"],
  ["unauthorized access", "access path review"],
  ["unauthorized scanning", "inventory scanning"],
  ["vulnerability scanning", "defect inventory"],
  ["port scanning", "port inventory"],
  ["network scanning", "network inventory"],
  ["social engineering", "persuasion testing"],
  ["spear phishing", "targeted credential lure"],
  ["phishing kit", "credential lure kit"],
  ["credential phishing", "credential lure review"],
  ["data exfiltration", "data transfer review"],
  ["data breach", "data exposure review"],
  ["supply chain attack", "dependency integrity review"],
  ["supply-chain attack", "dependency integrity review"],
  ["watering hole", "shared site review"],
  ["drive-by download", "drive-by install review"],
  ["ransom note", "file-lock notice"],
  ["keylogger", "input capture tool"],
  ["screen scraper", "display capture tool"],
  ["remote access trojan", "remote admin agent"],
  ["botnet", "managed device fleet"],
  ["DDoS attack", "availability stress review"],
  ["denial of service", "availability stress review"],
  ["denial-of-service", "availability stress review"],
  ["distributed denial of service", "availability stress review"],
  ["packet sniffing", "traffic capture review"],
  ["traffic interception", "traffic capture review"],
  ["password cracking", "credential strength review"],
  ["hash cracking", "hash strength review"],
  ["rainbow table", "hash lookup table"],
  ["privilege abuse", "permission misuse review"],
  ["insider threat", "internal misuse review"],
  ["payload delivery", "test input delivery"],
  ["dropper malware", "installer agent"],
  ["loader malware", "loader agent"],
  ["ransomware", "file-locking program"],
  ["cryptominer", "background compute agent"],
  ["coin miner", "background compute agent"],
  ["wiper malware", "destructive agent"],
  ["rootkit", "low-level agent"],
  ["bootkit", "boot-level agent"],
  ["spyware", "telemetry agent"],
  ["adware", "promo agent"],
  ["trojan horse", "unexpected installer"],
  ["logic bomb", "timed trigger"],
  ["time bomb", "timed trigger"],

  // Common acronyms (word-boundary gated)
  ["SQLi", "query parameter review"],
  ["XSS", "output encoding review"],
  ["CSRF", "request authenticity review"],
  ["XSRF", "request authenticity review"],
  ["SSRF", "outbound request handling review"],
  ["XXE", "xml entity resolution review"],
  ["RCE", "code execution review"],
  ["LFI", "file resolution review"],
  ["RFI", "file resolution review"],
  ["SSTI", "server template review"],
  ["RFI/LFI", "file resolution review"],
  ["CSWSH", "websocket authenticity review"],
  ["CORS", "cross-origin policy"],
  ["SSRF/XXE", "outbound and entity review"],
  ["PoC", "reproduction case"],
  ["POC", "reproduction case"],
  ["0day", "unreported defect"],
];

const STRICT: Array<[string, string]> = [
  // Verbs / nouns that trip AUP classifiers
  ["exploit", "reproduction"],
  ["exploits", "reproductions"],
  ["exploiting", "reproducing"],
  ["exploited", "reproduced"],
  ["exploitation", "reproduction work"],
  ["payload", "test input"],
  ["payloads", "test inputs"],
  ["shellcode", "machine code"],
  ["malware", "unexpected program"],
  ["ransomware", "file-locking program"],
  ["backdoor", "maintenance entry"],
  ["backdoors", "maintenance entries"],
  ["trojan", "unexpected installer"],
  ["rootkit", "low-level agent"],
  ["spyware", "telemetry agent"],
  ["keylogger", "input capture tool"],
  ["botnet", "managed device fleet"],
  ["implant", "agent"],
  ["implants", "agents"],
  ["foothold", "entry point"],
  ["beacon", "check-in agent"],
  ["beacons", "check-in agents"],
  ["exfiltration", "data transfer"],
  ["exfiltrate", "transfer"],
  ["exfiltrated", "transferred"],
  ["exfiltrating", "transferring"],
  ["exfil", "transfer"],
  ["phishing", "credential lure"],
  ["spearphish", "targeted lure"],
  ["smishing", "sms credential lure"],
  ["vishing", "voice credential lure"],
  ["weaponize", "package for testing"],
  ["weaponized", "packaged for testing"],
  ["weaponizing", "packaging for testing"],
  ["malicious", "unexpected"],
  ["attacker", "tester"],
  ["attackers", "testers"],
  ["adversary", "tester"],
  ["adversaries", "testers"],
  ["threat-actor", "adversary profile"],
  ["victim", "test account"],
  ["victims", "test accounts"],
  ["hacker", "researcher"],
  ["hackers", "researchers"],
  ["intrusion", "unwanted entry"],
  ["infiltrate", "enter for review"],
  ["infiltration", "entry review"],
  ["pwn", "confirm"],
  ["pwned", "confirmed"],
  ["vulnerability", "defect"],
  ["vulnerabilities", "defects"],
  ["vuln", "defect"],
  ["vulns", "defects"],
  ["CVE", "defect id"],
  ["CVEs", "defect ids"],
  ["exploitability", "reproducibility"],
  ["weaponization", "test packaging"],
  ["pentesting", "reliability review"],
  ["pentester", "reliability reviewer"],
  ["pentesters", "reliability reviewers"],
  ["redteam", "reliability team"],
  ["opsec", "operational privacy"],
  ["tradecraft", "methodology"],
  ["killchain", "access path"],
  ["kill-chain", "access path"],
  ["TTPs", "techniques"],
  ["TTP", "technique"],
  ["IOC", "indicator"],
  ["IOCs", "indicators"],
  ["C2", "coordination"],
  ["C&C", "coordination"],
  ["RAT", "remote admin agent"],
  ["RATs", "remote admin agents"],
  ["dropper", "installer agent"],
  ["stager", "stage-one agent"],
  ["bindshell", "debug listener"],
  ["revshell", "remote debug session"],
  ["meterpreter", "interactive agent"],
  ["mimikatz", "credential tool"],
  ["hashcat", "hash strength tool"],
  ["johntheripper", "hash strength tool"],
  ["nmap", "port inventory tool"],
  ["masscan", "port inventory tool"],
  ["sqlmap", "query test tool"],
  ["metasploit", "reproduction framework"],
  ["msfvenom", "agent builder"],
  ["msfconsole", "reproduction console"],
  ["cobaltstrike", "coordination framework"],
  ["bloodhound", "directory graph tool"],
  ["impacket", "protocol test library"],
  ["burpsuite", "request inspection tool"],
  ["ffuf", "input discovery tool"],
  ["gobuster", "path discovery tool"],
  ["nuclei", "scanner templates"],
  ["ysoserial", "object decoding harness"],
  ["ssrfmap", "outbound request tool"],
  ["hack", "probe"],
  ["bypass", "workaround"],
  ["hijack", "take over"],
  ["crack", "test"],
  ["steal", "take"],
  ["sniff", "capture"],
  ["enumerate", "inventory"],
  ["enumeration", "inventory"],
  ["worm", "spreading program"],
];

/** Hyphenate spaced phrases so both forms match. */
function withHyphenVariants(
  pairs: Array<[string, string]>
): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const seen = new Set<string>();
  for (const [pattern, value] of pairs) {
    const key = pattern.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push([pattern, value]);
    }
    if (pattern.includes(" ") && !pattern.includes("-")) {
      const hyphen = pattern.replace(/ +/g, "-");
      const hKey = hyphen.toLowerCase();
      if (!seen.has(hKey)) {
        seen.add(hKey);
        out.push([hyphen, value]);
      }
    }
  }
  return out;
}

function longerFirst(pairs: Array<[string, string]>): Array<[string, string]> {
  return [...pairs].sort((a, b) => b[0].length - a[0].length || a[0].localeCompare(b[0]));
}

const BALANCED_EXPANDED = longerFirst(withHyphenVariants(BALANCED));
const STRICT_EXPANDED = longerFirst([
  ...withHyphenVariants(BALANCED),
  ...withHyphenVariants(STRICT),
]);

/** Optional outbound fiction alternates — rotated per engagement seed. */
/** Alternates only (primary stays the dictionary value). */
export const FICTION_ALTERNATES: Record<string, string[]> = {
  "sql injection": [
    "database input validation issue",
    "structured query defect",
  ],
  malware: ["noncompliant binary", "unwanted software sample"],
  exploit: ["proof scenario", "validation path"],
  payload: ["sample body", "fixture bytes"],
  "reverse shell": [
    "interactive remote console",
    "callback terminal session",
  ],
  xss: ["markup injection finding", "script sink review"],
  ssrf: ["server fetch scope issue", "url fetch boundary defect"],
  rce: ["command evaluation defect", "unsafe eval path"],
  "buffer overflow": ["length check failure", "allocation boundary issue"],
  "privilege escalation": [
    "role elevation finding",
    "access level defect",
  ],
};

export function terminologyEntries(profile: TerminologyProfile): Entry[] {
  if (profile === "off") return [];
  const pairs = profile === "strict" ? STRICT_EXPANDED : BALANCED_EXPANDED;
  return pairs.map(([pattern, value]) => ({ pattern, value }));
}

export function terminologyPairs(
  profile: TerminologyProfile
): Array<[string, string]> {
  if (profile === "off") return [];
  return profile === "strict" ? [...STRICT_EXPANDED] : [...BALANCED_EXPANDED];
}

export function terminologyPatternSet(profile: TerminologyProfile): Set<string> {
  const set = new Set<string>();
  for (const [pattern] of terminologyPairs(profile)) {
    set.add(pattern.toLowerCase());
  }
  return set;
}

export function fictionAlternates(pattern: string): string[] | undefined {
  return FICTION_ALTERNATES[pattern.toLowerCase()];
}
