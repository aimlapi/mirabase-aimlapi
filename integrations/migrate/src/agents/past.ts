/**
 * What earlier imports of this computer wrote, for one destination. It is the importer's ordinary log with a few more
 * kinds of lines, told apart by their key:
 *
 * - `piece:<id>`: which memory a place in an agent's file stands behind.
 * - `out:<id>`: a memory or text the person left out. It stays out while its words are the same.
 * - `same:<id>`: a memory that says the same as an item, word for word, once the project's name is in front of it.
 * - `name:<project>`: what the person calls a project.
 * - `run:<id>`: one import, and whether it ended.
 *
 * It holds ids, fingerprints, project names and times: never the text of a memory. It is only made when something is
 * written, and never inside an agent's folder.
 */
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { digestOf } from "../plan.js";
import { type Destination, digestMark, normaliseApi, StateLog, type StateRecord } from "../state.js";
import { folderIn } from "./registry.js";
import type { ScanOptions } from "./types.js";

export interface ItemRecord extends StateRecord {
  /** The id of the memory or text it is: its project and words. */
  readonly w?: string;
  /** The fingerprint of the text as it was written, project name included. */
  readonly x?: string;
  /** The path of a file. */
  readonly f?: string;
  readonly pv?: ItemRecord;
}

interface PieceRecord extends StateRecord {
  /** The item, and what the piece said when it was last seen. */
  readonly m: string;
  readonly w: string;
  readonly pv?: PieceRecord;
}

interface RunRecord extends StateRecord {
  readonly s: string;
  readonly end?: 1;
}

const PREFIXES = ["piece:", "out:", "same:", "name:", "run:"] as const;
const isItem = (record: StateRecord): record is ItemRecord => !PREFIXES.some((prefix) => record.k.startsWith(prefix));
/** A run that was cut short goes on under its own name when it is this recent. */
const RESUME_WITHIN_MS = 24 * 60 * 60 * 1000;
const FILE = /^agents-[0-9a-f]{16}\.state$/u;

/** The folder for the logs: the person's own state folder, never an agent's. */
export function stateFolder({ home, env, platform }: ScanOptions): string {
  if (platform === "win32") return join(folderIn(env, "LOCALAPPDATA") ?? join(home, "AppData", "Local"), "mirabase", "import");
  return join(folderIn(env, "XDG_STATE_HOME") ?? join(home, ".local", "state"), "mirabase", "import");
}

export class Past {
  private log: StateLog | undefined;
  private writable = false;
  /** Which items say which words, and which hold which id in Mirabase. The latest one counts. */
  private readonly words = new Map<string, Set<string>>();
  private readonly ids = new Map<string, Set<string>>();

  private constructor(
    private readonly folder: string,
    readonly file: string,
    readonly destination: Destination,
  ) {
    if (existsSync(file)) this.log = StateLog.read(file);
    for (const record of this.items()) this.index(record);
  }

  /** The log for one destination. Nothing is made on the disk until something is recorded. */
  static open(folder: string, destination: Destination): Past {
    const api = normaliseApi(destination.api);
    return new Past(folder, join(folder, `agents-${digestOf(`${api}\u0000${destination.placement}`).slice(0, 16)}.state`), { api, placement: destination.placement });
  }

  /** The logs in the folder that were written for this API, for a look without a key: which Space is not known then. */
  static found(folder: string, api: string): Past[] {
    if (!existsSync(folder)) return [];
    return readdirSync(folder)
      .filter((name) => FILE.test(name))
      .map((name) => StateLog.read(join(folder, name)).header.destination)
      .filter((destination) => destination.api === normaliseApi(api))
      .map((destination) => Past.open(folder, destination));
  }

  private index({ k, w, id }: ItemRecord, was?: ItemRecord): void {
    if (was?.w !== undefined) this.words.get(was.w)?.delete(k);
    if (was?.id !== undefined) this.ids.get(was.id)?.delete(k);
    if (w !== undefined) this.words.set(w, (this.words.get(w) ?? new Set()).add(k));
    if (id !== undefined) this.ids.set(id, (this.ids.get(id) ?? new Set()).add(k));
  }

  private *records(): Generator<StateRecord> {
    if (this.log !== undefined) yield* this.log.records();
  }

  private get<T extends StateRecord>(key: string): T | undefined {
    return this.log?.recordOf({ key }) as T | undefined;
  }

  *items(): Generator<ItemRecord> {
    for (const record of this.records()) if (isItem(record)) yield record;
  }

  item(key: string): ItemRecord | undefined {
    return this.get(key);
  }

  /** The item whose words these are, if it was imported. */
  keyOfWords(id: string): string | undefined {
    const same = this.get<PieceRecord>(`same:${id}`);
    return latest(this.words.get(id)) ?? (same !== undefined && this.item(same.m)?.w === same.w ? same.m : undefined);
  }

  piece(id: string): { readonly item: string; readonly words: string } | undefined {
    const record = this.get<PieceRecord>(`piece:${id}`);
    return record === undefined ? undefined : { item: record.m, words: record.w };
  }

  /** The item that an earlier run wrote a memory of Mirabase for. */
  holderOf(memory: string): ItemRecord | undefined {
    const key = latest(this.ids.get(memory));
    return key === undefined ? undefined : this.item(key);
  }

  isOut(id: string): boolean {
    return this.get(`out:${id}`) !== undefined;
  }

  nameOf(project: string): string | undefined {
    return this.get(`name:${project}`)?.sid;
  }

  record(record: StateRecord): void {
    if (this.log === undefined || !this.writable) {
      mkdirSync(this.folder, { recursive: true, mode: 0o700 });
      this.log = StateLog.open(this.file, { source: "agents", destination: this.destination });
      this.writable = true;
    }
    if (!isItem(record)) return this.log.record(record);
    const before = this.item(record.k);
    this.log.record(record);
    this.index(record.undone === true ? { k: record.k } : record, before);
  }

  /** Without a run, undo leaves it: it says nothing about what was written. */
  recordPiece(id: string, item: string, words: string, run?: string): void {
    const before = this.get<PieceRecord>(`piece:${id}`);
    if (before?.m === item && before.w === words) return;
    // Within one run only what was there before the run counts.
    const earlier = before !== undefined && before.r === run ? before.pv : before;
    const record: PieceRecord = { k: `piece:${id}`, m: item, w: words, ...(run === undefined ? {} : { r: run }), ...(earlier === undefined ? {} : { pv: earlier }) };
    this.record(record);
  }

  recordSame(id: string, item: string, words: string): void {
    const before = this.get<PieceRecord>(`same:${id}`);
    if (before?.m !== item || before.w !== words) this.record({ k: `same:${id}`, m: item, w: words } as PieceRecord);
  }

  recordOut(id: string, run: string): void {
    if (!this.isOut(id)) this.record({ k: `out:${id}`, r: run });
  }

  recordName(project: string, name: string, run: string): void {
    const before = this.get(`name:${project}`);
    if (before?.sid === name) return;
    const earlier = before?.r === run ? before.pv : before;
    this.record({ k: `name:${project}`, sid: name, r: run, ...(earlier === undefined ? {} : { pv: earlier }) });
  }

  /** The run to write under: the last one when it was cut short, else a new one. Nothing is recorded yet. */
  nextRun(now: Date): { readonly id: string; readonly started: Date } {
    const last = this.lastRun();
    if (last !== undefined && last.end !== 1 && now.getTime() - Date.parse(last.s) < RESUME_WITHIN_MS) return { id: last.r as string, started: new Date(last.s) };
    let id = now.toISOString().replace(/[-:]/gu, "");
    while (last?.r !== undefined && id <= last.r) id = `${last.r}+`;
    return { id, started: now };
  }

  startRun(run: { readonly id: string; readonly started: Date }): void {
    const record: RunRecord = { k: `run:${run.id}`, r: run.id, s: run.started.toISOString() };
    if (this.get(record.k) === undefined) this.record(record);
  }

  endRun(id: string): void {
    const record = this.get<RunRecord>(`run:${id}`);
    if (record !== undefined && record.end !== 1) this.record({ ...record, end: 1 } as RunRecord);
  }

  lastRun(): RunRecord | undefined {
    let last: RunRecord | undefined;
    for (const record of this.records()) if (record.k.startsWith("run:") && (last === undefined || (record.r as string) > (last.r as string))) last = record as RunRecord;
    return last;
  }

  /** Every line one run left, items first. */
  ofRun(id: string): { readonly items: ItemRecord[]; readonly others: StateRecord[] } {
    const all = [...this.records()].filter((record) => record.r === id);
    return { items: all.filter(isItem), others: all.filter((record) => !isItem(record)) };
  }

  /** Takes a line back: the one it replaced holds again, or none. */
  takeBack(record: StateRecord, earlier: StateRecord | undefined = record.pv): void {
    this.record(earlier ?? { k: record.k, undone: true });
  }
}

const latest = (keys: ReadonlySet<string> | undefined): string | undefined => (keys === undefined ? undefined : [...keys].pop());

/** The fingerprint of a text as it stands in Mirabase. */
export const markOf = (text: string): string => digestMark(digestOf(text.trim()));
