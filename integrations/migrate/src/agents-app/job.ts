/**
 * What happens behind the page: one thing at a time. The import goes on when the page is closed, so everything the page
 * shows can be asked for again.
 */
import { lastImport, runImport, undoLast } from "../agents/import.js";
import { alone, RunningError } from "../agents/lock.js";
import { Past, stateFolder } from "../agents/past.js";
import { review } from "../agents/review.js";
import type { Scan } from "../agents/scan.js";
import { settle } from "../agents/settle.js";
import { CannotWriteError, findSpace, type SpaceChoice, type SpaceSource } from "../agents/space.js";
import { decide } from "../agents/to-plan.js";
import type { Decisions, Review, ScanOptions } from "../agents/types.js";
import { type ApplyOptions, factsOf, type Report, Stop, type StopReason, type Target } from "../run.js";
import { isSafeFor } from "./key.js";
import { type ImportRequest, type LastImport, type Problem, type Result, type SpaceView, type Status, type UndoResult, type View, viewOf } from "./view.js";

export interface JobTools {
  readonly computer: ScanOptions;
  readonly api: string;
  /** The API as it is shown. */
  readonly origin: string;
  /** The Space the command line names. */
  readonly space?: string;
  readonly cloud: boolean;
  /** The key in the environment. */
  readonly key?: string;
  /** Asks for a key in the terminal; undefined when it was given up. Absent without a terminal. */
  readonly askKey?: (signal: AbortSignal, refused: boolean) => Promise<string | undefined>;
  readonly connect: (key: string) => Promise<Target & SpaceSource>;
  readonly now?: () => Date;
  readonly sleep?: (ms: number) => Promise<void>;
  /** Told when an import or an undo ended, for the terminal. */
  readonly onEnd?: (status: Status) => void;
}

/** The request does not fit what the page was shown. */
export class BadRequestError extends Error {}
/** Something is running already. */
export class BusyError extends Error {}

class Refused extends Error {
  constructor(
    readonly why: Problem,
    message = "",
  ) {
    super(message);
  }
}

const CLOUD_PER_MINUTE = 60;
/** What a self-hosted engine allows unless it is set otherwise (docs/configuration.md). */
const OWN_PER_MINUTE = 120;
/** What an item says that was waiting its turn when the person stopped the import. It did not fail. */
const INTERRUPTED = "Interrupted.";
/** A pace measured over less than this says little. */
const PACE_AFTER_MS = 10_000;

export class Job {
  private readonly now: () => Date;
  private past: Past | undefined;
  private seen: Review;
  private shown: View;
  private state: Omit<Status, "version"> = { phase: "ready" };
  private version = 1;
  private running: { readonly stop: AbortController; readonly ended: Promise<void> } | undefined;
  private key: string | undefined;
  private client: (Target & SpaceSource) | undefined;
  /** The Spaces the person was asked to choose from. Only these, and the one on the command line, can be named. */
  private offered: readonly SpaceChoice[] = [];
  private chosen: string | undefined;

  constructor(
    private readonly found: Scan,
    private readonly tools: JobTools,
  ) {
    this.now = tools.now ?? (() => new Date());
    this.key = tools.key;
    this.chosen = tools.space;
    this.past = this.pastWithoutKey();
    this.seen = review(found, this.past);
    this.shown = this.look();
  }

  get busy(): boolean {
    return this.running !== undefined;
  }

  view(): View {
    return this.shown;
  }

  status(): Status {
    return { ...this.state, version: this.version };
  }

  /** Ends when nothing runs any more. */
  async idle(): Promise<void> {
    await this.running?.ended;
  }

  import(request: ImportRequest): void {
    const { space, ...decisions } = request;
    this.check(decisions);
    if (space !== undefined && !this.offered.some(({ id }) => id === space)) throw new BadRequestError("space");
    this.start(async (signal) => {
      if (space !== undefined) this.chosen = space;
      await this.importNow(decisions, signal);
    });
  }

  undo(): void {
    if (this.shown.last === undefined) throw new BadRequestError("undo");
    this.start((signal) => this.undoNow(signal));
  }

  stop(): void {
    this.running?.stop.abort();
  }

  /** Only what the page was shown can be named. */
  private check({ leaveOut, names, answers }: Decisions): void {
    const known = new Set<string>([...this.shown.agents, ...this.shown.projects, ...this.shown.items].map(({ id }) => id));
    if (!leaveOut.every((id) => known.has(id))) throw new BadRequestError("leaveOut");
    const projects = new Set(this.shown.projects.map(({ id }) => id));
    if (!Object.entries(names).every(([id, name]) => projects.has(id) && name.length <= 200)) throw new BadRequestError("names");
    const questions = new Set(this.shown.questions.map(({ id }) => id));
    if (!Object.keys(answers).every((id) => questions.has(id))) throw new BadRequestError("answers");
  }

  private start(work: (signal: AbortSignal) => Promise<void>): void {
    if (this.running !== undefined) throw new BusyError();
    const stop = new AbortController();
    this.state = { phase: "checking" };
    const run = async () => {
      try {
        await work(stop.signal);
      } catch (error) {
        this.state = { phase: "ready", ...(stop.signal.aborted ? {} : { problem: problemOf(error) }) };
      }
      this.running = undefined;
      this.tools.onEnd?.(this.status());
    };
    // `running` is set before the work can end.
    this.running = { stop, ended: Promise.resolve().then(run) };
  }

  /** The log of the Space that is named, or else of the one written to last: without a key it is not known which. */
  private pastWithoutKey(): Past | undefined {
    const folder = stateFolder(this.tools.computer);
    const { space, api } = this.tools;
    if (space !== undefined && space !== "default") return Past.open(folder, { api, placement: `space:${space}` });
    const startOf = (past: Past) => past.lastRun()?.s ?? "";
    return Past.found(folder, api).sort((a, b) => startOf(b).localeCompare(startOf(a)))[0];
  }

  private look(): View {
    const { cloud, origin, space } = this.tools;
    const last = this.past === undefined ? undefined : lastImport(this.past);
    return viewOf(this.seen, {
      perMinute: cloud ? CLOUD_PER_MINUTE : OWN_PER_MINUTE,
      connect: `npx @mirabase/mcp install${cloud ? "" : ` --api-url ${origin}`}`,
      ...(space === undefined ? {} : { space }),
      ...(cloud ? { keys: "https://console.mirabase.io" } : {}),
      ...(last === undefined || last.created + last.changed === 0 ? {} : { last: { started: last.started, created: last.created, changed: last.changed } satisfies LastImport }),
    });
  }

  private show(seen: Review): void {
    this.seen = seen;
    this.shown = this.look();
    this.version += 1;
  }

  private calls(signal: AbortSignal): Pick<ApplyOptions, "apiOrigin" | "onWait" | "sleep"> {
    const sleep = this.tools.sleep ?? ((ms: number) => until(ms, signal));
    return {
      apiOrigin: this.tools.origin,
      onWait: (_message, wait) => {
        this.state = { ...this.state, wait };
      },
      sleep: async (ms) => {
        await sleep(ms);
        const { wait: _wait, ...rest } = this.state;
        this.state = rest;
        if (signal.aborted) throw new Stop(INTERRUPTED, "busy");
      },
    };
  }

  /** A client whose key Mirabase takes, asking for the key when there is none. */
  private async signIn(signal: AbortSignal): Promise<Target & SpaceSource> {
    if (this.client !== undefined) return this.client;
    if (!isSafeFor(this.tools.api)) throw new Refused("insecure");
    for (let refused = false; ; refused = true) {
      if (this.key === undefined) {
        const { askKey } = this.tools;
        if (askKey === undefined) throw new Refused("no_key");
        this.state = { phase: "key", ...(refused ? { refused: true as const } : {}) };
        this.key = await askKey(signal, refused);
        if (this.key === undefined || signal.aborted) {
          this.key = undefined;
          throw new Error("Given up.");
        }
        this.state = { phase: "checking" };
      }
      if (await this.takes(this.key)) return this.client as unknown as Target & SpaceSource;
      if (this.key === this.tools.key) throw new Refused("key");
      this.key = undefined;
    }
  }

  /** Whether Mirabase knows the key. Anything else that goes wrong is left to the calls that follow: they wait and say why. */
  private async takes(key: string): Promise<boolean> {
    try {
      const client = await this.tools.connect(key);
      this.client = client;
      await client.whoami();
    } catch (error) {
      if (this.client === undefined || factsOf(error).status === 401) {
        this.client = undefined;
        return false;
      }
    }
    return true;
  }

  private async importNow(decisions: Decisions, signal: AbortSignal): Promise<void> {
    const client = await this.signIn(signal);
    const calls = this.calls(signal);
    const answer = await this.findSpace(client, this.chosen, calls);
    if ("choose" in answer) {
      if (answer.choose.length === 0) throw new Refused("no_space");
      this.offered = answer.choose;
      this.state = { phase: "choose", spaces: answer.choose.map(spaceView) };
      return;
    }
    const { use } = answer;
    await alone(stateFolder(this.tools.computer), () => this.importInto(use, client, decisions, calls, signal));
  }

  private async importInto(space: SpaceChoice, client: Target & SpaceSource, decisions: Decisions, calls: ReturnType<Job["calls"]>, signal: AbortSignal): Promise<void> {
    const target = client.space(space.id);
    const past = Past.open(stateFolder(this.tools.computer), { api: this.tools.api, placement: `space:${space.id}` });
    const settled = await settle(review(this.found, past), past, target, calls);
    signal.throwIfAborted();
    // Asked again right before writing: somebody may have been let in while this was looking.
    const again = await this.findSpace(client, this.chosen, calls);
    if (!("use" in again) || again.use.id !== space.id || again.use.readers !== space.readers) {
      this.chosen = this.tools.space;
      throw new Refused("readers_changed");
    }
    signal.throwIfAborted();

    this.past = past;
    const { memories, texts } = decide(settled, decisions);
    const steps = [...memories.map(({ memory }) => memory.state), ...texts.map(({ text }) => text.state)];
    const total = steps.filter((state) => state !== "known").length;
    const pace = this.pace(total);
    this.state = { phase: "importing", progress: { done: 0, total } };
    let report: Report;
    try {
      // The items that are there already are passed over on the way: they are not progress.
      ({ report } = await runImport(target, past, settled, decisions, {
        ...calls,
        signal,
        ...(this.tools.now === undefined ? {} : { now: this.tools.now }),
        onProgress: ({ written, failed }) => {
          this.state = { ...this.state, progress: pace(Math.min(total, written + failed)) };
        },
      }));
    } finally {
      // Even when it broke off: what was written is there, and can be taken back.
      this.show(review(this.found, past));
    }
    // Answers that are still open, and what the person changed in Mirabase, are asked about again.
    if (report.stopped === undefined && !signal.aborted) this.show(await settle(this.seen, past, target, calls).catch(() => this.seen));
    const failed = report.failed.filter(({ message }) => message !== INTERRUPTED);
    const result: Result = { written: report.written + report.updated, failed: failed.length, ...reasonOf(failed), withheld: report.withheld.length, space: spaceView(space) };
    const problem = report.stopped === undefined || signal.aborted ? undefined : { why: report.stoppedBy ?? ("other" as const), message: report.stopped };
    this.forgetKey(report.stoppedBy);
    this.state = { phase: "done", result, ...(problem === undefined ? {} : { problem }) };
  }

  private async undoNow(signal: AbortSignal): Promise<void> {
    const { destination } = this.past as Past;
    const client = await this.signIn(signal);
    const space = destination.placement.replace(/^space:/u, "");
    // To a key of somebody else everything would look as if it was gone already.
    await this.findSpace(client, space, this.calls(signal));
    const folder = stateFolder(this.tools.computer);
    await alone(folder, () => this.undoIn(Past.open(folder, destination), client.space(space), signal));
  }

  private async undoIn(past: Past, target: Target, signal: AbortSignal): Promise<void> {
    this.past = past;
    const total = lastImport(past);
    const pace = this.pace((total?.created ?? 0) + (total?.changed ?? 0));
    this.state = { phase: "undoing", progress: pace(0) };
    let report: Awaited<ReturnType<typeof undoLast>>;
    try {
      report = await undoLast(past, target, {
        ...this.calls(signal),
        signal,
        onProgress: ({ done }) => {
          this.state = { ...this.state, progress: pace(done) };
        },
      });
    } finally {
      this.show(review(this.found, past));
    }
    const failed = report.failed.filter(({ message }) => message !== INTERRUPTED);
    const undone: UndoResult = { removed: report.forgotten + report.deleted, restored: report.restored ?? 0, kept: report.keptPreexisting, failed: failed.length, ...reasonOf(failed) };
    this.forgetKey(report.stoppedBy);
    this.state = { phase: "undone", undone, ...(report.stoppedBy === undefined || signal.aborted ? {} : { problem: { why: report.stoppedBy, message: report.stopped as string } }) };
  }

  private async findSpace(client: SpaceSource, named: string | undefined, calls: Pick<ApplyOptions, "apiOrigin" | "onWait" | "sleep">) {
    try {
      return await findSpace(client, named, calls);
    } catch (error) {
      if (!(error instanceof CannotWriteError)) throw error;
      // Another key may be able to.
      this.client = undefined;
      this.key = this.tools.key;
      throw new Refused("cannot_write", error.message);
    }
  }

  /** A key that stopped working is asked for again next time. */
  private forgetKey(reason: StopReason | undefined): void {
    if (reason !== "key") return;
    this.client = undefined;
    this.key = this.tools.key;
  }

  /** Progress with the time left, from how long it took so far. */
  private pace(total: number): (done: number) => NonNullable<Status["progress"]> {
    const started = this.now().getTime();
    return (done) => {
      const took = this.now().getTime() - started;
      return { done: Math.min(done, total), total, ...(took < PACE_AFTER_MS || done === 0 ? {} : { secondsLeft: Math.round((took / done / 1000) * Math.max(0, total - done)) }) };
    };
  }
}

const spaceView = ({ id, name, readers }: SpaceChoice): SpaceView => ({ id, name, ...(readers === undefined ? {} : { readers }) });

const reasonOf = (failed: readonly { readonly message: string }[]): { reason?: string } => (failed[0] === undefined ? {} : { reason: failed[0].message });

function problemOf(error: unknown): NonNullable<Status["problem"]> {
  const message = error instanceof Error && error.message !== "" ? { message: error.message } : {};
  if (error instanceof Refused) return { why: error.why, ...message };
  if (error instanceof RunningError) return { why: "running", ...message };
  return { why: error instanceof Stop ? error.reason : "other", ...message };
}

/** Waits, but not longer than until it is stopped. */
function until(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });
}
