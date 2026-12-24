/** Writes what was found and decided, remembers it on this computer, and takes the last import back. */
import { createHash } from "node:crypto";

import { digestOf, isObject } from "../plan.js";
import { type ApplyOptions, applyPlan, factsOf, type Ledger, type Report, runner, Stop, type Target, type UndoReport } from "../run.js";
import { digestMark, type StateRecord } from "../state.js";
import { type ItemRecord, markOf, type Past } from "./past.js";
import { fileNow, reader } from "./settle.js";
import { decide, type MemoryStep, planOf, type TextStep } from "./to-plan.js";
import type { Decisions, Review } from "./types.js";

export type ImportOptions = Pick<ApplyOptions, "signal" | "sleep" | "now" | "apiOrigin" | "onProgress" | "onWait" | "verify">;

export interface ImportResult {
  readonly report: Report;
  /** The import's name. Absent when there was nothing to write or to remember. */
  readonly run?: string;
  /** Questions still without an answer. */
  readonly open: number;
}

/**
 * Imports into the Space `target` is pinned to, the one `past` was opened for. `review` has gone through `settle`, so
 * nothing the person changed or forgot in Mirabase is written over.
 */
export async function runImport(target: Target, past: Past, review: Review, decisions: Decisions, options: ImportOptions = {}): Promise<ImportResult> {
  const now = options.now ?? (() => new Date());
  const decided = decide(review, decisions);
  const memories = new Map<string, MemoryStep>(decided.memories.map((step) => [step.key, step]));
  const texts = new Map<string, TextStep>(decided.texts.map((step) => [step.key, step]));
  const names = review.projects.flatMap((project) => (decisions.names[project.id] === undefined || decisions.names[project.id] === project.name ? [] : [[project.id, decisions.names[project.id] as string] as const]));
  const out = decided.out.filter((id) => !past.isOut(id));
  const writes = [...memories.values()].some(({ memory }) => memory.state !== "known") || [...texts.values()].some(({ text }) => text.state !== "known");
  const run = writes || out.length > 0 || names.length > 0 ? past.nextRun(now()) : undefined;

  if (run !== undefined) {
    // First of all, so an import that is cut short goes on under the same name.
    past.startRun(run);
    for (const [project, name] of names) past.recordName(project, name, run.id);
    for (const id of out) past.recordOut(id, run.id);
  }
  /** Which places stand behind an item, once it is in Mirabase. */
  const remember = (key: string, written: boolean): void => {
    const step = memories.get(key);
    const under = written ? run?.id : undefined;
    for (const piece of (step?.memory ?? texts.get(key)?.text)?.pieces ?? []) past.recordPiece(piece, key, (step?.memory.id ?? texts.get(key)?.text.id) as string, under);
    for (const same of step?.same ?? []) {
      past.recordSame(same.id, key, (step as MemoryStep).memory.id);
      for (const piece of same.pieces ?? []) past.recordPiece(piece, key, (step as MemoryStep).memory.id, under);
    }
  };
  for (const { memory, key, text } of memories.values()) {
    if (memory.state !== "known") continue;
    const record = past.item(key);
    // The person made the same change in Mirabase: from now on this is their memory, and undo leaves it.
    if (memory.held !== undefined && record !== undefined) {
      const { pv: _pv, ...rest } = record;
      past.record({ ...rest, id: memory.held, w: memory.id, d: digestMark(digestOf(memory.id)), x: markOf(text), pre: 1 } as ItemRecord);
    }
    if (record !== undefined) remember(key, false);
  }
  for (const { text, key } of texts.values()) if (text.state === "known") remember(key, false);

  const ledger: Ledger = {
    recordOf(item) {
      const record = past.item(item.key);
      const held = memories.get(item.key)?.memory.held;
      return record === undefined || held === undefined ? record : { ...record, id: held };
    },
    has(item) {
      const record = past.item(item.key);
      if (record === undefined) return "new";
      if (memories.get(item.key)?.memory.state === "known") return "done";
      return record.d === digestMark(item.digest) ? "done" : "changed";
    },
    record(record: ItemRecord) {
      const memory = memories.get(record.k);
      const text = texts.get(record.k);
      // Mirabase answered with a memory that an earlier import wrote for another project or item: undo leaves it.
      const holder = record.id === undefined || record.pv !== undefined ? undefined : past.holderOf(record.id);
      const words = memory?.memory.id ?? text?.text.id;
      past.record({
        ...record,
        ...(record.w !== undefined || words === undefined ? {} : { w: words }),
        ...(record.x !== undefined || memory === undefined ? {} : { x: markOf(memory.text) }),
        ...(text === undefined ? {} : { f: text.path }),
        ...(holder === undefined || holder.k === record.k ? {} : { pre: 1 as const }),
      } as ItemRecord);
      remember(record.k, true);
    },
  };
  const started = run?.started ?? now();
  const report = await applyPlan(target, planOf(decided, run?.id ?? ""), { ...options, now: () => started, state: ledger, ...(run === undefined ? {} : { run: run.id }) });
  if (run !== undefined && report.interrupted !== true && report.stopped === undefined) past.endRun(run.id);
  return { report, open: decided.open, ...(run === undefined ? {} : { run: run.id }) };
}

/** What the last import would lose if it was taken back. No request is made. */
export function lastImport(past: Past): { readonly run: string; readonly started: string; readonly created: number; readonly changed: number } | undefined {
  const run = past.lastRun();
  if (run === undefined) return undefined;
  const { items } = past.ofRun(run.r as string);
  const ours = items.filter((item) => item.pre !== 1);
  return { run: run.r as string, started: run.s, created: ours.filter((item) => item.pv === undefined).length, changed: ours.filter((item) => item.pv !== undefined).length };
}

/**
 * Takes the last import back: what it created is forgotten or goes to the trash (both can be restored), and what it
 * changed gets its earlier contents again. What was there before it, and what the person changed since, is left alone.
 * It can be stopped and run again. The key must reach the Space (`findSpace`): for one that does not, everything looks
 * as if it was gone.
 */
export async function undoLast(past: Past, target: Target, options: Pick<ApplyOptions, "sleep" | "onWait" | "apiOrigin" | "signal" | "onProgress"> = {}): Promise<UndoReport> {
  const last = past.lastRun();
  const done = { forgotten: 0, deleted: 0, keptPreexisting: 0, restored: 0 };
  const failed: { key: string; message: string }[] = [];
  if (last === undefined) return { ...done, failed };
  const id = last.r as string;
  // From here on it is not an import that goes on where it stopped.
  past.endRun(id);
  const run = runner(options);
  const holds = reader(target, run);
  const { items, others } = past.ofRun(id);
  for (const [index, record] of items.reverse().entries()) {
    options.onProgress?.({ done: index, total: items.length, written: 0, failed: failed.length });
    if (options.signal?.aborted === true) return { ...done, failed, stopped: "Interrupted." };
    try {
      if (record.pre === 1) {
        done.keptPreexisting += 1;
        past.takeBack(record);
      } else if (record.t === "memory") await undoMemory(record);
      else await undoFile(record);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failed.push({ key: record.k, message });
      if (error instanceof Stop) return { ...done, failed, stopped: message, stoppedBy: error.reason };
      if (factsOf(error).status === undefined) throw error;
    }
  }
  if (failed.length > 0) return { ...done, failed };
  for (const record of others) if (!record.k.startsWith("run:")) past.takeBack(record);
  past.takeBack({ k: `run:${id}` });
  return { ...done, failed };

  function keep(record: ItemRecord): void {
    done.keptPreexisting += 1;
    past.takeBack(record);
  }

  async function undoMemory(record: ItemRecord): Promise<void> {
    const { memories } = target;
    if (record.pv === undefined) {
      const { forget } = memories;
      if (forget === undefined) throw new Error("This client cannot forget memories.");
      const now = await holds(record);
      if (now.is === "changed") return keep(record);
      if (now.is === "untouched") await gone(() => forget.call(memories, record.id as string));
      done.forgotten += 1;
      past.takeBack(record);
      return;
    }
    const earlier = record.pv;
    if ((await holds(record)).is !== "untouched") {
      // The person changed or forgot it since. That stays.
      return keep(record);
    }
    const { get, correct } = memories;
    if (get === undefined || correct === undefined) throw new Error("This client cannot correct memories.");
    const before = await run.attempt(() => get.call(memories, earlier.id as string));
    const text = isObject(before) && typeof before.text === "string" ? before.text : undefined;
    if (text === undefined) throw new Error("The earlier wording could not be read.");
    const idempotencyKey = `migrate-agents-undo-${createHash("sha256").update(`${id}\u0000${record.k}\u0000${record.id as string}`).digest("hex").slice(0, 40)}`;
    // The mark stays as it was: when the person had changed the wording before, the next import asks again.
    const again = await run.attempt(() => correct.call(memories, record.id as string, text, { idempotencyKey }));
    const now = isObject(again) ? again : {};
    done.restored += 1;
    past.takeBack(record, { ...earlier, ...(typeof now.id === "string" ? { id: now.id } : {}), ...(typeof now.entry_id === "string" ? { e: now.entry_id } : {}) } as StateRecord);
  }

  async function undoFile(record: ItemRecord): Promise<void> {
    const { entries, files } = target;
    if (record.pv === undefined) {
      const remove = entries.delete;
      if (remove === undefined) throw new Error("This client cannot delete Entries.");
      const now = record.e === undefined ? "gone" : await fileNow(target, run, record);
      if (now === "changed") return keep(record);
      if (now === "untouched") await gone(() => remove.call(entries, record.e as string));
      done.deleted += 1;
      past.takeBack(record);
      return;
    }
    const { revert } = files;
    if (record.pv.v === undefined || record.f === undefined || revert === undefined || (await fileNow(target, run, record)) !== "untouched") return keep(record);
    const entry = await run.attempt(() => revert.call(files, record.f as string, record.pv?.v as string));
    done.restored += 1;
    past.takeBack(record, { ...record.pv, ...(isObject(entry) && typeof entry.latest_version_id === "string" ? { v: entry.latest_version_id } : {}) });
  }

  /** Already gone counts as undone. */
  async function gone(call: () => Promise<unknown>): Promise<void> {
    try {
      await run.attempt(call);
    } catch (error) {
      if (factsOf(error).status !== 404) throw error;
    }
  }
}
