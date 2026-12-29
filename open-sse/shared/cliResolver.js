/**
 * Server-safe CLI binary resolution.
 * Explicit environment overrides win; filesystem probing stays optional.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function resolveCliBin({ envName, command, candidates = [] }) {
  const override = envName && process.env[envName]?.trim();
  if (override) return override;

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }

  return process.platform === "win32" ? `${command}.exe` : command;
}

export function resolveDevinBin() {
  const home = os.homedir();
  const candidates = process.platform === "win32"
    ? [path.join(process.env.LOCALAPPDATA || path.join(home, "AppData", "Local"), "devin", "cli", "bin", "devin.exe")]
    : [
        path.join(home, ".local", "share", "devin", "bin", "devin"),
        path.join(home, ".devin", "bin", "devin"),
      ];
  return resolveCliBin({ envName: "CLI_DEVIN_BIN", command: "devin", candidates });
}

export function resolveBunBin() {
  const explicit = (process.env.CLI_BUN_BIN || process.env.BUN_BIN || "").trim();
  if (explicit) return explicit;
  const home = os.homedir();
  const candidates = process.platform === "win32"
    ? [
        path.join(home, ".bun", "bin", "bun.exe"),
        path.join(process.env.LOCALAPPDATA || path.join(home, "AppData", "Local"), "bun", "bun.exe"),
      ]
    : [
        path.join(home, ".bun", "bin", "bun"),
        "/opt/homebrew/bin/bun",
        "/usr/local/bin/bun",
        "/usr/bin/bun",
      ];
  return resolveCliBin({ envName: "CLI_BUN_BIN", command: "bun", candidates });
}

export const __test__ = { resolveCliBin, resolveDevinBin, resolveBunBin };

export default resolveCliBin;
