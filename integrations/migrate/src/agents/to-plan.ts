/** Turns what was found and what the person decided into a plan for `applyPlan`. */
import { digestOf, identityKey, pathKey, type Meta, type Plan, type PlanItem, segment, safePath } from "../plan.js";
import { AGENT_NAMES } from "./registry.js";
import type { Decisions, KeptText, Memory, Review } from "./types.js";

/** One memory to write, or to pass over because it is there. */
export interface MemoryStep {
  readonly memory: Memory;
  readonly key: string;
  /** With the project's name in front. */
  readonly text: string;
  readonly projectName?: string;
  /** Other memories whose text is the same once the project's name is in front of it. */
  readonly same: readonly Memory[];
}

export interface TextStep {
  readonly text: KeptText;
  readonly key: string;
  readonly path: string;
  readonly projectName?: string;
}

export interface Decided {
  readonly memories: readonly MemoryStep[];
  readonly texts: readonly TextStep[];
  /** Ids that stay out while their words are the same. */
  readonly out: readonly string[];
  /** Questions that nobody answered: both sides wait. */
  readonly open: number;
}

const NAME_ROOM = 80;
const cleanName = (name: string): string => Array.from(name.replace(/[\s\p{Cc}]+/gu, " ").trim()).slice(0, NAME_ROOM).join("");

/** Tells apart the memory that is written next to the one the person changed in Mirabase. */
const ownKey = (memory: Memory): string => identityKey("agents", "memory", `${memory.id}#own`);

export function decide(review: Review, decisions: Decisions): Decided {
  const unticked = new Set(decisions.leaveOut);
  const names = new Map(review.projects.map((project) => [project.id, cleanName(decisions.names[project.id] ?? project.name)]));
  const nameOf = (project: string | undefined): string | undefined => (project === undefined ? undefined : names.get(project) || undefined);
  const isOut = (item: Memory | KeptText): boolean =>
    unticked.has(item.id) || (item.project !== undefined && unticked.has(item.project)) || (item.origins.length > 0 && item.origins.every((origin) => unticked.has(origin.agent)));

  const out = new Set<string>();
  const waiting = new Set<string>();
  const writeAs = new Map<string, { key: string; state: Memory["state"]; held?: string }>();
  let open = 0;
  for (const { id, why, a, b } of review.questions) {
    if (isOut(a) || isOut(b)) continue;
    const answer = decisions.answers[id];
    if (answer === undefined) {
      open += 1;
      for (const side of [a, b]) if (side.state !== "known") waiting.add(side.id);
    } else if (why === "changed_in_both") {
      if (answer === "a") out.add(b.id);
      else if (answer === "b" && a.held !== undefined) writeAs.set(b.id, { key: b.key as string, state: "changed", held: a.held });
      else writeAs.set(b.id, { key: ownKey(b), state: "new" });
    } else if (answer !== "both") {
      const [holds, falls] = answer === "a" ? [a, b] : [b, a];
      const replaces = falls.state === "known" && holds.state !== "known" && falls.key !== undefined;
      // The words that lost stay out from now on: the file they are in still says them.
      if (falls.state !== "known" || replaces) out.add(falls.id);
      // What Mirabase holds is replaced by what the person chose, and keeps its history.
      if (replaces) writeAs.set(holds.id, { key: falls.key as string, state: "changed", ...(falls.held === undefined ? {} : { held: falls.held }) });
    }
  }

  const memories: (MemoryStep & { same: Memory[] })[] = [];
  const byText = new Map<string, MemoryStep & { same: Memory[] }>();
  const byKey = new Map<string, MemoryStep & { same: Memory[] }>();
  for (const found of review.memories) {
    if (isOut(found)) {
      if (found.state !== "known") out.add(found.id);
      continue;
    }
    if (out.has(found.id) || waiting.has(found.id)) continue;
    const memory: Memory = { ...found, ...writeAs.get(found.id) };
    const projectName = nameOf(memory.project);
    const text = withProject(memory.text, projectName);
    const first = byKey.get(memory.key as string) ?? byText.get(text);
    if (first !== undefined && (memory.state === "new" || first.key === memory.key)) {
      first.same.push(memory);
      continue;
    }
    const step = { memory, key: memory.key as string, text, same: [], ...(projectName === undefined ? {} : { projectName }) };
    memories.push(step);
    if (first === undefined) byText.set(text, step);
    byKey.set(step.key, step);
  }

  const texts: TextStep[] = [];
  const taken = new Set(review.texts.flatMap((text) => (text.path === undefined ? [] : [pathKey(text.path)])));
  for (const text of review.texts) {
    if (isOut(text)) {
      if (text.state !== "known") out.add(text.id);
      continue;
    }
    const projectName = nameOf(text.project);
    const path = text.path ?? newPath(text, projectName, taken);
    texts.push({ text, key: text.key as string, path, ...(projectName === undefined ? {} : { projectName }) });
  }
  return { memories, texts, out: [...out], open };
}

/** "lamplight: use pnpm, not npm": says where it applies, and keeps the same rule of two projects apart. */
export function withProject(text: string, project: string | undefined): string {
  if (project === undefined || text.toLowerCase().startsWith(`${project.toLowerCase()}:`)) return text;
  return `${project}: ${text}`;
}

/** The end of the name comes from the text, so files of two computers never overwrite each other. */
function newPath(text: KeptText, projectName: string | undefined, taken: Set<string>): string {
  const agent = text.origins[0]?.agent ?? "agent";
  const folder = projectName === undefined ? (text.project === undefined ? "everywhere" : "no-project") : segment(projectName);
  const start = `/imports/agents/${agent}/${folder}/${safePath(text.name)}-${digestOf(text.id).slice(0, 8)}`;
  let path = `${start}.md`;
  for (let n = 2; taken.has(pathKey(path)); n += 1) path = `${start}-${String(n)}.md`;
  taken.add(pathKey(path));
  return path;
}

function metaOf(item: Memory | KeptText, projectName: string | undefined, run: string): Meta {
  const dates = item.origins.flatMap((origin) => (origin.date === undefined ? [] : [origin.date])).sort();
  const latest = dates[dates.length - 1];
  return {
    source_agent: [...new Set(item.origins.map((origin) => AGENT_NAMES[origin.agent]))],
    ...(projectName === undefined ? {} : { source_project: projectName }),
    ...("heading" in item && item.heading !== undefined ? { source_heading: item.heading } : {}),
    // The file's time, not the statement's.
    ...(latest === undefined ? {} : { source_updated_at: latest }),
    import_id: run,
  };
}

export function planOf(decided: Decided, run: string): Plan {
  const items: PlanItem[] = [
    ...decided.memories.map(
      ({ memory, key, text, projectName }): PlanItem => ({ type: "memory", key, digest: digestOf(memory.id), text, memoryKind: memory.kind, meta: metaOf(memory, projectName, run) }),
    ),
    ...decided.texts.map(({ text, key, path, projectName }): PlanItem => ({ type: "file", key, digest: digestOf(text.id), path, text: text.text, memoryExclude: true, meta: metaOf(text, projectName, run) })),
  ];
  return { source: "agents", read: items.length, items, skipped: [], notes: [] };
}

/** The plan for `applyPlan`. {@link runImport} also remembers what the person decided; use it to write. */
export function toPlan(review: Review, decisions: Decisions, run: string): Plan {
  return planOf(decide(review, decisions), run);
}
