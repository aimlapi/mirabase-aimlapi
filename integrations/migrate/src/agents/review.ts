/** Puts what was found together: the same words once, contradictions as questions, and what earlier imports already hold. */
import { digestOf, identityKey } from "../plan.js";
import { differences, lookAlike, TURNS } from "./merge.js";
import type { Past } from "./past.js";
import { AGENTS } from "./registry.js";
import type { Scan, Statement } from "./scan.js";
import type { AgentCount, AgentId, KeptText, Memory, Question, Review } from "./types.js";

interface Merged extends Memory {
  /** Every file that says it. */
  readonly files: ReadonlySet<string>;
  readonly about?: string;
}

/** "Python: use 4 spaces" and "SQL: use 4 spaces" are about two things. "Always: …" and "Never: …" are not. */
const aboutOthers = (a: Merged, b: Merged): boolean => a.about !== b.about && a.text.slice(a.about?.length ?? 0) === b.text.slice(b.about?.length ?? 0) && !TURNS.test(`${a.about ?? ""} ${b.about ?? ""}`);

/** One entry per set of words and project, in the order they were found. Every place stays named. */
function merge(statements: readonly Statement[]): Merged[] {
  const groups = new Map<string, Statement[]>();
  for (const statement of statements) {
    const group = groups.get(statement.memory);
    if (group === undefined) groups.set(statement.memory, [statement]);
    else group.push(statement);
  }
  return [...groups].map(([id, group]) => {
    const first = group[0] as Statement;
    return {
      id,
      ...(first.project === undefined ? {} : { project: first.project }),
      text: first.text,
      kind: group.some((statement) => statement.kind === "preference") ? "preference" : "decision",
      ...(first.heading === undefined ? {} : { heading: first.heading }),
      ...(first.about === undefined ? {} : { about: first.about }),
      origins: group.flatMap((statement) => statement.origins),
      pieces: [...new Set(group.map((statement) => statement.piece))],
      files: new Set(group.map((statement) => statement.file)),
      state: "new",
    };
  });
}

/** The same text kept from two files is kept once. */
function mergeTexts(texts: Scan["texts"]): Scan["texts"] {
  const kept = new Map<string, Scan["texts"][number]>();
  for (const text of texts) {
    const before = kept.get(text.id);
    kept.set(text.id, before === undefined ? text : { ...before, origins: [...before.origins, ...text.origins], pieces: [...(before.pieces ?? []), ...(text.pieces ?? [])] });
  }
  return [...kept.values()];
}

/** Numbers for each agent. A memory that several agents hold counts as found for each, and after merging for the first. */
export function counts(scan: Scan): AgentCount[] {
  const found = new Map<AgentId, number>();
  const after = new Map<AgentId, number>();
  const seen = new Set<string>();
  for (const { id, origins } of [...scan.statements.map((statement) => ({ id: statement.memory, origins: statement.origins })), ...scan.texts]) {
    const agent = origins[0]?.agent as AgentId;
    found.set(agent, (found.get(agent) ?? 0) + 1);
    if (!seen.has(id)) after.set(agent, (after.get(agent) ?? 0) + 1);
    seen.add(id);
  }
  return AGENTS.map(({ id }) => id)
    .filter((agent) => scan.files.has(agent) || scan.incomplete.has(agent))
    .map((agent) => ({ agent, files: scan.files.get(agent) ?? 0, found: found.get(agent) ?? 0, afterMerge: after.get(agent) ?? 0, complete: !scan.incomplete.has(agent) }));
}

/** From this many values on, statements that differ in one word are a list ("Port 3001 is …"), not a contradiction. */
const LIST_OF = 4;

function question(a: Memory, b: Memory, why: Question["why"] = "differs"): Question {
  return { id: `q_${digestOf([a.id, b.id].sort().join("\u0000")).slice(0, 24)}`, why, a, b };
}

export function review(scan: Scan, past: Past | undefined): Review {
  const all = merge(scan.statements);
  const onDisk = new Map(all.map((memory) => [memory.id, memory]));
  const questions = new Map<string, Question>();
  const ask = (asked: Question) => {
    if (!questions.has(asked.id)) questions.set(asked.id, asked);
  };
  const corrected = new Map<string, Memory>();
  const memories: Merged[] = [];
  const later: [Memory, Memory][] = [];
  for (const memory of all) {
    if (past?.isOut(memory.id) === true) continue;
    const known = past?.keyOfWords(memory.id);
    if (known !== undefined) {
      memories.push({ ...memory, state: "known", key: known });
      continue;
    }
    const fresh: Merged = { ...memory, key: freeKey("memory", memory.id, past) };
    // A file that holds one memory says something else than when it was imported.
    const before = (memory.pieces ?? []).map((piece) => past?.piece(piece)).find((record) => record !== undefined && past?.item(record.item)?.w === record.words);
    if (before === undefined) {
      memories.push(fresh);
      continue;
    }
    const other = onDisk.get(before.words) ?? corrected.get(before.item);
    if (other !== undefined && past?.isOut(other.id) !== true) {
      // Another file still says the old thing, or changed to a third one: nobody but the person knows which holds.
      memories.push(fresh);
      later.push([other, fresh]);
      continue;
    }
    const changed: Merged = { ...memory, state: "changed", key: before.item };
    corrected.set(before.item, changed);
    memories.push(changed);
  }

  const current = new Map(memories.map((memory) => [memory.id, memory]));
  for (const [a, b] of later) ask(question(current.get(a.id) ?? a, b));
  const alone = new Set(memories.filter((memory) => memory.state !== "known").map((memory) => memory.id));
  const pairs = differences(memories);
  const partners = new Map<string, Set<string>>();
  for (const [a, b] of pairs) for (const [one, other] of [[a, b], [b, a]] as const) partners.set(one.id, new Set([...(partners.get(one.id) ?? []), other.id]));
  for (const [a, b] of pairs) {
    if (!alone.has(a.id) && !alone.has(b.id)) continue;
    // Two lines of one file stand next to each other on purpose, more often than they contradict each other.
    if ([...a.files].some((file) => b.files.has(file))) continue;
    if (aboutOthers(a, b)) continue;
    if ((partners.get(a.id)?.size ?? 0) >= LIST_OF - 1 && (partners.get(b.id)?.size ?? 0) >= LIST_OF - 1) continue;
    ask(question(a, b));
  }

  const texts = mergeTexts(scan.texts)
    .filter((text) => past?.isOut(text.id) !== true)
    .map((text): KeptText => {
      const known = past?.keyOfWords(text.id);
      const path = known === undefined ? undefined : past?.item(known)?.f;
      if (known !== undefined) return { ...text, state: "known", key: known, ...(path === undefined ? {} : { path }) };
      const before = (text.pieces ?? []).map((piece) => past?.piece(piece)).find((record) => record !== undefined && past?.item(record.item)?.w === record.words);
      if (before === undefined) return { ...text, state: "new", key: freeKey("text", text.id, past) };
      const earlier = past?.item(before.item)?.f;
      return { ...text, state: "changed", key: before.item, ...(earlier === undefined ? {} : { path: earlier }) };
    });
  const asked = new Set([...questions.values()].flatMap(({ a, b }) => [`${a.id} ${b.id}`, `${b.id} ${a.id}`]));
  const plain = memories.map(({ files: _files, about: _about, ...memory }) => memory);
  return {
    agents: counts(scan),
    projects: scan.projects.map((project) => ({ ...project, name: past?.nameOf(project.id) ?? project.name })),
    memories: plain,
    texts,
    questions: [...questions.values()].map(({ a, b, ...rest }) => ({ ...rest, a: bare(a), b: bare(b) })),
    alike: lookAlike(plain).filter((ids) => ids.length > 2 || !asked.has(ids.join(" "))),
    leftOut: scan.leftOut,
  };
}

/** Without the fields that only the merging needs. */
function bare(memory: Memory & { files?: unknown; about?: unknown }): Memory {
  const { files: _files, about: _about, ...rest } = memory;
  return rest;
}

/** A key for a new item. The plain one is taken when an item that began with these words says something else now. */
function freeKey(type: string, id: string, past: Past | undefined): string {
  let key = identityKey("agents", type, id);
  for (let n = 2; past?.item(key) !== undefined; n += 1) key = identityKey("agents", type, `${id}#${String(n)}`);
  return key;
}
