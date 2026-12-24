/**
 * The contract between the import of a computer's agent memories and whatever shows it: the command line, a local page,
 * later an app. Everything here is plain JSON.
 */
export type AgentId =
  | "claude-code"
  | "codex"
  | "hermes"
  | "openclaw"
  | "qwen-code"
  | "gemini-cli"
  | "cursor"
  | "copilot"
  | "antigravity"
  | "opencode"
  | "cline"
  | "kiro"
  | "windsurf"
  | "goose";

/** Where a piece of text was found. */
export interface Origin {
  readonly agent: AgentId;
  /** The file, with the home folder shown as `~`. */
  readonly file: string;
  readonly line: number;
  /** When the file last changed. It says nothing about how old the statement is. */
  readonly date?: string;
}

export interface Memory {
  /** Stable while the words and the project stay the same. */
  readonly id: string;
  /** The project's id. Absent: it holds everywhere. A memory whose agent does not say has a project of its own kind, without a name. */
  readonly project?: string;
  /** The words, without the project's name in front. */
  readonly text: string;
  readonly kind: "preference" | "decision";
  /** At least one, unless the text is what Mirabase holds (`held`). */
  readonly origins: readonly Origin[];
  readonly state: "new" | "changed" | "known";
  /** The item of the import log it is written as. Carried along, not for showing. */
  readonly key?: string;
  /** The places in the agents' files that say it. Carried along, not for showing. */
  readonly pieces?: readonly string[];
  /** The heading it stands under. */
  readonly heading?: string;
  /**
   * Set by `settle` when the person changed the memory in Mirabase: the id of the one that holds there now. On the
   * side that is Mirabase's there may be no origin on this computer, and no text when it could not be found.
   */
  readonly held?: string;
}

/** Text that is not one short statement: kept as a file. */
export interface KeptText {
  readonly id: string;
  readonly project?: string;
  readonly name: string;
  readonly text: string;
  readonly origins: readonly Origin[];
  readonly state: "new" | "changed" | "known";
  readonly key?: string;
  readonly pieces?: readonly string[];
  /** Where it is in Mirabase, once it was imported. */
  readonly path?: string;
}

export interface Question {
  readonly id: string;
  /** `differs`: two sources disagree. `changed_in_both`: the file and the memory in Mirabase both changed; `a` is Mirabase's. */
  readonly why: "differs" | "changed_in_both";
  readonly a: Memory;
  readonly b: Memory;
}

export interface LeftOut {
  readonly reason:
    | "secret"
    | "index"
    | "copy"
    | "archive"
    | "persona"
    | "daily_note"
    | "import_line"
    | "unreadable"
    | "too_large"
    | "limit"
    | "link_outside"
    | "changed_in_mirabase";
  readonly origin: Origin;
  /** For a secret: what it looks like. Never any of the text. */
  readonly rule?: string;
}

export interface AgentCount {
  readonly agent: AgentId;
  /** Files read. */
  readonly files: number;
  /** Memories and kept texts found in them, before duplicates are merged. */
  readonly found: number;
  readonly afterMerge: number;
  /** False when a file could not be read or a limit was hit. */
  readonly complete: boolean;
}

export interface Project {
  readonly id: string;
  readonly agent: AgentId;
  /** What to call it. Empty when the agent does not say which project its notes belong to. */
  readonly name: string;
}

export interface Review {
  readonly agents: readonly AgentCount[];
  readonly projects: readonly Project[];
  readonly memories: readonly Memory[];
  readonly texts: readonly KeptText[];
  readonly questions: readonly Question[];
  /** Ids of memories that look alike and were all kept. For information only. */
  readonly alike: readonly (readonly string[])[];
  readonly leftOut: readonly LeftOut[];
}

export interface Decisions {
  /** Ids of memories, texts, projects or agents. */
  readonly leaveOut: readonly string[];
  /** Project id to the name to show for it. */
  readonly names: Readonly<Record<string, string>>;
  /** Question id to the side that holds. A question without an answer keeps both sides out. */
  readonly answers: Readonly<Record<string, "a" | "b" | "both">>;
}

export const NO_DECISIONS: Decisions = { leaveOut: [], names: {}, answers: {} };

export interface ScanOptions {
  readonly home: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly platform: NodeJS.Platform;
}
