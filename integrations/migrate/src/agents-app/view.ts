/** What the page is told: plain JSON, made from the review. The page sends ids back and never a path. */
import { AGENT_NAMES } from "../agents/registry.js";
import type { AgentId, Decisions, KeptText, LeftOut, Memory, Origin, Question, Review } from "../agents/types.js";
import type { StopReason, Wait } from "../run.js";

/** One memory, or one longer text, that is not in Mirabase yet or has changed. */
export interface Item {
  readonly id: string;
  readonly project?: string;
  readonly text: string;
  readonly origins: readonly Origin[];
  /** A longer text, kept as a file. */
  readonly file?: true;
  /** Set when only the beginning of a longer text is shown. */
  readonly cut?: true;
}

export interface Side {
  readonly id: string;
  readonly text: string;
  readonly project?: string;
  readonly origins: readonly Origin[];
  /** It is in Mirabase already. */
  readonly known: boolean;
}

export interface AskedQuestion {
  readonly id: string;
  readonly why: Question["why"];
  readonly a: Side;
  readonly b: Side;
}

export interface LastImport {
  readonly started: string;
  readonly created: number;
  readonly changed: number;
}

export interface View {
  readonly agents: readonly { readonly id: AgentId; readonly name: string }[];
  readonly projects: readonly { readonly id: string; readonly name: string }[];
  readonly items: readonly Item[];
  readonly questions: readonly AskedQuestion[];
  /** Texts that look alike and were all kept. */
  readonly alike: readonly (readonly string[])[];
  readonly leftOut: readonly LeftOut[];
  /** How many are in Mirabase already. */
  readonly known: number;
  /** Agents that were looked for. Only when nothing at all was found. */
  readonly looked?: readonly string[];
  /** The import that can be taken back. */
  readonly last?: LastImport;
  /** The Space that the command line names. */
  readonly space?: string;
  /** Write requests a minute that the destination allows, as far as known. */
  readonly perMinute: number;
  /** The command that connects the agents. */
  readonly connect: string;
  /** Where to make a key. Not for an engine of one's own. */
  readonly keys?: string;
}

export interface SpaceView {
  readonly id: string;
  readonly name: string;
  readonly readers?: number;
}

export type Problem = StopReason | "no_key" | "insecure" | "cannot_write" | "no_space" | "readers_changed" | "running" | "other";

export interface Result {
  /** New and changed ones. */
  readonly written: number;
  readonly failed: number;
  /** What Mirabase said about the first that failed. */
  readonly reason?: string;
  /** Held back at the last moment: with the project's name in front it looks like a password. */
  readonly withheld: number;
  readonly space: SpaceView;
}

export interface UndoResult {
  readonly removed: number;
  readonly restored: number;
  readonly kept: number;
  readonly failed: number;
  readonly reason?: string;
}

export interface Status {
  /**
   * `ready`: nothing runs. `key`: waiting for a key in the terminal. `checking`: finding the Space and reading what
   * would be corrected. `choose`: the person has to name a Space. `done`, `undone`: how the last one ended.
   */
  readonly phase: "ready" | "key" | "checking" | "choose" | "importing" | "undoing" | "done" | "undone";
  /** Grows when the view is another one. */
  readonly version: number;
  readonly progress?: { readonly done: number; readonly total: number; readonly secondsLeft?: number };
  readonly wait?: Wait;
  /** Why it ended early, or could not begin. */
  readonly problem?: { readonly why: Problem; readonly message?: string };
  /** The key that was pasted was refused. */
  readonly refused?: true;
  readonly spaces?: readonly SpaceView[];
  readonly result?: Result;
  readonly undone?: UndoResult;
}

/** What the page sends to import. */
export interface ImportRequest extends Decisions {
  readonly space?: string;
}

const SHOWN_TEXT = 2_000;

const originOf = ({ agent, file, line, date }: Origin): Origin => ({ agent, file, line, ...(date === undefined ? {} : { date }) });

function itemOf(found: Memory | KeptText, isFile: boolean): Item {
  const cut = found.text.length > SHOWN_TEXT;
  return {
    id: found.id,
    ...(found.project === undefined ? {} : { project: found.project }),
    text: cut ? Array.from(found.text.slice(0, SHOWN_TEXT)).slice(0, -1).join("") : found.text,
    origins: found.origins.map(originOf),
    ...(isFile ? { file: true as const } : {}),
    ...(cut ? { cut: true as const } : {}),
  };
}

const sideOf = ({ id, text, project, origins, state }: Memory): Side => ({ id, text, ...(project === undefined ? {} : { project }), origins: origins.map(originOf), known: state === "known" });

export type ViewContext = Pick<View, "perMinute" | "connect"> & Partial<Pick<View, "last" | "keys" | "space">>;

/** Only what is new or changed: what an earlier import brought in is not offered again. */
export function viewOf(review: Review, context: ViewContext): View {
  const items = [
    ...review.memories.filter(({ state }) => state !== "known").map((memory) => itemOf(memory, false)),
    ...review.texts.filter(({ state }) => state !== "known").map((text) => itemOf(text, true)),
  ];
  const shown = new Set(items.map(({ id }) => id));
  const agents = new Set(items.flatMap(({ origins }) => origins.map(({ agent }) => agent)));
  const known = review.memories.length + review.texts.length - items.length;
  const texts = new Map(review.memories.map((memory) => [memory.id, memory.text]));
  const names = Object.entries(AGENT_NAMES) as [AgentId, string][];
  return {
    ...context,
    agents: names.filter(([id]) => agents.has(id)).map(([id, name]) => ({ id, name })),
    projects: review.projects.map(({ id, name }) => ({ id, name })),
    items,
    questions: review.questions.map(({ id, why, a, b }) => ({ id, why, a: sideOf(a), b: sideOf(b) })),
    alike: review.alike.filter((ids) => ids.some((id) => shown.has(id))).map((ids) => ids.map((id) => texts.get(id) ?? "")),
    leftOut: review.leftOut.map(({ reason, origin, rule }) => ({ reason, origin: originOf(origin), ...(rule === undefined ? {} : { rule }) })),
    known,
    ...(items.length + known === 0 ? { looked: names.map(([, name]) => name) } : {}),
  };
}
