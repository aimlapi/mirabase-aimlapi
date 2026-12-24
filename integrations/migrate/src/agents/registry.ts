/**
 * Where each agent keeps what it remembers. This is an allow-list: a path that no place here names is never opened.
 * The paths come from each agent's documentation or source code. Agents whose files could not be confirmed (Grok Build,
 * Trae, the old Windsurf memories, Continue's global rules) are not here.
 */
import { join } from "node:path";

import type { AgentId, LeftOut, ScanOptions } from "./types.js";

/** How a file is cut: one memory, a list, a list whose entries end at `§`, or Goose's entries between blank lines. */
export type Cut = "one" | "list" | "section_sign" | "goose";

/** Which project a file's memories belong to. */
export type Scope =
  /** They hold everywhere. */
  | "everywhere"
  /** The agent does not say. */
  | "unknown"
  /** The folder that `*` stands for is the project's path, every symbol turned into `-`. */
  | "encoded_path"
  /** The folder that `*` stands for names the project in the agent's own way. */
  | "own_name";

export interface Place {
  /** The folder, below the agent's own. `*` stands for one folder of any name. */
  readonly folder: readonly string[];
  /** Exact file names: the first that exists is read, the others are not. Or a pattern for the names in the folder. */
  readonly files: readonly string[] | RegExp;
  /** Also folders below. Only for a pattern. */
  readonly deep?: boolean;
  readonly cut: Cut;
  readonly scope: Scope;
  /** Rules a person wrote, rather than notes an agent took. */
  readonly rules?: boolean;
  /** Files of the folder that are counted and not opened, by their path below it. */
  readonly skip?: readonly (readonly [RegExp, LeftOut["reason"]])[];
}

export interface Agent {
  readonly id: AgentId;
  readonly name: string;
  /** The agent's own folder, or several when it uses more than one. */
  readonly roots: (options: ScanOptions) => readonly { readonly root: string; readonly places: readonly Place[] }[];
}

const MARKDOWN = /\.md$/iu;
/** The folder a variable names. An empty or relative one is none: it would mean the folder the command was started in. */
export const folderIn = (env: ScanOptions["env"], variable: string): string | undefined => {
  const value = env[variable]?.trim();
  return value !== undefined && /^(?:[/\\]|[A-Za-z]:[/\\])/u.test(value) ? value : undefined;
};
const moved = ({ env, home }: ScanOptions, variable: string, folder: string): string => folderIn(env, variable) ?? join(home, folder);
const at = (root: string, places: readonly Place[]) => [{ root, places }];

/** VS Code's folder for what belongs to the user. */
function vscodeUser({ home, env, platform }: ScanOptions): string {
  if (platform === "darwin") return join(home, "Library", "Application Support", "Code", "User");
  if (platform === "win32") return join(folderIn(env, "APPDATA") ?? join(home, "AppData", "Roaming"), "Code", "User");
  return join(configHome({ home, env }), "Code", "User");
}

const configHome = ({ home, env }: Pick<ScanOptions, "home" | "env">): string => folderIn(env, "XDG_CONFIG_HOME") ?? join(home, ".config");

export const AGENTS: readonly Agent[] = [
  {
    id: "claude-code",
    name: "Claude Code",
    roots: (options) =>
      at(moved(options, "CLAUDE_CONFIG_DIR", ".claude"), [
        { folder: ["projects", "*", "memory"], files: MARKDOWN, deep: true, cut: "one", scope: "encoded_path", skip: [[/^MEMORY\.md$/iu, "index"]] },
        { folder: ["agent-memory", "*"], files: ["MEMORY.md"], cut: "list", scope: "unknown" },
        { folder: [], files: ["CLAUDE.md"], cut: "list", scope: "everywhere", rules: true },
        { folder: ["rules"], files: MARKDOWN, deep: true, cut: "list", scope: "everywhere", rules: true },
      ]),
  },
  {
    id: "codex",
    name: "Codex",
    roots: (options) =>
      at(moved(options, "CODEX_HOME", ".codex"), [
        { folder: ["memories"], files: ["MEMORY.md"], cut: "list", scope: "unknown" },
        ...["memories", "memories_v2"].flatMap((folder): Place[] => [
          { folder: [folder, "extensions", "ad_hoc", "notes"], files: MARKDOWN, cut: "one", scope: "unknown" },
          { folder: [folder, "extensions", "external_agent_import"], files: MARKDOWN, deep: true, cut: "one", scope: "unknown", skip: [[/^/u, "copy"]] },
        ]),
        { folder: [], files: ["AGENTS.override.md", "AGENTS.md"], cut: "list", scope: "everywhere", rules: true },
      ]),
  },
  {
    id: "cursor",
    name: "Cursor",
    roots: ({ home }) =>
      at(join(home, ".cursor"), [
        { folder: ["rules"], files: /\.mdc?$/iu, deep: true, cut: "list", scope: "everywhere", rules: true },
        { folder: [], files: ["AGENTS.md"], cut: "list", scope: "everywhere", rules: true },
      ]),
  },
  {
    id: "gemini-cli",
    name: "Gemini CLI",
    roots: ({ home }) =>
      at(join(home, ".gemini"), [
        { folder: ["tmp", "*", "memory"], files: MARKDOWN, cut: "list", scope: "own_name" },
        { folder: [], files: ["GEMINI.md"], cut: "list", scope: "everywhere", rules: true },
      ]),
  },
  {
    id: "hermes",
    name: "Hermes",
    roots: ({ home }) => {
      const memories = (folder: readonly string[]): Place[] => [
        { folder, files: ["MEMORY.md"], cut: "section_sign", scope: "unknown" },
        { folder, files: ["USER.md"], cut: "section_sign", scope: "everywhere", rules: true },
      ];
      return at(join(home, ".hermes"), [
        ...memories(["memories"]),
        ...memories(["profiles", "*", "memories"]),
        { folder: [], files: /^SOUL\.md$/iu, cut: "one", scope: "everywhere", skip: [[/^/u, "persona"]] },
      ]);
    },
  },
  {
    id: "copilot",
    name: "GitHub Copilot",
    roots: (options) => [
      {
        root: moved(options, "COPILOT_HOME", ".copilot"),
        places: [
          { folder: [], files: ["copilot-instructions.md"], cut: "list", scope: "everywhere", rules: true },
          { folder: ["instructions"], files: /\.instructions\.md$/iu, deep: true, cut: "list", scope: "everywhere", rules: true },
        ],
      },
      {
        root: vscodeUser(options),
        places: [
          { folder: ["globalStorage", "github.copilot-chat", "memory-tool", "memories"], files: MARKDOWN, cut: "list", scope: "everywhere" },
          { folder: ["workspaceStorage", "*", "github.copilot-chat", "memory-tool", "memories", "repo"], files: MARKDOWN, deep: true, cut: "list", scope: "own_name" },
        ],
      },
    ],
  },
  {
    id: "openclaw",
    name: "OpenClaw",
    roots: (options) =>
      at(moved(options, "OPENCLAW_CONFIG_DIR", ".openclaw"), [
        { folder: ["workspace"], files: ["MEMORY.md"], cut: "list", scope: "unknown" },
        { folder: ["workspace"], files: ["USER.md"], cut: "list", scope: "everywhere", rules: true },
        { folder: ["workspace"], files: ["AGENTS.md"], cut: "list", scope: "everywhere", rules: true },
        { folder: ["workspace"], files: /^(?:SOUL|IDENTITY)\.md$/iu, cut: "one", scope: "everywhere", skip: [[/^/u, "persona"]] },
        { folder: ["workspace", "memory"], files: /^\d{4}-\d{2}-\d{2}.*\.md$/iu, cut: "one", scope: "unknown", skip: [[/^/u, "daily_note"]] },
        { folder: ["workspace", "memory", "imports"], files: MARKDOWN, deep: true, cut: "one", scope: "unknown", skip: [[/^/u, "copy"]] },
      ]),
  },
  {
    id: "qwen-code",
    name: "Qwen Code",
    roots: ({ home }) => {
      const skip: Place["skip"] = [
        [/(?:^|\/)archive\//iu, "archive"],
        [/(?:^|\/)imported\//iu, "copy"],
        [/(?:^|\/)MEMORY\.md$/iu, "index"],
      ];
      return at(join(home, ".qwen"), [
        { folder: ["memories"], files: MARKDOWN, deep: true, cut: "one", scope: "everywhere", skip },
        { folder: ["projects", "*", "memory"], files: MARKDOWN, deep: true, cut: "one", scope: "encoded_path", skip },
        { folder: [], files: ["QWEN.md"], cut: "list", scope: "everywhere", rules: true },
      ]);
    },
  },
  {
    id: "antigravity",
    name: "Antigravity",
    roots: ({ home }) =>
      // Its other file, `GEMINI.md`, is shared with Gemini CLI: one file, two agents.
      at(join(home, ".gemini"), [
        ...["AGENTS.md", "GEMINI.md"].flatMap((file): Place[] => [
          { folder: [], files: [file], cut: "list", scope: "everywhere", rules: true },
          { folder: ["config"], files: [file], cut: "list", scope: "everywhere", rules: true },
        ]),
        { folder: ["config", "rules"], files: MARKDOWN, cut: "list", scope: "everywhere", rules: true },
      ]),
  },
  {
    id: "goose",
    name: "Goose",
    roots: (options) => (options.platform === "win32" ? [] : at(join(configHome(options), "goose", "memory"), [{ folder: [], files: /\.txt$/iu, cut: "goose", scope: "everywhere" }])),
  },
  {
    id: "opencode",
    name: "opencode",
    roots: (options) => at(join(configHome(options), "opencode"), [{ folder: [], files: ["AGENTS.md"], cut: "list", scope: "everywhere", rules: true }]),
  },
  {
    id: "cline",
    name: "Cline",
    roots: ({ home }) => {
      const rules: Place = { folder: [], files: MARKDOWN, deep: true, cut: "list", scope: "everywhere", rules: true };
      return [
        { root: join(home, "Documents", "Cline", "Rules"), places: [rules] },
        { root: join(home, "Cline", "Rules"), places: [rules] },
        { root: join(home, ".cline", "rules"), places: [rules] },
        { root: join(home, ".agents"), places: [{ ...rules, files: ["AGENTS.md"] }] },
      ];
    },
  },
  {
    id: "kiro",
    name: "Kiro",
    roots: ({ home }) => at(join(home, ".kiro", "steering"), [{ folder: [], files: MARKDOWN, cut: "list", scope: "everywhere", rules: true }]),
  },
  {
    id: "windsurf",
    name: "Windsurf (Devin Desktop)",
    roots: ({ home }) =>
      at(join(home, ".devin"), [
        { folder: [], files: ["global_rules.md"], cut: "list", scope: "everywhere", rules: true },
        { folder: ["rules"], files: MARKDOWN, cut: "list", scope: "everywhere", rules: true },
      ]),
  },
];

export const AGENT_NAMES = Object.fromEntries(AGENTS.map((agent) => [agent.id, agent.name])) as Record<AgentId, string>;

/**
 * Names that are never opened, wherever a link leads. The allow-list already keeps to Markdown and Goose's `.txt`; this
 * stops a link, or a file in a listed folder, whose name says that it holds a login.
 */
const NEVER = /^(?:\.env.*|\.?credentials?|auth|.*oauth.*|(?:access|api|auth|session)?[-_ ]?(?:tokens?|keys?)|cookies?|secrets?|passwords?|id_(?:rsa|dsa|ecdsa|ed25519).*)(?:\.[a-z]+)?$/iu;
/** One word in front says whose login it is (`aws-credentials`). `no_secrets` is a rule, and what it says is still checked. */
const NEVER_ENDS = /^(?!(?:no|never|feedback|rules?|avoid|hide|rotate|protect|handling)[-_. ])[a-z0-9]+[-_. ](?:credentials?|passwords?|passwd|secrets?)(?:\.[a-z]+)?$|^(?![不别勿禁])\p{Script=Han}{0,4}(?:密码|口令|密钥|凭证)(?:\.[a-z]+)?$/iu;
const NEVER_FOLDER = /^(?:\.ssh|\.gnupg|\.aws|\.kube|\.docker|credentials|secrets|keychains)$/iu;

export function neverOpen(path: string): boolean {
  const parts = path.split(/[/\\]/u);
  const name = parts.pop() ?? "";
  return NEVER.test(name) || NEVER_ENDS.test(name) || !/\.(?:mdc?|txt)$/iu.test(name) || parts.some((part) => NEVER_FOLDER.test(part));
}
