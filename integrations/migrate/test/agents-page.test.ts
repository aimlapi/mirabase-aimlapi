/** The local page: who gets an answer, where the key goes, which Space is taken, and what a press of a button does. */
import { EventEmitter } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import type { ReadStream } from "node:tty";

import { afterEach, describe, expect, it, vi } from "vitest";

import { scan } from "../src/agents/scan.js";
import { stateFolder } from "../src/agents/index.js";
import type { SpaceSource } from "../src/agents/space.js";
import { decide } from "../src/agents/to-plan.js";
import { review } from "../src/agents/review.js";
import type { ScanOptions } from "../src/agents/types.js";
import { pageCommand } from "../src/agents-app/command.js";
import { BODY_MAX, otherUser } from "../src/agents-app/guard.js";
import { BadRequestError, BusyError, Job, type JobTools } from "../src/agents-app/job.js";
import { isSafeFor, readHidden } from "../src/agents-app/key.js";
import { openInBrowser } from "../src/agents-app/open.js";
import { newChoice, requestFor, selected, setAgent, setItems, ticks } from "../src/agents-app/page/choice.js";
import { EN, visible, wordsFor, ZH } from "../src/agents-app/page/words.js";
import { type Page, type PageOptions, servePage } from "../src/agents-app/server.js";
import type { ImportRequest, Status } from "../src/agents-app/view.js";
import type { Target } from "../src/run.js";
import { apiError, engine } from "./agents-engine.js";
import { encoded, homeWith, put, removeFolders, snapshot } from "./agents-home.js";

const API = "https://api.example.test";
const KEY = "test-key-0123456789";
const HOSTILE = "Name the file <img src=x onerror=alert(1)> \u202egnp.exe";
const files = {
  ".claude/CLAUDE.md": `- Reply in plain English\n- Requests time out after 30 seconds\n- The staging password: Tr0ub4dor&3xample\n- ${HOSTILE}`,
  ".codex/AGENTS.md": "- reply in plain English.\n- Requests time out after 60 seconds\n- Dates look like 2026-12-24",
};
const EVERYTHING: ImportRequest = { leaveOut: [], names: {}, answers: {} };

interface FakeSpace {
  readonly id: string;
  readonly name?: string;
  readonly is_default?: boolean;
  readonly access_role: string;
  readonly members?: number;
}
const MINE: FakeSpace = { id: "spc_mine", name: "Mine", is_default: true, access_role: "owner", members: 1 };

function mirabase(spaces: readonly FakeSpace[] = [MINE], capabilities = ["knowledge:read", "knowledge:write", "memory:confirm"]) {
  const fake = engine();
  const used: string[] = [];
  const state = { spaces, asked: 0 };
  const client = {
    ...fake.target,
    space: (id: string) => {
      used.push(id);
      return fake.target;
    },
    whoami: async () => {
      state.asked += 1;
      return { principal: { kind: "user" }, effective_capabilities: capabilities };
    },
    spaces: {
      list: async function* () {
        yield* state.spaces;
      },
      members: {
        list: async function* ({ space }: { space: string }) {
          const members = state.spaces.find(({ id }) => id === space)?.members;
          if (members === undefined) throw apiError(403, "forbidden");
          for (let index = 0; index < members; index += 1) yield { id: String(index) };
        },
      },
    },
  } as unknown as Target & SpaceSource;
  return { ...fake, client, used, state };
}

async function jobFor(computer: ScanOptions, client: Target & SpaceSource, more: Partial<JobTools> = {}): Promise<Job> {
  return new Job(await scan(computer), { computer, api: API, origin: API, cloud: false, key: KEY, connect: async () => client, sleep: async () => undefined, ...more });
}

async function finish(job: Job): Promise<Status> {
  await job.idle();
  return job.status();
}

const pages: Page[] = [];
afterEach(async () => {
  await Promise.all(pages.splice(0).map((page) => page.close()));
  removeFolders();
  vi.useRealTimers();
});

async function served(options?: PageOptions, computer = homeWith(files), fake = mirabase()) {
  const job = await jobFor(computer, fake.client);
  const page = await servePage(job, options);
  pages.push(page);
  return { page, job, fake, computer, code: new URL(page.address).hash.slice(1) };
}

interface Answer {
  readonly status: number;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly body: string;
}

/** Sends exactly these headers: `fetch` would not let a test lie about the Host. */
function send(origin: string, path: string, { method = "GET", headers = {}, body }: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Answer> {
  const { port, host } = new URL(origin);
  return new Promise((resolve, reject) => {
    const sent = httpRequest({ host: "127.0.0.1", port, path, method, headers: { host, ...headers } }, (response) => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => {
        text += chunk;
      });
      response.on("end", () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: text }));
    });
    sent.on("error", reject);
    sent.end(body);
  });
}

async function signedIn({ page, code }: { page: Page; code: string }) {
  const good = { origin: page.origin, "content-type": "application/json" };
  const answer = await send(page.origin, "/api/session", { method: "POST", headers: good, body: JSON.stringify({ code }) });
  const { token } = JSON.parse(answer.body) as { token: string };
  const headers = { ...good, "x-mirabase-page": token };
  return {
    headers,
    get: (path: string) => send(page.origin, path, { headers: { "x-mirabase-page": token } }),
    post: (path: string, body: unknown = {}, more: Record<string, string> = {}) => send(page.origin, path, { method: "POST", headers: { ...headers, ...more }, body: typeof body === "string" ? body : JSON.stringify(body) }),
  };
}

describe("who gets an answer", () => {
  it("listens on this computer only, and hands out empty files without a token", async () => {
    const { page } = await served();
    expect(page.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/u);
    for (const path of ["/", "/app.js", "/page.css", "/choice.js", "/figure.js", "/words.js", "/wordmark.svg", "/Geist-Variable.woff2", "/GeistMono-Variable.woff2"]) {
      const { status, body, headers } = await send(page.origin, path);
      expect(status, path).toBe(200);
      expect(body).not.toContain("plain English");
      expect(headers).toMatchObject({ "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "x-frame-options": "DENY", "cross-origin-resource-policy": "same-origin", "cache-control": "no-store" });
      expect(headers["content-security-policy"]).toMatch(/^default-src 'none'; script-src 'self';.*form-action 'none'; frame-ancestors 'none'/u);
      expect(headers["access-control-allow-origin"]).toBeUndefined();
    }
  });

  it("names nothing outside in the page, and has no code in it", () => {
    const html = readFileSync(new URL("../src/agents-app/page/index.html", import.meta.url), "utf8");
    const css = readFileSync(new URL("../src/agents-app/page/page.css", import.meta.url), "utf8");
    expect(html + css).not.toMatch(/https?:|\/\/[a-z]|@import|<style|style=|\son\w+=/iu);
    expect(html).toMatch(/<script type="module" src="\/app\.js"><\/script>/u);
    const app = readFileSync(new URL("../src/agents-app/page/app.ts", import.meta.url), "utf8");
    expect(app).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser|\beval\b|localStorage|document\.cookie/u);
  });

  it("refuses another Host, another site, another Origin, and a request without the token", async () => {
    const { page, code } = await served();
    const { headers, get } = await signedIn({ page, code });
    expect((await get("/api/review")).status).toBe(200);
    const port = new URL(page.origin).port;
    for (const host of ["evil.example", `evil.example:${port}`, `localhost:${port}`, "127.0.0.1", `127.0.0.1:${port}.evil.example`]) {
      for (const path of ["/", "/api/review"]) expect(await send(page.origin, path, { headers: { ...headers, host } }), host).toMatchObject({ status: 403, body: '{"error":"host"}' });
    }
    for (const site of ["cross-site", "same-site", "none"]) expect((await send(page.origin, "/api/review", { headers: { ...headers, "sec-fetch-site": site } })).status, site).toBe(403);
    expect((await send(page.origin, "/", { headers: { "sec-fetch-site": "none" } })).status).toBe(200);
    expect((await send(page.origin, "/app.js", { headers: { "sec-fetch-site": "cross-site" } })).status).toBe(403);
    for (const origin of ["https://evil.example", "null", `http://localhost:${port}`]) expect((await send(page.origin, "/api/review", { headers: { ...headers, origin } })).status, origin).toBe(403);
    expect((await send(page.origin, "/api/review")).status).toBe(401);
    expect((await send(page.origin, "/api/review", { headers: { "x-mirabase-page": "x".repeat(43) } })).status).toBe(401);
    const { origin: _origin, ...withoutOrigin } = headers;
    expect(await send(page.origin, "/api/stop", { method: "POST", headers: withoutOrigin, body: "{}" })).toMatchObject({ status: 403, body: '{"error":"origin"}' });
  });

  it("takes the code once, and for two minutes", async () => {
    const first = await served();
    const post = (page: Page, code: unknown) => send(page.origin, "/api/session", { method: "POST", headers: { origin: page.origin, "content-type": "application/json" }, body: JSON.stringify({ code }) });
    expect((await post(first.page, "wrong")).status).toBe(401);
    expect((await post(first.page, undefined)).status).toBe(401);
    expect((await post(first.page, first.code)).status).toBe(200);
    expect((await post(first.page, first.code)).status).toBe(401);

    let now = 1_000;
    const late = await served({ now: () => now });
    now += 2 * 60 * 1_000 + 1;
    expect((await post(late.page, late.code)).status).toBe(401);
    expect(first.code).not.toBe(late.code);
    expect(first.code).toHaveLength(43);
  });

  it("refuses forms, large bodies, wrong methods and paths it does not know", async () => {
    const { page, code, fake } = await served();
    const { post, get, headers } = await signedIn({ page, code });
    expect((await post("/api/import", "leaveOut=", { "content-type": "application/x-www-form-urlencoded" })).status).toBe(415);
    expect((await post("/api/import", EVERYTHING, { "content-type": "text/plain" })).status).toBe(415);
    expect((await post("/api/import", JSON.stringify({ ...EVERYTHING, names: { a: "x".repeat(BODY_MAX) } }))).status).toBe(413);
    expect((await post("/api/import", "{")).status).toBe(400);
    for (const path of ["/..%2f..%2fpackage.json", "/../package.json", "/app.js?x", "/app.js/", "/index.html", "/api/../app.js", "/api/files", "/constructor", "/api/constructor", "/Geist-OFL.txt", "//app.js"]) {
      const { status, body } = await get(path);
      expect([404, 401], path).toContain(status);
      expect(body).not.toContain("mirabase/migrate");
    }
    expect((await get("/api/import")).status).toBe(404);
    expect((await send(page.origin, "/", { method: "POST", headers })).status).toBe(405);
    expect((await send(page.origin, "/api/review", { method: "OPTIONS", headers: { ...headers, "access-control-request-method": "GET" } })).headers["access-control-allow-origin"]).toBeUndefined();
    expect(fake.state.asked).toBe(0);
  });

  it("takes only what it was shown", async () => {
    const { page, code, fake } = await served();
    const { post } = await signedIn({ page, code });
    const bad: unknown[] = [
      null,
      [],
      {},
      { ...EVERYTHING, leaveOut: "cursor" },
      { ...EVERYTHING, leaveOut: ["/etc/passwd"] },
      { ...EVERYTHING, leaveOut: [1] },
      { ...EVERYTHING, names: { p_x: "Website" } },
      { ...EVERYTHING, names: ["a"] },
      { ...EVERYTHING, answers: { q_x: "a" } },
      { ...EVERYTHING, answers: { q_x: "c" } },
      { ...EVERYTHING, space: "spc_other" },
      { ...EVERYTHING, space: 1 },
      { ...EVERYTHING, path: "/etc/passwd" },
    ];
    for (const body of bad) expect((await post("/api/import", body)).status, JSON.stringify(body)).toBe(400);
    expect((await post("/api/undo")).status).toBe(400);
    expect(fake.state.asked).toBe(0);
  });

  it("sends text from files as it is, inside JSON, and never what looks like a password", async () => {
    const { page, code } = await served();
    const { get } = await signedIn({ page, code });
    const { body, headers } = await get("/api/review");
    expect(headers["content-type"]).toBe("application/json; charset=utf-8");
    const { view } = JSON.parse(body) as { view: { items: { text: string }[]; leftOut: unknown[] } };
    expect(view.items.map(({ text }) => text)).toContain(HOSTILE);
    expect(view.leftOut).toHaveLength(1);
    expect(body).not.toContain("Tr0ub4dor");
    expect(visible(HOSTILE)).toBe("Name the file <img src=x onerror=alert(1)> [U+202E]gnp.exe");
    expect(visible("a\u0000b\u200bc\nd\te")).toBe("a[U+0000]b[U+200B]c\nd\te");
  });

  it("ends without requests, after the page was closed, and not while something runs", async () => {
    const idle = await served({ idleMs: 40 });
    await idle.page.ended;

    let release: () => void = () => undefined;
    const fake = mirabase();
    fake.lose(() => new Promise<void>((resolve) => (release = resolve)));
    const left = await served({ leaveMs: 30 }, homeWith(files), fake);
    const { post } = await signedIn(left);
    expect((await post("/api/import", EVERYTHING)).status).toBe(200);
    await vi.waitFor(() => expect(left.job.status().phase).toBe("importing"));
    expect((await post("/api/import", EVERYTHING)).status).toBe(409);
    await post("/api/close");
    let ended = false;
    void left.page.ended.then(() => (ended = true));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(ended).toBe(false);
    fake.lose(() => undefined);
    release();
    await left.page.ended;
    expect(left.job.status()).toMatchObject({ phase: "done", result: { failed: 0 } });

    const reloaded = await served({ leaveMs: 60 });
    const again = await signedIn(reloaded);
    await again.post("/api/close");
    await again.get("/api/review");
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect((await again.get("/api/review")).status).toBe(200);
  });
});

describe("the key", () => {
  class Terminal extends EventEmitter {
    raw: boolean[] = [];
    setRawMode(on: boolean) {
      this.raw.push(on);
    }
    setEncoding() {}
    resume() {}
    pause() {}
  }
  const terminal = () => {
    const input = new Terminal();
    return { input, stream: input as unknown as ReadStream };
  };

  it("is asked for in the terminal, and is in no answer, no line and no file", async () => {
    const computer = homeWith(files);
    const fake = mirabase();
    const { input, stream } = terminal();
    const lines: string[] = [];
    const answers: string[] = [];
    const keys: string[] = [];
    const stop = new AbortController();
    const code = await pageCommand({
      api: API,
      origin: API,
      cloud: true,
      signal: stop.signal,
      interrupt: () => stop.abort(),
      computer,
      input: stream,
      say: (line) => lines.push(line),
      page: { leaveMs: 10 },
      connect: async (key) => {
        keys.push(key);
        return key === KEY ? fake.client : ({ ...fake.client, whoami: () => Promise.reject(apiError(401, "unauthorized")) } as Target & SpaceSource);
      },
      open: async (address) => {
        void (async () => {
          const { origin, hash } = new URL(address);
          const { get, post } = await signedIn({ page: { origin } as Page, code: hash.slice(1) });
          const see = async (path: string) => {
            const { body } = await get(path);
            answers.push(body);
            return body;
          };
          await see("/api/review");
          answers.push((await post("/api/import", EVERYTHING)).body);
          await vi.waitFor(async () => expect(await see("/api/progress")).toContain('"key"'));
          await vi.waitFor(() => expect(input.listenerCount("data")).toBe(1));
          input.emit("data", "wrong-key\r");
          await vi.waitFor(async () => expect(await see("/api/progress")).toContain('"refused":true'));
          await vi.waitFor(() => expect(input.listenerCount("data")).toBe(1));
          input.emit("data", `\u001b[200~${KEY}\u001b[201~\r`);
          await vi.waitFor(async () => expect(await see("/api/progress")).toContain('"done"'));
          await see("/api/review");
          answers.push((await post("/api/close")).body);
        })();
        return true;
      },
    });
    expect(code).toBe(0);
    expect(keys).toEqual(["wrong-key", KEY]);
    expect(fake.current()).toHaveLength(3);
    expect(input.raw).toEqual([true, false, true, false]);
    for (const secret of [KEY, "wrong-key"]) {
      expect(answers.join("\n")).not.toContain(secret);
      expect(lines.join("\n")).not.toContain(secret);
      for (const file of snapshot(computer.home)) expect(file).not.toContain(Buffer.from(secret).toString("hex"));
    }
    // The address with the code is not left standing in the terminal.
    expect(lines.join("\n")).toMatch(/http:\/\/127\.0\.0\.1:\d+$/mu);
    expect(lines.join("\n")).not.toContain("#");
    expect(lines).toContain("Imported 3.");
  });

  it("is read without being shown, with corrections, and can be given up", async () => {
    const interrupt = vi.fn();
    const { input, stream } = terminal();
    const read = readHidden(stream, new AbortController().signal, interrupt);
    for (const chunk of ["\r", "ab", "c\u007f", "\u001b[Dd", "\n"]) input.emit("data", chunk);
    expect(await read).toBe("abd");
    const cut = readHidden(stream, new AbortController().signal, interrupt);
    input.emit("data", "abc\u0003");
    expect(await cut).toBeUndefined();
    expect(interrupt).toHaveBeenCalledOnce();
    const stop = new AbortController();
    const stopped = readHidden(stream, stop.signal, interrupt);
    stop.abort();
    expect(await stopped).toBeUndefined();
    expect(input.raw).toEqual([true, false, true, false, true, false]);
    expect(input.listenerCount("data")).toBe(0);
  });

  it("of the page stands in no command line that other users of the computer can list", async () => {
    const written: string[] = [];
    const run = vi.fn((_command: string, _args: readonly string[], _options: object) => {
      const child = Object.assign(new EventEmitter(), { unref: () => undefined, stdin: Object.assign(new EventEmitter(), { end: (text: string) => written.push(text) }) });
      setImmediate(() => child.emit("exit", 0));
      return child;
    });
    expect(await openInBrowser("http://127.0.0.1:1/#code", { platform: "darwin", env: {}, run: run as never })).toBe(true);
    expect(JSON.stringify(run.mock.calls)).not.toContain("code");
    expect(written).toEqual(['open location "http://127.0.0.1:1/#code"\n']);
  });

  it("is not handed to the browser", async () => {
    const run = vi.fn((_command: string, _args: readonly string[], _options: object) => {
      const child = Object.assign(new EventEmitter(), { unref: () => undefined, stdin: Object.assign(new EventEmitter(), { end: () => undefined }) });
      setImmediate(() => child.emit("exit", 0));
      return child;
    });
    for (const platform of ["darwin", "linux", "win32"] as const) {
      expect(await openInBrowser("http://127.0.0.1:1/#x", { platform, env: { PATH: "/bin", MIRABASE_API_KEY: KEY }, run: run as never })).toBe(true);
    }
    expect(run.mock.calls.map(([command]) => command)).toEqual(["osascript", "xdg-open", "rundll32"]);
    expect(JSON.stringify(run.mock.calls)).not.toContain(KEY);
    expect(JSON.stringify(run.mock.calls)).toContain('"PATH":"/bin"');
    const none = () => {
      const child = Object.assign(new EventEmitter(), { unref: () => undefined });
      setImmediate(() => child.emit("error", new Error("ENOENT")));
      return child;
    };
    expect(await openInBrowser("http://127.0.0.1:1/#x", { platform: "linux", env: {}, run: none as never })).toBe(false);
  });

  it("goes over an open connection only to this computer", async () => {
    for (const api of ["https://mirabase.example", "http://localhost:8080", "http://127.0.0.1:8080", "http://[::1]:8080"]) expect(isSafeFor(api), api).toBe(true);
    for (const api of ["http://mirabase.example", "http://192.168.1.4:8080", "http://127.0.0.1.evil.example", "http://localhost.evil.example", "ftp://localhost", "x"]) expect(isSafeFor(api), api).toBe(false);
    const connect = vi.fn();
    const job = await jobFor(homeWith(files), mirabase().client, { api: "http://mirabase.example", connect });
    job.import(EVERYTHING);
    expect(await finish(job)).toMatchObject({ phase: "ready", problem: { why: "insecure" } });
    expect(connect).not.toHaveBeenCalled();
  });

  it("from the environment is not asked about again when it is wrong", async () => {
    const refused = { ...mirabase().client, whoami: () => Promise.reject(apiError(401)) } as Target & SpaceSource;
    const askKey = vi.fn();
    const wrong = await jobFor(homeWith(files), refused, { askKey });
    wrong.import(EVERYTHING);
    expect(await finish(wrong)).toMatchObject({ phase: "ready", problem: { why: "key" } });
    expect(askKey).not.toHaveBeenCalled();
    const { key: _key, ...none } = { key: KEY };
    const without = new Job(await scan(homeWith(files)), { computer: homeWith(files), api: API, origin: API, cloud: true, connect: async () => refused, ...none });
    without.import(EVERYTHING);
    expect(await finish(without)).toMatchObject({ phase: "ready", problem: { why: "no_key" } });
  });
});

describe("which Space", () => {
  const imported = async (fake: ReturnType<typeof mirabase>, more: Partial<JobTools> = {}, request: ImportRequest = EVERYTHING) => {
    const job = await jobFor(homeWith(files), fake.client, more);
    job.import(request);
    return { job, status: await finish(job) };
  };

  it("takes the person's own when nobody else reads it", async () => {
    const fake = mirabase([{ id: "spc_team", name: "Team", access_role: "owner", members: 5 }, MINE]);
    const { status } = await imported(fake);
    expect(status).toMatchObject({ phase: "done", result: { written: 3, space: { id: "spc_mine", readers: 1 } } });
    expect(new Set(fake.used)).toEqual(new Set(["spc_mine"]));
  });

  it.each([
    ["others read the own one", [{ ...MINE, members: 3 }]],
    ["there is no own one", [{ id: "spc_team", name: "Team", access_role: "owner", members: 5 }]],
    ["there are several", [{ ...MINE, id: "spc_1" }, { ...MINE, id: "spc_2" }]],
    ["who reads it is not known", [{ id: "spc_mine", name: "Mine", is_default: true, access_role: "owner" }]],
  ] satisfies [string, FakeSpace[]][])("asks when %s, and writes nothing before", async (_name, spaces) => {
    const fake = mirabase(spaces);
    const { job, status } = await imported(fake);
    expect(status.phase).toBe("choose");
    expect(status.spaces).toEqual(spaces.map(({ id, name, members }: FakeSpace) => ({ id, name, ...(members === undefined ? {} : { readers: members }) })));
    expect(fake.calls).toEqual([]);
    const id = spaces.at(-1)?.id as string;
    job.import({ ...EVERYTHING, space: id });
    expect(await finish(job)).toMatchObject({ phase: "done", result: { written: 3, space: { id } } });
    expect(new Set(fake.used)).toEqual(new Set([id]));
  });

  it("says when the key cannot write, and when there is nowhere to", async () => {
    const readOnly = mirabase([MINE], ["knowledge:read"]);
    expect((await imported(readOnly)).status).toMatchObject({ phase: "ready", problem: { why: "cannot_write" } });
    const none = mirabase([{ ...MINE, access_role: "viewer" }]);
    expect((await imported(none)).status).toMatchObject({ phase: "ready", problem: { why: "no_space" } });
    expect([...readOnly.calls, ...none.calls]).toEqual([]);
  });

  it("looks again right before the first write", async () => {
    const fake = mirabase();
    const { whoami } = fake.client;
    const client = {
      ...fake.client,
      whoami: async () => {
        // Once for the key, once for the Space, and once more before writing: then somebody has joined.
        if (fake.state.asked === 2) fake.state.spaces = [{ ...MINE, members: 2 }];
        return whoami();
      },
    } as Target & SpaceSource;
    const { status } = await imported({ ...fake, client });
    expect(status).toMatchObject({ phase: "ready", problem: { why: "readers_changed" } });
    expect(fake.current()).toEqual([]);
  });

  it("takes the one the command names", async () => {
    const fake = mirabase([MINE, { id: "spc_team", name: "Team", access_role: "owner", members: 5 }]);
    const { job, status } = await imported(fake, { space: "spc_team" });
    expect(job.view().space).toBe("spc_team");
    expect(status).toMatchObject({ phase: "done", result: { space: { id: "spc_team", readers: 5 } } });
  });
});

describe("another user of the computer", () => {
  // As Linux lists them: the port 0x1F90 is 8080, 0xC350 is 50000 and 0x0BB8 is 3000.
  const row = (local: string, remote: string, uid: number) => `   1: ${local} ${remote} 01 00000000:00000000 00:00000000 00000000  ${String(uid)}        0 12345 1 0000000000000000 20 4 30 10 -1`;
  const table = ["  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode", row("0100007F:1F90", "0100007F:C350", 1000), row("0100007F:C350", "0100007F:1F90", 1001), row("0100007F:0BB8", "0100007F:1F90", 1000), row("0100007F:0BB9", "0100007F:1F90", 0)].join("\n");
  const wide = row("0000000000000000FFFF00000100007F:0BBA", "0000000000000000FFFF00000100007F:1F90", 1001);

  it("is told by the connection", () => {
    const of = (from: number) => otherUser(from, 8080, 1000, [table, wide]);
    expect([of(50_000), of(3000), of(3001), of(3002), of(3003)]).toEqual([true, false, false, true, false]);
    // Not known here (macOS, Windows): the code alone decides.
    expect(otherUser(50_000, 8080, 1000, [])).toBe(false);
  });

  it("gets no answer at all", async () => {
    const job = await jobFor(homeWith(files), mirabase().client);
    const page = await servePage(job, { stranger: () => true });
    pages.push(page);
    await expect(send(page.origin, "/")).rejects.toThrow();
  });
});

describe("what the buttons do", () => {
  it("does nothing before Import: no request, no file", async () => {
    const computer = homeWith(files);
    const before = snapshot(computer.home);
    const connect = vi.fn();
    const job = await jobFor(computer, mirabase().client, { connect });
    const page = await servePage(job);
    pages.push(page);
    const { get } = await signedIn({ page, code: new URL(page.address).hash.slice(1) });
    await get("/api/review");
    await get("/api/progress");
    expect(connect).not.toHaveBeenCalled();
    expect(snapshot(computer.home)).toEqual(before);
  });

  it("imports, offers only what is new the next time, and takes it back", async () => {
    const computer = homeWith(files);
    const fake = mirabase();
    const job = await jobFor(computer, fake.client);
    const [question] = job.view().questions;
    job.import({ ...EVERYTHING, answers: { [question?.id as string]: "b" } });
    expect(() => job.import(EVERYTHING)).toThrow(BusyError);
    expect(await finish(job)).toMatchObject({ phase: "done", result: { written: 4, failed: 0, withheld: 0 } });
    expect(fake.current()).toContain("Requests time out after 60 seconds");
    expect(fake.current()).not.toContain("Requests time out after 30 seconds");
    expect(job.view().last).toMatchObject({ created: 4, changed: 0 });

    put(computer.home, { ".codex/AGENTS.md": `${files[".codex/AGENTS.md"]}\n- Tests run before a commit` });
    const later = await jobFor(computer, fake.client);
    expect(later.view().items.map(({ text }) => text)).toEqual(["Tests run before a commit"]);
    expect(later.view()).toMatchObject({ known: 4, last: { created: 4 } });
    later.undo();
    expect(await finish(later)).toMatchObject({ phase: "undone", undone: { removed: 4, failed: 0 } });
    expect(fake.current()).toEqual([]);
  });

  it("stops after the item in flight, and goes on later", async () => {
    const fake = mirabase();
    const job = await jobFor(homeWith(files), fake.client);
    fake.lose((method) => {
      if (method === "memories.create") job.stop();
      return undefined;
    });
    job.import(EVERYTHING);
    const status = await finish(job);
    expect(status.phase).toBe("done");
    expect(status.problem).toBeUndefined();
    const { written, failed } = status.result as { written: number; failed: number };
    expect(failed).toBe(0);
    expect(written).toBeGreaterThan(0);
    expect(written).toBeLessThan(3);
    fake.lose(() => undefined);
    job.import(EVERYTHING);
    expect((await finish(job)).result).toMatchObject({ written: 3 - written, failed: 0 });
    expect(fake.current()).toHaveLength(3);
  });

  it("says why it ended early, and what failed", async () => {
    const fake = mirabase();
    fake.refuse((method) => {
      if (method === "memories.create" && fake.current().length === 1) throw apiError(402, "payment_required");
    });
    const job = await jobFor(homeWith(files), fake.client);
    job.import(EVERYTHING);
    expect(await finish(job)).toMatchObject({ phase: "done", problem: { why: "plan" }, result: { written: 1 } });

    const some = mirabase();
    some.refuse((_method, [body]) => {
      if (JSON.stringify(body)?.includes("Dates look")) throw apiError(422, "invalid");
    });
    const other = await jobFor(homeWith(files), some.client);
    other.import(EVERYTHING);
    expect(await finish(other)).toMatchObject({ phase: "done", result: { written: 2, failed: 1, reason: expect.any(String) } });
    expect(other.view().items.map(({ text }) => text)).toContain("Dates look like 2026-12-24");
  });

  it("takes nothing back with the key of another account", async () => {
    const computer = homeWith(files);
    const mine = mirabase();
    const job = await jobFor(computer, mine.client);
    job.import(EVERYTHING);
    await finish(job);
    const other = await jobFor(computer, mirabase([{ ...MINE, id: "spc_other" }]).client);
    other.undo();
    expect(await finish(other)).toMatchObject({ phase: "ready", problem: { why: "cannot_write" } });
    const again = await jobFor(computer, mine.client);
    again.undo();
    expect(await finish(again)).toMatchObject({ phase: "undone", undone: { removed: 3 } });
    expect(mine.current()).toEqual([]);
  });

  it("says so when another import runs", async () => {
    const computer = homeWith(files);
    const fake = mirabase();
    const [job, second] = [await jobFor(computer, fake.client), await jobFor(computer, fake.client)];
    let status: Promise<Status> | undefined;
    fake.lose(() => (status ??= (second.import(EVERYTHING), finish(second))).then(() => undefined));
    job.import(EVERYTHING);
    expect(await finish(job)).toMatchObject({ phase: "done", result: { written: 3 } });
    expect(await status).toMatchObject({ phase: "ready", problem: { why: "running" } });
  });

  it("refuses to take back what was never imported", async () => {
    const computer = homeWith(files);
    const job = await jobFor(computer, mirabase().client);
    expect(() => job.undo()).toThrow(BadRequestError);
    expect(existsSync(stateFolder(computer))).toBe(false);
  });
});

describe("what the page counts", () => {
  it("agrees with the importer for every choice", async () => {
    const computer = homeWith(files);
    const project = (name: string) => `.claude/projects/${encoded(`${computer.home}/work/${name}`)}/memory`;
    put(computer.home, {
      [`${project("shop")}/a.md`]: "Prices are kept in cents.",
      [`${project("shop")}/b.md`]: "The shop closes at 18:00.",
      [`${project("blog")}/a.md`]: "Posts are written in Markdown.",
      ".gemini/GEMINI.md": "- Reply in plain English\n- Requests time out after 60 seconds",
    });
    const seen = review(await scan(computer), undefined);
    const job = await jobFor(computer, mirabase().client);
    const view = job.view();
    expect(view.questions.length).toBeGreaterThan(0);
    let seed = 7;
    const chance = () => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647;
    for (let round = 0; round < 300; round += 1) {
      const choice = newChoice();
      for (let step = 0; step < 6; step += 1) {
        const agent = view.agents[Math.floor(chance() * view.agents.length)]?.id;
        const item = view.items[Math.floor(chance() * view.items.length)]?.id as string;
        if (chance() < 0.4 && agent !== undefined) setAgent(view, choice, agent, chance() < 0.4);
        else setItems(view, choice, new Set([item]), chance() < 0.5);
      }
      for (const { id } of view.questions) if (chance() < 0.7) choice.answers.set(id, (["a", "b", "both"] as const)[Math.floor(chance() * 3)] ?? "a");
      const { memories, texts } = decide(seen, requestFor(view, choice));
      const wanted = [...memories.map(({ memory }) => memory.id), ...texts.map(({ text }) => text.id)].sort();
      expect(selected(view, choice).items.map(({ id }) => id).sort()).toEqual(wanted);
    }
  });

  it("keeps a memory that a ticked agent also has, and ticks one of an agent that is off alone", async () => {
    const view = (await jobFor(homeWith(files), mirabase().client)).view();
    const of = (agent: string) => view.items.filter(({ origins }) => origins.some((origin) => origin.agent === agent));
    const choice = newChoice();
    setAgent(view, choice, "claude-code", false);
    expect(selected(view, choice).items.map(({ text }) => text)).toContain("Reply in plain English");
    const own = of("claude-code").find(({ text }) => text === HOSTILE);
    setItems(view, choice, new Set([own?.id as string]), true);
    expect(ticks(of("claude-code"), choice)).toBe("some");
    setAgent(view, choice, "claude-code", true);
    expect(ticks(of("claude-code"), choice)).toBe("all");
    expect(requestFor(view, choice)).toEqual(EVERYTHING);
  });

  it("has every word in both languages, and follows the browser", () => {
    expect(Object.keys(ZH).sort()).toEqual(Object.keys(EN).sort());
    expect(Object.keys(ZH.problems).sort()).toEqual(Object.keys(EN.problems).sort());
    expect(Object.keys(ZH.reasons).sort()).toEqual(Object.keys(EN.reasons).sort());
    expect(wordsFor(["fr", "zh-Hans-CN", "en"])).toBe(ZH);
    expect(wordsFor(["en-GB", "zh"])).toBe(EN);
    expect(wordsFor(["fr"])).toBe(EN);
  });
});
