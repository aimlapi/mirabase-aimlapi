/** `mirabase-migrate agents`: the import of a computer's agent memories, from the terminal. */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";

import { plural } from "../labels.js";
import { isObject } from "../plan.js";
import type { Progress, Target } from "../run.js";
import { lastImport, runImport, undoLast } from "./import.js";
import { alone, RunningError } from "./lock.js";
import { Past, stateFolder } from "./past.js";
import { AGENT_NAMES } from "./registry.js";
import { counts, review } from "./review.js";
import { type Scan, scan } from "./scan.js";
import { settle } from "./settle.js";
import { CannotWriteError, findSpace, type SpaceChoice, type SpaceSource } from "./space.js";
import { type AgentCount, type Decisions, type LeftOut, NO_DECISIONS, type Question, type Review, type ScanOptions } from "./types.js";

export const AGENTS_USAGE = "mirabase-migrate agents [--text] [--count] [--json] [--decisions <file.json>] [--space <id>] [--apply] [--api-url <url>]";
const UNDO_AGENTS_USAGE = "mirabase-migrate agents undo [--space <id>] [--apply] [--json] [--api-url <url>]";
export const AGENTS_HELP = `Usage: ${AGENTS_USAGE}
       ${UNDO_AGENTS_USAGE}
Finds what the coding agents on this computer remember, merges what they say twice, and imports it into your own Space.
In a terminal \`mirabase-migrate agents\` opens a page on this computer: look, untick, press Import. With any of the options
below except --space and --api-url, or where no browser is at hand, it works in the terminal; --text asks for that.
Without --apply it only looks: nothing is sent and no key is needed. --count prints numbers only, without any text.
What looks like a password or key is left out. The agents' own files are never changed.
Run it again to send only what is new. \`agents undo --apply\` takes the last import back.

--decisions names a JSON file with what to leave out and the answers to questions, by the ids that --json prints:
  {"leaveOut": ["m_...", "cursor"], "answers": {"q_...": "a"}, "names": {"p_...": "Website"}}
An answer is "a", "b" or "both". Without one, both sides stay out and are asked again.`;

export interface CommandInput {
  readonly positional: readonly string[];
  readonly values: ReadonlyMap<string, string>;
  readonly switches: ReadonlySet<string>;
}

/** What the command line provides. */
export interface CommandTools {
  readonly api: string;
  /** The API as it is shown. */
  readonly origin: string;
  readonly usage: (message: string) => Error;
  /** A client for the key in the environment; throws when there is none. */
  readonly connect: () => Promise<Target & SpaceSource>;
  readonly beforeWriting: () => void;
  readonly progress: (total: number) => (progress: Progress) => void;
  readonly signal: AbortSignal;
  readonly computer?: ScanOptions;
}

const REASONS: Record<LeftOut["reason"], string> = {
  secret: "look like a password or key",
  index: "lists of other files",
  copy: "copies of the same file",
  archive: "archived by the agent",
  persona: "descriptions of the agent itself",
  daily_note: "daily notes",
  import_line: "lines that only name another file",
  unreadable: "could not be read",
  too_large: "too large",
  limit: "over the limit for one agent",
  link_outside: "links to places outside the agent's folder",
  changed_in_mirabase: "files you changed in Mirabase",
};

const SHOWN_QUESTIONS = 20;

export async function agentsCommand({ positional, values, switches }: CommandInput, tools: CommandTools): Promise<number> {
  const computer = tools.computer ?? { home: homedir(), env: process.env, platform: process.platform };
  if (positional[0] === "undo" && positional.length === 1) return undo(computer, values, switches, tools);
  if (positional.length > 0) throw tools.usage(`Usage: ${AGENTS_USAGE}`);
  const asJson = switches.has("--json");
  if (switches.has("--count")) {
    if (switches.has("--apply") || values.size > 0) throw tools.usage("--count only counts: it goes with --json at most.");
    printCounts(await scan(computer, tools.signal), asJson);
    return 0;
  }
  const decisions = values.has("--decisions") ? readDecisions(values.get("--decisions") as string, tools) : NO_DECISIONS;
  const found = await scan(computer, tools.signal);
  if (tools.signal.aborted) return 130;
  const empty = found.statements.length === 0 && found.texts.length === 0;

  if (!switches.has("--apply") || empty) {
    // Without a key it is not known which Space is meant: the one written to last is the likely one.
    const past = pastOf(computer, tools.api, values.get("--space"));
    const seen = review(found, past);
    if (asJson) console.log(JSON.stringify({ applied: false, review: seen }, null, 2));
    else {
      printReview(seen);
      console.log(empty ? "\nNo agent on this computer has memories to import." : "\nNothing was sent. Add --apply to import.");
    }
    return 0;
  }

  const client = await tools.connect();
  const calls = { apiOrigin: tools.origin, ...(asJson ? {} : { onWait: (message: string) => process.stderr.write(`${message}\n`) }) };
  const answer = await findSpace(client, values.get("--space"), calls).catch(asUsage(tools));
  if ("choose" in answer) {
    if (answer.choose.length === 0) throw tools.usage("This key reaches no Space it can write memories to.");
    throw tools.usage(`Your memories are private, and no Space is yours alone. Name the one to use with --space:\n${answer.choose.map((space) => `  ${space.id}  ${space.name} (${readersOf(space)})`).join("\n")}`);
  }
  const space = answer.use;
  const target = client.space(space.id);
  return await alone(stateFolder(computer), async () => {
    const past = Past.open(stateFolder(computer), { api: tools.api, placement: `space:${space.id}` });
    const settled = await settle(review(found, past), past, target, calls);
    if (!asJson) {
      printReview(settled);
      console.log(`\nInto: ${space.name === "" ? space.id : space.name} (${readersOf(space)})`);
    }
    // Asked again right before writing: somebody may have been let in while this was looking.
    const again = await findSpace(client, values.get("--space"), calls);
    if (!("use" in again) || again.use.id !== space.id || (values.get("--space") === undefined && again.use.readers !== space.readers)) throw tools.usage("Who can read the Space changed just now. Nothing was sent. Run the command again.");

    tools.beforeWriting();
    const { report, run, open } = await runImport(target, past, settled, decisions, { ...calls, signal: tools.signal, onProgress: tools.progress(settled.memories.length + settled.texts.length) });
    const waiting = settled.questions.filter((question) => decisions.answers[question.id] === undefined);
    if (asJson) console.log(JSON.stringify({ applied: true, space, report, ...(run === undefined ? {} : { run }), open, questions: waiting }, null, 2));
    else {
      console.log(`Imported: ${plural(report.written, "new", "new")}, ${plural(report.updated, "changed", "changed")}, ${plural(report.alreadyDone, "already there", "already there")}, ${plural(report.failed.length, "failed", "failed")}.`);
      if (open > 0) console.log(`${plural(open, "question is", "questions are")} open. Their memories were not imported; answer with --decisions.`);
      if (report.withheld.length > 0) console.log(`${plural(report.withheld.length, "memory looks", "memories look")} like a password together with the project's name, and ${report.withheld.length === 1 ? "was" : "were"} not sent.`);
      for (const failure of report.failed.slice(0, 10)) console.log(`  Failed: ${failure.message}`);
      if (report.stopped !== undefined) console.log(`Stopped early: ${report.stopped} Run the same command again to go on.`);
      if (report.interrupted === true) console.log("Interrupted. Run the same command again to go on.");
      if (report.written + report.updated > 0) console.log("Take it back: mirabase-migrate agents undo --apply");
    }
    if (report.interrupted === true) return 130;
    return report.failed.length > 0 || report.stopped !== undefined ? 1 : 0;
  }).catch(asUsage(tools));
}

/** What the person can do something about is said without a stack. */
const asUsage = (tools: CommandTools) => (error: unknown): never => {
  throw error instanceof CannotWriteError || error instanceof RunningError ? tools.usage(error.message) : error;
};

async function undo(computer: ScanOptions, values: ReadonlyMap<string, string>, switches: ReadonlySet<string>, tools: CommandTools): Promise<number> {
  if (switches.has("--count") || values.has("--decisions")) throw tools.usage(`Usage: ${UNDO_AGENTS_USAGE}`);
  const asJson = switches.has("--json");
  const past = pastOf(computer, tools.api, values.get("--space"));
  const last = past === undefined ? undefined : lastImport(past);
  if (past === undefined || last === undefined) {
    console.log(asJson ? JSON.stringify({ applied: false }, null, 2) : "There is no import of agent memories to take back.");
    return 0;
  }
  const space = past.destination.placement.replace(/^space:/u, "");
  if (!switches.has("--apply")) {
    if (asJson) console.log(JSON.stringify({ applied: false, space, ...last }, null, 2));
    else {
      console.log(`The import of ${last.started} into Space ${space} (${tools.origin}):`);
      console.log(`  ${plural(last.created, "item", "items")} would be removed (you can restore them), ${plural(last.changed, "item gets its", "items get their")} earlier text back.`);
      console.log("  What you changed since stays.\n\nNothing was changed. Add --apply to take it back.");
    }
    return 0;
  }
  const client = await tools.connect();
  const calls = { apiOrigin: tools.origin, ...(asJson ? {} : { onWait: (message: string) => process.stderr.write(`${message}\n`) }) };
  // To a key of somebody else everything would look as if it was gone already.
  await findSpace(client, space, calls).catch(asUsage(tools));
  tools.beforeWriting();
  const folder = stateFolder(computer);
  const report = await alone(folder, () => undoLast(Past.open(folder, past.destination), client.space(space), { ...calls, signal: tools.signal })).catch(asUsage(tools));
  if (asJson) console.log(JSON.stringify({ applied: true, space, report }, null, 2));
  else {
    console.log(`Taken back: ${plural(report.forgotten + report.deleted, "item", "items")} removed, ${plural(report.restored ?? 0, "item", "items")} with the earlier text, ${plural(report.keptPreexisting, "item", "items")} left as you have ${report.keptPreexisting === 1 ? "it" : "them"}, ${plural(report.failed.length, "failed", "failed")}.`);
    if (report.stopped !== undefined) console.log(`Stopped early: ${report.stopped} Run the same command again to go on.`);
  }
  if (tools.signal.aborted) return 130;
  return report.failed.length > 0 || report.stopped !== undefined ? 1 : 0;
}

/** The log of the Space that is named, or else of the one written to last. */
function pastOf(computer: ScanOptions, api: string, space: string | undefined): Past | undefined {
  const folder = stateFolder(computer);
  if (space !== undefined && space !== "default") return Past.open(folder, { api, placement: `space:${space}` });
  const startOf = (past: Past) => past.lastRun()?.s ?? "";
  return Past.found(folder, api).sort((a, b) => startOf(b).localeCompare(startOf(a)))[0];
}

function readersOf({ readers }: SpaceChoice): string {
  if (readers === undefined) return "it could not be checked who reads it";
  return readers === 1 ? "only you read it" : `${plural(readers, "member reads", "members read")} it`;
}

function readDecisions(file: string, tools: CommandTools): Decisions {
  let read: unknown;
  try {
    read = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw tools.usage(`${file} cannot be read as JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  const { leaveOut = [], names = {}, answers = {}, ...rest } = isObject(read) ? read : { leaveOut: null };
  const strings = (value: unknown): value is Record<string, string> => isObject(value) && !Array.isArray(value) && Object.values(value).every((one) => typeof one === "string");
  const good = Array.isArray(leaveOut) && leaveOut.every((one) => typeof one === "string") && strings(names) && strings(answers) && Object.values(answers).every((one) => ["a", "b", "both"].includes(one));
  if (!good || Object.keys(rest).length > 0) throw tools.usage(`${file} does not have the form of decisions. See mirabase-migrate agents --help.`);
  return { leaveOut, names, answers } as Decisions;
}

function table(agents: readonly AgentCount[]): void {
  const rows = [["Agent", "Files", "Found", "Duplicates"], ...agents.map((one) => [`${AGENT_NAMES[one.agent]}${one.complete ? "" : " (not everything could be read)"}`, String(one.files), String(one.found), String(one.found - one.afterMerge)])];
  const sum = (pick: (one: AgentCount) => number) => String(agents.reduce((total, one) => total + pick(one), 0));
  if (agents.length > 1) rows.push(["Together", sum((one) => one.files), sum((one) => one.found), sum((one) => one.found - one.afterMerge)]);
  const width = Math.max(...rows.map(([name = ""]) => name.length));
  for (const [name = "", ...numbers] of rows) console.log(`  ${name.padEnd(width)}${numbers.map((value) => value.padStart(12)).join("")}`);
}

/** Numbers for each agent, and nothing that names a file, a project or a memory. */
function printCounts(found: Scan, asJson: boolean): void {
  const agents = counts(found);
  if (asJson) console.log(JSON.stringify({ agents }, null, 2));
  else if (agents.length === 0) console.log("No agent on this computer has memories to import.");
  else table(agents);
}

function printReview(seen: Review): void {
  if (seen.agents.length === 0) return;
  table(seen.agents);
  const texts = seen.texts.length;
  const states = [...seen.memories, ...seen.texts];
  const count = (state: string) => states.filter((one) => one.state === state).length;
  console.log(`\n${plural(seen.memories.length, "memory", "memories")}${texts === 0 ? "" : ` and ${plural(texts, "longer text", "longer texts")} (kept as files)`}: ${String(count("new"))} new, ${String(count("changed"))} changed, ${String(count("known"))} already imported.`);
  const reasons = new Map<LeftOut["reason"], LeftOut[]>();
  for (const left of seen.leftOut) reasons.set(left.reason, [...(reasons.get(left.reason) ?? []), left]);
  if (reasons.size > 0) console.log("Left out:");
  for (const [reason, all] of reasons) {
    console.log(`  ${String(all.length)} ${REASONS[reason]}`);
    // Where, never what: the person can look for themselves.
    if (reason === "secret") for (const { origin, rule } of all.slice(0, 10)) console.log(`    ${origin.file}, line ${String(origin.line)}${rule === undefined ? "" : ` (${rule})`}`);
  }
  if (seen.questions.length > 0) console.log(`${plural(seen.questions.length, "question", "questions")}: which one holds?`);
  for (const question of seen.questions.slice(0, SHOWN_QUESTIONS)) printQuestion(question);
  if (seen.questions.length > SHOWN_QUESTIONS) console.log(`  ... and ${String(seen.questions.length - SHOWN_QUESTIONS)} more (--json lists all).`);
}

function printQuestion({ id, why, a, b }: Question): void {
  console.log(`  ${id}`);
  for (const [name, side] of [["a", a], ["b", b]] as const) {
    const origin = side.origins[0];
    const where = why === "changed_in_both" && name === "a" ? "in Mirabase" : origin === undefined ? "" : `${AGENT_NAMES[origin.agent]}, ${origin.file}`;
    const text = Array.from(side.text.replace(/\s+/gu, " "));
    console.log(`    ${name}: ${text.length === 0 ? "(changed; the new text was not found)" : `${text.slice(0, 160).join("")}${text.length > 160 ? "…" : ""}`}  [${where}]`);
  }
}
