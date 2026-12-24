import { describe, expect, it } from "vitest";

import { digestOf, type PlanItem, SkipLog, unique } from "../src/plan.js";

const rule = (key: string, project: string | undefined, text = "Use pnpm, not npm"): PlanItem => ({
  type: "memory",
  key,
  digest: digestOf(text),
  text,
  memoryKind: "preference",
  ...(project === undefined ? {} : { meta: { source_project: project } }),
});

describe("the same words twice in one import", () => {
  it("keeps the rule of each project", () => {
    const skipped = new SkipLog();
    expect(unique([rule("a", "lamplight"), rule("b", "orchard"), rule("c", undefined)], skipped).map((item) => item.key)).toEqual(["a", "b", "c"]);
    expect(skipped.list()).toEqual([]);
  });

  it("still plans them once within a project, and once when no project is named", () => {
    const skipped = new SkipLog();
    expect(unique([rule("a", "lamplight"), rule("b", "lamplight"), rule("c", undefined), rule("d", undefined)], skipped).map((item) => item.key)).toEqual(["a", "c"]);
  });
});
