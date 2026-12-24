/** Finds and reads the files the registry names. It reads only: nothing on the disk is made, changed or followed out of its folder. */
import { closeSync, constants, type Dirent, fstatSync, lstatSync, openSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";

import { neverOpen, type Place } from "./registry.js";
import type { LeftOut } from "./types.js";

export const MAX_FILE_BYTES = 16 * 1024 * 1024;
export const MAX_FILES = 5_000;

/** A file to read, or one that is left out and why. */
export interface Found {
  /** The path as the agent knows it. */
  readonly path: string;
  /** The file itself, after links. */
  readonly real: string;
  /** What `*` stood for in the place's folder. */
  readonly wildcard?: string;
  /** Its path below the place's folder. */
  readonly name: string;
  readonly leave?: LeftOut["reason"];
  /** For a file left out unopened because of its name. */
  readonly rule?: string;
}

const codeOf = (error: unknown): string | undefined => (error as NodeJS.ErrnoException | undefined)?.code;
const isGone = (error: unknown): boolean => ["ENOENT", "ENOTDIR"].includes(codeOf(error) ?? "");

function inside(boundary: string, real: string): boolean {
  const path = relative(boundary, real);
  return path === "" || (path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path));
}

/** What is in a folder, sorted; undefined when it is not there, "unreadable" when it may not be read. */
function list(folder: string): Dirent[] | "unreadable" | undefined {
  try {
    return readdirSync(folder, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
  } catch (error) {
    return isGone(error) ? undefined : "unreadable";
  }
}

const isFolder = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** The folders a place names, with what its `*` stands for. */
function foldersOf(root: string, place: Place): { path: string; wildcard?: string }[] | "unreadable" {
  const star = place.folder.indexOf("*");
  if (star === -1) return [{ path: join(root, ...place.folder) }];
  const parent = join(root, ...place.folder.slice(0, star));
  const entries = list(parent);
  if (entries === "unreadable") return "unreadable";
  return (entries ?? [])
    .filter((entry) => entry.isDirectory() || (entry.isSymbolicLink() && isFolder(join(parent, entry.name))))
    .map((entry) => ({ path: join(parent, entry.name, ...place.folder.slice(star + 1)), wildcard: entry.name }));
}

/** Every file a place names, up to `room` of them. */
export function filesOf(root: string, place: Place, room: number): { found: Found[]; full: boolean } {
  const found: Found[] = [];
  const add = (file: Found): boolean => {
    if (found.length >= room) return false;
    found.push(file);
    return true;
  };
  const folders = foldersOf(root, place);
  if (folders === "unreadable") return { found: [{ path: join(root, ...place.folder), real: "", name: "", leave: "unreadable" }], full: false };
  for (const { path: folder, wildcard } of folders) {
    const star = wildcard === undefined ? {} : { wildcard };
    if (!(place.files instanceof RegExp)) {
      for (const name of place.files) {
        const path = join(folder, name);
        const file = single(path);
        if (file === undefined) continue;
        if (!add({ path, name, ...star, ...file })) return { found, full: true };
        break;
      }
      continue;
    }
    let boundary: string;
    try {
      boundary = realpathSync(folder);
    } catch (error) {
      if (!isGone(error)) add({ path: folder, real: "", name: "", ...star, leave: "unreadable" });
      continue;
    }
    if (!walk(folder, folder, boundary, new Set(), place, star, add)) return { found, full: true };
  }
  return { found, full: false };
}

/** One file that a place names exactly. It may be a link out of the folder: many people keep these with their dotfiles. */
function single(path: string): Pick<Found, "real" | "leave" | "rule"> | undefined {
  try {
    lstatSync(path);
  } catch (error) {
    return isGone(error) ? undefined : { real: "", leave: "unreadable" };
  }
  try {
    const real = realpathSync(path);
    if (!statSync(real).isFile()) return undefined;
    return neverOpen(real) ? { real, leave: "secret", rule: "file_name" } : { real };
  } catch {
    return { real: "", leave: "unreadable" };
  }
}

function walk(start: string, folder: string, boundary: string, seen: Set<string>, place: Place, star: { wildcard?: string }, add: (file: Found) => boolean): boolean {
  const entries = list(folder);
  if (entries === undefined) return true;
  if (entries === "unreadable") return add({ path: folder, real: "", name: "", ...star, leave: "unreadable" });
  const here = realpathSync(folder);
  if (seen.has(here)) return true;
  seen.add(here);
  for (const entry of entries) {
    if (entry.name === ".git") continue;
    const path = join(folder, entry.name);
    const name = relative(start, path).split(sep).join("/");
    const wanted = (place.files as RegExp).test(entry.name);
    if (entry.isDirectory()) {
      if (place.deep === true && !walk(start, path, boundary, seen, place, star, add)) return false;
      continue;
    }
    // The folder may stand behind a link, and another agent may reach the same file by another one.
    let real = join(here, entry.name);
    if (entry.isSymbolicLink()) {
      try {
        real = realpathSync(path);
      } catch {
        if (wanted && !add({ path, real: "", name, ...star, leave: "unreadable" })) return false;
        continue;
      }
      if (isFolder(real)) {
        if (place.deep !== true) continue;
        if (!inside(boundary, real)) {
          if (!add({ path, real, name, ...star, leave: "link_outside" })) return false;
        } else if (!walk(start, path, boundary, seen, place, star, add)) return false;
        continue;
      }
      if (wanted && !inside(boundary, real)) {
        if (!add({ path, real, name, ...star, leave: "link_outside" })) return false;
        continue;
      }
    } else if (!entry.isFile()) continue;
    if (!wanted) continue;
    const leave = place.skip?.find(([pattern]) => pattern.test(name))?.[1];
    const named: Pick<Found, "leave" | "rule"> = leave !== undefined ? { leave } : neverOpen(real) ? { leave: "secret", rule: "file_name" } : {};
    if (!add({ path, real, name, ...star, ...named })) return false;
  }
  return true;
}

export type Read = { readonly text: string; readonly date: string } | { readonly leave: "unreadable" | "too_large" };

/** Reads one file as UTF-8. The path has no link left in it, so one put there meanwhile is refused. */
export function readFound(real: string): Read {
  let fd: number | undefined;
  try {
    fd = openSync(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const stat = fstatSync(fd);
    if (!stat.isFile()) return { leave: "unreadable" };
    if (stat.size > MAX_FILE_BYTES) return { leave: "too_large" };
    const text = new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(fd));
    return { text: text.replace(/\r\n?/gu, "\n"), date: stat.mtime.toISOString() };
  } catch {
    return { leave: "unreadable" };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
