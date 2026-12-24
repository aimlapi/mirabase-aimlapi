import { type SpawnOptions, spawn } from "node:child_process";

type Spawn = (command: string, args: readonly string[], options: SpawnOptions) => { once(event: string, listener: (value: unknown) => void): unknown; unref(): void; readonly stdin?: { on(event: "error", listener: () => void): unknown; end(text: string): unknown } | null };

/**
 * Opens the page in the person's browser. The browser is another program, so it is not handed the key. False when there
 * was nothing to open it with. The address carries the code for the page, and on macOS and Linux every user of the
 * computer can list command lines: macOS gets it as input, and on Linux the server looks who asks (`otherUser`).
 */
export function openInBrowser(address: string, { platform = process.platform, env = process.env, run = spawn as Spawn }: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; run?: Spawn } = {}): Promise<boolean> {
  const { MIRABASE_API_KEY: _key, ...others } = env;
  const [command, ...args] = platform === "darwin" ? ["osascript"] : platform === "win32" ? ["rundll32", "url.dll,FileProtocolHandler"] : ["xdg-open"];
  return new Promise((resolve) => {
    const asInput = platform === "darwin";
    const child = run(command as string, asInput ? args : [...args, address], { env: others, stdio: [asInput ? "pipe" : "ignore", "ignore", "ignore"], detached: true });
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(`open location "${address}"\n`);
    child.once("error", () => resolve(false));
    child.once("exit", (code) => resolve(code === 0));
    // Some openers stay until the browser is closed.
    setTimeout(() => resolve(true), 3_000).unref();
    child.unref();
  });
}
