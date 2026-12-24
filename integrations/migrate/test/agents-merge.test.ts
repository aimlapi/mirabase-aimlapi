/** Two memories become one only when nothing that carries meaning differs. A wrong merge loses what a person said. */
import { afterEach, describe, expect, it } from "vitest";

import { differences, wordsOf } from "../src/agents/merge.js";
import { review } from "../src/agents/review.js";
import { scan } from "../src/agents/scan.js";
import { looksLikeCredential } from "../src/secrets.js";
import { encoded, homeWith, removeFolders } from "./agents-home.js";

afterEach(removeFolders);

const look = async (files: Readonly<Record<string, string>>) => review(await scan(homeWith(files)), undefined);
const texts = async (files: Readonly<Record<string, string>>) => (await look(files)).memories.map((memory) => `${memory.text} x${String(memory.origins.length)}`);

describe("the same words", () => {
  it.each([
    ["NEVER force-push to a shared branch.", "**Never** force-push to a shared branch"],
    ["Never run `git push` without asking", "never run git push without asking."],
    ["Read `README.md` first", "read README.md first"],
    ["Dates are written `YYYY-MM-DD`", "Dates are written YYYY-MM-DD."],
    ["Leave no `TODO` behind", "Leave no TODO behind"],
    ["ALWAYS ask, and do NOT push", "Always ask, and do not push"],
    ["Ship only when *all* checks pass", "Ship only when all checks pass"],
    ["__Always ask__ before a release", "always ask before a release"],
    ["Don't add emojis", "Don’t add emojis"],
    ["Use “double” quotes – always", 'Use "double" quotes - always'],
    ["提交前运行 `pnpm lint`。", "提交前运行pnpm lint"],
    ["管理页面的端口是 ８０８０。", "管理页面的端口是 8080"],
    ["回复用中文，先说结论。", "回复用中文,先说结论"],
  ])("%s = %s", (a, b) => {
    expect(wordsOf(a)).toBe(wordsOf(b));
  });

  it.each([
    ["Build with `cc -O2`", "Build with `cc -o2`"],
    ["Delete branches with git branch -d", "Delete branches with git branch -D"],
    ["Notes are in ~/Work/notes", "Notes are in ~/work/notes"],
    ["The entry point is `Main.tsx`", "The entry point is `main.tsx`"],
    ["Call getUser for profiles", "Call getuser for profiles"],
    ["Names like `_private` stay inside", "Names like `private` stay inside"],
    ["Names like _private stay inside", "Names like private stay inside"],
    ["Match `*.test.ts`", "Match `.test.ts`"],
    ["The linter covers **/*.ts", "The linter covers *.ts"],
    ["Keep __init__.py empty", "Keep init.py empty"],
    ["The batch size is 2¹⁰ rows", "The batch size is 210 rows"],
    ["不，用制表符缩进", "不用制表符缩进"],
    ["Use C in the driver", "Use C++ in the driver"],
    ["The timeout is 1.5 seconds", "The timeout is 15 seconds"],
  ])("%s ≠ %s", (a, b) => {
    expect(wordsOf(a)).not.toBe(wordsOf(b));
  });
});

describe("where a statement holds", () => {
  it("keeps the same words under two headings apart, and says which is which", async () => {
    expect(await texts({ ".codex/AGENTS.md": "## Python\n- Indent with 4 spaces", ".cursor/AGENTS.md": "# SQL\n- Indent with 4 spaces" })).toEqual(["Python: Indent with 4 spaces x1", "SQL: Indent with 4 spaces x1"]);
    expect((await look({ ".codex/AGENTS.md": "## Python\n- Indent with 4 spaces", ".cursor/AGENTS.md": "# SQL\n- Indent with 4 spaces" })).questions).toEqual([]);
  });

  it("names the outer heading too", async () => {
    expect(await texts({ ".codex/AGENTS.md": "# Rules\n## Frontend\n### Tests\n- Run them all before a commit\n## Backend\n### Tests\n- Run them all before a commit" })).toEqual([
      "Frontend: Tests: Run them all before a commit x1",
      "Backend: Tests: Run them all before a commit x1",
    ]);
  });

  it("never drops the sentence that turns a list around", async () => {
    const result = await look({ ".codex/AGENTS.md": "Never:\n- regenerate the lock file by hand", ".cursor/AGENTS.md": "Always:\n- regenerate the lock file by hand", ".kiro/steering/a.md": "## 不要\n- 在回复里使用表格" });
    expect(result.memories.map((memory) => memory.text)).toEqual(["Never: regenerate the lock file by hand", "Always: regenerate the lock file by hand", "不要: 在回复里使用表格"]);
    expect(result.questions).toHaveLength(1);
  });

  it("leaves out a heading that says nothing, or what the text says already", async () => {
    expect(await texts({ ".codex/AGENTS.md": "# My coding rules\n- Prefer early returns\n## Git\n- Never force-push with git", ".cursor/AGENTS.md": "- Prefer early returns\n- Never force-push with git", ".kiro/steering/a.md": "## 代码规范\n- 先写测试再写代码" })).toEqual([
      "Prefer early returns x2",
      "Never force-push with git x2",
      "先写测试再写代码 x1",
    ]);
  });

  it("says which files a rule is for, in every agent's way of writing it", async () => {
    const rule = "- Lines have at most 100 characters";
    expect(
      await texts({
        ".claude/rules/a.md": `---\npaths:\n  - "**/*.py"\n---\n${rule}`,
        ".cursor/rules/a.mdc": `---\nglobs: "*.py"\nalwaysApply: false\n---\n${rule}`,
        ".cursor/rules/b.mdc": `---\nglobs: *.ts\nalwaysApply: true\n---\n${rule}`,
        ".copilot/instructions/a.instructions.md": `---\napplyTo: "**/*.ts,**/*.{js,jsx}"\n---\n${rule}`,
        ".copilot/instructions/b.instructions.md": `---\napplyTo: "**"\n---\n${rule}`,
      }),
    ).toEqual(["*.py: Lines have at most 100 characters x2", "Lines have at most 100 characters x2", "*.ts, *.{js,jsx}: Lines have at most 100 characters x1"]);
  });

  it("keeps the headings and the kind of files in a kept file", async () => {
    const { texts: kept } = await look({ ".cursor/rules/a.mdc": "---\nglobs: '*.go'\n---\n## Frontend\n### Commands\n```\npnpm test\n```\n## Backend\n### Commands\n```\nmake test\n```" });
    expect(kept[0]?.text).toBe("Only for *.go\n\n## Frontend / Commands\n\n```\npnpm test\n```\n\n## Backend / Commands\n\n```\nmake test\n```\n");
  });
});

describe("statements that may contradict each other", () => {
  it.each([
    ["不要自动格式化 SQL 文件", "要自动格式化 SQL 文件"],
    ["不要自动格式化 SQL 文件", "自动格式化 SQL 文件"],
    ["周五部署", "周五不部署"],
    ["Format SQL files on save", "Do not format SQL files on save"],
    ["Backups run every day at 2", "Backups never run every day at 2"],
    ["Use pnpm, never npm", "Use npm, never pnpm"],
    ["Lint before test in CI", "Test before lint in CI"],
    ["Write C in the driver folder", "Write C++ in the driver folder"],
    ["shan 的日志保留 30 天", "shan 的日志保留 90 天"],
    ["Always squash commits", "Never squash commits"],
    ["Use emojis", "Never use emojis"],
  ])("%s / %s", (a, b) => {
    expect(differences([{ text: a }, { text: b }])).toHaveLength(1);
  });

  it.each([
    ["Backups run every day at 2", "Backups run every day at 2"],
    ["Never push to main without asking", "Never delete branches without asking"],
    ["Keep functions short", "Keep lines short"],
    ["Always squash commits", "Squash commits"],
    ["Read the plan and the notes first", "Read the notes and the plan first"],
  ])("%s | %s are none", (a, b) => {
    expect(differences([{ text: a }, { text: b }]).filter(([one, other]) => one.text !== other.text)).toHaveLength(0);
  });
});

it("does not take an open question for a rule", async () => {
  const { memories, texts: kept } = await look({ ".codex/AGENTS.md": "- Use semicolons in JavaScript?\n- Use tabs in Go files" });
  expect(memories.map((memory) => memory.text)).toEqual(["Use tabs in Go files"]);
  expect(kept[0]?.text).toContain("Use semicolons");
});

it("holds back a login written as a sentence, and not a path", () => {
  expect(looksLikeCredential("Log in to the box with root / winter-Example-77")).toBe(true);
  expect(looksLikeCredential("Log in with GitHub / GitLab")).toBe(false);
  expect(looksLikeCredential("Log in first, then open / docs/setup-2.md")).toBe(false);
});

it("says so when a linked folder leads out of the agent's own", async () => {
  const options = homeWith({ "elsewhere/x.md": "- Not to be read", ".claude/rules/a.md": "- Use tabs in Go files" });
  const { symlinkSync } = await import("node:fs");
  symlinkSync(`${options.home}/elsewhere`, `${options.home}/.claude/rules/more`);
  const { leftOut, statements } = await scan(options);
  expect(statements).toHaveLength(1);
  expect(leftOut.map(({ reason, origin }) => `${reason} ${origin.file}`)).toEqual(["link_outside ~/.claude/rules/more"]);
});

it("asks when two agents give one project two values", async () => {
  const home = homeWith({});
  const { put } = await import("./agents-home.js");
  const project = encoded(`${home.home}/work/shan`);
  put(home.home, { [`.claude/projects/${project}/memory/log.md`]: "shan 的日志保留 30 天。", [`.qwen/projects/${project}/memory/log.md`]: "shan 的日志保留 90 天。" });
  expect(review(await scan(home), undefined).questions).toHaveLength(1);
});

it.each([
  ["无，需确认后再发布", "无需确认后再发布"],
  ["Keep the logs for 5M", "Keep the logs for 5m"],
  ["Press G to go down", "Press g to go down"],
  ["Leave the editor with :q", "Leave the editor with :Q"],
])("keeps %s and %s apart", (a, b) => {
  expect(wordsOf(a)).not.toBe(wordsOf(b));
});
