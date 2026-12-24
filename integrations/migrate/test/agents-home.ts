/** Invented home folders for the tests of the agents' import. */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { ScanOptions } from "../src/agents/types.js";

const made: string[] = [];

export function newFolder(): string {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "mirabase-agents-")));
  made.push(folder);
  return folder;
}

export function removeFolders(): void {
  for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true });
}

export function put(home: string, files: Readonly<Record<string, string>>): void {
  for (const [path, text] of Object.entries(files)) {
    const file = join(home, ...path.split("/"));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
}

export function homeWith(files: Readonly<Record<string, string>>, more: Partial<ScanOptions> = {}): ScanOptions {
  const home = newFolder();
  put(home, files);
  return { home, env: {}, platform: "linux", ...more };
}

/** Claude Code's and Qwen's name for the folder of a project. */
export const encoded = (path: string): string => path.replace(/[^A-Za-z0-9]/gu, "-");

/** Everything about a folder that a write would change. */
export function snapshot(folder: string): string[] {
  const out: string[] = [];
  const walk = (at: string) => {
    for (const name of readdirSync(at).sort()) {
      const path = join(at, name);
      const stat = statSync(path);
      out.push(`${path} ${String(stat.size)} ${String(stat.mtimeMs)} ${String(stat.mode)} ${stat.isFile() ? readFileSync(path, "hex") : ""}`);
      if (stat.isDirectory()) walk(path);
    }
  };
  walk(folder);
  return out;
}
