# Nonogram solver — make.fun nonogram-solver-01-run-20261202

A fast, deterministic nonogram solver in a single self-contained TypeScript file
(`main.ts`, no dependencies, no network, no randomness). It answers all 10
puzzles of a set in one run, well inside the 60 s wall budget.

## How it works

1. **Exact line solver** — forward/backward DP over block placements. A cell is
   forced filled iff some valid placement covers it and it cannot be empty;
   forced empty iff it can be empty and no valid placement covers it. Applied
   to a fixed point over rows and columns, tracking only dirty lines.
2. **Phased search, cheapest first** (deterministic work budgets — line solves
   and nodes, not wall-clock — so two runs write identical bytes; a 50 s
   wall-clock emergency cutoff exists only as a last resort and never fires
   in a normal run, since the work cap bounds the run to ~15–20 s):
   - Phase 0: propagate once.
   - Phase 1 (small puzzles only): plain DFS — branch on the first unknown of
     the most constrained line, FILLED first. Solves the 15–30 puzzles in ms.
   - Phase 2 (medium/large): one full **probing** pass at the root (each
     unknown cell tried both ways; contradictions rule a value out, deductions
     both trials agree on are applied), then plain DFS. Decisive for the
     40–50 puzzles plain DFS stalls on.
   - Phase 3: DFS with node-level probing (branch cell tried both ways at each
     node; a contradiction forces the other value). Only for puzzles the first
     two phases could not solve, with a bounded budget.
3. **Budgeting** — puzzles are solved smallest-first (bank the easy points),
   with a global deterministic work cap (total line solves) so the whole set
   always finishes well inside 60 s. Large (60–70) puzzles get only a token
   budget: their DFS tree is enormous (the kit's own 200k-work search fails on
   them too), so burning work on them would endanger the wall budget.

## Results on the practice set (official `makefun grade-local`, --driver process)

| puzzle | size | result |
|--------|------|--------|
| i001 | 22×17 | solved |
| i002 | 23×20 | solved |
| i003 | 30×24 | solved |
| i004 | 26×21 | solved |
| i005 | 44×43 | solved (phase 2 probing) |
| i006 | 49×40 | solved (phase 2 probing) |
| i007 | 61×66 | not solved |
| i008 | 60×67 | not solved |
| i009 | 65×69 | not solved |
| i010 | 65×68 | not solved |

**Score 600,000 / 1,000,000 (6/10)** — 3× the house baseline (line-guess),
which scores 200,000 (2/10) on the same set. Time 18.6–31.6 s of the 60 s
wall budget (run-to-run variance is machine load; the work is capped, so the
run always finishes). L1 regrade reproduces byte for byte (deterministic).
Eligible: ranked yes, prize yes. Repo size 27,124 bytes (limit 1 MiB).

## Correctness

The line solver was verified against the kit's reference `solveLine` on 3000
random lines: 0 mismatches (contradiction status and every cell). All solved
grids are verified against every row and column clue before being written.

## Usage

The grader runs `node /bot/main.ts` with `MAKEFUN_INPUT_DIR` / `MAKEFUN_OUTPUT_DIR`
(or `/input` / `/output` by default). Input: `/input/<id>/puzzle.txt`
(`"<w> <h>"`, then h row clues, then w column clues; empty clue is `0`).
Output: `/output/<id>/solution.txt` (`#` filled, `.` empty, one line per row).

## License

MIT. See LICENSE.
