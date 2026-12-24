/**
 * Which Space the memories go to. They are private, so only the person's own Space is taken without asking, and only
 * when nobody else can read it. `is_default` alone does not say whose it is: a colleague's Space can be a default too.
 */
import { isObject } from "../plan.js";
import { type ApplyOptions, runner } from "../run.js";

/** What is needed of a client to find the Space. Pass the client itself, not one pinned to a Space. */
export interface SpaceSource {
  readonly spaces: {
    list(): AsyncIterable<unknown>;
    readonly members: { list(options: { space: string }): AsyncIterable<unknown> };
  };
  whoami(): Promise<unknown>;
}

export interface SpaceChoice {
  readonly id: string;
  readonly name: string;
  /** The person's own: theirs, and the one `default` stands for. */
  readonly own: boolean;
  /** How many people and agents can read it. Absent when it could not be counted; treat it as shared then. */
  readonly readers?: number;
}

export type SpaceAnswer =
  /** Use this one. Nobody else reads it, or the person named it. */
  | { readonly use: SpaceChoice }
  /** The person has to name one of these, or there is none to write to. */
  | { readonly choose: readonly SpaceChoice[] };

export class CannotWriteError extends Error {}

/** More members than this are not counted: it is shared, whatever the number. */
const COUNT_TO = 1_000;

export async function findSpace(source: SpaceSource, named?: string, options: Pick<ApplyOptions, "sleep" | "onWait" | "apiOrigin"> = {}): Promise<SpaceAnswer> {
  const run = runner(options);
  const me = await run.attempt(() => source.whoami());
  const can = isObject(me) && Array.isArray(me.effective_capabilities) ? me.effective_capabilities : [];
  const missing = ["knowledge:read", "knowledge:write", "memory:confirm"].filter((capability) => !can.includes(capability));
  if (missing.length > 0) throw new CannotWriteError(`This key cannot write memories: it lacks ${missing.join(", ")}.`);
  const agent = isObject(me) && isObject(me.principal) && me.principal.kind === "agent";

  const spaces = await run.attempt(async () => {
    const all: Record<string, unknown>[] = [];
    for await (const space of source.spaces.list()) if (isObject(space) && typeof space.id === "string") all.push(space);
    return all;
  });
  // A person writes memories only into Spaces they own. A limit to one folder would refuse them as well.
  const writable = spaces.filter((space) => (space.access_role === "owner" || (agent && space.access_role === "editor")) && space.write_root === undefined);
  const choiceOf = async (space: Record<string, unknown>): Promise<SpaceChoice> => {
    const readers = await count(space.id as string);
    return { id: space.id as string, name: typeof space.name === "string" ? space.name : "", own: space.is_default === true && space.access_role === "owner", ...(readers === undefined ? {} : { readers }) };
  };

  if (named !== undefined) {
    const space = spaces.find((one) => one.id === named) ?? (named === "default" ? spaces.find((one) => one.is_default === true) : undefined);
    if (space === undefined) throw new CannotWriteError(`This key does not reach the Space ${named}.`);
    if (!writable.includes(space)) throw new CannotWriteError(`This key can read the Space ${named}, but not write memories there.`);
    return { use: await choiceOf(space) };
  }
  const own = writable.filter((space) => space.is_default === true && space.access_role === "owner");
  if (own.length === 1) {
    const choice = await choiceOf(own[0] as Record<string, unknown>);
    if (choice.readers === 1) return { use: choice };
  }
  return { choose: await Promise.all(writable.slice(0, 20).map(choiceOf)) };

  async function count(space: string): Promise<number | undefined> {
    try {
      return await run.attempt(async () => {
        let members = 0;
        for await (const _member of source.spaces.members.list({ space })) {
          members += 1;
          if (members >= COUNT_TO) break;
        }
        return members === 0 ? undefined : members;
      });
    } catch {
      return undefined;
    }
  }
}
