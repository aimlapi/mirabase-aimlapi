/**
 * The collection: one square for each memory. When the page opens, the squares leave the agents that hold them and
 * settle into one block, and those that say the same land on one square, which turns blue. While importing, the same
 * squares fill up. With reduced motion only the results are drawn.
 */
export interface Cell {
  /** Written in more than one place. */
  readonly merged: boolean;
  /** Ticked. */
  readonly on: boolean;
}

/** One square on its way from an agent's row to the block. */
export interface Flight {
  readonly from: string;
  readonly cell: number;
}

const GAP = 3;
const SIZES = [18, 14, 11, 8];
/** Rows of the block before the squares get smaller, and before one square stands for several. */
const ROWS = 4;
const MOST_ROWS = 9;
const HOLD = 500;
const SPREAD = 700;
const FLY = 520;
const PULSE = 240;

const ease = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
export const reducedMotion = (): boolean => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** How big the squares are, and how many memories one of them stands for. */
export function layout(count: number, width: number): { readonly size: number; readonly columns: number; readonly rows: number; readonly per: number } {
  const columnsOf = (size: number) => Math.max(1, Math.floor((width + GAP) / (size + GAP)));
  const size = SIZES.find((one) => count <= columnsOf(one) * ROWS) ?? (SIZES.at(-1) as number);
  const columns = columnsOf(size);
  const per = Math.max(1, Math.ceil(count / (columns * MOST_ROWS)));
  return { size, columns, per, rows: Math.ceil(Math.ceil(count / per) / columns) };
}

export class Figure {
  readonly element = document.createElement("div");
  private readonly canvas = document.createElement("canvas");
  private cells: readonly Cell[] = [];
  /** How many are filled; undefined before an import. */
  private filled: number | undefined;
  private flying: { readonly landed: Uint8Array; readonly pulse: Float64Array } | undefined;
  private drawn = 0;
  private finish: (() => void) | undefined;
  /** Told when one square comes to stand for another number of memories. */
  onScale: (per: number) => void = () => undefined;

  constructor() {
    this.element.className = "figure";
    this.element.setAttribute("aria-hidden", "true");
    this.element.append(this.canvas);
    new ResizeObserver(() => {
      // It also reports the first size, and a height that this drew itself.
      if (this.width === this.drawn) return;
      this.finish?.();
      this.draw();
    }).observe(this.element);
    matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => this.draw());
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) this.finish?.();
    });
  }

  set(cells: readonly Cell[]): void {
    this.cells = cells;
    this.filled = undefined;
    this.draw();
  }

  fill(count: number): void {
    this.filled = count;
    this.draw();
  }

  private get width(): number {
    return this.element.clientWidth;
  }

  private place(index: number): readonly [x: number, y: number] {
    const { size, columns } = layout(this.cells.length, this.width);
    return [(index % columns) * (size + GAP), Math.floor(index / columns) * (size + GAP)];
  }

  private draw(): void {
    const { cells, width } = this;
    this.element.hidden = cells.length === 0;
    // Without a width it is not on the page yet, and is drawn when it is.
    this.drawn = width;
    if (width === 0 || cells.length === 0) return;
    const { size, rows, per } = layout(cells.length, width);
    this.onScale(per);
    const height = rows * (size + GAP) - GAP;
    const paint = prepare(this.canvas, width, height);
    const color = colors(this.element);
    const time = performance.now();
    for (let at = 0; at * per < cells.length; at += 1) {
      if (this.flying !== undefined && this.flying.landed[at] === 0) continue;
      const group = cells.slice(at * per, (at + 1) * per);
      const on = group.some((cell) => cell.on);
      // Blue only after the second one landed.
      const merged = group.filter((cell) => cell.merged).length * 2 > group.length || (per === 1 && group[0]?.merged === true);
      const isBlue = merged && (this.flying === undefined || (this.flying.landed[at] ?? 0) > 1);
      const [x, y] = this.place(at);
      const isFilled = this.filled !== undefined && at * per < this.filled;
      paint.fillStyle = !on ? color.off : this.filled === undefined ? (isBlue ? color.blue : color.found) : isFilled ? (isBlue ? color.blue : color.ink) : color.off;
      const since = time - (this.flying?.pulse[at] ?? Number.NEGATIVE_INFINITY);
      const grow = since < PULSE ? (GAP - 1) * (1 - since / PULSE) : 0;
      paint.fillRect(x - grow, y - grow, size + 2 * grow, size + 2 * grow);
    }
  }

  /**
   * Lets the squares fly from the agents' rows into the block. `host` holds both; `rows` are the places in it where
   * each agent's squares start.
   */
  gather(host: HTMLElement, rows: ReadonlyMap<string, HTMLElement>, flights: readonly Flight[]): void {
    const { width } = this;
    if (reducedMotion() || document.hidden || width === 0 || flights.length === 0) return;
    const { size, per } = layout(this.cells.length, width);
    const count = Math.ceil(this.cells.length / per);
    const flying = { landed: new Uint8Array(count), pulse: new Float64Array(count).fill(Number.NEGATIVE_INFINITY) };
    const over = document.createElement("canvas");
    over.className = "flight";
    host.append(over);
    const box = host.getBoundingClientRect();
    const home = this.element.getBoundingClientRect();
    const color = colors(this.element);
    const seats = new Map<string, number>();
    const all = flights
      .filter((_, index) => index % per === 0)
      .flatMap(({ from, cell }) => {
        const row = rows.get(from)?.getBoundingClientRect();
        if (row === undefined) return [];
        const seat = seats.get(from) ?? 0;
        seats.set(from, seat + 1);
        return [{ cell: Math.floor(cell / per), row, seat }];
      })
      .map(({ cell, row, seat }, index, { length }) => {
        // Right-aligned in the row, four squares high.
        const columns = Math.max(1, Math.floor(row.width / 6));
        const column = Math.floor(seat / 4) % columns;
        const [toX, toY] = this.place(cell);
        return {
          cell,
          x: row.right - box.left - 4 - column * 6,
          y: row.top - box.top + row.height / 2 - 11 + (seat % 4) * 6,
          toX: toX + home.left - box.left,
          toY: toY + home.top - box.top,
          starts: HOLD + (SPREAD * index) / length,
          landed: false,
        };
      });
    this.flying = flying;
    const began = performance.now();
    let frame = 0;
    const end = () => {
      cancelAnimationFrame(frame);
      this.finish = undefined;
      this.flying = undefined;
      over.remove();
      this.draw();
    };
    this.finish = end;
    const step = (time: number) => {
      const since = time - began;
      const paint = prepare(over, box.width, box.height);
      paint.fillStyle = color.found;
      for (const one of all) {
        if (one.landed) continue;
        const t = Math.max(0, (since - one.starts) / FLY);
        if (t >= 1) {
          one.landed = true;
          const before = flying.landed[one.cell] ?? 0;
          flying.landed[one.cell] = Math.min(2, before + 1);
          if (before > 0) flying.pulse[one.cell] = time;
          continue;
        }
        const e = ease(t);
        const now = 4 + (size - 4) * e;
        paint.globalAlpha = Math.min(1, since / 160);
        paint.fillRect(one.x + (one.toX - one.x) * e, one.y + (one.toY - one.y) * e, now, now);
      }
      this.draw();
      if (since > HOLD + SPREAD + FLY + PULSE) end();
      else frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    this.draw();
  }
}

function prepare(canvas: HTMLCanvasElement, width: number, height: number): CanvasRenderingContext2D {
  const scale = devicePixelRatio;
  const [w, h] = [Math.round(width * scale), Math.round(height * scale)];
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
    canvas.style.width = `${String(width)}px`;
    canvas.style.height = `${String(height)}px`;
  }
  const paint = canvas.getContext("2d") as CanvasRenderingContext2D;
  paint.setTransform(scale, 0, 0, scale, 0, 0);
  paint.globalAlpha = 1;
  paint.clearRect(0, 0, width, height);
  return paint;
}

function colors(element: HTMLElement): Readonly<Record<"ink" | "blue" | "found" | "off", string>> {
  const style = getComputedStyle(element);
  const of = (name: string) => style.getPropertyValue(name).trim();
  return { ink: of("--ink"), blue: of("--accent-fill"), found: of("--tone-2"), off: of("--tone-4") };
}
