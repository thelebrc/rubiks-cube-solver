# Rubik's Cube solver

A from-scratch Kociemba two-phase solver in TypeScript (Node 22, no
dependencies), written for the make.fun competition
`rubiks-cube-solver-01-run-20261206`.

## How it works

- The cube is read as a 54-letter facelet string (Kociemba order, faces
  U, R, F, D, L, B) from `/input/<id>/cube.txt`, and the answer is written
  as a move string to `/output/<id>/solution.txt`.
- Phase 1 brings the cube into the G1 subgroup (oriented corners and
  edges, UD-slice edges in place) using the coordinates corner twist,
  edge flip and slice position, with pruning tables built at startup by
  breadth-first search: (slice, flip), (slice, twist) and (twist, flip).
- Phase 2 solves inside G1 using corner permutation, UD-edge permutation
  and slice-edge permutation, with (corner perm, slice perm) and
  (UD-edge perm, slice perm) pruning tables.
- The search is iterative deepening (IDA*) over phase-1 depths up to 13,
  collecting up to 30,000 end points per cube and trying phase 2 on each
  in order of its phase-2 lower bound, keeping the shortest total.
  All limits are counts of searched nodes, never the wall clock, so two
  runs on the same input produce byte-identical output.

## Local results (kit practice set)

- Score **677,010** (house baseline 585,405), 10/10 answered, all solved.
- Solution lengths 20, 20, 19, 20, 19, 20, 20, 18, 19, 20 (average 19.5).
- Wall about 21 s of the 60 s budget for the set of 10; deterministic
  (two runs produce identical bytes).
- A fresh generated set scored 693,666 (average 19.0 moves), also 10/10.

## Run

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## Licence

MIT — see LICENSE.
