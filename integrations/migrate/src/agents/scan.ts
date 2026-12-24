/**
 * Looks at one computer: which agents left memories there, and what each of them says. It reads the files the registry
 * names and nothing else, writes nothing, and never uses the network.
 */
import { createHash } from "node:crypto";
import { setImmediate } from "node:timers/promises";

import { digestOf } from "../plan.js";
import { findCredentials, looksLikeCredential } from "../secrets.js";
import { filesOf, type Found, MAX_FILES, readFound } from "./files.js";
import { memoryId, TURNS, wordsOf } from "./merge.js";
import { AGENTS, type Place } from "./registry.js";
import { isMemory, MEMORY_ROOM } from "./sort.js";
import { type Piece, splitFile } from "./split.js";
import type { AgentId, KeptText, LeftOut, Memory, Origin, Project, ScanOptions } from "./types.js";

/** One statement in one file. */
export interface Statement {
  /** The id of the memory it becomes. */
  readonly memory: string;
  /** Which piece of which file this is. A file that holds one memory stays the same piece when its words change. */
  readonly piece: string;
  /** The file on the disk, after links: statements that stand in one file know of each other. */
  readonly file: string;
  readonly project?: string;
  readonly text: string;
  readonly kind: Memory["kind"];
  readonly heading?: string;
  /** What stands in front of its own words in `text`: the headings and file types it is for. */
  readonly about?: string;
  readonly origins: readonly Origin[];
}

export interface Scan {
  readonly statements: readonly Statement[];
  readonly texts: readonly Omit<KeptText, "state">[];
  readonly projects: readonly Project[];
  readonly leftOut: readonly LeftOut[];
  /** Files read, by agent, in the order the agents were looked for. */
  readonly files: ReadonlyMap<AgentId, number>;
  readonly incomplete: ReadonlySet<AgentId>;
}

interface Source {
  readonly found: Found;
  readonly place: Place;
  /** The agents that read this file, and the path each knows it by. */
  readonly readers: { readonly agent: AgentId; readonly path: string }[];
}

export async function scan(options: ScanOptions, signal?: AbortSignal): Promise<Scan> {
  const leftOut: LeftOut[] = [];
  const incomplete = new Set<AgentId>();
  const files = new Map<AgentId, number>();
  const sources = new Map<string, Source>();
  const shown = (path: string) => tilde(path, options.home);
  const leave = (agent: AgentId, path: string, reason: LeftOut["reason"], line = 1, rule?: string) => {
    leftOut.push({ reason, origin: { agent, file: shown(path), line }, ...(rule === undefined ? {} : { rule }) });
    if (["unreadable", "too_large", "limit"].includes(reason)) incomplete.add(agent);
  };

  for (const agent of AGENTS) {
    let room = MAX_FILES;
    for (const { root, places } of agent.roots(options)) {
      for (const place of places) {
        signal?.throwIfAborted();
        const { found, full } = filesOf(root, place, room);
        room -= found.length;
        for (const file of found) {
          if (file.leave !== undefined) {
            leave(agent.id, file.path, file.leave, 1, file.rule);
            continue;
          }
          const known = sources.get(file.real);
          if (known === undefined) sources.set(file.real, { found: file, place, readers: [{ agent: agent.id, path: file.path }] });
          else if (!known.readers.some((reader) => reader.agent === agent.id)) known.readers.push({ agent: agent.id, path: file.path });
        }
        if (full) leave(agent.id, root, "limit");
      }
    }
  }

  const statements: Statement[] = [];
  const texts: Omit<KeptText, "state">[] = [];
  const projects = projectList(options);
  let read = 0;
  for (const { found, place, readers } of sources.values()) {
    signal?.throwIfAborted();
    if ((read += 1) % 100 === 0) await setImmediate();
    const first = readers[0] as (typeof readers)[number];
    const content = readFound(found.real);
    if ("leave" in content) {
      leave(first.agent, first.path, content.leave);
      continue;
    }
    files.set(first.agent, (files.get(first.agent) ?? 0) + 1);
    const { pieces, front } = splitFile(content.text, place.cut);
    const secrets = findCredentials(content.text);
    const originsAt = (line: number): Origin[] => readers.map(({ agent, path }) => ({ agent, file: shown(path), line, date: content.date }));
    const kept: { piece: Piece; secret: boolean }[] = [];
    const reported = new Set<number>();
    let keptProject: string | undefined;
    for (const piece of pieces) {
      if (piece.points !== undefined) {
        leave(first.agent, first.path, piece.points, piece.line);
        continue;
      }
      const hits = secrets.filter((hit) => hit.line <= piece.lastLine && hit.lastLine >= piece.line);
      for (const hit of hits) {
        if (reported.has(hit.line)) continue;
        reported.add(hit.line);
        leave(first.agent, first.path, "secret", hit.line, hit.rule);
      }
      const project = projects.of(first.agent, place, found.wildcard, piece.folder);
      const whole = place.cut === "one";
      const { text, rule } = whole ? { text: piece.text } : inContext(piece, front.only);
      // "swordfish" is a password when "Password" stands above it.
      if (rule !== undefined && hits.length === 0) leave(first.agent, first.path, "secret", piece.line, rule);
      if (rule !== undefined) {
        kept.push({ piece, secret: true });
        continue;
      }
      if (text === undefined || !isMemory(piece, whole)) {
        kept.push({ piece, secret: hits.length > 0 });
        keptProject = kept.length === 1 || keptProject === project ? project : projects.of(first.agent, place, found.wildcard, undefined);
        continue;
      }
      if (hits.length > 0 || !/[\p{L}\p{N}]/u.test(piece.text)) continue;
      const memory = memoryId(project, text);
      const file = shown(first.path);
      statements.push({
        memory,
        piece: `f_${digestOf(whole ? file : `${file}\u0000${memory}`).slice(0, 24)}`,
        file: found.real,
        ...(project === undefined ? {} : { project }),
        text,
        kind: kindOf(place, front.fields.type, piece.heading),
        ...(piece.heading === undefined || looksLikeCredential(piece.heading) ? {} : { heading: piece.heading }),
        ...(whole || text === piece.text ? {} : { about: text.slice(0, -piece.text.length) }),
        origins: originsAt(piece.line),
      });
    }
    const text = keptFile(kept, content.text, place, secrets, front.only);
    const joined = text === undefined ? undefined : findCredentials(text)[0];
    // Paragraphs that are harmless apart may read as a credential side by side. Then none of it is kept.
    if (joined !== undefined) leave(first.agent, first.path, "secret", (kept[0] as (typeof kept)[number]).piece.line, joined.rule);
    else if (text !== undefined) {
      texts.push({
        id: `t_${digestOf(`${keptProject ?? ""}\u0000${text}`).slice(0, 24)}`,
        ...(keptProject === undefined ? {} : { project: keptProject }),
        name: found.name.replace(/\.(?:instructions\.md|mdc?|txt)$/iu, ""),
        text,
        pieces: [`f_${digestOf(`${shown(first.path)}\u0000rest`).slice(0, 24)}`],
        origins: originsAt((kept[0] as (typeof kept)[number]).piece.line),
      });
    }
  }
  const used = new Set([...statements, ...texts].flatMap((item) => (item.project === undefined ? [] : [item.project])));
  return { statements, texts, projects: projects.list(used), leftOut, files, incomplete };
}

function tilde(path: string, home: string): string {
  const flat = path.replaceAll("\\", "/");
  const start = home.replaceAll("\\", "/").replace(/\/+$/u, "");
  return start !== "" && flat.startsWith(`${start}/`) ? `~${flat.slice(start.length)}` : flat;
}

function kindOf(place: Place, type: string | undefined, heading: string | undefined): Memory["kind"] {
  if (type !== undefined && place.cut === "one") return /^(?:user|feedback)$/iu.test(type) ? "preference" : "decision";
  return place.rules === true || /preference|偏好/iu.test(heading ?? "") ? "preference" : "decision";
}

/** Headings that say nothing about the entries below them. Codex names a group and a task after what it did, not after where it holds. */
const PLAIN_HEADING = /^(?:reusable knowledge|task(?: group| \d+)?\s*:.*)$/iu;
/** Words that name a list of rules, its owner or its reader, and not what the rules are about. */
const PLAIN_WORDS = new Set(
  `a an the my our your user user's users of for and in to on with about all general global common misc miscellaneous other default personal team project projects repo repository workspace codebase
  rules rule preferences preference instructions instruction guidelines guideline guide guides conventions convention standards standard notes note facts fact memory memories learnings lessons learned knowledge
  settings agent agents agents.md claude claude.md codex cursor gemini gemini.md copilot cline kiro windsurf hermes qwen goose opencode openclaw antigravity ai assistant code coding style key important working
  auto long-term persistent saved stored curated
  agreement agreements best practices practice tips remember profile overview context added these following things`.split(/\s+/u),
);
const PLAIN_HAN = /(?:规则|偏好|记忆|笔记|其他|其它|说明|约定|规范|通用|全局|个人|我的|用户|代码|编码|项目|风格|习惯|指南|注意事项|要求|以下|的|和|与)/gu;

/** The words of a heading that say what the entries below it are about. */
function tellingWords(heading: string): string[] {
  if (PLAIN_HEADING.test(heading) || looksLikeCredential(heading)) return [];
  return (wordsOf(heading).replace(PLAIN_HAN, " ").match(/\p{Script=Han}+|[\p{L}\p{N}][\p{L}\p{N}+#.'’_-]*/gu) ?? []).filter((word) => !PLAIN_WORDS.has(word));
}

/**
 * The statement with what it is about in front, where the text itself does not say it: "Python: indent with 4 spaces",
 * "Never: regenerate the lock file", "*.py: lines have at most 100 characters". In Mirabase it stands alone, and the
 * same words under another heading mean something else. No text when that is too long for a memory, and the rule when
 * it reads as a credential.
 */
function inContext(piece: Piece, only: readonly string[]): { readonly text?: string; readonly rule?: string } {
  const { heading, headings = [], lead, text } = piece;
  const words = wordsOf(text).toLowerCase();
  const said = (word: string) => (/\p{Script=Han}/u.test(word) ? words.includes(word) : words.split(/[^\p{L}\p{N}+#.'’_-]+/u).includes(word));
  const front = [
    ...(only.length === 0 ? [] : [only.join(", ")]),
    ...headings.filter((above) => {
      const telling = tellingWords(above);
      return telling.length > 0 && (TURNS.test(above) || !telling.every(said));
    }),
    ...(lead === undefined || tellingWords(lead).length === 0 ? [] : [lead]),
  ];
  // Goose's tags are search words. Only a few words that mean nothing alone need them.
  const short = /\p{Script=Han}/u.test(words) ? words.length < 6 : words.split(" ").length < 4;
  if (short && headings.length === 0 && lead === undefined && heading !== undefined && tellingWords(heading).length > 0) front.push(heading);
  const joined = [...front, text].join(": ");
  if (front.length === 0) return { text };
  const rule = looksLikeCredential(text) ? undefined : findCredentials(joined)[0]?.rule;
  if (rule !== undefined) return { rule };
  return Array.from(joined).length > MEMORY_ROOM || looksLikeCredential(joined) ? {} : { text: joined };
}

const WITHHELD = "[left out: looks like a password]";

/** What is left of a file once its memories are out, with its headings; nothing when that is nothing. */
function keptFile(kept: readonly { piece: Piece; secret: boolean }[], whole: string, place: Place, secrets: readonly { line: number; lastLine: number }[], only: readonly string[]): string | undefined {
  if (kept.every(({ secret }) => secret && place.cut !== "one") || kept.every(({ piece }) => !/[\p{L}\p{N}]/u.test(piece.text))) return undefined;
  const parts: string[] = [];
  let heading: string | undefined;
  for (const { piece, secret } of kept) {
    if (place.cut === "one") {
      parts.push(withoutSecrets(whole.split("\n"), piece, secrets));
      continue;
    }
    // The outer headings too: "Commands" of the front end are not those of the back end.
    const outer = (piece.headings ?? []).filter((above) => above !== piece.heading && tellingWords(above).length > 0);
    const above = piece.heading === undefined || looksLikeCredential(piece.heading) ? undefined : [...outer, piece.heading].join(" / ");
    if (above !== undefined && above !== heading) parts.push(`## ${above}`);
    heading = above;
    parts.push(secret ? WITHHELD : piece.text);
  }
  if (only.length > 0 && place.cut !== "one") parts.unshift(`Only for ${only.join(", ")}`);
  const text = `${parts.join("\n\n")}\n`;
  if (text.replaceAll(WITHHELD, "").trim() === "") return undefined;
  return text;
}

/** The lines of a piece, with every paragraph that a credential touches replaced. */
function withoutSecrets(lines: readonly string[], piece: Piece, secrets: readonly { line: number; lastLine: number }[]): string {
  const out: string[] = [];
  let paragraph: string[] = [];
  let from = piece.line;
  const close = (before: number) => {
    if (paragraph.length > 0) out.push(secrets.some((hit) => hit.line < before && hit.lastLine >= from) ? WITHHELD : paragraph.join("\n"));
    paragraph = [];
  };
  for (let number = piece.line; number <= piece.lastLine; number += 1) {
    const line = lines[number - 1] ?? "";
    if (line.trim() === "") close(number);
    else {
      if (paragraph.length === 0) from = number;
      paragraph.push(line);
    }
  }
  close(piece.lastLine + 1);
  return out.filter((part, index) => part !== WITHHELD || out[index - 1] !== WITHHELD).join("\n\n");
}

/** Claude Code's name for a folder: every character that is not a plain letter or digit becomes `-`. */
const encoded = (path: string): string => path.replace(/[^A-Za-z0-9]/gu, "-");

const lastOf = (folder: string, parts: number): string => folder.split(/[/\\]/u).slice(-parts).join("/");

/** Names the projects. Two agents mean the same project only when both give its folder. */
function projectList({ home }: ScanOptions) {
  const known = new Map<string, Project>();
  const byHash = new Map<string, string>();
  /** The real folders, where an agent gives them. */
  const folders = new Map<string, string>();
  const put = (project: Project): string => {
    const before = known.get(project.id);
    if (before === undefined) known.set(project.id, project);
    return project.id;
  };
  /** Claude Code writes `/work/商店` and `/work/银行` the same. Such a folder is only itself, and never taken for one of those. */
  const idOf = (code: string, folder: string | undefined): string => {
    const id = `p_${digestOf(code).slice(0, 16)}`;
    if (folder === undefined) return id;
    const taken = folders.get(id) ?? folder;
    const own = /[^\x20-\x7E]/u.test(folder) || taken !== folder ? `p_${digestOf(`${code}\u0000${folder}`).slice(0, 16)}` : id;
    folders.set(own, folder);
    return own;
  };
  const byPath = (agent: AgentId, code: string, folder?: string): string => {
    const id = idOf(code, folder);
    const name = folder === undefined ? undefined : lastOf(folder, 1);
    const start = encoded(home);
    const rest = code === start ? "home folder" : code.startsWith(`${start}-`) ? code.slice(start.length + 1) : code;
    const before = known.get(id);
    // A name read from a real path is better than what is left of an encoded one.
    if (before !== undefined && name !== undefined) known.set(id, { ...before, name });
    return put({ id, agent, name: name ?? (rest.replace(/^-+|-+$/gu, "") || code) });
  };
  return {
    of(agent: AgentId, place: Place, wildcard: string | undefined, folder: string | undefined): string | undefined {
      if (place.scope === "everywhere") return undefined;
      if (folder !== undefined) {
        const id = byPath(agent, encoded(folder), folder);
        byHash.set(createHash("sha256").update(folder).digest("hex"), id);
        return id;
      }
      if (place.scope === "encoded_path" && wildcard !== undefined) return byPath(agent, wildcard);
      if (place.scope === "own_name" && wildcard !== undefined) {
        // Older versions of Gemini CLI name the folder by a hash of the project's path.
        const same = byHash.get(wildcard);
        if (same !== undefined) return same;
        const coded = /^[0-9a-f]{16,}$/iu.test(wildcard);
        return put({ id: `n_${digestOf(`${agent}\u0000${wildcard}`).slice(0, 16)}`, agent, name: coded ? `project ${wildcard.slice(0, 6)}` : wildcard });
      }
      return put({ id: `unknown:${agent}`, agent, name: "" });
    },
    /** Those in use. Folders with one name ("api" of the shop, "api" of the bank) carry as much of their path as it takes. */
    list(used: ReadonlySet<string>): Project[] {
      const all = [...known.values()].filter(({ id }) => used.has(id));
      const twice = (name: string) => all.filter((other) => other.name === name).length > 1;
      return all.map((project) => {
        const folder = folders.get(project.id);
        if (folder === undefined || !twice(project.name)) return project;
        const alike = all.flatMap(({ id }) => folders.get(id) ?? []).filter((other) => other !== folder);
        const depth = folder.split(/[/\\]/u).length;
        let take = 2;
        while (take < depth && alike.some((other) => lastOf(other, take) === lastOf(folder, take))) take += 1;
        return { ...project, name: lastOf(folder, take) };
      });
    },
  };
}
