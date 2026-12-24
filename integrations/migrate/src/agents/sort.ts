/** Decides what a piece becomes: a memory when it is one short statement that lasts, else part of a file. */
import { MEMORY_MAX_CHARACTERS } from "../plan.js";
import type { Piece } from "./split.js";
import { sentences } from "./split.js";

/** Leaves room for the project's name in front. */
export const MEMORY_ROOM = MEMORY_MAX_CHARACTERS - 100;

/** Something that was true at one moment, and that nobody comes back to correct. */
const PASSING = [
  /\b(?:waiting (?:for|on)|in progress|half[- ]done|right now|at the moment|not decided yet|still (?:open|failing|broken|debugging)|blocked by|to be continued|today|tomorrow|this (?:morning|afternoon|week))\b/iu,
  /^(?:currently|for now|debugging|investigating|working on)\b/iu,
  /(?:正在(?!式)|等待|还没定|还没决定|暂时|目前(?:还|在|卡)|今天|明天|这周|进行中|待定|卡在)/u,
  // Something to do, or done. The file keeps the box.
  /^\[[ xX]\]\s/u,
  // An open question is not a rule.
  /[?？]$/u,
];

/** Steps on one line: `Release: run the tests, tag, publish, tell the team.` */
const CHAIN = /^[^:：]{2,60}[:：]\s*[^,，;；]+(?:[,，;；][^,，;；]+){2,}/u;
const ORDER = /(?:\bthen\b|\bfinally\b|先.+再|然后|最后)/iu;

export function isMemory(piece: Pick<Piece, "text" | "block">, whole: boolean): boolean {
  const { text } = piece;
  if (piece.block === true || Array.from(text).length > MEMORY_ROOM) return false;
  if (/^\s*(?:```|~~~)/mu.test(text) || /^\s*\|.*\|\s*$/mu.test(text)) return false;
  if ((text.match(/^\s*\d{1,3}[.)、]\s*\S/gmu)?.length ?? 0) > 1) return false;
  if (PASSING.some((pattern) => pattern.test(text))) return false;
  if (steps(text)) return false;
  // A file that holds one memory may explain it ("Why", "How to apply"). A document has several headings, or a long list.
  if (whole) return (text.match(/^#{1,6}\s/gmu)?.length ?? 0) < 2 && (text.match(/^\s*[-*+]\s/gmu)?.length ?? 0) <= 6;
  return true;
}

/** A list of actions in order, written as one sentence. */
function steps(text: string): boolean {
  if (!CHAIN.test(text)) return false;
  const body = text.slice(text.search(/[:：]/u) + 1);
  const parts = body.split(/[,，;；]|\band\b/iu).filter((part) => part.trim() !== "").length;
  return parts >= 5 || (parts >= 3 && ORDER.test(body)) || (parts >= 4 && sentences(text) === 1 && !/\bor\b/iu.test(body));
}
