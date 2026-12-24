/** What the page says, in Chinese and English. */
import type { LeftOut } from "../../agents/types.js";
import type { Problem } from "../view.js";

const number = (value: number, language: string) => value.toLocaleString(language);
const n = (value: number, one: string, many: string) => `${number(value, "en")} ${value === 1 ? one : many}`;
const z = (value: number) => number(value, "zh-CN");
/** Long waits in minutes, short ones in seconds. */
const zhTime = (seconds: number) => (seconds < 90 ? `${z(Math.max(10, Math.ceil(seconds / 10) * 10))} 秒` : `${z(Math.ceil(seconds / 60))} 分钟`);
const enTime = (seconds: number) => (seconds < 90 ? `${number(Math.max(10, Math.ceil(seconds / 10) * 10), "en")} seconds` : `${number(Math.ceil(seconds / 60), "en")} minutes`);

export interface Words {
  readonly lang: string;
  readonly title: string;
  readonly loading: string;
  readonly found: (places: number) => string;
  readonly foundNew: (items: number) => string;
  readonly merged: (items: number) => string;
  readonly noneMerged: string;
  readonly restKnown: string;
  readonly nothingSent: string;
  readonly blue: (items: number) => string;
  readonly perCell: (items: number) => string;
  readonly projects: (count: number) => string;
  readonly everywhere: string;
  readonly noProject: string;
  readonly projectName: string;
  readonly keptAsFile: string;
  readonly comma: string;
  readonly alsoIn: (agents: string) => string;
  readonly outNote: string;
  readonly questions: (count: number) => string;
  readonly questionsNote: string;
  readonly both: string;
  readonly inMirabase: string;
  readonly textMissing: string;
  readonly alike: (groups: number) => string;
  readonly secrets: (count: number) => string;
  readonly unread: (count: number) => string;
  readonly skipped: (count: number) => string;
  readonly line: (line: number) => string;
  readonly reasons: Readonly<Record<LeftOut["reason"], string>>;
  readonly where: string;
  readonly whereNamed: string;
  readonly takes: (seconds: number) => string;
  readonly import: (items: number) => string;
  readonly importRest: (items: number) => string;
  readonly importNone: string;
  readonly keyTitle: string;
  readonly keyLead: string;
  readonly keyRefused: string;
  readonly keyMake: string;
  readonly cancel: string;
  readonly checking: string;
  readonly chooseTitle: string;
  readonly chooseLead: string;
  readonly chooseButton: string;
  readonly readers: (count: number | undefined) => string;
  readonly importing: (done: number, total: number) => string;
  readonly importingLead: string;
  readonly left: (seconds: number) => string;
  readonly waitRate: (seconds: number) => string;
  readonly waitConnection: (seconds: number) => string;
  readonly stop: string;
  readonly stopping: string;
  readonly done: (items: number) => string;
  readonly doneSome: (items: number, failed: number) => string;
  /** It ended before everything was sent. */
  readonly doneRest: (items: number, rest: number) => string;
  readonly doneNone: string;
  readonly doneIn: (space: string, readers: number | undefined) => string;
  readonly withheld: (items: number) => string;
  readonly undo: string;
  readonly undoConfirm: (items: number) => string;
  readonly undoing: string;
  readonly undone: string;
  readonly undoneSome: string;
  readonly undoneLead: (removed: number, restored: number, kept: number) => string;
  readonly nothingNew: string;
  readonly last: (date: string, items: number) => string;
  readonly connect: string;
  readonly connectNote: string;
  readonly copy: string;
  readonly copied: string;
  readonly nothing: string;
  readonly looked: (agents: string) => string;
  readonly ended: string;
  readonly endedLead: string;
  readonly open: string;
  readonly openLead: string;
  readonly problems: Readonly<Record<Problem, string>>;
}

export const ZH: Words = {
  lang: "zh-CN",
  title: "导入 agent 的记忆",
  loading: "正在读取…",
  found: (places) => `找到 ${z(places)} 条记忆`,
  foundNew: (items) => `有 ${z(items)} 条新的记忆`,
  merged: (items) => `重复的合并后，是 ${z(items)} 条。`,
  noneMerged: "没有重复的。",
  restKnown: "其他的已经导入过。",
  nothingSent: "现在还什么都没有发送。",
  blue: (items) => `${z(items)} 条在几个地方都写过，各合成一条`,
  perCell: (items) => `一格代表 ${z(items)} 条`,
  projects: (count) => `${z(count)} 个项目`,
  everywhere: "所有项目都适用",
  noProject: "没有写明项目",
  projectName: "项目名称",
  keptAsFile: "较长，存成文件",
  comma: "、",
  alsoIn: (agents) => `${agents} 里也有`,
  outNote: "去掉勾的不导入，以后也不再问。",
  questions: (count) => `${z(count)} 处说法不同，选一个`,
  questionsNote: "没选的先不导入。",
  both: "都留",
  inMirabase: "Mirabase 里",
  textMissing: "（改过，但没找到新的内容）",
  alike: (groups) => `${z(groups)} 组看起来相近，都保留了`,
  secrets: (count) => `${z(count)} 处像是密码，不会导入`,
  unread: (count) => `${z(count)} 处没能读全`,
  skipped: (count) => `另外 ${z(count)} 处不算记忆，跳过了`,
  line: (line) => `第 ${z(line)} 行`,
  reasons: {
    secret: "像是密码",
    index: "只是目录",
    copy: "同一份文件的副本",
    archive: "agent 已归档",
    persona: "agent 对自己的描述",
    daily_note: "每日笔记",
    import_line: "只写了另一个文件的名字",
    unreadable: "打不开",
    too_large: "文件太大",
    limit: "文件太多，只读了一部分",
    link_outside: "链接到了别的地方",
    changed_in_mirabase: "你在 Mirabase 里改过，没有覆盖",
  },
  where: "导入到你自己的空间，不进团队空间。之后可以撤销。",
  whereNamed: "导入到你在命令里指定的空间。之后可以撤销。",
  takes: (seconds) => `大约要 ${zhTime(seconds)}。`,
  import: (items) => `导入 ${z(items)} 条`,
  importRest: (items) => `导入剩下的 ${z(items)} 条`,
  importNone: "没有要导入的",
  keyTitle: "回到终端，粘贴密钥",
  keyLead: "粘贴后按回车。密钥不会显示，也不会保存。",
  keyRefused: "刚才的密钥不对，请再粘贴一次。",
  keyMake: "还没有密钥？去创建一个",
  cancel: "取消",
  checking: "正在连接…",
  chooseTitle: "选一个空间",
  chooseLead: "能看到所选空间的人，也能看到导入的记忆。",
  chooseButton: "导入到这里",
  readers: (count) => (count === undefined ? "查不到谁能看到" : count === 1 ? "只有你能看到" : `${z(count)} 个成员能看到`),
  importing: (done, total) => `正在导入 ${z(done)} / ${z(total)}`,
  importingLead: "可以关掉这个页面，但别关终端。",
  left: (seconds) => `大约还要 ${zhTime(seconds)}。`,
  waitRate: (seconds) => `Mirabase 限制了速度，${z(seconds)} 秒内继续。`,
  waitConnection: (seconds) => `连接断了，${z(seconds)} 秒内再试。`,
  stop: "停止",
  stopping: "正在停止…",
  done: (items) => `已导入 ${z(items)} 条`,
  doneSome: (items, failed) => `导入了 ${z(items)} 条，${z(failed)} 条没有成功`,
  doneRest: (items, rest) => `已导入 ${z(items)} 条，还剩 ${z(rest)} 条`,
  doneNone: "没有导入任何东西",
  doneIn: (space, readers) => `在空间“${space}”里，${readers === undefined ? "查不到谁能看到" : readers === 1 ? "只有你能看到" : `${z(readers)} 个成员能看到`}。`,
  withheld: (items) => `${z(items)} 条加上项目名后像是密码，没有发送。`,
  undo: "撤销",
  undoConfirm: (items) => `确认撤销 ${z(items)} 条`,
  undoing: "正在撤销",
  undone: "已撤销",
  undoneSome: "撤销了一部分",
  undoneLead: (removed, restored, kept) => `${[removed > 0 ? `从 Mirabase 移走了 ${z(removed)} 条` : "", restored > 0 ? `${z(restored)} 条恢复了原来的内容` : "", kept > 0 ? `${z(kept)} 条原来就有或你改过，没有动` : ""].filter((part) => part !== "").join("，") || "没有需要撤销的"}。`,
  nothingNew: "没有新的记忆",
  last: (date, items) => `上次导入：${date}，${z(items)} 条。`,
  connect: "让我的 agent 用上这些记忆",
  connectNote: "在终端运行。它会先问你，再改 agent 的设置。",
  copy: "复制",
  copied: "已复制",
  nothing: "没有找到 agent 的记忆",
  looked: (agents) => `看过这些：${agents}。`,
  ended: "这个页面已经结束",
  endedLead: "要再用，就在终端里再运行一次：",
  open: "请从终端打开",
  openLead: "运行这条命令，它会打开这个页面：",
  problems: {
    key: "密钥不对，或者已经失效。",
    not_allowed: "这个密钥没有权限做这件事。",
    plan: "你的 Mirabase 账户付费有问题，所以没有继续。",
    quota: "这个月的写入次数用完了。下个月再运行一次，会接着导入。",
    busy: "Mirabase 一直很忙。过一会儿再试，会接着做。",
    unreachable: "连不上 Mirabase。检查网络后再试。",
    settings: "Mirabase 的地址或密钥设置不对。",
    repeated: "连续几条都没有成功，先停下了。",
    no_key: "没有密钥。先设好环境变量 MIRABASE_API_KEY，再运行一次。",
    insecure: "这个 Mirabase 地址没有加密（http），所以没有把密钥发过去。",
    cannot_write: "这个密钥不能写入记忆。请换一个能读写的密钥。",
    no_space: "这个密钥没有能写入的空间。",
    readers_changed: "刚刚有人加入或离开了这个空间，所以什么都没有发送。请再按一次。",
    running: "另一个导入正在进行。等它结束再试。",
    other: "出了点问题。",
  },
};

export const EN: Words = {
  lang: "en",
  title: "Import your agents' memories",
  loading: "Reading…",
  found: (places) => `Found ${n(places, "memory", "memories")}`,
  foundNew: (items) => n(items, "new memory", "new memories"),
  merged: (items) => `${number(items, "en")} once the repeats are merged.`,
  noneMerged: "Nothing is there twice.",
  restKnown: "The others were imported before.",
  nothingSent: "Nothing has been sent yet.",
  blue: (items) => `${number(items, "en")} ${items === 1 ? "was" : "were"} written in several places, now one each`,
  perCell: (items) => `One square is ${number(items, "en")} memories`,
  projects: (count) => n(count, "project", "projects"),
  everywhere: "For every project",
  noProject: "No project named",
  projectName: "Project name",
  keptAsFile: "Longer, kept as a file",
  comma: ", ",
  alsoIn: (agents) => `also in ${agents}`,
  outNote: "What you untick is not imported, and you are not asked again.",
  questions: (count) => `${n(count, "disagreement", "disagreements")}: pick one`,
  questionsNote: "Without a pick, neither is imported for now.",
  both: "Keep both",
  inMirabase: "In Mirabase",
  textMissing: "(changed, but the new text was not found)",
  alike: (groups) => `${n(groups, "group looks", "groups look")} alike, all kept`,
  secrets: (count) => `${n(count, "place looks", "places look")} like a password, not imported`,
  unread: (count) => `${n(count, "place", "places")} could not be fully read`,
  skipped: (count) => `${n(count, "other place", "other places")} skipped, not a memory`,
  line: (line) => `line ${number(line, "en")}`,
  reasons: {
    secret: "Looks like a password",
    index: "Only a table of contents",
    copy: "Copy of the same file",
    archive: "Archived by the agent",
    persona: "The agent's description of itself",
    daily_note: "Daily note",
    import_line: "Only names another file",
    unreadable: "Could not be opened",
    too_large: "File too large",
    limit: "Too many files, only some were read",
    link_outside: "Links to somewhere else",
    changed_in_mirabase: "You changed it in Mirabase, so it was left alone",
  },
  where: "Goes into your own Space, not a team Space. You can undo it.",
  whereNamed: "Goes into the Space you named in the command. You can undo it.",
  takes: (seconds) => `Takes about ${enTime(seconds)}.`,
  import: (items) => `Import ${number(items, "en")}`,
  importRest: (items) => `Import the other ${number(items, "en")}`,
  importNone: "Nothing to import",
  keyTitle: "Paste your key in the terminal",
  keyLead: "Then press Enter. The key is not shown and not saved.",
  keyRefused: "That key was not accepted. Paste it again.",
  keyMake: "No key yet? Create one",
  cancel: "Cancel",
  checking: "Connecting…",
  chooseTitle: "Choose a Space",
  chooseLead: "Whoever can see the Space you choose can see the imported memories.",
  chooseButton: "Import here",
  readers: (count) => (count === undefined ? "Could not check who sees it" : count === 1 ? "Only you see it" : `${number(count, "en")} members see it`),
  importing: (done, total) => `Importing ${number(done, "en")} / ${number(total, "en")}`,
  importingLead: "You can close this page, but keep the terminal open.",
  left: (seconds) => `About ${enTime(seconds)} left.`,
  waitRate: (seconds) => `Mirabase limits the speed. It goes on within ${n(seconds, "second", "seconds")}.`,
  waitConnection: (seconds) => `The connection was lost. It tries again within ${n(seconds, "second", "seconds")}.`,
  stop: "Stop",
  stopping: "Stopping…",
  done: (items) => `Imported ${n(items, "memory", "memories")}`,
  doneSome: (items, failed) => `Imported ${number(items, "en")}, ${number(failed, "en")} failed`,
  doneRest: (items, rest) => `Imported ${number(items, "en")}, ${number(rest, "en")} to go`,
  doneNone: "Nothing was imported",
  doneIn: (space, readers) => `In the Space “${space}”. ${readers === undefined ? "Could not check who sees it" : readers === 1 ? "Only you see it" : `${number(readers, "en")} members see it`}.`,
  withheld: (items) => `${number(items, "en")} ${items === 1 ? "looks" : "look"} like a password together with the project's name, and ${items === 1 ? "was" : "were"} not sent.`,
  undo: "Undo",
  undoConfirm: (items) => `Yes, undo ${number(items, "en")}`,
  undoing: "Undoing",
  undone: "Undone",
  undoneSome: "Partly undone",
  undoneLead: (removed, restored, kept) => `${[removed > 0 ? `${number(removed, "en")} removed from Mirabase` : "", restored > 0 ? `${number(restored, "en")} put back to the earlier text` : "", kept > 0 ? `${number(kept, "en")} left alone, because you had or changed them` : ""].filter((part) => part !== "").join(", ") || "There was nothing to undo"}.`,
  nothingNew: "No new memories",
  last: (date, items) => `Last import: ${date}, ${number(items, "en")}.`,
  connect: "Let my agents use these memories",
  connectNote: "Run this in a terminal. It asks before it changes an agent's settings.",
  copy: "Copy",
  copied: "Copied",
  nothing: "No agent memories found",
  looked: (agents) => `Looked for: ${agents}.`,
  ended: "This page has ended",
  endedLead: "To use it again, run this in a terminal:",
  open: "Open this from a terminal",
  openLead: "Run this command. It opens this page:",
  problems: {
    key: "The key is wrong or no longer valid.",
    not_allowed: "This key is not allowed to do that.",
    plan: "There is a problem with the payment of your Mirabase account, so it stopped.",
    quota: "This month's writes are used up. Run it again next month and it goes on.",
    busy: "Mirabase stayed busy. Try again later and it goes on.",
    unreachable: "Mirabase cannot be reached. Check the network and try again.",
    settings: "The address or the key of Mirabase is not set correctly.",
    repeated: "Several in a row failed, so it stopped.",
    no_key: "There is no key. Set the environment variable MIRABASE_API_KEY and run it again.",
    insecure: "This Mirabase address is not encrypted (http), so the key was not sent.",
    cannot_write: "This key cannot write memories. Use one that can read and write.",
    no_space: "This key has no Space it can write to.",
    readers_changed: "Somebody just joined or left the Space, so nothing was sent. Press the button again.",
    running: "Another import is running. Try again when it has ended.",
    other: "Something went wrong.",
  },
};

export const wordsFor = (languages: readonly string[]): Words => {
  for (const language of languages) {
    if (/^zh\b/iu.test(language)) return ZH;
    if (/^en\b/iu.test(language)) return EN;
  }
  return EN;
};

/** Characters that are not seen, or that turn the direction of a text around, are written out. */
export const visible = (text: string): string =>
  text.replace(/[\p{Cc}\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/gu, (char) => (char === "\n" || char === "\t" ? char : `[U+${(char.codePointAt(0) as number).toString(16).toUpperCase().padStart(4, "0")}]`));
