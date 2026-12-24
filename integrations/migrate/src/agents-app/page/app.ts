/**
 * The page. Everything it shows from the agents' files goes in as text, never as markup, and it holds nothing on its
 * own: after a reload it asks again.
 */
import type { AgentId, LeftOut, Origin } from "../../agents/types.js";
import type { AskedQuestion, Item, Side, Status, View } from "../view.js";
import { type Answer, isOff, keepFor, newChoice, requestFor, selected, setAgent, setItems, ticks } from "./choice.js";
import { type Cell, Figure, type Flight } from "./figure.js";
import { visible, wordsFor } from "./words.js";

const COMMAND = "npx @mirabase/migrate agents";
const TOKEN = "mirabase-page";
const RUNNING: readonly Status["phase"][] = ["key", "checking", "importing", "undoing"];

const say = wordsFor(navigator.languages);
/** Between two sentences. */
const gap = say.lang === "en" ? " " : "";
const main = document.querySelector("main") as HTMLElement;
const figure = new Figure();
const choice = newChoice();
let token = "";
let view: View;
let status: Status;
let gathered = false;
let asking = false;
/** Called after something was ticked or answered. */
let refresh: (() => void)[] = [];

// ---- Small tools ----

type Child = Node | string | undefined | false;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, ...children: Child[]): HTMLElementTagNameMap[K] {
  const made = document.createElement(tag);
  if (className !== undefined && className !== "") made.className = className;
  made.append(...children.filter((child): child is Node | string => child !== undefined && child !== false));
  return made;
}

function button(label: string, className: string, press: () => void): HTMLButtonElement {
  const made = el("button", `button ${className}`, label);
  made.type = "button";
  made.addEventListener("click", press);
  return made;
}

function box(type: "checkbox" | "radio", change: (on: boolean) => void): HTMLInputElement {
  const made = el("input");
  made.type = type;
  made.addEventListener("change", () => change(made.checked));
  return made;
}

const nameOf = new Map<AgentId, string>();
const day = (date: string): string => new Intl.DateTimeFormat(say.lang, { month: "short", day: "numeric" }).format(new Date(date));
const byProject = (id: string | undefined): string => (id === undefined ? say.everywhere : choice.names.get(id) || view.projects.find((project) => project.id === id)?.name || say.noProject);
const agentsOf = (origins: readonly Origin[]): string => [...new Set(origins.map(({ agent }) => nameOf.get(agent) ?? agent))].join(say.comma);
const fileOf = ({ file, line }: Origin): string => `${visible(file)}${line > 1 ? `:${String(line)}` : ""}`;

// ---- Requests ----

class Ended extends Error {}

async function call<T>(method: "GET" | "POST", path: string, body?: unknown, last = false): Promise<T> {
  let answer: Response;
  try {
    answer = await fetch(path, { method, headers: { "x-mirabase-page": token, ...(method === "POST" ? { "content-type": "application/json" } : {}) }, ...(method === "POST" ? { body: JSON.stringify(body ?? {}) } : {}), keepalive: last });
  } catch {
    throw new Ended();
  }
  if (answer.status === 401) throw new Ended();
  if (!answer.ok) throw new Error(((await answer.json()) as { error: string }).error);
  return (await answer.json()) as T;
}

async function look(): Promise<void> {
  const seen = await call<{ view: View }>("GET", "/api/review");
  view = seen.view;
  nameOf.clear();
  for (const { id, name } of view.agents) nameOf.set(id, name);
  for (const { agent } of [...view.leftOut.map(({ origin }) => origin), ...view.questions.flatMap(({ a, b }) => [...a.origins, ...b.origins])]) if (!nameOf.has(agent)) nameOf.set(agent, agent);
  keepFor(view, choice);
}

/** Asks for something and shows what came of it. */
async function act(path: string, body?: unknown): Promise<void> {
  if (asking) return;
  asking = true;
  try {
    show(await call<Status>("POST", path, body));
  } catch (error) {
    failed(error);
  } finally {
    asking = false;
  }
}

async function follow(): Promise<void> {
  while (RUNNING.includes(status.phase)) {
    await new Promise((resolve) => setTimeout(resolve, 350));
    const next = await call<Status>("GET", "/api/progress");
    if (next.version !== status.version) await look();
    show(next, true);
  }
}

let following = false;
function show(next: Status, polled = false): void {
  const before = status;
  status = next;
  const same = before !== undefined && before.phase === next.phase && before.version === next.version && before.refused === next.refused && !["ready", "done", "undone", "choose"].includes(next.phase);
  if (same) progress();
  else render();
  if (!polled && !following && RUNNING.includes(next.phase)) {
    following = true;
    follow()
      .catch(failed)
      .finally(() => {
        following = false;
      });
  }
}

function failed(error: unknown): void {
  if (error instanceof Ended) screen(head(say.ended, say.endedLead), command(COMMAND));
  else render({ why: "other", message: error instanceof Error ? error.message : String(error) });
}

// ---- Parts ----

let title: HTMLHeadingElement;
let lead: HTMLElement;

/** Every screen begins with it. */
function head(text: string, below = ""): HTMLElement {
  refresh = [];
  title = el("h1", "", text);
  title.tabIndex = -1;
  lead = el("p", "lead", below);
  lead.hidden = below === "";
  return el("div", "head", title, lead);
}

function screen(...parts: Child[]): void {
  main.replaceChildren(...parts.filter((part): part is Node => part instanceof Node));
  document.title = `${title.textContent ?? ""} · Mirabase`;
  title.focus({ preventScroll: true });
  scrollTo(0, 0);
}

function problem(found: Status["problem"]): HTMLElement | undefined {
  if (found === undefined) return undefined;
  const { why, message } = found;
  const made = el("div", "note", say.problems[why]);
  // What Mirabase said is only of use where the sentence alone does not tell what to do.
  if (message !== undefined && ["settings", "repeated", "other", "cannot_write", "not_allowed", "running"].includes(why)) made.append(el("small", "", visible(message)));
  made.setAttribute("role", "alert");
  return made;
}

function command(text: string): HTMLElement {
  const copy = button(say.copy, "", () => {
    void navigator.clipboard.writeText(text).then(() => {
      copy.textContent = say.copied;
    });
  });
  return el("div", "command", el("code", "", text), copy);
}

const chevron = (): HTMLElement => el("span", "chevron");

function section(label: string, ...children: Child[]): HTMLElement {
  return el("section", "section", el("h2", "", label), ...children);
}

function more(summary: string, ...rows: HTMLElement[]): HTMLElement {
  return el("li", "", el("details", "", el("summary", "", el("span", "", summary), chevron()), el("ul", "list", ...rows)));
}

// ---- The agents, and what they remember ----

function cells(): readonly Cell[] {
  const included = new Set(selected(view, choice).items.map(({ id }) => id));
  const waiting = new Set(view.questions.flatMap(({ a, b }) => [a.id, b.id]));
  return ordered().map((item) => ({ merged: item.origins.length > 1, on: included.has(item.id) || (waiting.has(item.id) && !isOff(item, choice)) }));
}

/** The merged ones stand together at the end. */
const ordered = (): readonly Item[] => [...view.items].sort((a, b) => Number(a.origins.length > 1) - Number(b.origins.length > 1));

/** Where it stands, as short as it can be: the file's name, and who else has it. The whole paths are one hover away. */
function placeOf(item: Item, agent: AgentId): HTMLElement {
  const here = item.origins.filter((origin) => origin.agent === agent);
  const others = agentsOf(item.origins.filter((origin) => origin.agent !== agent));
  const made = el("span", "muted origin", [item.file === true ? say.keptAsFile : "", [...new Set(here.map(({ file }) => visible(file).replace(/^.*[/\\]/u, "")))].join(say.comma), others === "" ? "" : say.alsoIn(others)].filter((part) => part !== "").join(" · "));
  made.title = item.origins.map(fileOf).join("\n");
  return made;
}

function memory(item: Item, agent: AgentId): HTMLElement {
  const tick = box("checkbox", (on) => {
    setItems(view, choice, new Set([item.id]), on);
    changed();
  });
  const text = el("span", item.text.length > 400 ? "words long" : "words", visible(item.text), item.cut === true && "…");
  text.dir = "auto";
  const label = el("label", "check", tick, el("span", "words", text, placeOf(item, agent)));
  refresh.push(() => {
    const off = isOff(item, choice);
    tick.checked = !off;
    label.classList.toggle("is-off", off);
  });
  return el("li", "", label);
}

function inside(agent: AgentId): HTMLElement {
  const groups = new Map<string | undefined, Item[]>();
  for (const item of view.items) {
    if (!item.origins.some((origin) => origin.agent === agent)) continue;
    const group = groups.get(item.project);
    if (group === undefined) groups.set(item.project, [item]);
    else group.push(item);
  }
  const made = el("div", "inside");
  for (const [id, items] of groups) {
    const known = view.projects.find((project) => project.id === id);
    let name: HTMLElement = el("span", "project-name", byProject(id));
    if (known !== undefined && known.name !== "") {
      const input = el("input", "project-name");
      input.value = choice.names.get(known.id) ?? known.name;
      input.maxLength = 80;
      input.spellcheck = false;
      input.setAttribute("aria-label", say.projectName);
      input.addEventListener("change", () => {
        const typed = input.value.trim();
        if (typed === "" || typed === known.name) choice.names.delete(known.id);
        else choice.names.set(known.id, typed);
        changed();
      });
      refresh.push(() => {
        if (document.activeElement !== input) input.value = choice.names.get(known.id) ?? known.name;
      });
      name = input;
    }
    const tick = box("checkbox", (on) => {
      setItems(view, choice, new Set(items.map((item) => item.id)), on);
      changed();
    });
    refresh.push(() => {
      paint(tick, ticks(items, choice));
      tick.setAttribute("aria-label", byProject(id));
    });
    made.append(el("div", "", el("div", "project", tick, name, el("span", "muted number", items.length.toLocaleString(say.lang))), el("ul", "memories", ...items.map((item) => memory(item, agent)))));
  }
  return made;
}

function paint(tick: HTMLInputElement, state: "all" | "none" | "some"): void {
  tick.checked = state === "all";
  tick.indeterminate = state === "some";
}

function agents(seats: Map<string, HTMLElement>): HTMLElement {
  const rows = view.agents.map(({ id, name }) => {
    const items = view.items.filter(({ origins }) => origins.some(({ agent }) => agent === id));
    const places = items.reduce((sum, { origins }) => sum + origins.filter(({ agent }) => agent === id).length, 0);
    const projects = new Set(items.flatMap(({ project }) => (project === undefined || view.projects.find((one) => one.id === project)?.name === "" ? [] : [project]))).size;
    const tick = box("checkbox", (on) => {
      setAgent(view, choice, id, on);
      changed();
    });
    tick.setAttribute("aria-label", name);
    refresh.push(() => paint(tick, choice.agentsOff.has(id) ? "none" : ticks(items, choice)));
    const seat = el("span", "seat");
    seats.set(id, seat);
    const open = el("button", "open", el("strong", "", name), projects > 1 && el("span", "muted", say.projects(projects)), seat, el("span", "number", places.toLocaleString(say.lang)), chevron());
    open.type = "button";
    open.setAttribute("aria-expanded", "false");
    open.setAttribute("aria-label", [name, ...(projects > 1 ? [say.projects(projects)] : []), places.toLocaleString(say.lang)].join(say.comma));
    const row = el("li", "", el("div", "agent", tick, open));
    let list: HTMLElement | undefined;
    open.addEventListener("click", () => {
      const isOpen = open.getAttribute("aria-expanded") === "true";
      open.setAttribute("aria-expanded", String(!isOpen));
      if (list === undefined) {
        list = inside(id);
        row.append(list);
        changed();
      }
      list.hidden = isOpen;
    });
    return row;
  });
  return el("ul", "rows", ...rows);
}

function legend(): HTMLElement {
  const merged = view.items.filter(({ origins }) => origins.length > 1).length;
  const blue = el("span", "muted blue", say.blue(merged));
  blue.hidden = merged === 0;
  const scale = el("span", "muted");
  scale.hidden = true;
  figure.onScale = (per) => {
    scale.hidden = per === 1;
    scale.textContent = say.perCell(per);
  };
  return el("div", "legend", blue, scale);
}

// ---- Questions, and what stays out ----

/** The words that are not the same in both. */
function difference(a: string, b: string): readonly [start: number, endA: number, endB: number] {
  const isWord = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}]/u.test(char) && !/\p{Script=Han}/u.test(char);
  let start = 0;
  while (start < Math.min(a.length, b.length) && a[start] === b[start]) start += 1;
  while (start > 0 && isWord(a[start - 1]) && (isWord(a[start]) || isWord(b[start]))) start -= 1;
  let end = 0;
  while (end < Math.min(a.length, b.length) - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end += 1;
  while (end > 0 && isWord(a[a.length - end]) && (isWord(a[a.length - end - 1]) || isWord(b[b.length - end - 1]))) end -= 1;
  return [start, a.length - end, b.length - end];
}

const newest = (origins: readonly Origin[]): string => {
  const date = origins.flatMap(({ date }) => (date === undefined ? [] : [date])).sort().at(-1);
  return date === undefined ? "" : day(date);
};

function question({ id, why, a, b }: AskedQuestion): HTMLElement {
  const [textA, textB] = [visible(a.text), visible(b.text)];
  const [start, endA, endB] = difference(textA, textB);
  const option = (value: Answer, ...children: Child[]) => {
    const pick = box("radio", () => {
      choice.answers.set(id, value);
      changed();
    });
    pick.name = id;
    refresh.push(() => {
      pick.checked = choice.answers.get(id) === value;
    });
    return el("label", "check", pick, el("span", "words", ...children));
  };
  const side = (value: "a" | "b", { origins, known }: Side, text: string, end: number) => {
    const where = why === "changed_in_both" && value === "a" ? say.inMirabase : [agentsOf(origins), known ? say.inMirabase : "", newest(origins)].filter((part) => part !== "").join(" · ");
    const words = text === "" ? el("span", "words", say.textMissing) : el("span", "words", text.slice(0, start), el("mark", "", text.slice(start, end)), text.slice(end));
    words.dir = "auto";
    return option(value, words, el("span", "muted origin", where));
  };
  const project = a.project ?? b.project;
  const legendOf = el("legend", "muted", project === undefined ? "" : byProject(project));
  const made = el("li", "", el("fieldset", "", legendOf, el("div", "", side("a", a, textA, endA), side("b", b, textB, endB), option("both", say.both))));
  (made.querySelector("fieldset > div") as HTMLElement).className = "question";
  // A question about something that is not imported anyway is not asked.
  refresh.push(() => {
    made.hidden = isOff(a, choice) || isOff(b, choice);
  });
  return made;
}

function questions(): HTMLElement | undefined {
  if (view.questions.length === 0) return undefined;
  const made = section(say.questions(view.questions.length), el("p", "muted", say.questionsNote), el("ul", "rows", ...view.questions.map(question)));
  refresh.push(() => {
    const asked = view.questions.filter(({ a, b }) => !isOff(a, choice) && !isOff(b, choice)).length;
    made.hidden = asked === 0;
    (made.firstChild as HTMLElement).textContent = say.questions(asked);
  });
  return made;
}

function aside(): HTMLElement | undefined {
  const place = ({ reason, origin }: LeftOut, withReason: boolean) =>
    el("li", "", el("span", "", `${visible(origin.file)}${reason === "secret" || reason === "import_line" ? ` · ${say.line(origin.line)}` : ""}`), withReason && el("span", "muted", say.reasons[reason]));
  const of = (reasons: readonly LeftOut["reason"][]) => view.leftOut.filter(({ reason }) => reasons.includes(reason));
  const secrets = of(["secret"]);
  const unread = of(["unreadable", "too_large", "limit"]);
  const skipped = view.leftOut.filter((left) => !secrets.includes(left) && !unread.includes(left));
  const rows = [
    ...(secrets.length === 0 ? [] : [more(say.secrets(secrets.length), ...secrets.map((left) => place(left, false)))]),
    ...(unread.length === 0 ? [] : [more(say.unread(unread.length), ...unread.map((left) => place(left, true)))]),
    ...(view.alike.length === 0 ? [] : [more(say.alike(view.alike.length), ...view.alike.map((texts) => el("li", "", ...texts.map((text) => el("span", "", visible(text))))))]),
    ...(skipped.length === 0 ? [] : [more(say.skipped(skipped.length), ...skipped.map((left) => place(left, true)))]),
  ];
  return rows.length === 0 ? undefined : el("ul", "rows", ...rows);
}

// ---- What to press ----

function importButton(rest: boolean): HTMLButtonElement {
  const made = button("", "primary", () => void act("/api/import", requestFor(view, choice)));
  refresh.push(() => {
    const { items } = selected(view, choice);
    made.disabled = items.length === 0;
    made.hidden = rest && items.length === 0;
    made.textContent = items.length === 0 ? say.importNone : rest ? say.importRest(items.length) : say.import(items.length);
  });
  return made;
}

/** Undo asks once more, in place. */
function undoButtons(): readonly HTMLButtonElement[] {
  const { last } = view;
  if (last === undefined) return [];
  const ask = button(say.undo, "quiet", () => {
    ask.replaceWith(yes, no);
    yes.focus();
  });
  const yes = button(say.undoConfirm(last.created + last.changed), "", () => void act("/api/undo"));
  const no = button(say.cancel, "quiet", () => {
    yes.remove();
    no.replaceWith(ask);
    ask.focus();
  });
  return [ask];
}

function changed(): void {
  for (const one of refresh) one();
}

// ---- Screens ----

function render(trouble: Status["problem"] = status.problem): void {
  const { phase } = status;
  if (phase === "key") return keyScreen();
  if (phase === "checking") return checkScreen();
  if (phase === "choose") return chooseScreen();
  if (phase === "importing" || phase === "undoing") return workScreen();
  if (phase === "done" && trouble === status.problem) return doneScreen();
  readyScreen(trouble);
}

function stop(event?: Event): void {
  if (event?.target instanceof HTMLButtonElement) event.target.disabled = true;
  void act("/api/stop");
}

function readyScreen(trouble: Status["problem"]): void {
  const { undone } = status;
  const count = view.items.length;
  const places = view.items.reduce((sum, { origins }) => sum + Math.max(1, origins.length), 0);
  const last = view.last === undefined ? "" : say.last(day(view.last.started), view.last.created + view.last.changed);
  let top: HTMLElement;
  if (undone !== undefined) top = head(undone.failed > 0 || trouble !== undefined ? say.undoneSome : say.undone, say.undoneLead(undone.removed, undone.restored, undone.kept));
  else if (view.looked !== undefined) top = head(say.nothing, say.looked(view.looked.join(say.comma)));
  else if (count === 0) top = head(say.nothingNew, last);
  else if (view.known > 0) top = head(say.foundNew(count), `${say.restKnown}${gap}${say.nothingSent}`);
  else top = head(say.found(places), `${places > count ? say.merged(count) : say.noneMerged}${gap}${say.nothingSent}`);

  const seats = new Map<string, HTMLElement>();
  const gather = el("div", "gather", el("div", "collection", figure.element, legend()), agents(seats));
  const out = el("p", "muted", say.outNote);
  const about = el("p", "muted");
  const isSomething = count > 0;
  screen(
    top,
    isSomething && gather,
    isSomething && out,
    questions(),
    aside(),
    (isSomething || trouble !== undefined || view.last !== undefined) &&
      el("div", "actions", problem(trouble), isSomething && about, el("div", "buttons", isSomething && importButton(false), ...undoButtons())),
  );
  if (isSomething)
    refresh.push(() => {
      figure.set(cells());
      out.hidden = choice.agentsOff.size + choice.itemsOff.size === 0;
      const { items } = selected(view, choice);
      const seconds = (items.reduce((sum, { file }) => sum + (file === true ? 1 : 2), 0) / view.perMinute) * 60;
      about.textContent = `${view.space === undefined ? say.where : say.whereNamed}${seconds > 60 ? `${gap}${say.takes(seconds)}` : ""}`;
    });
  changed();
  if (isSomething && !gathered && status.phase === "ready" && trouble === undefined) {
    gathered = true;
    figure.gather(gather, seats, flights());
  }
}
/** One for each place that says something, in the order of the agents. */
function flights(): readonly Flight[] {
  const at = new Map(ordered().map(({ id }, index) => [id, index]));
  return view.agents.flatMap(({ id }) => view.items.flatMap((item) => item.origins.filter(({ agent }) => agent === id).map(() => ({ from: id, cell: at.get(item.id) as number }))));
}

const waiting = (): string => (status.wait === undefined ? "" : (status.wait.reason === "rate_limit" ? say.waitRate : say.waitConnection)(status.wait.seconds));

function checkScreen(): void {
  screen(head(say.checking), el("div", "buttons", button(say.stop, "quiet", stop)));
  refresh.push(() => {
    lead.textContent = waiting();
    lead.hidden = status.wait === undefined;
  });
  changed();
}

function keyScreen(): void {
  const make = view.keys === undefined ? undefined : el("a", "link", say.keyMake);
  if (make !== undefined) {
    make.href = view.keys as string;
    make.target = "_blank";
    make.rel = "noreferrer";
  }
  const refused = status.refused === true ? el("p", "note", say.keyRefused) : undefined;
  refused?.setAttribute("role", "alert");
  screen(head(say.keyTitle, say.keyLead), refused, make !== undefined && el("p", "", make), el("div", "buttons", button(say.cancel, "quiet", stop)));
}

function chooseScreen(): void {
  let chosen: string | undefined;
  const go = button(say.chooseButton, "primary", () => void act("/api/import", requestFor(view, choice, chosen)));
  go.disabled = true;
  const rows = (status.spaces ?? []).map(({ id, name, readers }) => {
    const pick = box("radio", () => {
      chosen = id;
      go.disabled = false;
    });
    pick.name = "space";
    return el("li", "", el("label", "check question", el("span", "check", pick, el("span", "words", visible(name) || id, el("span", "muted origin", say.readers(readers))))));
  });
  screen(head(say.chooseTitle, say.chooseLead), el("ul", "rows", ...rows), el("div", "actions", el("div", "buttons", go, button(say.cancel, "quiet", () => {
    status = { phase: "ready", version: status.version };
    render();
  }))));
}

function workScreen(): void {
  const total = status.progress?.total ?? 0;
  const undoing = status.phase === "undoing";
  // The same squares as before, now those that are on their way.
  const picked = undoing ? [] : selected(view, choice).items;
  const merged = picked.filter(({ origins }) => origins.length > 1).length;
  figure.set(Array.from({ length: total }, (_, index) => ({ merged: index >= total - merged, on: true })));
  const bar = el("div", "", figure.element);
  bar.setAttribute("role", "progressbar");
  bar.setAttribute("aria-label", undoing ? say.undoing : say.title);
  bar.setAttribute("aria-valuemin", "0");
  bar.setAttribute("aria-valuemax", String(total));
  screen(head(undoing ? say.undoing : say.importing(0, total), say.importingLead), bar, el("div", "buttons", button(say.stop, "quiet", stop)));
  refresh.push(() => {
    const { done, secondsLeft } = status.progress ?? { done: 0 };
    if (!undoing) title.textContent = say.importing(done, total);
    figure.fill(undoing ? total - done : done);
    bar.setAttribute("aria-valuenow", String(done));
    const now = waiting() || (secondsLeft === undefined ? "" : say.left(secondsLeft));
    lead.textContent = now === "" ? say.importingLead : `${now}${gap}${say.importingLead}`;
  });
  changed();
}

function progress(): void {
  if (status.phase !== "key") changed();
}

function doneScreen(): void {
  const { result, problem: trouble } = status;
  if (result === undefined) return readyScreen(trouble);
  const { written, failed: broken, reason, withheld, space } = result;
  const rest = selected(view, choice).items.length;
  // After a reload the squares are drawn again from the number alone.
  figure.set(Array.from({ length: written + rest }, () => ({ merged: false, on: true })));
  figure.fill(written);
  const top = head(rest > broken ? say.doneRest(written, rest) : broken > 0 ? say.doneSome(written, broken) : written === 0 ? say.doneNone : say.done(written), `${say.doneIn(visible(space.name) || space.id, space.readers)}${withheld > 0 ? `${gap}${say.withheld(withheld)}` : ""}`);
  const open = questions();
  const connect = el("details", "", el("summary", "", el("span", "", say.connect), chevron()), el("div", "section", el("p", "muted", say.connectNote), command(view.connect)));
  const note = broken > 0 && trouble === undefined ? el("p", "note", visible(reason ?? say.problems.other)) : problem(trouble);
  const go = view.items.length > 0 ? importButton(true) : undefined;
  screen(
    top,
    written > 0 && figure.element,
    note,
    open,
    written > 0 && el("ul", "rows", el("li", "", connect)),
    el("div", "actions", el("div", "buttons", go, ...undoButtons())),
  );
  changed();
}

// ---- Start ----

async function start(): Promise<void> {
  document.documentElement.lang = say.lang;
  document.title = say.title;
  const code = location.hash.slice(1);
  if (code !== "") {
    history.replaceState(null, "", "/");
    const { token: got } = await call<{ token: string }>("POST", "/api/session", { code });
    token = got;
    sessionStorage.setItem(TOKEN, got);
  } else token = sessionStorage.getItem(TOKEN) ?? "";
  if (token === "") return screen(head(say.open, say.openLead), command(COMMAND));
  await look();
  show(await call<Status>("GET", "/api/progress"));
}

// The command ends a few seconds after the page was closed. A reload asks again before that.
addEventListener("pagehide", () => {
  if (token !== "") void call("POST", "/api/close", {}, true).catch(() => undefined);
});
addEventListener("pageshow", (event) => {
  if (event.persisted) location.reload();
});

start().catch(failed);
