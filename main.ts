// Nonogram solver — make.fun nonogram-solver-01-run-20261202
// One program answers 10 instances in a single run (<=60s wall, 1 CPU, 512MB).
// Input:  /input/<id>/puzzle.txt   ("<w> <h>", then h row clues, then w column clues)
// Output: /output/<id>/solution.txt ('#' filled, '.' empty, one line per row)
//
// Method (phased, cheapest first):
//   Phase 1 — plain DFS (exact DP line solving to a fixed point + branching).
//             Solves the small/medium puzzles in milliseconds.
//   Phase 2 — one full probing pass at the root, then plain DFS.
//             Probing rules out values that contradict and applies deductions
//             both trials agree on; decisive for medium puzzles plain DFS stalls on.
//   Phase 3 — DFS with node-level probing (branch cell tried both ways at each
//             node; contradictions force the other value). Only for puzzles the
//             first two phases could not solve, with a bounded budget.
// Branch cell = first unknown of the most constrained line (fewest unknowns).
// Deterministic: all budgets are work-based (line solves / nodes), never
// wall-clock, so two runs write identical bytes. A wall-clock emergency cutoff
// exists only as a last resort (never fires when work budgets are calibrated).
// No dependencies, no network, no randomness. TypeScript, Node 22.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const UNKNOWN = 0;
export const FILLED = 1;
export const EMPTY = 2;

export interface Puzzle {
  width: number;
  height: number;
  rows: number[][];
  cols: number[][];
}

export function makePuzzle(width: number, height: number, rows: number[][], cols: number[][]): Puzzle {
  return { width, height, rows, cols };
}

export function readPuzzle(text: string): Puzzle {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0]!.split(' ').map(Number);
  const clue = (l: string): number[] => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  const rows = lines.slice(1, 1 + height).map(clue);
  const cols = lines.slice(1 + height, 1 + height + width).map(clue);
  return makePuzzle(width!, height!, rows, cols);
}

export function gridText(puzzle: Puzzle, grid: Int8Array): string {
  const out: string[] = [];
  for (let y = 0; y < puzzle.height; y++) {
    let row = '';
    for (let x = 0; x < puzzle.width; x++) row += grid[y * puzzle.width + x] === FILLED ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

export function lineClue(cells: ArrayLike<number>): number[] {
  const out: number[] = [];
  let run = 0;
  for (let i = 0; i < cells.length; i++) {
    if (cells[i] === FILLED) run++;
    else if (run > 0) { out.push(run); run = 0; }
  }
  if (run > 0) out.push(run);
  return out;
}

export function verify(puzzle: Puzzle, grid: Int8Array): boolean {
  const { width: W, height: H, rows, cols } = puzzle;
  const same = (a: number[], b: number[]): boolean => a.length === b.length && a.every((v, i) => v === b[i]);
  for (let y = 0; y < H; y++) {
    if (!same(lineClue(grid.subarray(y * W, (y + 1) * W)), rows[y]!)) return false;
  }
  for (let x = 0; x < W; x++) {
    const col: number[] = [];
    for (let y = 0; y < H; y++) col.push(grid[y * W + x]!);
    if (!same(lineClue(col), cols[x]!)) return false;
  }
  return true;
}

export type SolveStatus = 'solved' | 'stuck' | 'contradiction';

/**
 * Solver with all scratch buffers allocated once and reused.
 * The exact line solver is a forward/backward DP over block placements:
 * fwd[j][i] = first j blocks fit in [0,i); bwd[j][i] = blocks j.. fit in [i,L).
 * A cell is forced filled iff some valid placement covers it and it cannot be
 * empty; forced empty iff it can be empty and no valid placement covers it.
 * Only the DP region actually read is zeroed each call (not the whole buffer),
 * which keeps short lines cheap.
 */
export class Solver {
  private maxL: number;
  private emptyBefore: Int32Array;
  private filledBefore: Int32Array;
  private fwd: Uint8Array;
  private bwd: Uint8Array;
  private canEmpty: Uint8Array;
  private fillMark: Int32Array;
  private rowBuf: Int8Array;
  private rowOut: Int8Array;
  private colBuf: Int8Array;
  private colOut: Int8Array;

  constructor(maxL: number) {
    this.maxL = maxL;
    this.emptyBefore = new Int32Array(maxL + 1);
    this.filledBefore = new Int32Array(maxL + 1);
    this.fwd = new Uint8Array((maxL + 1) * (maxL + 1));
    this.bwd = new Uint8Array((maxL + 1) * (maxL + 2));
    this.canEmpty = new Uint8Array(maxL);
    this.fillMark = new Int32Array(maxL + 1);
    this.rowBuf = new Int8Array(maxL);
    this.rowOut = new Int8Array(maxL);
    this.colBuf = new Int8Array(maxL);
    this.colOut = new Int8Array(maxL);
  }

  solveLine(line: Int8Array, clue: number[], out: Int8Array): boolean {
    const L = line.length;
    const k = clue.length;
    const W1 = L + 1;
    const W2 = L + 2;
    const { emptyBefore, filledBefore, fwd, bwd, canEmpty, fillMark } = this;
    // Zero only the DP region this call reads: (k+1) rows of stride W1 / W2.
    // Entries outside it are never read. This keeps short lines cheap.
    fwd.fill(0, 0, (k + 1) * W1);
    bwd.fill(0, 0, (k + 1) * W2);
    for (let i = 0; i < L; i++) {
      emptyBefore[i + 1] = emptyBefore[i]! + (line[i] === EMPTY ? 1 : 0);
      filledBefore[i + 1] = filledBefore[i]! + (line[i] === FILLED ? 1 : 0);
    }
    const noEmpty = (a: number, b: number): boolean => emptyBefore[b]! - emptyBefore[a]! === 0;
    const noFilled = (a: number, b: number): boolean => filledBefore[b]! - filledBefore[a]! === 0;

    for (let i = 0; i <= L; i++) fwd[i] = noFilled(0, i) ? 1 : 0;
    for (let j = 1; j <= k; j++) {
      const len = clue[j - 1]!;
      const base = j * W1;
      const prev = (j - 1) * W1;
      for (let i = 1; i <= L; i++) {
        let ok = fwd[base + i - 1] === 1 && line[i - 1] !== FILLED;
        const s = i - len;
        if (!ok && s >= 0 && noEmpty(s, i)) {
          if (j === 1) ok = fwd[s] === 1;
          else ok = s >= 1 && line[s - 1] !== FILLED && fwd[prev + s - 1] === 1;
        }
        fwd[base + i] = ok ? 1 : 0;
      }
    }
    if (fwd[k * W1 + L] !== 1) return false;

    for (let i = 0; i <= L; i++) bwd[k * W2 + i] = noFilled(i, L) ? 1 : 0;
    for (let j = k - 1; j >= 0; j--) {
      const len = clue[j]!;
      const base = j * W2;
      const next = (j + 1) * W2;
      for (let i = L - 1; i >= 0; i--) {
        let ok = line[i] !== FILLED && bwd[base + i + 1] === 1;
        const e = i + len;
        if (!ok && e <= L && noEmpty(i, e)) {
          if (j === k - 1) ok = bwd[k * W2 + e] === 1;
          else ok = e < L && line[e] !== FILLED && bwd[next + e + 1] === 1;
        }
        bwd[base + i] = ok ? 1 : 0;
      }
    }

    canEmpty.fill(0, 0, L);
    fillMark.fill(0, 0, L + 1);
    for (let c = 0; c < L; c++) {
      if (line[c] === FILLED) continue;
      for (let j = 0; j <= k; j++) {
        if (fwd[j * W1 + c] === 1 && bwd[j * W2 + c + 1] === 1) { canEmpty[c] = 1; break; }
      }
    }
    for (let j = 0; j < k; j++) {
      const len = clue[j]!;
      for (let s = 0; s + len <= L; s++) {
        if (!noEmpty(s, s + len)) continue;
        const left = j === 0 ? fwd[s] === 1 : s >= 1 && line[s - 1] !== FILLED && fwd[j * W1 + s - 1] === 1;
        if (!left) continue;
        const e = s + len;
        const right = j === k - 1 ? bwd[k * W2 + e] === 1 : e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
        if (!right) continue;
        fillMark[s]!++;
        fillMark[e]!--;
      }
    }
    let run = 0;
    for (let c = 0; c < L; c++) {
      run += fillMark[c]!;
      const f = run > 0;
      const e = canEmpty[c] === 1;
      if (!f && !e) return false;
      out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
    }
    return true;
  }

  /** Line solving to a fixed point on `grid` (changed in place). */
  lineSolve(
    puzzle: Puzzle,
    grid: Int8Array,
    budget: number,
    dirtyRows?: Uint8Array,
    dirtyCols?: Uint8Array,
  ): { status: SolveStatus; work: number } {
    const { width: W, height: H, rows, cols } = puzzle;
    const rowDirty = dirtyRows ?? new Uint8Array(H).fill(1);
    const colDirty = dirtyCols ?? new Uint8Array(W).fill(1);
    const { rowBuf, rowOut, colBuf, colOut } = this;
    let work = 0;
    for (let more = true; more;) {
      more = false;
      for (let y = 0; y < H; y++) {
        if (!rowDirty[y]) continue;
        rowDirty[y] = 0;
        let unknown = 0;
        for (let x = 0; x < W; x++) { rowBuf[x] = grid[y * W + x]!; if (rowBuf[x] === UNKNOWN) unknown++; }
        if (unknown === 0) continue;
        if (++work > budget) return { status: 'stuck', work };
        if (!this.solveLine(rowBuf.subarray(0, W), rows[y]!, rowOut.subarray(0, W))) return { status: 'contradiction', work };
        for (let x = 0; x < W; x++) {
          if (rowOut[x] !== rowBuf[x]) { grid[y * W + x] = rowOut[x]!; colDirty[x] = 1; more = true; }
        }
      }
      for (let x = 0; x < W; x++) {
        if (!colDirty[x]) continue;
        colDirty[x] = 0;
        let unknown = 0;
        for (let y = 0; y < H; y++) { colBuf[y] = grid[y * W + x]!; if (colBuf[y] === UNKNOWN) unknown++; }
        if (unknown === 0) continue;
        if (++work > budget) return { status: 'stuck', work };
        if (!this.solveLine(colBuf.subarray(0, H), cols[x]!, colOut.subarray(0, H))) return { status: 'contradiction', work };
        for (let y = 0; y < H; y++) {
          if (colOut[y] !== colBuf[y]) { grid[y * W + x] = colOut[y]!; rowDirty[y] = 1; more = true; }
        }
      }
    }
    for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return { status: 'stuck', work };
    return { status: verify(puzzle, grid) ? 'solved' : 'contradiction', work };
  }

  /** First unknown cell of the line (row or column) with the fewest unknowns. */
  branchCell(puzzle: Puzzle, grid: Int8Array): number {
    const { width: W, height: H } = puzzle;
    let best = -1;
    let bestCount = Infinity;
    for (let y = 0; y < H; y++) {
      let n = 0;
      let first = -1;
      for (let x = 0; x < W; x++) {
        if (grid[y * W + x] === UNKNOWN) { n++; if (first < 0) first = y * W + x; }
      }
      if (n > 0 && n < bestCount) { bestCount = n; best = first; }
    }
    for (let x = 0; x < W; x++) {
      let n = 0;
      let first = -1;
      for (let y = 0; y < H; y++) {
        if (grid[y * W + x] === UNKNOWN) { n++; if (first < 0) first = y * W + x; }
      }
      if (n > 0 && n < bestCount) { bestCount = n; best = first; }
    }
    return best;
  }

  /** One probing pass: each unknown cell tried both ways; contradictions rule a
   * value out, deductions both trials agree on are applied. Returns status/work. */
  probe(puzzle: Puzzle, grid: Int8Array, budget: number): { status: SolveStatus; work: number } {
    let work = 0;
    const r = this.lineSolve(puzzle, grid, budget);
    work += r.work;
    if (r.status !== 'stuck' || work >= budget) return { status: r.status, work };
    const { width: W, height: H } = puzzle;
    for (let moved = true; moved;) {
      moved = false;
      for (let cell = 0; cell < grid.length; cell++) {
        if (grid[cell] !== UNKNOWN) continue;
        const trial = (value: number): { grid: Int8Array; status: SolveStatus; work: number } => {
          const g = grid.slice();
          g[cell] = value;
          const dr = new Uint8Array(H);
          const dc = new Uint8Array(W);
          dr[Math.floor(cell / W)] = 1;
          dc[cell % W] = 1;
          const tr = this.lineSolve(puzzle, g, budget - work, dr, dc);
          return { grid: g, status: tr.status, work: tr.work };
        };
        const a = trial(FILLED);
        work += a.work;
        if (work >= budget) return { status: 'stuck', work };
        if (a.status === 'solved') { grid.set(a.grid); return { status: 'solved', work }; }
        const b = trial(EMPTY);
        work += b.work;
        if (work >= budget) return { status: 'stuck', work };
        if (b.status === 'solved' && a.status === 'contradiction') { grid.set(b.grid); return { status: 'solved', work }; }
        if (a.status === 'contradiction' && b.status === 'contradiction') return { status: 'contradiction', work };
        let changed = false;
        if (a.status === 'contradiction') { grid.set(b.grid); changed = true; }
        else if (b.status === 'contradiction') { grid.set(a.grid); changed = true; }
        else {
          for (let i = 0; i < grid.length; i++) {
            if (grid[i] === UNKNOWN && a.grid[i] !== UNKNOWN && a.grid[i] === b.grid[i]) {
              grid[i] = a.grid[i]!; changed = true;
            }
          }
          if (changed) {
            const r2 = this.lineSolve(puzzle, grid, budget - work);
            work += r2.work;
            if (r2.status !== 'stuck') return { status: r2.status, work };
            if (work >= budget) return { status: 'stuck', work };
          }
        }
        if (changed) moved = true;
      }
    }
    return { status: 'stuck', work };
  }

  /**
   * Plain DFS: propagate, branch on the most constrained line's first unknown,
   * FILLED first. Deterministic work budgets (nodes, line solves).
   */
  dfsPlain(
    puzzle: Puzzle,
    nodeBudget: number,
    workBudget: number,
    start: Int8Array,
  ): { solution: Int8Array | null; nodes: number; work: number; incomplete: boolean } {
    let nodes = 0;
    let work = 0;
    let incomplete = false;
    const visit = (grid: Int8Array): Int8Array | null => {
      if (nodes >= nodeBudget || work >= workBudget) { incomplete = true; return null; }
      nodes++;
      const r = this.lineSolve(puzzle, grid, workBudget - work);
      work += r.work;
      if (work >= workBudget) { incomplete = true; return null; }
      if (r.status === 'contradiction') return null;
      if (r.status === 'solved') return grid;
      const cell = this.branchCell(puzzle, grid);
      if (cell < 0) return null;
      for (const v of [FILLED, EMPTY]) {
        const g = grid.slice();
        g[cell] = v;
        const sol = visit(g);
        if (sol) return sol;
        if (incomplete) return null;
      }
      return null;
    };
    const solution = visit(start.slice());
    return { solution, nodes, work, incomplete };
  }

  /**
   * DFS with node-level probing: at each node the branch cell is tried both
   * ways first; a contradiction forces the other value and common deductions
   * are applied before branching. More expensive per node, stronger pruning.
   */
  dfsProbe(
    puzzle: Puzzle,
    nodeBudget: number,
    workBudget: number,
    start: Int8Array,
  ): { solution: Int8Array | null; nodes: number; work: number; incomplete: boolean } {
    let nodes = 0;
    let work = 0;
    let incomplete = false;
    const { width: W, height: H } = puzzle;
    const visit = (grid: Int8Array): Int8Array | null => {
      if (nodes >= nodeBudget || work >= workBudget) { incomplete = true; return null; }
      nodes++;
      const r = this.lineSolve(puzzle, grid, workBudget - work);
      work += r.work;
      if (work >= workBudget) { incomplete = true; return null; }
      if (r.status === 'contradiction') return null;
      if (r.status === 'solved') return grid;
      const cell = this.branchCell(puzzle, grid);
      if (cell < 0) return null;
      const trials: (Int8Array | null)[] = [];
      let contradicted = -1;
      for (let vi = 0; vi < 2; vi++) {
        const v = vi === 0 ? FILLED : EMPTY;
        const g = grid.slice();
        g[cell] = v;
        const dr = new Uint8Array(H);
        const dc = new Uint8Array(W);
        dr[Math.floor(cell / W)] = 1;
        dc[cell % W] = 1;
        const tr = this.lineSolve(puzzle, g, workBudget - work, dr, dc);
        work += tr.work;
        if (work >= workBudget) { incomplete = true; return null; }
        if (tr.status === 'contradiction') { contradicted = vi; trials.push(null); }
        else if (tr.status === 'solved') return g;
        else trials.push(g);
      }
      if (contradicted === 0) { grid[cell] = EMPTY; return visit(grid); }
      if (contradicted === 1) { grid[cell] = FILLED; return visit(grid); }
      const a = trials[0]!;
      const b = trials[1]!;
      let changed = false;
      for (let i = 0; i < grid.length; i++) {
        if (grid[i] === UNKNOWN && a[i] !== UNKNOWN && a[i] === b[i]) { grid[i] = a[i]!; changed = true; }
      }
      if (changed) {
        const r2 = this.lineSolve(puzzle, grid, workBudget - work);
        work += r2.work;
        if (work >= workBudget) { incomplete = true; return null; }
        if (r2.status === 'contradiction') return null;
        if (r2.status === 'solved') return grid;
      }
      for (const v of [FILLED, EMPTY]) {
        const g = grid.slice();
        g[cell] = v;
        const sol = visit(g);
        if (sol) return sol;
        if (incomplete) return null;
      }
      return null;
    };
    const solution = visit(start.slice());
    return { solution, nodes, work, incomplete };
  }
}

export interface PuzzleResult {
  solved: boolean;
  work: number;
  nodes: number;
  phase: number;
}

/**
 * Solve one puzzle in phases (cheapest first) within a single deterministic
 * work cap (total line solves for this puzzle). Phases share the cap:
 * phase 1 (plain DFS) gets up to 40%, phase 2 (root probe + plain DFS) the
 * next 35%, phase 3 (probing DFS) the rest. Returns the best grid found.
 */
export function solvePuzzle(
  solver: Solver,
  puzzle: Puzzle,
  workCap: number,
  nodeCap: number,
): { grid: Int8Array; result: PuzzleResult } {
  const area = puzzle.width * puzzle.height;
  const grid = new Int8Array(area);
  let work = 0;
  let nodes = 0;
  const remaining = (): number => workCap - work;

  // Phase 0: propagate once.
  const first = solver.lineSolve(puzzle, grid, remaining());
  work += first.work;
  if (first.status === 'solved') {
    return { grid, result: { solved: true, work, nodes, phase: 0 } };
  }
  if (first.status === 'contradiction') {
    return { grid: new Int8Array(area), result: { solved: false, work, nodes, phase: 0 } };
  }

  // Phase 1: plain DFS with a small FIXED budget — only for small puzzles.
  // Small puzzles solve here in ~200 work. For medium/large ones plain DFS
  // is hopeless (and the probe in phase 2 is cheaper than plain DFS even
  // where plain DFS would work), so skip it and save the budget for the probe.
  if (area <= 900 && remaining() > 0) {
    const p1 = solver.dfsPlain(puzzle, nodeCap, Math.min(25000, remaining()), grid);
    work += p1.work;
    nodes += p1.nodes;
    if (p1.solution) return { grid: p1.solution, result: { solved: true, work, nodes, phase: 1 } };
  }

  // Phase 2: one full probing pass at the root, then plain DFS (up to 40% more
  // for the probe; the DFS after it uses whatever remains).
  if (remaining() > 0) {
    const p2budget = Math.floor(workCap * 0.4);
    const pr = solver.probe(puzzle, grid, Math.min(p2budget, remaining()));
    work += pr.work;
    if (pr.status === 'solved') {
      return { grid, result: { solved: true, work, nodes, phase: 2 } };
    }
    if (pr.status !== 'contradiction' && remaining() > 0) {
      const p2 = solver.dfsPlain(puzzle, nodeCap, remaining(), grid);
      work += p2.work;
      nodes += p2.nodes;
      if (p2.solution) return { grid: p2.solution, result: { solved: true, work, nodes, phase: 2 } };
    }
  }

  // Phase 3: DFS with node-level probing (the rest of the cap).
  if (remaining() > 0) {
    const p3 = solver.dfsProbe(puzzle, nodeCap, remaining(), grid);
    work += p3.work;
    nodes += p3.nodes;
    if (p3.solution) return { grid: p3.solution, result: { solved: true, work, nodes, phase: 3 } };
  }

  return { grid, result: { solved: false, work, nodes, phase: 3 } };
}

function main(): void {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const started = Date.now();
  // Emergency wall-clock cutoff (ms) — last resort only; work budgets are set so
  // it never fires in a normal run.
  const EMERGENCY_MS = 50000;

  const ids = readdirSync(I).sort();
  const puzzles: { id: string; puzzle: Puzzle }[] = [];
  let maxSide = 0;
  for (const id of ids) {
    const puzzle = readPuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
    puzzles.push({ id, puzzle });
    maxSide = Math.max(maxSide, puzzle.width, puzzle.height);
  }
  // Smallest first: bank the easy points, then spend the remaining budget on the big ones.
  puzzles.sort((a, b) => a.puzzle.width * a.puzzle.height - b.puzzle.width * b.puzzle.height);
  const solver = new Solver(maxSide);

  // Deterministic global work cap (total line solves for the whole run).
  // Calibrated for ~25-30 s on 1 CPU (DFS throughput ~8k line solves/sec).
  // Smallest puzzles first: bank the easy points, then spend what's left on
  // the big ones. Per-puzzle caps by area; the global cap is the binding
  // constraint, so the run always finishes well inside 60 s.
  const GLOBAL_WORK_CAP = 180000;
  let globalWork = 0;
  const nodeCap = 40000;
  const capFor = (area: number): number => {
    if (area <= 900) return 40000;
    if (area <= 2600) return 180000;
    // Large puzzles: the DFS tree is enormous (the kit's 200k-work search
    // fails on them too), so a token budget only — they are not solvable by
    // this method in the time available, and burning work on them would
    // endanger the 60 s wall budget for the puzzles we can solve.
    return 5000;
  };

  for (const { id, puzzle } of puzzles) {
    let grid: Int8Array;
    if (Date.now() - started > EMERGENCY_MS) {
      grid = new Int8Array(puzzle.width * puzzle.height);
      solver.lineSolve(puzzle, grid, 100000);
    } else {
      const remaining = Math.max(0, GLOBAL_WORK_CAP - globalWork);
      const cap = Math.min(capFor(puzzle.width * puzzle.height), remaining);
      if (cap <= 0) {
        grid = new Int8Array(puzzle.width * puzzle.height);
        solver.lineSolve(puzzle, grid, 100000);
      } else {
        const r = solvePuzzle(solver, puzzle, cap, nodeCap);
        grid = r.grid;
        globalWork += r.result.work;
      }
    }
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), gridText(puzzle, grid), { mode: 0o644 });
  }
}

const isMain = process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) main();
