/** What counts as the same words, and what as the opposite of them. Plain code: it knows no synonyms and no translation. */
import { digestOf } from "../plan.js";

const FULL_WIDTH = /[\uFF00-\uFFEF\u3000]+/gu;
/** Capitals carry meaning in options (`-d`, `-D`), paths, addresses, file names, variables and names like `readFile`. */
const EXACT = /^-|[/\\_=~@$]|\S\.\S|\p{Ll}\p{Lu}/u;
/** `5M` and `5m`, and the keys `G` and `Shift+g`. "A" and "I" are words. */
const ONE_LETTER = /^\d.*\p{L}|^(?![aAiI]$)\p{L}$|\+\p{L}$/u;

/** Words that people write in capitals to stress them. Others in capitals are names: `TODO`, `API`, `YYYY-MM-DD`. */
const STRESSED = new Set("never always must not do don't only all any every no before after and or use avoid important note warning critical ask stop first".split(" "));

function small(word: string): string {
  const bare = word.replace(/^(?!-)\p{P}+|\p{P}+$/gu, "");
  const name = EXACT.test(bare) || ONE_LETTER.test(bare) || (/\p{Lu}.*\p{Lu}/u.test(bare) && !/\p{Ll}/u.test(bare) && !STRESSED.has(bare.toLowerCase()));
  return name ? word : word.toLowerCase();
}

/**
 * The words of a statement without what does not change them: capitals, spaces, Markdown marks and the last full stop.
 * What stands in backticks, and options, paths and names, keep every character: `cc -O2` is not `cc -o2`.
 */
export function wordsOf(text: string): string {
  const code: string[] = [];
  const flat = text
    .normalize("NFC")
    .replace(FULL_WIDTH, (part) => part.normalize("NFKC"))
    // The keyboard's quotes and hyphen, and the ones a text program puts in their place.
    .replace(/[‘’]/gu, "'")
    .replace(/[“”]/gu, '"')
    .replace(/[‐‑–—]/gu, "-")
    .replace(/\s+/gu, " ")
    .trim()
    .replace(/^(?:[-*+•]|\d{1,3}[.)])\s+/u, "")
    .replace(/[\uE000\uE001]/gu, "")
    .replace(/(`+)(.+?)\1/gu, (_, _ticks: string, inside: string) => `\uE000${String(code.push(inside.trim()) - 1)}\uE001`);
  return flat
    .replace(/(?<![\p{L}\p{N}/*])\*\*(?=[^\s*/])(.+?)(?<=[^\s*])\*\*(?![/*])/gu, "$1")
    // `__init__` is a name; `__Two words__` is bold.
    .replace(/(?<![\p{L}\p{N}_])__(?=\S)([^_]*\s[^_]*\S|[\p{Lu}\p{Script=Han}][^_]*)__(?![\p{L}\p{N}_.(])/gu, "$1")
    .replace(/(?<![\p{L}\p{N}_*/\\.-])([*_])(?=[^\s*_/.])([^*_]*[^\s*_])\1(?![\p{L}\p{N}_*/.(])/gu, "$2")
    .replace(/[^\s\uE000\uE001]+/gu, small)
    .replace(/(?<=\p{Script=Han})\s+|\s+(?=\p{Script=Han})/gu, "")
    // "不，用制表符" (no, use tabs) is not "不用制表符" (no tabs).
    .replace(/(?<=\p{Script=Han})(?<![不别没否无勿未]),(?=\p{Script=Han})/gu, "")
    .replace(/[.。]$/u, "")
    .replace(/\uE000(\d+)\uE001/gu, (_, at: string) => code[Number(at)] as string)
    .trim();
}

/** A memory's id: its project and its words. */
export function memoryId(project: string | undefined, text: string): string {
  return `m_${digestOf(`${project ?? ""}\u0000${wordsOf(text)}`).slice(0, 24)}`;
}

const TOKEN = /\p{Script=Han}|(?<![\p{Lu}\p{Ll}\p{N}])[cf](?:\+\+|#)|(?:(?!\p{Script=Han})[\p{L}\p{N}])+(?:[._'/:-](?:(?!\p{Script=Han})[\p{L}\p{N}])+)*|[^\s\p{L}\p{N},，.。;；:：!！?？'"“”‘’()（）]/giu;
const MIN_TOKENS = 4;
/** Longer texts are not one statement that another one could contradict word for word. */
const MAX_TOKENS = 80;

const tokensOf = (text: string): string[] => wordsOf(text).match(TOKEN) ?? [];

/** Words that turn a statement around. */
const NOT = new Set(["not", "never", "no", "don't", "doesn't", "不", "别", "勿"]);
/** A heading or sentence with one of these changes what stands below it. */
export const TURNS = /\b(?:always|not|never|no|avoid|don['’]t|only|except|unless)\b|[不别勿禁]/iu;
/** Words between two things whose order matters. */
const ORDERED = new Set([...NOT, "over", "instead", "before", "after", "rather", "先", "而"]);

/** The words without what turns them around. "不要" goes as a whole, or only its "不": "要格式化" and "格式化" both answer "不要格式化". */
function plainForms(tokens: readonly string[]): readonly string[][] {
  const dropped = (whole: boolean) =>
    tokens.filter((token, at) => {
      if (NOT.has(token) || token === "always") return false;
      if (token === "do" && tokens[at + 1] === "not") return false;
      return !(whole && token === "要" && NOT.has(tokens[at - 1] ?? ""));
    });
  return tokens.includes("要") ? [dropped(true), dropped(false)] : [dropped(false)];
}

/**
 * Pairs of statements that are the same except for one word, number or Chinese character ("30 seconds" and
 * "60 seconds"), except for a "not" or an "always", or with two words in each other's place ("pnpm, never npm" and "npm, never
 * pnpm"). Only statements of one project are compared. A number may be written in several characters.
 */
export function differences<T extends { readonly project?: string; readonly text: string }>(items: readonly T[]): [T, T][] {
  const slots = new Map<string, T[]>();
  const forms = new Map<string, { item: T; turned: boolean }[]>();
  const orders = new Map<string, { item: T; tokens: readonly string[] }[]>();
  const pairs = new Map<string, [T, T]>();
  const order = new Map(items.map((item, index) => [item, index]));
  const add = (other: T, item: T) => {
    if (other !== item) pairs.set(`${String(order.get(other))}:${String(order.get(item))}`, [other, item]);
  };
  const put = <V>(map: Map<string, V[]>, key: string, value: V): readonly V[] => {
    const others = map.get(key);
    if (others === undefined) map.set(key, [value]);
    else others.push(value);
    return others?.slice(0, -1) ?? [];
  };
  for (const item of items) {
    const tokens = tokensOf(item.text);
    if (tokens.length > MAX_TOKENS) continue;
    const keyOf = (...parts: unknown[]) => digestOf(JSON.stringify([item.project ?? "", ...parts]));
    if (tokens.length >= MIN_TOKENS) for (let at = 0; at < tokens.length; at += 1) for (const other of put(slots, keyOf(at, tokens.slice(0, at), tokens.slice(at + 1)), item)) add(other, item);
    const turned = tokens.some((token) => NOT.has(token));
    for (const key of new Set(plainForms(tokens).filter((form) => form.length > 1).map((form) => keyOf(form)))) for (const other of put(forms, key, { item, turned })) if (other.turned !== turned) add(other.item, item);
    if (tokens.length >= MIN_TOKENS && tokens.some((token) => ORDERED.has(token))) {
      for (const other of put(orders, keyOf([...tokens].sort()), { item, tokens })) if (tokens.filter((token, at) => token !== other.tokens[at]).length === 2) add(other.item, item);
    }
  }
  return [...pairs.values()];
}

const ALIKE = 0.72;
/** A project with more memories than this is not searched for ones that look alike: it takes too long for a hint. */
const COMPARE_AT_MOST = 2_000;

/**
 * Groups of statements of one project whose letters are mostly the same. It says "these look alike", never "these are
 * the same": "Port 3000 is the API" and "Port 3001 is the site" look alike too.
 */
export function lookAlike(items: readonly { readonly id: string; readonly project?: string; readonly text: string }[]): string[][] {
  const grams = items.map((item) => {
    const words = wordsOf(item.text).replace(/[\s\p{P}]+/gu, " ");
    const set = new Set<string>();
    const size = /\p{Script=Han}/u.test(words) ? 2 : 3;
    for (let at = 0; at + size <= words.length; at += 1) set.add(words.slice(at, at + size));
    return set;
  });
  const group = items.map((_, index) => index);
  const rootOf = (index: number): number => {
    let at = index;
    while (group[at] !== at) at = group[at] as number;
    return at;
  };
  const byProject = new Map<string, number[]>();
  items.forEach((item, index) => {
    const list = byProject.get(item.project ?? "");
    if (list === undefined) byProject.set(item.project ?? "", [index]);
    else list.push(index);
  });
  for (const members of byProject.values()) {
    if (members.length > COMPARE_AT_MOST) continue;
    // Statements that share no letters are never compared.
    const holders = new Map<string, number[]>();
    for (const index of members) {
      const mine = grams[index] as Set<string>;
      const shared = new Map<number, number>();
      for (const gram of mine) {
        const list = holders.get(gram);
        if (list === undefined) holders.set(gram, [index]);
        else {
          for (const other of list) shared.set(other, (shared.get(other) ?? 0) + 1);
          list.push(index);
        }
      }
      for (const [other, count] of shared) {
        if ((2 * count) / (mine.size + (grams[other] as Set<string>).size) >= ALIKE) group[rootOf(index)] = rootOf(other);
      }
    }
  }
  const groups = new Map<number, string[]>();
  items.forEach((item, index) => {
    const root = rootOf(index);
    groups.set(root, [...(groups.get(root) ?? []), item.id]);
  });
  return [...groups.values()].filter((ids) => ids.length > 1);
}
