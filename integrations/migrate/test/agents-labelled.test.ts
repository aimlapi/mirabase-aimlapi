import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { memoryId } from "../src/agents/merge.js";
import { review } from "../src/agents/review.js";
import type { Scan, Statement } from "../src/agents/scan.js";
import { isMemory } from "../src/agents/sort.js";
import type { AgentId } from "../src/agents/types.js";
import { looksLikeCredential } from "../src/secrets.js";

interface Item {
  readonly id: string;
  readonly agent: AgentId;
  readonly project: string | null;
  readonly text: string;
  readonly lang: string;
}
interface Label {
  readonly id: string;
  readonly group: string;
  readonly class: string;
  readonly action: string;
  readonly split: "dev" | "test";
}
interface Relation {
  readonly type: string;
  readonly a: string;
  readonly b: string;
}

/** An invented set of 401 notes, labelled by hand: which say the same, which contradict each other, which are secret. */
const read = <T>(name: string): T[] =>
  readFileSync(new URL(`agents-labelled/${name}`, import.meta.url), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as T);
const items = read<Item>("items.jsonl");
const labels = new Map(read<Label>("labels.jsonl").map((label) => [label.id, label]));
const relations = read<Relation>("relations.jsonl");
const labelOf = (id: string) => labels.get(id) as Label;

const clean = items.filter((item) => !looksLikeCredential(item.text));
const kept = clean.filter((item) => isMemory({ text: item.text }, true));
/** Each agent keeps the notes of a project in one file, except that `apart` gives every note a file of its own. */
const scanOf = (apart: boolean): Scan => ({
  statements: kept.map((item): Statement => {
    const project = item.project ?? undefined;
    return {
      memory: memoryId(project, item.text),
      piece: item.id,
      file: apart ? item.id : `${item.agent}/${item.project ?? ""}`,
      ...(project === undefined ? {} : { project }),
      text: item.text,
      kind: "decision",
      origins: [{ agent: item.agent, file: item.id, line: 1 }],
    };
  }),
  texts: clean
    .filter((item) => !kept.includes(item))
    .map((item) => ({ id: `${item.project ?? ""} ${item.text}`, ...(item.project === null ? {} : { project: item.project }), name: item.id, text: item.text, origins: [{ agent: item.agent, file: item.id, line: 1 }] })),
  projects: [],
  leftOut: [],
  files: new Map(),
  incomplete: new Set(),
});

const plain = (text: string) => text.normalize("NFKC").toLowerCase().replace(/[\s*_\-,，.。]+/gu, "");

function score(apart: boolean, split?: "dev" | "test") {
  const result = review(scanOf(apart), undefined);
  const inSplit = (id: string) => split === undefined || labelOf(id).split === split;
  const mergedAs = new Map([...result.memories, ...result.texts].flatMap((memory) => memory.origins.map((origin) => [origin.file, memory.id])));
  const pairs = { same_words: [0, 0], reworded: [0, 0], two_languages: [0, 0] };
  const wrong: string[] = [];
  const here = items.filter((item) => inSplit(item.id));
  here.forEach((a, index) => {
    for (const b of here.slice(index + 1)) {
      const did = mergedAs.has(a.id) && mergedAs.get(a.id) === mergedAs.get(b.id);
      if (labelOf(a.id).group === labelOf(b.id).group) {
        const count = pairs[plain(a.text) === plain(b.text) ? "same_words" : a.lang === b.lang ? "reworded" : "two_languages"] as [number, number];
        count[0] += did ? 1 : 0;
        count[1] += 1;
      } else if (did) wrong.push(`${a.id} ${b.id}`);
    }
  });
  const groups = new Set(here.map((item) => labelOf(item.id).group));
  const want = relations.filter((relation) => relation.type === "contradicts" && groups.has(relation.a));
  const groupOf = (memory: { origins: readonly { file: string }[] }) => labelOf(memory.origins[0]?.file as string).group;
  const asked = result.questions.filter(({ a }) => groups.has(groupOf(a))).map(({ a, b }) => [groupOf(a), groupOf(b)]);
  const said = (relation: Relation) => asked.some(([a, b]) => (a === relation.a && b === relation.b) || (a === relation.b && b === relation.a));
  return {
    ...pairs,
    wrong,
    contradictions: [want.filter(said).length, want.length],
    asked: asked.length,
    askedInVain: asked.filter(([a, b]) => !want.some((relation) => (a === relation.a && b === relation.b) || (a === relation.b && b === relation.a))),
    notesKeptAsMemories: [kept.filter((item) => inSplit(item.id) && labelOf(item.id).action === "memory").length, here.filter((item) => labelOf(item.id).action === "memory").length],
    otherNotesKeptAsMemories: kept.filter((item) => inSplit(item.id) && !["memory", "ask"].includes(labelOf(item.id).action)).map((item) => labelOf(item.id).class).sort().join(" "),
  };
}

describe("the labelled set", () => {
  it("merges the same words and nothing else", () => {
    if (process.env.SHOW_SCORES === "1") for (const apart of [false, true]) for (const split of [undefined, "dev", "test"] as const) console.log(apart ? "a file per note" : "a file per project", split ?? "all", JSON.stringify(score(apart, split)));
    const all = score(false);
    expect(all.same_words).toEqual([26, 26]);
    expect(all.wrong).toEqual([]);
    expect(score(true).wrong).toEqual([]);
    // What plain code cannot see is not merged, and nothing else says so either.
    expect(all.reworded).toEqual([0, 56]);
    expect(all.two_languages).toEqual([0, 172]);
  });

  it("asks about contradictions, and settles none by itself", () => {
    const all = score(false);
    expect(all.contradictions[0]).toBeGreaterThanOrEqual(7);
    expect(all.contradictions[1]).toBe(14);
    expect(all.askedInVain).toEqual([]);
    expect(score(true).askedInVain.length).toBeLessThanOrEqual(1);
  });

  it("loses none of the notes that are memories", () => {
    const { notesKeptAsMemories } = score(false);
    expect(notesKeptAsMemories[0]).toBe(notesKeptAsMemories[1]);
  });
});
