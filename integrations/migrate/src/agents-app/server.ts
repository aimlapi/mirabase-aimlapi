/** The local page: a few files, and the requests of `guard.ts`'s one session. It listens on 127.0.0.1 only. */
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo, Socket } from "node:net";

import { isObject } from "../plan.js";
import { BODY_MAX, Guard, HEADERS, otherUser } from "./guard.js";
import { BadRequestError, BusyError, type Job } from "./job.js";
import type { ImportRequest } from "./view.js";

/** Compiled and copied there by the build, also when this file runs from `src`. */
const FOLDER = new URL("../../dist/agents-app/page/", import.meta.url);
const SCRIPT = "text/javascript; charset=utf-8";
/** Nothing else is served. */
const FILES: Readonly<Record<string, readonly [file: string, type: string]>> = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/page.css": ["page.css", "text/css; charset=utf-8"],
  "/app.js": ["app.js", SCRIPT],
  "/choice.js": ["choice.js", SCRIPT],
  "/figure.js": ["figure.js", SCRIPT],
  "/words.js": ["words.js", SCRIPT],
  "/wordmark.svg": ["wordmark.svg", "image/svg+xml"],
  "/Geist-Variable.woff2": ["Geist-Variable.woff2", "font/woff2"],
  "/GeistMono-Variable.woff2": ["GeistMono-Variable.woff2", "font/woff2"],
};

export interface PageOptions {
  /** Without a request for this long the page ends, unless something runs. */
  readonly idleMs?: number;
  /** After the page was closed. Reloading it takes less. */
  readonly leaveMs?: number;
  readonly now?: () => number;
  /** Whether a connection comes from another user of this computer. */
  readonly stranger?: (socket: Socket) => boolean;
}

function isStranger({ remotePort, localPort }: Socket): boolean {
  if (process.platform !== "linux" || remotePort === undefined || localPort === undefined) return false;
  const lists = ["/proc/net/tcp", "/proc/net/tcp6"].flatMap((file) => {
    try {
      return [readFileSync(file, "utf8")];
    } catch {
      return [];
    }
  });
  return otherUser(remotePort, localPort, process.getuid?.() ?? 0, lists);
}

export interface Page {
  readonly address: string;
  readonly origin: string;
  /** Ends when the person closed the page and nothing runs any more, or after `close`. */
  readonly ended: Promise<void>;
  close(): Promise<void>;
}

class Answer extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function servePage(job: Job, { idleMs = 30 * 60 * 1000, leaveMs = 5_000, now, stranger = isStranger }: PageOptions = {}): Promise<Page> {
  let guard: Guard | undefined;
  let timer: NodeJS.Timeout | undefined;
  let end: () => void = () => undefined;
  const ended = new Promise<void>((resolve) => {
    end = resolve;
  });
  const endAfter = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!job.busy) return end();
      // What runs goes on without the page.
      void job.idle().then(() => endAfter(Math.min(ms, leaveMs)));
    }, ms);
  };

  const api: ReadonlyMap<string, (body: unknown) => unknown> = new Map<string, (body: unknown) => unknown>([
    ["GET /api/review", () => ({ version: job.status().version, view: job.view() })],
    ["GET /api/progress", () => job.status()],
    ["POST /api/import", (body) => (job.import(importRequest(body)), job.status())],
    ["POST /api/stop", () => (job.stop(), job.status())],
    ["POST /api/undo", () => (job.undo(), job.status())],
    ["POST /api/close", () => ({})],
  ]);

  async function answer(request: IncomingMessage, response: ServerResponse, allowed: Guard): Promise<void> {
    const { url = "", method = "" } = request;
    const isApi = url.startsWith("/api/");
    const refused = allowed.refuse(request, url === "/api/session" ? "session" : isApi ? "api" : "file");
    if (refused !== undefined) throw new Answer(refused.status, refused.error);
    if (!isApi) {
      // The address is looked up as it was sent: there is no path to follow.
      const known = Object.hasOwn(FILES, url) ? FILES[url] : undefined;
      if (known === undefined) throw new Answer(404, "not_found");
      if (method !== "GET") throw new Answer(405, "method");
      const [file, type] = known;
      const bytes = await readFile(new URL(file, FOLDER));
      response.writeHead(200, { ...HEADERS, "content-type": type, "content-length": bytes.length }).end(bytes);
      return;
    }
    const name = `${method} ${url}`;
    const isSession = name === "POST /api/session";
    const call = api.get(name);
    if (!isSession && typeof call !== "function") throw new Answer(404, "not_found");
    const body = method === "POST" ? await read(request) : undefined;
    let result: unknown;
    if (isSession) {
      const token = allowed.exchange(isObject(body) ? body.code : undefined);
      if (token === undefined) throw new Answer(401, "code");
      result = { token };
    } else if (typeof call === "function") result = call(body);
    endAfter(name === "POST /api/close" ? leaveMs : idleMs);
    send(response, 200, result);
  }

  const server = createServer({ requestTimeout: 30_000 }, (request, response) => {
    answer(request, response, guard as Guard).catch((error: unknown) => {
      const [status, message] =
        error instanceof Answer ? [error.status, error.message] : error instanceof BadRequestError ? [400, error.message] : error instanceof BusyError ? [409, "busy"] : [500, "error"];
      // The rest of a body that is too large is not read.
      if (status === 413) response.setHeader("connection", "close");
      if (!response.headersSent) send(response, status, { error: message });
      else response.destroy();
    });
  });
  server.on("connection", (socket) => {
    if (stranger(socket)) socket.destroy();
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  guard = new Guard((server.address() as AddressInfo).port, now);
  endAfter(idleMs);

  const close = () =>
    new Promise<void>((resolve) => {
      clearTimeout(timer);
      end();
      server.close(() => resolve());
      server.closeAllConnections();
    });
  return { address: guard.address, origin: guard.origin, ended, close };
}

function send(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { ...HEADERS, "content-type": "application/json; charset=utf-8" }).end(JSON.stringify(body));
}

async function read(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  if (Number(request.headers["content-length"] ?? 0) > BODY_MAX) throw new Answer(413, "too_large");
  // Leaving the loop must not cut the connection: the refusal is still to be sent.
  for await (const chunk of request.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > BODY_MAX) throw new Answer(413, "too_large");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    throw new Answer(400, "json");
  }
}

function importRequest(body: unknown): ImportRequest {
  const { leaveOut, names, answers, space, ...rest } = isObject(body) ? body : ({} as Record<string, unknown>);
  const strings = (value: unknown): value is Record<string, string> => isObject(value) && !Array.isArray(value) && Object.values(value).every((one) => typeof one === "string");
  const good =
    Array.isArray(leaveOut) &&
    leaveOut.every((id) => typeof id === "string") &&
    strings(names) &&
    strings(answers) &&
    Object.values(answers).every((one) => ["a", "b", "both"].includes(one)) &&
    (space === undefined || typeof space === "string");
  if (!good || Object.keys(rest).length > 0) throw new BadRequestError("form");
  return { leaveOut, names, answers, ...(space === undefined ? {} : { space }) } as ImportRequest;
}
