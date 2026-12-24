import { execFile } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import { agentsCommand } from "../src/agents/command.js";
import { stateFolder } from "../src/agents/index.js";
import type { SpaceSource } from "../src/agents/space.js";
import type { ScanOptions } from "../src/agents/types.js";
import type { Target } from "../src/run.js";
import { engine } from "./agents-engine.js";
import { homeWith, put, removeFolders, snapshot } from "./agents-home.js";

afterEach(() => {
  removeFolders();
  vi.restoreAllMocks();
});

const files = {
  ".claude/CLAUDE.md": "- Reply in plain English\n- Requests time out after 30 seconds\n- The staging password: Tr0ub4dor&3xample",
  ".codex/AGENTS.md": "- reply in plain English.\n- Requests time out after 60 seconds",
};

describe("the command, as a program", () => {
  const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
  const run = (home: string, ...args: string[]) =>
    new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
      execFile(process.execPath, [cli, "agents", ...args], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: home, USERPROFILE: home }, timeout: 10_000 }, (error, stdout, stderr) => {
        resolve({ code: error === null ? 0 : typeof error.code === "number" ? error.code : 1, stdout, stderr });
      });
    });

  it("counts, and names no file, project or text", async () => {
    const { home } = homeWith(files);
    const before = snapshot(home);
    const { code, stdout } = await run(home, "--count");
    expect(code).toBe(0);
    expect(stdout).toBe(
      ["  Agent             Files       Found  Duplicates", "  Claude Code           1           2           0", "  Codex                 1           2           1", "  Together              2           4           1", ""].join("\n"),
    );
    expect(JSON.parse((await run(home, "--count", "--json")).stdout)).toEqual({
      agents: [
        { agent: "claude-code", files: 1, found: 2, afterMerge: 2, complete: true },
        { agent: "codex", files: 1, found: 2, afterMerge: 1, complete: true },
      ],
    });
    expect(snapshot(home)).toEqual(before);
  });

  it("only looks without --apply, and needs no key", async () => {
    const { home } = homeWith(files);
    const before = snapshot(home);
    const { code, stdout } = await run(home);
    expect(code).toBe(0);
    expect(stdout).toContain("3 memories: 3 new, 0 changed, 0 already imported.");
    expect(stdout).toContain("~/.claude/CLAUDE.md, line 3");
    expect(stdout).toContain("a: Requests time out after 30 seconds  [Claude Code, ~/.claude/CLAUDE.md]");
    expect(stdout).toContain("Nothing was sent. Add --apply to import.");
    expect(stdout).not.toContain("Tr0ub4dor");
    const json = await run(home, "--json");
    expect(JSON.parse(json.stdout).review.questions).toHaveLength(1);
    expect(json.stdout).not.toContain("Tr0ub4dor");
    expect(snapshot(home)).toEqual(before);
  });

  it("says so when there is nothing, and refuses what it does not know", async () => {
    const { home } = homeWith({});
    expect((await run(home)).stdout).toContain("No agent on this computer has memories to import.");
    expect((await run(home, "--apply")).code).toBe(0);
    expect((await run(home, "undo")).stdout).toContain("There is no import");
    expect(await run(home, "--owner", "x")).toMatchObject({ code: 2, stderr: expect.stringContaining("--owner does not apply to agents") });
    expect((await run(home, "--count", "--apply")).code).toBe(2);
    expect((await run(home, "somewhere")).code).toBe(2);
    const help = await run(home, "--help");
    expect(help).toMatchObject({ code: 0, stdout: expect.stringContaining("--decisions") });
    const withFiles = homeWith(files);
    expect(await run(withFiles.home, "--apply")).toMatchObject({ code: 2, stderr: expect.stringContaining("MIRABASE_API_KEY") });
    expect(existsSync(stateFolder(withFiles))).toBe(false);
  });
});

describe("the command with a Mirabase behind it", () => {
  function setUp(computer: ScanOptions, members: number[] = [1], mine = "col_me") {
    const mirabase = engine();
    let looked = 0;
    const source: SpaceSource = {
      whoami: async () => ({ principal: { kind: "human" }, effective_capabilities: ["knowledge:read", "knowledge:write", "memory:confirm"] }),
      spaces: {
        list: async function* () {
          yield { id: "col_team", name: "Team", is_default: false, access_role: "owner" };
          yield { id: mine, name: "Me", is_default: true, access_role: "owner" };
        },
        members: {
          list: async function* ({ space }) {
            const count = space === "col_team" ? 3 : (members[Math.min(looked, members.length - 1)] ?? 1);
            if (space === mine) looked += 1;
            for (let index = 0; index < count; index += 1) yield {};
          },
        },
      },
    };
    const pinned: string[] = [];
    const target = { ...mirabase.target, ...source, space: (id: string) => (pinned.push(id), mirabase.target) } as Target & SpaceSource;
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((line: string) => void lines.push(line));
    const run = async (positional: string[], switches: string[], values: Record<string, string> = {}) => {
      lines.length = 0;
      const code = await agentsCommand(
        { positional, switches: new Set(switches), values: new Map(Object.entries(values)) },
        {
          api: "https://mirabase.test",
          origin: "https://mirabase.test",
          usage: (message) => new Error(message),
          connect: async () => target,
          beforeWriting: () => undefined,
          progress: () => () => undefined,
          signal: new AbortController().signal,
          computer,
        },
      );
      return { code, text: lines.join("\n") };
    };
    return { mirabase, run, pinned };
  }

  it("imports into the person's own Space, is quiet the second time, and takes it back", async () => {
    const computer = homeWith(files);
    const { mirabase, run, pinned } = setUp(computer);
    const first = await run([], ["--apply"]);
    expect(first.code).toBe(0);
    expect(first.text).toContain("Into: Me (only you read it)");
    expect(first.text).toContain("Imported: 1 new, 0 changed, 0 already there, 0 failed.");
    expect(first.text).toContain("1 question is open.");
    expect(new Set(pinned)).toEqual(new Set(["col_me"]));
    expect(mirabase.current()).toEqual(["Reply in plain English"]);

    // Without a key the last import is still known.
    const look = JSON.parse((await run([], ["--json"])).text);
    expect(look.review.memories.map((memory: { state: string }) => memory.state).sort()).toEqual(["known", "new", "new"]);
    const decisions = join(computer.home, "decisions.json");
    writeFileSync(decisions, JSON.stringify({ answers: { [look.review.questions[0].id]: "b" } }));
    expect((await run([], ["--apply"], { "--decisions": decisions })).text).toContain("Imported: 1 new, 0 changed, 1 already there");
    expect(mirabase.current()).toEqual(["Reply in plain English", "Requests time out after 60 seconds"]);

    expect((await run(["undo"], [])).text).toContain("1 item would be removed");
    expect((await run(["undo"], ["--apply"])).text).toContain("Taken back: 1 item removed");
    expect(mirabase.current()).toEqual(["Reply in plain English"]);
  });

  it("does not send private memories where others read them, unless that Space is named", async () => {
    const { mirabase, run } = setUp(homeWith(files), [2]);
    await expect(run([], ["--apply"])).rejects.toThrow(/no Space is yours alone[\s\S]*col_team {2}Team \(3 members read it\)[\s\S]*col_me {2}Me \(2 members read it\)/u);
    expect(mirabase.current()).toEqual([]);
    expect((await run([], ["--apply"], { "--space": "col_team" })).text).toContain("Into: Team (3 members read it)");
  });

  it("stops when somebody joined the Space while it was looking", async () => {
    const computer = homeWith(files);
    const { mirabase, run } = setUp(computer, [1, 2]);
    await expect(run([], ["--apply"])).rejects.toThrow("Nothing was sent");
    expect(mirabase.calls).toEqual([]);
    expect(existsSync(stateFolder(computer))).toBe(false);
  });

  it("takes nothing back with a key that does not reach the Space, and says so", async () => {
    const computer = homeWith(files);
    const first = setUp(computer);
    await first.run([], ["--apply"]);
    // Another account: Mirabase answers 404 for everything of the first one.
    const other = setUp(computer, [1], "col_other");
    await expect(other.run(["undo"], ["--apply"])).rejects.toThrow("This key does not reach the Space col_me");
    expect((await first.run(["undo"], ["--apply"])).code).toBe(0);
    expect(first.mirabase.current()).toEqual([]);
  });

  it("does not run twice at once", async () => {
    const computer = homeWith(files);
    const { mirabase, run } = setUp(computer);
    let second: Promise<unknown> | undefined;
    mirabase.lose((method) => {
      if (method === "memories.create") second ??= run([], ["--apply"]).catch((error: unknown) => error);
      return second as Promise<void> | undefined;
    });
    await run([], ["--apply"]);
    expect(await second).toMatchObject({ message: expect.stringContaining("Another import is running") });
    mirabase.lose(undefined);
    expect((await run([], ["--apply"])).text).toContain("0 new");
    // What a killed one left behind does not stop the next.
    writeFileSync(join(stateFolder(computer), "running"), "999999999");
    expect((await run(["undo"], ["--apply"])).text).toContain("Taken back: 1 item removed");
    expect(existsSync(join(stateFolder(computer), "running"))).toBe(false);
  });

  it("refuses decisions it cannot read", async () => {
    const computer = homeWith(files);
    const { run } = setUp(computer);
    for (const [name, text] of Object.entries({ "a.json": "{", "b.json": '{"answers":{"q_1":"c"}}', "c.json": '{"leaveout":[]}', "d.json": "[]" })) {
      put(computer.home, { [name]: text });
      await expect(run([], [], { "--decisions": join(computer.home, name) })).rejects.toThrow(name);
    }
  });
});
