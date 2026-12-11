import pc from "picocolors";

/** Brand-aligned terminal styling via picocolors. Honors NO_COLOR / FORCE_COLOR. */
export const style = {
  ok: (text: string): string => pc.green(text),
  warn: (text: string): string => pc.yellow(text),
  err: (text: string): string => pc.red(text),
  accent: (text: string): string => pc.yellow(text),
  muted: (text: string): string => pc.dim(text),
  bold: (text: string): string => pc.bold(text),
  heading: (text: string): string => pc.bold(text),
  label: (text: string): string => pc.dim(text),
  fiction: (text: string): string => pc.yellow(text),
  real: (text: string): string => pc.cyan(text),
  path: (text: string): string => pc.dim(text),
};

export function kv(label: string, value: string): string {
  return `${style.label(label.padEnd(12))} ${value}`;
}

export function banner(title: string): string {
  return style.heading(`musugi: ${title}`);
}
