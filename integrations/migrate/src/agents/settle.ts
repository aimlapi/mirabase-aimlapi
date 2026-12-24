/** Looks at what Mirabase holds before anything of it is corrected. It reads only what an import is about to change. */
import { digestOf, isObject } from "../plan.js";
import { type ApplyOptions, factsOf, runner, type Runner, type Target } from "../run.js";
import { wordsOf } from "./merge.js";
import { type ItemRecord, markOf, type Past } from "./past.js";
import { withProject } from "./to-plan.js";
import type { KeptText, LeftOut, Memory, Question, Review } from "./types.js";

type Held =
  /** As the last import left it. */
  | { readonly is: "untouched"; readonly id: string; readonly text: string }
  /** The person changed it. Without an id, the memory that holds now could not be found. */
  | { readonly is: "changed"; readonly id?: string; readonly text: string }
  /** The person forgot it. */
  | { readonly is: "gone" };

/** How many of the newest memories, and of the newest replaced ones, are looked through for the one that holds now. */
const LOOK_THROUGH = 1_000;

export async function settle(review: Review, past: Past, target: Target, options: Pick<ApplyOptions, "sleep" | "onWait" | "apiOrigin"> = {}): Promise<Review> {
  const run = runner(options);
  const holds = reader(target, run);
  const gone = new Set<string>();
  const relinked = new Map<string, Memory>();
  const asked: Question[] = [];
  const nameOf = new Map(review.projects.map((project) => [project.id, project.name]));
  /** The words without the project's name, as the other side shows them. */
  const shown = (memory: Memory, text: string): string => {
    const front = withProject("", memory.project === undefined ? undefined : nameOf.get(memory.project) || undefined);
    return front !== "" && text.startsWith(front) ? text.slice(front.length) : text;
  };

  for (const memory of review.memories) {
    if (memory.state !== "changed") continue;
    const record = past.item(memory.key as string);
    if (record?.id === undefined) continue;
    const held = await holds(record);
    if (held.is === "gone") gone.add(memory.id);
    // A memory that was there before the first import is the person's own: it is not changed without asking.
    else if (held.is === "changed" || record.pre === 1) {
      const text = shown(memory, held.text);
      if (held.id !== undefined && wordsOf(text) === wordsOf(memory.text)) relinked.set(memory.id, { ...memory, state: "known", held: held.id });
      else {
        const { pieces: _pieces, heading: _heading, ...rest } = memory;
        const theirs: Memory = { ...rest, id: `h_${digestOf(`${record.k}\u0000${text}`).slice(0, 24)}`, text, origins: [], state: "known", ...(held.id === undefined ? {} : { held: held.id }) };
        asked.push({ id: `q_${digestOf(`${theirs.id}\u0000${memory.id}`).slice(0, 24)}`, why: "changed_in_both", a: theirs, b: memory });
      }
    }
  }

  const questions: Question[] = [];
  for (const question of review.questions) {
    const sides = { a: question.a, b: question.b };
    let drop = gone.has(sides.a.id) || gone.has(sides.b.id);
    for (const [name, other] of [["a", "b"], ["b", "a"]] as const) {
      const side = sides[name];
      if (side.state !== "known" || side.key === undefined || drop) continue;
      const record = past.item(side.key);
      if (record?.id === undefined) continue;
      const held = await holds(record);
      if (held.is === "gone") drop = true;
      else if (held.is === "changed") {
        const text = shown(side, held.text);
        if (held.id !== undefined && wordsOf(text) === wordsOf(sides[other].text)) {
          // The person already made the same change in Mirabase.
          relinked.set(sides[other].id, { ...sides[other], state: "known", key: side.key, held: held.id });
          drop = true;
        } else sides[name] = { ...side, text, ...(held.id === undefined ? {} : { held: held.id }) };
      }
    }
    if (!drop) questions.push({ ...question, ...sides });
  }

  const leftOut: LeftOut[] = [...review.leftOut];
  const texts: KeptText[] = [];
  for (const text of review.texts) {
    const record = text.state === "changed" ? past.item(text.key as string) : undefined;
    if (record?.e === undefined) {
      texts.push(text);
      continue;
    }
    const found = await fileNow(target, run, record);
    if (found === "untouched") texts.push(text);
    else if (found === "changed" && text.origins[0] !== undefined) leftOut.push({ reason: "changed_in_mirabase", origin: text.origins[0] });
  }

  return {
    ...review,
    memories: review.memories.filter((memory) => !gone.has(memory.id)).map((memory) => relinked.get(memory.id) ?? memory),
    texts,
    questions: [...asked, ...questions],
    leftOut,
  };
}

/** Whether a kept file is still as an import wrote it. */
export async function fileNow(target: Target, run: Runner, record: ItemRecord): Promise<"untouched" | "changed" | "gone"> {
  const { entries } = target;
  const { get } = entries;
  if (get === undefined || record.e === undefined) return "changed";
  try {
    const entry = await run.attempt(() => get.call(entries, record.e as string));
    if (!isObject(entry) || entry.trash !== undefined || entry.file === null) return "gone";
    return record.v !== undefined && entry.latest_version_id === record.v ? "untouched" : "changed";
  } catch (error) {
    if (factsOf(error).status === 404) return "gone";
    throw error;
  }
}

/** Reads the memory of a record, and the one that replaced it when the person corrected it. */
export function reader(target: Target, run: Runner): (record: ItemRecord) => Promise<Held> {
  const { memories } = target;
  let newer: Promise<Map<string, { id: string; text: string }>> | undefined;
  const replacements = async (): Promise<Map<string, { id: string; text: string }>> => {
    const found = new Map<string, { id: string; text: string }>();
    if (memories.list === undefined) return found;
    // A wording that was corrected twice leads there over the one in between, which is listed as history.
    for (const status of ["confirmed", "superseded"] as const) {
      let seen = 0;
      for await (const memory of memories.list({ limit: 100, status })) {
        if (isObject(memory) && typeof memory.supersedes === "string" && typeof memory.id === "string" && typeof memory.text === "string") found.set(memory.supersedes, { id: memory.id, text: memory.text });
        seen += 1;
        if (seen >= LOOK_THROUGH) break;
      }
    }
    return found;
  };
  return async (record) => {
    const { get } = memories;
    if (get === undefined) throw new Error("This client cannot read memories.");
    let memory: unknown;
    try {
      memory = await run.attempt(() => get.call(memories, record.id as string));
    } catch (error) {
      if (factsOf(error).status === 404) return { is: "gone" };
      throw error;
    }
    if (!isObject(memory) || typeof memory.text !== "string") throw new Error("Mirabase sent a memory without its text.");
    if (memory.status === "forgotten" || memory.status === "rejected") return { is: "gone" };
    if (memory.status !== "superseded") return { is: markOf(memory.text) === record.x ? "untouched" : "changed", id: record.id as string, text: memory.text };
    newer ??= run.attempt(replacements);
    const after = await newer;
    let next = after.get(record.id as string);
    const passed = new Set<string>();
    while (next !== undefined && after.has(next.id) && !passed.has(next.id)) {
      passed.add(next.id);
      next = after.get(next.id);
    }
    return next === undefined ? { is: "changed", text: "" } : { is: "changed", ...next };
  };
}
