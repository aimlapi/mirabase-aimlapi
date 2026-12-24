/** `mirabase-migrate agents` in a terminal: opens the page, and says there what the page cannot. */
import { homedir } from "node:os";
import type { ReadStream } from "node:tty";

import { scan } from "../agents/scan.js";
import type { SpaceSource } from "../agents/space.js";
import type { ScanOptions } from "../agents/types.js";
import type { Target } from "../run.js";
import { Job } from "./job.js";
import { readHidden } from "./key.js";
import { openInBrowser } from "./open.js";
import { type PageOptions, servePage } from "./server.js";
import type { Status } from "./view.js";

export interface PageTools {
  readonly api: string;
  readonly origin: string;
  readonly cloud: boolean;
  readonly space?: string;
  readonly key?: string;
  readonly connect: (key: string) => Promise<Target & SpaceSource>;
  readonly signal: AbortSignal;
  /** As Ctrl-C does, which a terminal does not turn into a signal while the key is read. */
  readonly interrupt: () => void;
  readonly computer?: ScanOptions;
  readonly input?: ReadStream;
  readonly say?: (line: string) => void;
  readonly open?: (address: string) => Promise<boolean>;
  readonly page?: PageOptions;
}

const EN = {
  looking: "Looking for memories on this computer. Nothing is sent.",
  page: (address: string) => `Opening ${address}`,
  byHand: (address: string) => `No browser could be opened. Open this address on this computer:\n${address}`,
  stop: "Close the page or press Ctrl-C to end.",
  key: "\nPaste your Mirabase key and press Enter. It is not shown and not saved.",
  keyAgain: "That key was not accepted. Paste it again.",
  thanks: "Go back to the page.",
  imported: (written: number, failed: number) => `Imported ${String(written)}${failed > 0 ? `, ${String(failed)} failed` : ""}.`,
  undone: (removed: number, restored: number) => `Undone: ${String(removed)} removed${restored > 0 ? `, ${String(restored)} put back` : ""}.`,
};
const ZH: typeof EN = {
  looking: "正在找这台电脑上的记忆。不会发送任何东西。",
  page: (address) => `正在打开 ${address}`,
  byHand: (address) => `没能打开浏览器。请在这台电脑上打开这个地址：\n${address}`,
  stop: "关掉页面或按 Ctrl-C 就会结束。",
  key: "\n粘贴你的 Mirabase 密钥，按回车。不会显示，也不会保存。",
  keyAgain: "这个密钥不对，请再粘贴一次。",
  thanks: "好了，回到页面。",
  imported: (written, failed) => `已导入 ${String(written)} 条${failed > 0 ? `，${String(failed)} 条没有成功` : ""}。`,
  undone: (removed, restored) => `已撤销：移走 ${String(removed)} 条${restored > 0 ? `，恢复 ${String(restored)} 条` : ""}。`,
};

export async function pageCommand(tools: PageTools): Promise<number> {
  const computer = tools.computer ?? { home: homedir(), env: process.env, platform: process.platform };
  const { signal, input = process.stdin, say = (line) => console.log(line), open = openInBrowser } = tools;
  const words = /^zh/iu.test(computer.env.LC_ALL || computer.env.LC_MESSAGES || computer.env.LANG || "") ? ZH : EN;
  say(words.looking);
  const found = await scan(computer, signal);
  if (signal.aborted) return 130;

  let failed = false;
  const job = new Job(found, {
    computer,
    api: tools.api,
    origin: tools.origin,
    cloud: tools.cloud,
    connect: tools.connect,
    ...(tools.space === undefined ? {} : { space: tools.space }),
    ...(tools.key === undefined ? {} : { key: tools.key }),
    askKey: async (stopped, refused) => {
      say(refused ? words.keyAgain : words.key);
      const key = await readHidden(input, stopped, tools.interrupt);
      if (key !== undefined) say(words.thanks);
      return key;
    },
    onEnd: ({ phase, result, undone, problem }: Status) => {
      if (phase === "done" && result !== undefined) say(words.imported(result.written, result.failed));
      if (phase === "undone" && undone !== undefined) say(words.undone(undone.removed, undone.restored));
      failed = problem !== undefined || (result?.failed ?? 0) + (undone?.failed ?? 0) > 0;
    },
  });
  const page = await servePage(job, tools.page);
  let interrupted = false;
  const stop = () => {
    interrupted = job.busy;
    job.stop();
    void job.idle().then(() => page.close());
  };
  signal.addEventListener("abort", stop);
  try {
    say(words.page(page.origin));
    if (!(await open(page.address))) say(words.byHand(page.address));
    say(words.stop);
    await page.ended;
    await job.idle();
  } finally {
    signal.removeEventListener("abort", stop);
    await page.close();
  }
  return interrupted ? 130 : failed ? 1 : 0;
}
