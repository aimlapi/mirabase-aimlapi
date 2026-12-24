/** What the person ticked and answered, and what would be imported with it. The same rules as `decide` in the importer. */
import type { AgentId } from "../../agents/types.js";
import type { ImportRequest, Item, Side, View } from "../view.js";

export type Answer = "a" | "b" | "both";

export interface Choice {
  readonly agentsOff: Set<AgentId>;
  readonly itemsOff: Set<string>;
  readonly answers: Map<string, Answer>;
  readonly names: Map<string, string>;
}

export const newChoice = (): Choice => ({ agentsOff: new Set(), itemsOff: new Set(), answers: new Map(), names: new Map() });

/** Drops what the view no longer has. */
export function keepFor(view: View, choice: Choice): void {
  const drop = (from: Set<string> | Map<string, unknown>, has: readonly { readonly id: string }[]) => {
    const ids = new Set(has.map(({ id }) => id));
    for (const id of [...from.keys()]) if (!ids.has(id)) from.delete(id);
  };
  drop(choice.agentsOff, view.agents);
  drop(choice.itemsOff, view.items);
  drop(choice.answers, view.questions);
  drop(choice.names, view.projects);
}

/** A memory that two agents hold stays while one of them is ticked. */
export const isOff = ({ id, origins }: Pick<Item, "id" | "origins">, choice: Choice): boolean =>
  choice.itemsOff.has(id) || (origins.length > 0 && origins.every(({ agent }) => choice.agentsOff.has(agent)));

export interface Selected {
  readonly items: readonly Item[];
  /** Questions without an answer. Both their sides wait. */
  readonly open: number;
}

export function selected(view: View, choice: Choice): Selected {
  const out = new Set<string>();
  let open = 0;
  for (const { id, why, a, b } of view.questions) {
    if (isOff(a, choice) || isOff(b, choice)) continue;
    const answer = choice.answers.get(id);
    const leave = (side: Side) => {
      if (!side.known) out.add(side.id);
    };
    if (answer === undefined) {
      open += 1;
      leave(a);
      leave(b);
    } else if (answer === "a") leave(b);
    else if (answer === "b" && why === "differs") leave(a);
  }
  return { items: view.items.filter((item) => !out.has(item.id) && !isOff(item, choice)), open };
}

/** Ticks or unticks one memory or several. Ticking one of an agent that is off leaves the rest of that agent off. */
export function setItems(view: View, choice: Choice, ids: ReadonlySet<string>, on: boolean): void {
  if (on) {
    const wanted = view.items.filter(({ id }) => ids.has(id));
    const agents = new Set(wanted.flatMap((item) => (isOff(item, choice) ? item.origins.map(({ agent }) => agent) : [])).filter((agent) => choice.agentsOff.has(agent)));
    const wereOff = view.items.filter((item) => isOff(item, choice));
    for (const agent of agents) choice.agentsOff.delete(agent);
    if (agents.size > 0) for (const { id } of wereOff) choice.itemsOff.add(id);
    for (const id of ids) choice.itemsOff.delete(id);
  } else for (const id of ids) choice.itemsOff.add(id);
}

export function setAgent(view: View, choice: Choice, agent: AgentId, on: boolean): void {
  if (!on) {
    choice.agentsOff.add(agent);
    return;
  }
  choice.agentsOff.delete(agent);
  for (const { id, origins } of view.items) if (origins.some((origin) => origin.agent === agent)) choice.itemsOff.delete(id);
}

/** For the box of an agent or a project: all, none or some of these. */
export function ticks(items: readonly Item[], choice: Choice): "all" | "none" | "some" {
  const off = items.filter((item) => isOff(item, choice)).length;
  return off === 0 ? "all" : off === items.length ? "none" : "some";
}

export function requestFor(view: View, choice: Choice, space?: string): ImportRequest {
  const off = new Set(choice.itemsOff);
  const whole: string[] = [];
  // A project that is out as a whole is named once: thousands of ids would be too much for one request.
  for (const { id } of view.projects) {
    const items = view.items.filter(({ project }) => project === id);
    if (items.length < 2 || !items.every((item) => off.has(item.id))) continue;
    whole.push(id);
    for (const item of items) off.delete(item.id);
  }
  return { leaveOut: [...choice.agentsOff, ...whole, ...off], names: Object.fromEntries(choice.names), answers: Object.fromEntries(choice.answers), ...(space === undefined ? {} : { space }) };
}
