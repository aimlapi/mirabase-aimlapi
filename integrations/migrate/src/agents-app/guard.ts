/**
 * The page shows private text, so the server answers this page only. Another site cannot reach it (Host, Origin and
 * Sec-Fetch-Site), and another program on this computer that finds the port gets an empty page: everything else needs a
 * token, which the page gets once, for a code that only the opened address carries.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";

export const TOKEN_HEADER = "x-mirabase-page";
export const BODY_MAX = 256 * 1024;
const CODE_FOR_MS = 2 * 60 * 1000;

/** Sent with every answer. */
export const HEADERS: Readonly<Record<string, string>> = {
  "content-security-policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "cross-origin-resource-policy": "same-origin",
  "cross-origin-opener-policy": "same-origin",
  "cache-control": "no-store",
};

/**
 * Whether a connection comes from another user of the computer, by Linux's list of connections. Root may look at
 * everything anyway. Where the connection is not listed, the code alone decides.
 */
export function otherUser(from: number, to: number, uid: number, lists: readonly string[]): boolean {
  const ends = [from, to].map((port) => port.toString(16).toUpperCase().padStart(4, "0"));
  const owners = lists.flatMap((list) =>
    list.split("\n").flatMap((line) => {
      const [, local, remote, , , , , owner] = line.trim().split(/\s+/u);
      return local?.split(":")[1] === ends[0] && remote?.split(":")[1] === ends[1] ? [Number(owner)] : [];
    }),
  );
  return owners.length > 0 && !owners.some((owner) => owner === uid || owner === 0);
}

const secret = (): string => randomBytes(32).toString("base64url");
const digest = (value: string): Buffer => createHash("sha256").update(value).digest();
const same = (a: string, b: string): boolean => timingSafeEqual(digest(a), digest(b));

export class Guard {
  private code: string | undefined = secret();
  private readonly codeUntil: number;
  private readonly token = secret();

  constructor(
    private readonly port: number,
    private readonly now: () => number = Date.now,
  ) {
    this.codeUntil = now() + CODE_FOR_MS;
  }

  get origin(): string {
    return `http://127.0.0.1:${String(this.port)}`;
  }

  /** The address to open. What follows `#` is never sent to a server or written into a log of one. */
  get address(): string {
    return `${this.origin}/#${this.code ?? ""}`;
  }

  /** Swaps the code for the token. It works once, and for two minutes. */
  exchange(code: unknown): string | undefined {
    if (this.code === undefined || typeof code !== "string" || this.now() > this.codeUntil || !same(code, this.code)) return undefined;
    this.code = undefined;
    return this.token;
  }

  /** Why a request is refused, or undefined when it may go on. */
  refuse(request: IncomingMessage, kind: "file" | "session" | "api"): { readonly status: number; readonly error: string } | undefined {
    const { headers, method } = request;
    if (headers.host !== `127.0.0.1:${String(this.port)}`) return { status: 403, error: "host" };
    const site = headers["sec-fetch-site"];
    if (site !== undefined && site !== "same-origin" && !(kind === "file" && site === "none")) return { status: 403, error: "site" };
    if (headers.origin !== undefined && headers.origin !== this.origin) return { status: 403, error: "origin" };
    if (kind === "file") return undefined;
    if (method === "POST") {
      if (headers.origin === undefined) return { status: 403, error: "origin" };
      if (!/^application\/json(?:\s*;|$)/iu.test(headers["content-type"] ?? "")) return { status: 415, error: "type" };
    }
    if (kind === "session") return undefined;
    const token = headers[TOKEN_HEADER];
    return typeof token === "string" && same(token, this.token) ? undefined : { status: 401, error: "token" };
  }
}
