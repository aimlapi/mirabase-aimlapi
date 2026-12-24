/**
 * The key of the person's Mirabase: from the environment, or pasted into the terminal, where it is not shown. It stays
 * in the memory of this process. The page never sees it, and nothing writes it down.
 */
import type { ReadStream } from "node:tty";

/** Reads one line without showing it. Resolves to undefined when the signal ends it. */
export function readHidden(input: ReadStream, signal: AbortSignal, interrupt: () => void): Promise<string | undefined> {
  return new Promise((resolve) => {
    let typed = "";
    const end = (value: string | undefined) => {
      input.off("data", read);
      input.off("end", ended);
      signal.removeEventListener("abort", stopped);
      input.setRawMode(false);
      input.pause();
      resolve(value);
    };
    const stopped = () => end(undefined);
    const ended = () => end(undefined);
    const read = (chunk: string) => {
      // The marks some terminals put around pasted text, and the codes of arrow keys, are not part of a key.
      for (const char of chunk.replace(/\u001b\[[0-9;]*[A-Za-z~]/gu, "")) {
        if (char === "\r" || char === "\n") {
          if (typed.trim() === "") continue;
          return end(typed.trim());
        }
        if (char === "\u0003") {
          end(undefined);
          return interrupt();
        }
        if (char === "\u007f" || char === "\b") typed = typed.slice(0, -1);
        else if (char === "\u0015") typed = "";
        else if (char >= " ") typed += char;
      }
    };
    if (signal.aborted) return resolve(undefined);
    signal.addEventListener("abort", stopped);
    input.setEncoding("utf8");
    input.setRawMode(true);
    input.on("data", read);
    input.on("end", ended);
    input.resume();
  });
}

/** Whether a key may be sent to this address: over an open connection only to this computer. */
export function isSafeFor(api: string): boolean {
  let url: URL;
  try {
    url = new URL(api);
  } catch {
    return false;
  }
  if (url.protocol === "https:") return true;
  return url.protocol === "http:" && /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])$/u.test(url.hostname);
}
