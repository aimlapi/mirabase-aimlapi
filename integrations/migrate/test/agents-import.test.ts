import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { type Decisions, findSpace, lastImport, NO_DECISIONS, Past, type Review, review, runImport, type ScanOptions, scan, settle, type SpaceSource, stateFolder, undoLast } from "../src/agents/index.js";
import { apiError, engine } from "./agents-engine.js";
import { encoded, homeWith, put, removeFolders, snapshot } from "./agents-home.js";

afterEach(removeFolders);

const quick = { sleep: async () => undefined };
const memory = (options: ScanOptions, project: string, name: string) => `.claude/projects/${encoded(`${options.home}/${project}`)}/memory/${name}.md`;

/** One computer and one Mirabase, with a clock that moves an hour with every step. */
function world(files: Record<string, string> = {}) {
  const options = homeWith(files);
  let hour = 0;
  const clock = () => new Date(Date.UTC(2026, 11, 1, hour));
  const mirabase = engine(clock);
  const open = () => Past.open(stateFolder(options), { api: "https://mirabase.test", placement: "space:col_1" });
  const look = async (): Promise<Review> => settle(review(await scan(options), open()), open(), mirabase.target, quick);
  return {
    options,
    mirabase,
    open,
    look,
    put: (more: Record<string, string>) => put(options.home, more),
    async run(decide: Partial<Decisions> | ((found: Review) => Partial<Decisions>) = {}, more: Parameters<typeof runImport>[4] = {}) {
      hour += 1;
      const found = await look();
      const past = open();
      mirabase.calls.length = 0;
      const result = await runImport(mirabase.target, past, found, { ...NO_DECISIONS, ...(typeof decide === "function" ? decide(found) : decide) }, { ...quick, now: clock, ...more });
      return { ...result, found, calls: [...mirabase.calls] };
    },
    async undo(more: Parameters<typeof undoLast>[2] = {}) {
      hour += 1;
      return undoLast(open(), mirabase.target, { ...quick, ...more });
    },
  };
}

describe("importing", () => {
  it("writes each memory once, says which project it is of, and where it came from", async () => {
    const at = world({ ".claude/CLAUDE.md": "- Reply in plain English", ".codex/AGENTS.md": "## Style\n- **Reply in plain English.**\n- Two spaces, no tabs" });
    at.put({ [memory(at.options, "lamplight", "pnpm")]: "Use pnpm, not npm.", [memory(at.options, "orchard", "pnpm")]: "Use pnpm, not npm.", ".codex/memories/extensions/ad_hoc/notes/release.md": "1. Build\n2. Tag\n3. Publish" });
    const before = snapshot(at.options.home);
    const { report, run, open } = await at.run();
    expect(report).toMatchObject({ written: 5, updated: 0, failed: [] });
    expect(open).toBe(0);
    expect(at.mirabase.current()).toEqual(["Reply in plain English", "Two spaces, no tabs", "lamplight: Use pnpm, not npm.", "orchard: Use pnpm, not npm."]);
    expect(at.mirabase.byText("Reply in plain English").metadata).toEqual({ imported_from: "agents", source_agent: ["Claude Code", "Codex"], source_updated_at: expect.any(String), import_id: run });
    expect(at.mirabase.byText("Two spaces, no tabs").metadata).toMatchObject({ source_heading: "Style" });
    expect(at.mirabase.byText("lamplight: Use pnpm, not npm.").metadata).toMatchObject({ source_project: "lamplight" });
    expect(at.mirabase.files.map((file) => [file.path, file.options])).toEqual([[expect.stringMatching(/^\/imports\/agents\/codex\/no-project\/release-[0-9a-f]{8}\.md$/u), expect.objectContaining({ memoryExclude: true })]]);
    // The agents' own files are as they were; only the state folder is new.
    rmSync(join(at.options.home, ".local"), { recursive: true });
    expect(snapshot(at.options.home)).toEqual(before);
  });

  it("keeps its log in the state folder, for this user only, and without any text", async () => {
    const at = world({ ".claude/CLAUDE.md": "- Reply in English with a smile", ".codex/memories/extensions/ad_hoc/notes/x.md": "1. Build\n2. Tag" });
    expect(existsSync(stateFolder(at.options))).toBe(false);
    await at.look();
    expect(existsSync(stateFolder(at.options))).toBe(false);
    await at.run({}, {});
    const [name] = readdirSync(stateFolder(at.options));
    const file = join(stateFolder(at.options), name as string);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, "utf8")).not.toMatch(/smile|Build/u);
    expect(stateFolder({ home: "/h", env: { XDG_STATE_HOME: "/s" }, platform: "linux" })).toBe("/s/mirabase/import");
    expect(stateFolder({ home: "/h", env: { LOCALAPPDATA: "/l" }, platform: "win32" })).toBe("/l/mirabase/import");
  });

  it("gives a project the name the person chose, and remembers it", async () => {
    const at = world();
    at.put({ [memory(at.options, "work/lamplight", "pnpm")]: "Use pnpm, not npm." });
    await at.run((found) => ({ names: { [found.projects[0]?.id as string]: "Lamplight" } }));
    expect(at.mirabase.current()).toEqual(["Lamplight: Use pnpm, not npm."]);
    at.put({ [memory(at.options, "work/lamplight", "port")]: "The dev server listens on port 5180." });
    await at.run();
    expect(at.mirabase.current()).toEqual(["Lamplight: The dev server listens on port 5180.", "Lamplight: Use pnpm, not npm."]);
  });

  it("does not make a second memory of one that is there already", async () => {
    const at = world({ ".claude/CLAUDE.md": "- Reply in English" });
    at.mirabase.person.add("Reply in English");
    await at.run();
    expect(at.mirabase.current()).toEqual(["Reply in English"]);
    expect(at.mirabase.byText("Reply in English").metadata).toBeUndefined();
    await at.undo();
    expect(at.mirabase.current()).toEqual(["Reply in English"]);
  });

  it("writes the same words of two groups once, and then knows both", async () => {
    const at = world({ ".claude/CLAUDE.md": "- Backups run at two", ".hermes/memories/MEMORY.md": "Backups run at two" });
    expect((await at.run()).report.written).toBe(1);
    const again = await at.run();
    expect(again.found.memories.map((one) => one.state)).toEqual(["known", "known"]);
    expect(again.calls).toEqual([]);
  });
});

describe("questions", () => {
  const files = { ".claude/CLAUDE.md": "- Requests time out after 30 seconds\n- Be kind to reviewers", ".codex/AGENTS.md": "- Requests time out after 60 seconds" };

  it("leaves both sides out until there is an answer", async () => {
    const at = world(files);
    const first = await at.run();
    expect(first.open).toBe(1);
    expect(at.mirabase.current()).toEqual(["Be kind to reviewers"]);
    const second = await at.run();
    expect(second.open).toBe(1);
    expect(second.calls).toEqual([]);
  });

  it.each([
    ["a", ["Requests time out after 30 seconds"]],
    ["b", ["Requests time out after 60 seconds"]],
    ["both", ["Requests time out after 30 seconds", "Requests time out after 60 seconds"]],
  ] as const)("imports what was chosen: %s", async (answer, expected) => {
    const at = world(files);
    const decide = (found: Review) => ({ answers: Object.fromEntries(found.questions.map((question) => [question.id, answer])) });
    await at.run(decide);
    expect(at.mirabase.current()).toEqual(["Be kind to reviewers", ...expected]);
    const again = await at.run();
    expect(again.open).toBe(0);
    expect(again.calls).toEqual([]);
  });

  it("replaces what Mirabase holds when the new one is chosen", async () => {
    const at = world({ ".claude/CLAUDE.md": "- Requests time out after 30 seconds" });
    await at.run();
    at.put({ ".codex/AGENTS.md": "- Requests time out after 60 seconds" });
    const { report } = await at.run((found) => ({ answers: { [found.questions[0]?.id as string]: "b" } }));
    expect(report).toMatchObject({ written: 0, updated: 1 });
    expect(at.mirabase.current()).toEqual(["Requests time out after 60 seconds"]);
    expect((await at.run()).open).toBe(0);
    expect(at.mirabase.current()).toEqual(["Requests time out after 60 seconds"]);
  });

  it("does not take a list for a contradiction", async () => {
    const at = world({ ".claude/rules/a.md": "- Port 3001 is for the api", ".claude/rules/b.md": "- Port 3002 is for the api", ".claude/rules/c.md": "- Port 3003 is for the api", ".codex/AGENTS.md": "- Port 3004 is for the api" });
    expect((await at.look()).questions).toEqual([]);
  });
});

describe("running it again", () => {
  it("sends nothing when nothing changed", async () => {
    const at = world({ ".claude/CLAUDE.md": "- Reply in English\n- Be kind", ".codex/memories/extensions/ad_hoc/notes/x.md": "1. Build\n2. Tag" });
    await at.run();
    const log = readFileSync(at.open().file, "utf8");
    const again = await at.run();
    expect(again.calls).toEqual([]);
    expect(again.run).toBeUndefined();
    expect(again.report).toMatchObject({ written: 0, updated: 0, alreadyDone: 3 });
    expect(readFileSync(at.open().file, "utf8")).toBe(log);
  });

  it("notes a new source of known words, and writes nothing", async () => {
    const at = world({ ".claude/CLAUDE.md": "- Reply in English" });
    await at.run();
    at.put({ ".codex/AGENTS.md": "- reply in English." });
    expect((await at.run()).calls).toEqual([]);
    expect(at.mirabase.current()).toEqual(["Reply in English"]);
  });

  it("writes new words", async () => {
    const at = world({ ".claude/CLAUDE.md": "- Reply in English" });
    await at.run();
    at.put({ ".claude/CLAUDE.md": "- Reply in English\n- Be kind" });
    expect((await at.run()).report.written).toBe(1);
    expect(at.mirabase.current()).toEqual(["Be kind", "Reply in English"]);
  });

  it("corrects a memory whose file changed", async () => {
    const at = world();
    const file = memory(at.options, "lamplight", "port");
    at.put({ [file]: "The dev server listens on port 5180." });
    await at.run();
    const { id } = at.mirabase.byText("lamplight: The dev server listens on port 5180.");
    at.put({ [file]: "The dev server listens on port 5181, since the move." });
    const { report } = await at.run();
    expect(report).toMatchObject({ written: 0, updated: 1 });
    expect(at.mirabase.current()).toEqual(["lamplight: The dev server listens on port 5181, since the move."]);
    expect(at.mirabase.byText("lamplight: The dev server listens on port 5181, since the move.").supersedes).toBe(id);
    expect((await at.run()).calls).toEqual([]);
    // And back again: a change like any other.
    at.put({ [file]: "The dev server listens on port 5180." });
    await at.run();
    expect(at.mirabase.current()).toEqual(["lamplight: The dev server listens on port 5180."]);
  });

  it("asks when the file and the memory in Mirabase both changed", async () => {
    const at = world();
    const file = memory(at.options, "lamplight", "port");
    at.put({ [file]: "The dev server listens on port 5180." });
    await at.run();
    const old = at.mirabase.byText("lamplight: The dev server listens on port 5180.");
    const middle = at.mirabase.person.correct(old.id, "lamplight: The dev server listens on port 6000.");
    at.mirabase.person.correct(middle.id, "lamplight: The dev server listens on port 7000.");
    // Only the person changed it: nothing to ask.
    expect((await at.look()).questions).toEqual([]);
    at.put({ [file]: "The dev server listens on port 5181." });
    const found = await at.look();
    expect(found.questions).toMatchObject([{ why: "changed_in_both", a: { text: "The dev server listens on port 7000.", origins: [] }, b: { text: "The dev server listens on port 5181." } }]);
    await at.run();
    expect(at.mirabase.current()).toEqual(["lamplight: The dev server listens on port 7000."]);

    const id = found.questions[0]?.id as string;
    await at.run({ answers: { [id]: "b" } });
    expect(at.mirabase.current()).toEqual(["lamplight: The dev server listens on port 5181."]);
    await at.undo();
    expect(at.mirabase.current()).toEqual(["lamplight: The dev server listens on port 7000."]);
    await at.run({ answers: { [id]: "a" } });
    expect(at.mirabase.current()).toEqual(["lamplight: The dev server listens on port 7000."]);
    expect((await at.look()).questions).toEqual([]);
  });

  it("asks nothing when the person made the same change, and leaves it theirs", async () => {
    const at = world();
    const file = memory(at.options, "lamplight", "port");
    at.put({ [file]: "The dev server listens on port 5180." });
    await at.run();
    at.mirabase.person.correct(at.mirabase.byText("lamplight: The dev server listens on port 5180.").id, "lamplight: The dev server listens on port 5181.");
    at.put({ [file]: "The dev server listens on port 5181." });
    const { report, open } = await at.run();
    expect([report.written, report.updated, open]).toEqual([0, 0, 0]);
    await at.undo();
    expect(at.mirabase.current()).toEqual(["lamplight: The dev server listens on port 5181."]);
  });

  it("does not bring back what was forgotten", async () => {
    const at = world({ ".claude/CLAUDE.md": "- Reply in English" });
    const file = memory(at.options, "lamplight", "port");
    at.put({ [file]: "The dev server listens on port 5180." });
    await at.run();
    for (const one of at.mirabase.memories.slice()) at.mirabase.person.forget(one.id);
    at.put({ ".codex/AGENTS.md": "- Reply in English", [file]: "The dev server listens on port 5181." });
    const again = await at.run();
    expect(again.calls).toEqual([]);
    expect(at.mirabase.current()).toEqual([]);
  });

  it("asks when another source still says the old thing", async () => {
    const at = world();
    const file = memory(at.options, "lamplight", "port");
    at.put({ [file]: "The dev server listens on port 5180.", [`.qwen/projects/${encoded(`${at.options.home}/lamplight`)}/memory/port.md`]: "The dev server listens on port 5180." });
    await at.run();
    at.put({ [file]: "The dev server moved, and it is on port 5181 now." });
    const { found, open } = await at.run();
    expect(open).toBe(1);
    expect(found.questions).toMatchObject([{ why: "differs", a: { state: "known" }, b: { state: "new" } }]);
    expect(at.mirabase.current()).toEqual(["lamplight: The dev server listens on port 5180."]);
    await at.run({ answers: { [found.questions[0]?.id as string]: "b" } });
    expect(at.mirabase.current()).toEqual(["lamplight: The dev server moved, and it is on port 5181 now."]);
  });

  it("keeps out what was left out, until its words change", async () => {
    const at = world({ ".claude/CLAUDE.md": "- Reply in English\n- Be kind", ".codex/AGENTS.md": "- Use tabs", ".codex/memories/extensions/ad_hoc/notes/x.md": "1. Build\n2. Tag" });
    await at.run((found) => ({ leaveOut: ["codex", found.memories.find((one) => one.text === "Be kind")?.id as string] }));
    expect(at.mirabase.current()).toEqual(["Reply in English"]);
    expect(at.mirabase.files).toEqual([]);
    expect((await at.run()).calls).toEqual([]);
    at.put({ ".claude/CLAUDE.md": "- Reply in English\n- Be kind to everyone" });
    await at.run();
    expect(at.mirabase.current()).toEqual(["Be kind to everyone", "Reply in English"]);
  });

  it("keeps a memory whose file is gone", async () => {
    const at = world({ ".claude/CLAUDE.md": "- Reply in English" });
    await at.run();
    rmSync(join(at.options.home, ".claude"), { recursive: true });
    expect((await at.run()).calls).toEqual([]);
    expect(at.mirabase.current()).toEqual(["Reply in English"]);
  });

  it("writes a new version of a kept text, unless the person changed it", async () => {
    const note = ".codex/memories/extensions/ad_hoc/notes/x.md";
    const at = world({ [note]: "1. Build\n2. Tag" });
    await at.run();
    at.put({ [note]: "1. Build\n2. Tag\n3. Publish" });
    expect((await at.run()).report.updated).toBe(0);
    expect(at.mirabase.files.map((file) => file.versions.map((version) => version.text))).toEqual([["1. Build\n2. Tag\n", "1. Build\n2. Tag\n3. Publish\n"]]);
    at.mirabase.files[0]?.versions.push({ id: "ver_person", text: "Mine" });
    at.put({ [note]: "1. Build\n2. Test\n3. Publish" });
    const { found, calls } = await at.run();
    expect(found.leftOut.map((left) => left.reason)).toEqual(["changed_in_mirabase"]);
    expect(calls).toEqual([]);
    expect(at.mirabase.currentFiles()).toEqual(["Mine"]);
  });
});

describe("taking an import back", () => {
  it("takes the first one back whole, and lets the next one bring it again", async () => {
    const at = world({ ".claude/CLAUDE.md": "- Reply in English\n- Be kind", ".codex/memories/extensions/ad_hoc/notes/x.md": "1. Build\n2. Tag" });
    at.mirabase.person.add("Mine");
    await at.run();
    expect(lastImport(at.open())).toMatchObject({ created: 3, changed: 0 });
    expect(await at.undo()).toMatchObject({ forgotten: 2, deleted: 1, failed: [] });
    expect(at.mirabase.current()).toEqual(["Mine"]);
    expect(at.mirabase.currentFiles()).toEqual([]);
    expect(lastImport(at.open())).toBeUndefined();
    await at.run();
    expect(at.mirabase.current()).toEqual(["Be kind", "Mine", "Reply in English"]);
    expect(at.mirabase.currentFiles()).toHaveLength(1);
  });

  it("takes only the last one back, and puts earlier wordings back", async () => {
    const at = world({ ".claude/CLAUDE.md": "- Reply in English", ".codex/memories/extensions/ad_hoc/notes/x.md": "1. Build\n2. Tag" });
    const file = memory(at.options, "lamplight", "port");
    at.put({ [file]: "The dev server listens on port 5180." });
    await at.run();
    const first = [at.mirabase.current(), at.mirabase.currentFiles()];
    at.put({ [file]: "The dev server listens on port 5181.", ".claude/CLAUDE.md": "- Reply in English\n- Be kind", ".codex/memories/extensions/ad_hoc/notes/x.md": "1. Build\n2. Ship" });
    await at.run((found) => ({ leaveOut: found.memories.filter((one) => one.text === "nothing").map((one) => one.id) }));
    const second = [at.mirabase.current(), at.mirabase.currentFiles()];
    expect(second).not.toEqual(first);
    expect(await at.undo()).toMatchObject({ forgotten: 1, restored: 2, failed: [] });
    expect([at.mirabase.current(), at.mirabase.currentFiles()]).toEqual(first);
    // The files still say the newer thing, so the next import offers it again.
    await at.run();
    expect([at.mirabase.current(), at.mirabase.currentFiles()]).toEqual(second);
    await at.undo();
    await at.undo();
    expect([at.mirabase.current(), at.mirabase.currentFiles()]).toEqual([[], []]);
  });

  it("leaves what the person changed since", async () => {
    const at = world();
    const file = memory(at.options, "lamplight", "port");
    at.put({ [file]: "The dev server listens on port 5180." });
    await at.run();
    at.put({ [file]: "The dev server listens on port 5181." });
    await at.run();
    at.mirabase.person.correct(at.mirabase.byText("lamplight: The dev server listens on port 5181.").id, "lamplight: The dev server listens on port 9000.");
    expect(await at.undo()).toMatchObject({ restored: 0, keptPreexisting: 1 });
    expect(at.mirabase.current()).toEqual(["lamplight: The dev server listens on port 9000."]);
  });

  it("leaves a file it made when the person has written in it since", async () => {
    const at = world({ ".claude/CLAUDE.md": `# Release\n\n1. Run the tests\n2. Tag it\n3. Publish` });
    await at.run();
    const [file] = at.mirabase.files;
    file?.versions.push({ id: "ver_person", text: "My own steps" });
    expect(await at.undo()).toMatchObject({ deleted: 0, keptPreexisting: 1 });
    expect(at.mirabase.currentFiles()).toEqual(["My own steps"]);
  });

  it("goes on when it was stopped halfway", async () => {
    const at = world({ ".claude/CLAUDE.md": "- Reply in English\n- Be kind\n- Use tabs" });
    await at.run();
    let left = 1;
    at.mirabase.refuse((method) => {
      if (method === "memories.forget" && (left -= 1) < 0) throw apiError(401);
    });
    const half = await at.undo();
    expect(half.stopped).toBeDefined();
    expect(half.forgotten).toBe(1);
    expect(at.mirabase.current()).toHaveLength(2);
    at.mirabase.refuse(undefined);
    expect(await at.undo()).toMatchObject({ forgotten: 2, failed: [] });
    expect(at.mirabase.current()).toEqual([]);
    await at.run();
    expect(at.mirabase.current()).toHaveLength(3);
  });

  it("brings a left-out memory back into the offer", async () => {
    const at = world({ ".claude/CLAUDE.md": "- Reply in English" });
    await at.run((found) => ({ leaveOut: [found.memories[0]?.id as string] }));
    expect((await at.look()).memories).toEqual([]);
    await at.undo();
    expect((await at.look()).memories).toHaveLength(1);
  });

  it("does nothing when there is no import", async () => {
    expect(await world().undo()).toMatchObject({ forgotten: 0, deleted: 0, restored: 0 });
  });
});

describe("stops and failures", () => {
  const files = { ".claude/CLAUDE.md": Array.from({ length: 8 }, (_, index) => `- Rule ${"abcdefgh"[index] ?? ""} holds for ${"x".repeat(index + 1)}`).join("\n") };

  it.each(["memories.create", "entries.update"])("makes no second memory when it is killed during %s", async (when) => {
    const at = world(files);
    let left = 3;
    // The write arrived, and the program ends before it can note it: the answer never comes.
    const killed = new Promise<void>((resolve) => {
      at.mirabase.lose((method) => {
        if (method !== when || (left -= 1) !== 0) return undefined;
        resolve();
        return new Promise(() => undefined);
      });
    });
    void at.run();
    await killed;
    at.mirabase.lose(undefined);
    const { report } = await at.run();
    expect(report.failed).toEqual([]);
    expect(at.mirabase.current()).toHaveLength(8);
    // The memory that was under way is one of this import, not one that was there before.
    expect(await at.undo()).toMatchObject({ forgotten: 8, keptPreexisting: 0 });
    expect(at.mirabase.current()).toEqual([]);
  });

  it("stops cleanly at a used-up quota or a refused key, and goes on later", async () => {
    for (const error of [apiError(429, "quota_exceeded"), apiError(401, "unauthenticated")]) {
      const at = world(files);
      let left = 4;
      at.mirabase.refuse((method) => {
        if (method === "memories.create" && (left -= 1) < 0) throw error;
      });
      const { report } = await at.run();
      expect(report.stopped).toBeDefined();
      expect(report.written).toBe(4);
      at.mirabase.refuse(undefined);
      expect((await at.run()).report.written).toBe(4);
      expect(at.mirabase.current()).toHaveLength(8);
      expect(await at.undo()).toMatchObject({ forgotten: 8 });
    }
  });

  it("stops when asked to", async () => {
    const at = world(files);
    const stop = new AbortController();
    const { report } = await at.run({}, { signal: stop.signal, onProgress: ({ done }) => done === 3 && stop.abort() });
    expect(report.interrupted).toBe(true);
    expect(at.mirabase.current().length).toBeLessThan(8);
    await at.run();
    expect(at.mirabase.current()).toHaveLength(8);
  });
});

describe("which Space", () => {
  const source = (spaces: Record<string, unknown>[], members: Record<string, number | Error>, more: { can?: string[]; kind?: string } = {}): SpaceSource => ({
    whoami: async () => ({ principal: { kind: more.kind ?? "human" }, effective_capabilities: more.can ?? ["knowledge:read", "knowledge:write", "memory:confirm"] }),
    spaces: {
      list: async function* () {
        yield* spaces;
      },
      members: {
        list: async function* ({ space }) {
          const count = members[space];
          if (typeof count !== "number") throw count ?? apiError(404);
          for (let index = 0; index < count; index += 1) yield { principal_id: String(index) };
        },
      },
    },
  });
  const own = { id: "col_me", name: "Me", is_default: true, access_role: "owner" };
  const team = { id: "col_team", name: "Team", is_default: false, access_role: "owner" };

  it("takes the person's own when nobody else reads it", async () => {
    expect(await findSpace(source([team, own], { col_me: 1, col_team: 4 }), undefined, quick)).toEqual({ use: { id: "col_me", name: "Me", own: true, readers: 1 } });
  });

  it("asks when others read it, or when that cannot be told", async () => {
    expect(await findSpace(source([own], { col_me: 2 }), undefined, quick)).toEqual({ choose: [{ id: "col_me", name: "Me", own: true, readers: 2 }] });
    expect(await findSpace(source([own], { col_me: apiError(500) }), undefined, quick)).toEqual({ choose: [{ id: "col_me", name: "Me", own: true }] });
    expect(await findSpace(source([own], { col_me: 0 }), undefined, quick)).toEqual({ choose: [{ id: "col_me", name: "Me", own: true }] });
  });

  it("does not take a colleague's default Space, or the only other one", async () => {
    const colleague = { id: "col_kim", name: "Kim", is_default: true, access_role: "editor" };
    expect(await findSpace(source([colleague], { col_kim: 2 }), undefined, quick)).toEqual({ choose: [] });
    expect(await findSpace(source([colleague, team], { col_team: 4 }), undefined, quick)).toEqual({ choose: [{ id: "col_team", name: "Team", own: false, readers: 4 }] });
  });

  it("takes a Space that is named, and says who reads it", async () => {
    expect(await findSpace(source([own, team], { col_me: 1, col_team: 4 }), "col_team", quick)).toEqual({ use: { id: "col_team", name: "Team", own: false, readers: 4 } });
    await expect(findSpace(source([own], { col_me: 1 }), "col_other", quick)).rejects.toThrow("does not reach");
    await expect(findSpace(source([{ ...team, access_role: "viewer" }], { col_team: 4 }), "col_team", quick)).rejects.toThrow("not write");
  });

  it("says before writing that a key cannot write", async () => {
    await expect(findSpace(source([own], { col_me: 1 }, { can: ["knowledge:read"] }), undefined, quick)).rejects.toThrow("cannot write memories");
  });
});
