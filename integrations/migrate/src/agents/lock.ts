/** One import or undo at a time on this computer: two would each miss what the other one writes down. */
import { mkdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export class RunningError extends Error {}

/** Whether the program that made the lock is still there. A lock that cannot be read counts as held. */
function held(file: string): boolean {
  try {
    process.kill(Number(readFileSync(file, "utf8")), 0);
    return true;
  } catch (error) {
    return !["ESRCH", "EINVAL", "ENOENT"].includes((error as NodeJS.ErrnoException).code ?? "");
  }
}

/** Does the work while no other import or undo runs, and leaves no empty folder behind. */
export async function alone<T>(folder: string, work: () => Promise<T>): Promise<T> {
  const made = mkdirSync(folder, { recursive: true, mode: 0o700 });
  const file = join(folder, "running");
  const lock = () => writeFileSync(file, String(process.pid), { flag: "wx", mode: 0o600 });
  try {
    lock();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    if (held(file)) throw new RunningError(`Another import is running. If none is, delete ${file}`);
    rmSync(file, { force: true });
    lock();
  }
  try {
    return await work();
  } finally {
    rmSync(file, { force: true });
    try {
      for (let at = folder; made !== undefined; at = dirname(at)) {
        rmdirSync(at);
        if (at === made) break;
      }
    } catch {
      // Not empty: the import wrote its log there.
    }
  }
}
