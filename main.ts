// Rubik's Cube solver: a from-scratch Kociemba two-phase search in TypeScript.
//
// Notation is the kit's (generator/subject/cube.mjs): the 54-letter facelet
// string in Kociemba order (faces U, R, F, D, L, B), moves U, U2, U' ... B'
// in the half-turn metric. The solver reads /input/<id>/cube.txt and writes
// /output/<id>/solution.txt for every instance, in one run.
//
// Method: cubie coordinates (corner twist, edge flip, UD-slice positions for
// phase 1; corner permutation, UD-edge permutation, slice-edge permutation
// for phase 2), move tables and pruning tables built at startup by direct
// application of the moves and by breadth-first search, then iterative
// deepening (IDA*) phase 1 to collect several entry points into the G1
// subgroup and IDA* phase 2 on each, keeping the shortest total. All limits
// are counts of searched nodes, never the wall clock, so two runs on the
// same input produce byte-identical output.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model
const FACES = 'URFDLB';

// The six clockwise face turns as cubie permutations and orientation changes
// (the kit's cube.mjs BASIC: corners URF UFL ULB UBR DFR DLF DBL DRB, edges
// UR UF UL UB DR DF DL DB FR FL BL BR).
const BASIC_CP = [
  [3, 0, 1, 2, 4, 5, 6, 7],
  [4, 1, 2, 0, 7, 5, 6, 3],
  [1, 5, 2, 3, 0, 4, 6, 7],
  [0, 1, 2, 3, 5, 6, 7, 4],
  [0, 2, 6, 3, 4, 1, 5, 7],
  [0, 1, 3, 7, 4, 5, 2, 6],
];
const BASIC_CO = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const BASIC_EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11],
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11],
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11],
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const BASIC_EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

// The 18 moves (face * 3 + power: 0 quarter, 1 half, 2 counter-quarter) as
// flat cubie transforms, composed from BASIC by the kit's multiply rule:
// new cp[to] = old cp[move.cp[to]], new co[to] = (old co[move.cp[to]] +
// move.co[to]) % 3, and likewise for edges.
const CP18 = new Int8Array(18 * 8);
const CO18 = new Int8Array(18 * 8);
const EP18 = new Int8Array(18 * 12);
const EO18 = new Int8Array(18 * 12);
for (let face = 0; face < 6; face++) {
  for (let power = 0; power < 3; power++) {
    const m = face * 3 + power;
    let cp = [0, 1, 2, 3, 4, 5, 6, 7];
    let co = [0, 0, 0, 0, 0, 0, 0, 0];
    let ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    let eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let k = 0; k <= power; k++) {
      const ncp = new Array(8);
      const nco = new Array(8);
      const nep = new Array(12);
      const neo = new Array(12);
      for (let to = 0; to < 8; to++) {
        ncp[to] = cp[BASIC_CP[face][to]];
        nco[to] = (co[BASIC_CP[face][to]] + BASIC_CO[face][to]) % 3;
      }
      for (let to = 0; to < 12; to++) {
        nep[to] = ep[BASIC_EP[face][to]];
        neo[to] = (eo[BASIC_EP[face][to]] + BASIC_EO[face][to]) % 2;
      }
      cp = ncp; co = nco; ep = nep; eo = neo;
    }
    for (let i = 0; i < 8; i++) { CP18[m * 8 + i] = cp[i]; CO18[m * 8 + i] = co[i]; }
    for (let i = 0; i < 12; i++) { EP18[m * 12 + i] = ep[i]; EO18[m * 12 + i] = eo[i]; }
  }
}

const moveName = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// Facelet positions of each cubie (the kit's net: facelet n of a face is
// 9 * faceIndex + n - 1).
const f = (face: string, n: number): number => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [f('U', 9), f('R', 1), f('F', 3)], [f('U', 7), f('F', 1), f('L', 3)],
  [f('U', 1), f('L', 1), f('B', 3)], [f('U', 3), f('B', 1), f('R', 3)],
  [f('D', 3), f('F', 9), f('R', 7)], [f('D', 1), f('L', 9), f('F', 7)],
  [f('D', 7), f('B', 9), f('L', 7)], [f('D', 9), f('R', 9), f('B', 7)],
];
const EDGE_FACELET = [
  [f('U', 6), f('R', 2)], [f('U', 8), f('F', 2)], [f('U', 4), f('L', 2)], [f('U', 2), f('B', 2)],
  [f('D', 6), f('R', 8)], [f('D', 2), f('F', 8)], [f('D', 4), f('L', 8)], [f('D', 8), f('B', 8)],
  [f('F', 6), f('R', 4)], [f('F', 4), f('L', 6)], [f('B', 6), f('L', 4)], [f('B', 4), f('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

/** A cube in cubie form, parsed from its 54-letter facelet string. */
function fromFacelets(s: string): { cp: number[]; co: number[]; ep: number[]; eo: number[] } | null {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = [0, 1, 2, 3, 4, 5, 6, 7];
  const co = [0, 0, 0, 0, 0, 0, 0, 0];
  const ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j;
    co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j;
    eo[i] = o;
  }
  return { cp, co, ep, eo };
}

/** Applies move m to a cubie state in place. */
function applyMove(c: { cp: number[]; co: number[]; ep: number[]; eo: number[] }, m: number): void {
  const ncp = new Array(8);
  const nco = new Array(8);
  const nep = new Array(12);
  const neo = new Array(12);
  for (let to = 0; to < 8; to++) {
    ncp[to] = c.cp[CP18[m * 8 + to]];
    nco[to] = (c.co[CP18[m * 8 + to]] + CO18[m * 8 + to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    nep[to] = c.ep[EP18[m * 12 + to]];
    neo[to] = (c.eo[EP18[m * 12 + to]] + EO18[m * 12 + to]) % 2;
  }
  c.cp = ncp; c.co = nco; c.ep = nep; c.eo = neo;
}

// ---------------------------------------------------------------- coordinates
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
// Binomial coefficients C(n, k), n <= 12, k <= 4.
const CNK: number[][] = [];
for (let n = 0; n <= 12; n++) {
  CNK.push([1, 0, 0, 0, 0]);
  for (let k = 1; k <= 4; k++) CNK[n][k] = n < k ? 0 : n === k ? 1 : CNK[n - 1][k - 1] + CNK[n - 1][k];
}

/** Corner twist: base-3 digits co[0..6] (co[7] follows from the sum mod 3). */
function twistOf(co: number[]): number {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}
function twistToCo(t: number, co: number[]): void {
  let s = 0;
  for (let i = 6; i >= 0; i--) { co[i] = t % 3; s += co[i]; t = (t / 3) | 0; }
  co[7] = (3 - (s % 3)) % 3;
}

/** Edge flip: base-2 digits eo[0..10] (eo[11] follows from the sum mod 2). */
function flipOf(eo: number[]): number {
  let v = 0;
  for (let i = 0; i < 11; i++) v = v * 2 + eo[i];
  return v;
}
function flipToEo(v: number, eo: number[]): void {
  let s = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = v % 2; s += eo[i]; v = (v / 2) | 0; }
  eo[11] = (2 - (s % 2)) % 2;
}

/** Slice coordinate: the sorted positions of the four UD-slice edges
 * (FR, FL, BL, BR) among the twelve edge positions, in the combinatorial
 * number system on the mirrored positions r_i = 11 - p_{3-i}, so the solved
 * state (slice edges at positions 8, 9, 10, 11) is 0:
 * C(r0,1) + C(r1,2) + C(r2,3) + C(r3,4), 0..494. */
function sliceIndexFromPositions(pos: number[]): number {
  const r0 = 11 - pos[3];
  const r1 = 11 - pos[2];
  const r2 = 11 - pos[1];
  const r3 = 11 - pos[0];
  return CNK[r0][1] + CNK[r1][2] + CNK[r2][3] + CNK[r3][4];
}
function sliceOf(ep: number[]): number {
  const pos: number[] = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return sliceIndexFromPositions(pos);
}
function sliceToMask(idx: number): number {
  let rem = idx;
  let n = 11;
  let mask = 0;
  for (let k = 4; k >= 1; k--) {
    while (CNK[n][k] > rem) n--;
    mask |= 1 << (11 - n);
    rem -= CNK[n][k];
    n--;
  }
  return mask;
}

/** A permutation of n distinct values as a factorial-number index. */
function permToIndex(p: number[], n: number): number {
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    idx += c * FACT[n - 1 - i];
  }
  return idx;
}
function indexToPerm(idx: number, n: number, p: number[]): void {
  const avail: number[] = [];
  for (let i = 0; i < n; i++) avail.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (idx / f) | 0;
    idx -= q * f;
    p[i] = avail[q];
    for (let j = q; j < n - 1 - i; j++) avail[j] = avail[j + 1];
  }
}

// ---------------------------------------------------------------- move tables
// Phase 1 (all 18 moves): twist 2187, flip 2048, slice 495.
// Phase 2 (the 10 G1 moves U U2 U' D D2 D' R2 L2 F2 B2): corner permutation
// 40320, UD-edge permutation 40320, slice-edge permutation 24.
const P2: number[] = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
const ALL18: number[] = [];
for (let m = 0; m < 18; m++) ALL18.push(m);

const TW = new Uint16Array(2187 * 18);
const FL = new Uint16Array(2048 * 18);
const SL = new Uint16Array(495 * 18);
const CPm = new Uint16Array(40320 * 18);
const EPm = new Uint16Array(40320 * 18);
const SPm = new Uint8Array(24 * 18);

function buildMoveTables(): void {
  const co = new Array(8);
  const eo = new Array(12);
  const p8 = new Array(8);
  const p4 = new Array(4);
  for (let t = 0; t < 2187; t++) {
    twistToCo(t, co);
    for (let m = 0; m < 18; m++) {
      let nt = 0;
      for (let to = 0; to < 7; to++) nt = nt * 3 + ((co[CP18[m * 8 + to]] + CO18[m * 8 + to]) % 3);
      TW[t * 18 + m] = nt;
    }
  }
  for (let v = 0; v < 2048; v++) {
    flipToEo(v, eo);
    for (let m = 0; m < 18; m++) {
      let nv = 0;
      for (let to = 0; to < 11; to++) nv = nv * 2 + ((eo[EP18[m * 12 + to]] + EO18[m * 12 + to]) % 2);
      FL[v * 18 + m] = nv;
    }
  }
  for (let s = 0; s < 495; s++) {
    const mask = sliceToMask(s);
    for (let m = 0; m < 18; m++) {
      let nmask = 0;
      for (let to = 0; to < 12; to++) if ((mask >> EP18[m * 12 + to]) & 1) nmask |= 1 << to;
      const pos: number[] = [];
      for (let i = 0; i < 12; i++) if ((nmask >> i) & 1) pos.push(i);
      SL[s * 18 + m] = sliceIndexFromPositions(pos);
    }
  }
  for (let c = 0; c < 40320; c++) {
    indexToPerm(c, 8, p8);
    for (let m = 0; m < 18; m++) {
      const np = new Array(8);
      for (let to = 0; to < 8; to++) np[to] = p8[CP18[m * 8 + to]];
      CPm[c * 18 + m] = permToIndex(np, 8);
    }
  }
  for (let e = 0; e < 40320; e++) {
    indexToPerm(e, 8, p8);
    for (let mi = 0; mi < 10; mi++) {
      const m = P2[mi];
      const np = new Array(8);
      for (let to = 0; to < 8; to++) np[to] = p8[EP18[m * 12 + to]];
      EPm[e * 18 + m] = permToIndex(np, 8);
    }
  }
  for (let s = 0; s < 24; s++) {
    indexToPerm(s, 4, p4);
    for (let mi = 0; mi < 10; mi++) {
      const m = P2[mi];
      const np = new Array(4);
      for (let to = 8; to < 12; to++) np[to - 8] = p4[EP18[m * 12 + to] - 8];
      SPm[s * 18 + m] = permToIndex(np, 4);
    }
  }
}

// ---------------------------------------------------------------- pruning tables
// Breadth-first search from the solved pair; dist is the fewest moves to
// reach each pair, an admissible heuristic for the search.
function bfsPair(sizeA: number, sizeB: number, moveA: Uint16Array | Uint8Array, moveB: Uint16Array | Uint8Array, moves: number[]): Uint8Array {
  const n = sizeA * sizeB;
  const dist = new Uint8Array(n).fill(255);
  const qa = new Int32Array(n);
  const qb = new Int32Array(n);
  let head = 0;
  let tail = 0;
  dist[0] = 0;
  qa[tail] = 0;
  qb[tail] = 0;
  tail++;
  while (head < tail) {
    const a = qa[head];
    const b = qb[head];
    head++;
    const d = dist[a * sizeB + b];
    const baseA = a * 18;
    const baseB = b * 18;
    for (let i = 0; i < moves.length; i++) {
      const m = moves[i];
      const na = moveA[baseA + m];
      const nb = moveB[baseB + m];
      const ns = na * sizeB + nb;
      if (dist[ns] === 255) { dist[ns] = d + 1; qa[tail] = na; qb[tail] = nb; tail++; }
    }
  }
  return dist;
}

let SF: Uint8Array; // (slice, flip), phase 1
let ST: Uint8Array; // (slice, twist), phase 1
let TF: Uint8Array; // (twist, flip), phase 1
let CS: Uint8Array; // (corner perm, slice-edge perm), phase 2
let ES: Uint8Array; // (UD-edge perm, slice-edge perm), phase 2

function initTables(): void {
  buildMoveTables();
  SF = bfsPair(495, 2048, SL, FL, ALL18);
  ST = bfsPair(495, 2187, SL, TW, ALL18);
  TF = bfsPair(2187, 2048, TW, FL, ALL18);
  CS = bfsPair(40320, 24, CPm, SPm, P2);
  ES = bfsPair(40320, 24, EPm, SPm, P2);
}

// ---------------------------------------------------------------- the search
// Budgets are counts of searched nodes, never the wall clock, so the run is
// deterministic: the same input always takes the same decisions.
let NODE_BUDGET = 60000000; // phase-1 + phase-2 nodes per cube
let P2_NODE_CAP = 10000000; // phase-2 nodes per phase-1 end point
const P1_CAP_TOTAL = 30000; // phase-1 end points collected per cube, most
const P1_CAP_PER_DEPTH = 50000; // phase-1 end points collected at one depth, most
const P1_MAX_DEPTHS = 5; // phase-1 depths with solutions tried per cube, most
const P1_MAX_DEPTH = 13; // deepest phase-1 depth enumerated
const STOP_AT = 17; // stop improving a cube once a solution this short is found

let nodesUsed = 0;
let abortSearch = false;

const p1Path: number[] = [];
let p1Sols: number[][] = [];
let p1Cap = P1_CAP_TOTAL;

function dfs1(tw: number, fl: number, sl: number, depth: number, maxDepth: number, prevFace: number): void {
  if (abortSearch || p1Sols.length >= p1Cap) return;
  if (++nodesUsed > NODE_BUDGET) { abortSearch = true; return; }
  if (tw === 0 && fl === 0 && sl === 0) {
    if (depth === maxDepth) p1Sols.push(p1Path.slice());
    return;
  }
  const rem = maxDepth - depth;
  if (rem === 0) return;
  const h1 = SF[sl * 2048 + fl];
  const h2 = ST[sl * 2187 + tw];
  const h3 = TF[tw * 2048 + fl];
  const h = h1 > h2 ? (h1 > h3 ? h1 : h3) : (h2 > h3 ? h2 : h3);
  if (h > rem) return;
  const twBase = tw * 18;
  const flBase = fl * 18;
  const slBase = sl * 18;
  for (let m = 0; m < 18; m++) {
    const f = (m / 3) | 0;
    if (f === prevFace || prevFace - f === 3) continue;
    p1Path.push(m);
    dfs1(TW[twBase + m], FL[flBase + m], SL[slBase + m], depth + 1, maxDepth, f);
    p1Path.pop();
    if (abortSearch || p1Sols.length >= p1Cap) return;
  }
}

const p2Path: number[] = [];
let p2Found: number[] | null = null;
let p2Abort = false;
let p2Nodes = 0;

function dfs2(cp: number, ep: number, sp: number, depth: number, maxDepth: number, prevFace: number): boolean {
  if (p2Found !== null || p2Abort || abortSearch) return p2Found !== null;
  if (++nodesUsed > NODE_BUDGET) { abortSearch = true; return false; }
  if (++p2Nodes > P2_NODE_CAP) { p2Abort = true; return false; }
  if (cp === 0 && ep === 0 && sp === 0) { p2Found = p2Path.slice(); return true; }
  const rem = maxDepth - depth;
  if (rem === 0) return false;
  const h1 = CS[cp * 24 + sp];
  const h2 = ES[ep * 24 + sp];
  if ((h1 > h2 ? h1 : h2) > rem) return false;
  const cpBase = cp * 18;
  const epBase = ep * 18;
  const spBase = sp * 18;
  for (let i = 0; i < 10; i++) {
    const m = P2[i];
    const f = (m / 3) | 0;
    if (f === prevFace || prevFace - f === 3) continue;
    p2Path.push(m);
    if (dfs2(CPm[cpBase + m], EPm[epBase + m], SPm[spBase + m], depth + 1, maxDepth, f)) return true;
    p2Path.pop();
    if (p2Found !== null || p2Abort || abortSearch) return p2Found !== null;
  }
  return false;
}

/** The shortest phase-2 solution from a G1 state, of at most maxLen moves. */
function searchPhase2(cp0: number, ep0: number, sp0: number, maxLen: number): number[] | null {
  const h = CS[cp0 * 24 + sp0] > ES[ep0 * 24 + sp0] ? CS[cp0 * 24 + sp0] : ES[ep0 * 24 + sp0];
  if (h > maxLen) return null;
  p2Nodes = 0;
  for (let limit = h; limit <= maxLen; limit++) {
    p2Found = null;
    p2Abort = false;
    p2Path.length = 0;
    dfs2(cp0, ep0, sp0, 0, limit, -1);
    if (p2Found !== null) return p2Found;
    if (p2Abort || abortSearch) return null;
  }
  return null;
}

/** Solves one cube; always returns a solving move list. */
function solveCube(cube: { cp: number[]; co: number[]; ep: number[]; eo: number[] }): number[] {
  const tw0 = twistOf(cube.co);
  const fl0 = flipOf(cube.eo);
  const sl0 = sliceOf(cube.ep);
  nodesUsed = 0;
  abortSearch = false;
  p1Sols = [];
  p1Cap = P1_CAP_TOTAL;
  let best: number[] | null = null;
  let bestTotal = 23; // first accept totals of at most 22, then only shorter
  let tried = 0;
  const h0a = SF[sl0 * 2048 + fl0];
  const h0b = ST[sl0 * 2187 + tw0];
  const h0c = TF[tw0 * 2048 + fl0];
  const h0 = h0a > h0b ? (h0a > h0c ? h0a : h0c) : (h0b > h0c ? h0b : h0c);
  // Phase-1 depths from the lower bound up: the first depth that yields any
  // end point is the minimal one; deeper depths are also tried, for end
  // points whose phase 2 is shorter. End points are tried in order of their
  // phase-2 lower bound, so a good total is found early and the bound for
  // the rest tightens (end points that cannot beat it are skipped for free).
  let depthsWithSols = 0;
  for (let d = h0; d <= P1_MAX_DEPTH && !abortSearch; d++) {
    p1Path.length = 0;
    p1Cap = Math.min(P1_CAP_TOTAL, p1Sols.length + P1_CAP_PER_DEPTH);
    dfs1(tw0, fl0, sl0, 0, d, -1);
    const batch: { s1: number[]; cp0: number; ep0: number; sp0: number; h2: number; idx: number }[] = [];
    for (let i = tried; i < p1Sols.length; i++) {
      const s1 = p1Sols[i];
      const c = { cp: cube.cp.slice(), co: cube.co.slice(), ep: cube.ep.slice(), eo: cube.eo.slice() };
      for (const m of s1) applyMove(c, m);
      const cp0 = permToIndex(c.cp, 8);
      const ep0 = permToIndex(c.ep.slice(0, 8), 8);
      const sp0 = permToIndex(c.ep.slice(8, 12).map((e) => e - 8), 4);
      const h2 = CS[cp0 * 24 + sp0] > ES[ep0 * 24 + sp0] ? CS[cp0 * 24 + sp0] : ES[ep0 * 24 + sp0];
      batch.push({ s1, cp0, ep0, sp0, h2, idx: i });
    }
    tried = p1Sols.length;
    batch.sort((a, b) => (a.h2 - b.h2) || (a.idx - b.idx));
    for (const b of batch) {
      const maxLen2 = bestTotal - b.s1.length - 1;
      if (maxLen2 < b.h2) continue;
      const s2 = searchPhase2(b.cp0, b.ep0, b.sp0, maxLen2);
      if (s2 !== null) { best = b.s1.concat(s2); bestTotal = best.length; }
      if (bestTotal <= STOP_AT || abortSearch) break;
    }
    if (bestTotal <= STOP_AT || abortSearch) break;
    if (p1Sols.length >= P1_CAP_TOTAL) break;
    if (p1Sols.length > 0) {
      depthsWithSols++;
      if (depthsWithSols >= P1_MAX_DEPTHS) break;
    }
  }
  if (best !== null) return best;
  // Fallback: the first phase-1 end point, phase 2 to its full diameter
  // (18); phase 1 is at most 12, so this always finds a solution. The
  // fallback runs under raised node caps, so a cap cannot stop it.
  if (p1Sols.length === 0) {
    nodesUsed = 0;
    abortSearch = false;
    p1Cap = 1;
    p1Path.length = 0;
    dfs1(tw0, fl0, sl0, 0, 12, -1);
  }
  const s1 = p1Sols[0];
  const c = { cp: cube.cp.slice(), co: cube.co.slice(), ep: cube.ep.slice(), eo: cube.eo.slice() };
  for (const m of s1) applyMove(c, m);
  const cp0 = permToIndex(c.cp, 8);
  const ep0 = permToIndex(c.ep.slice(0, 8), 8);
  const sp0 = permToIndex(c.ep.slice(8, 12).map((e) => e - 8), 4);
  nodesUsed = 0;
  abortSearch = false;
  const savedBudget = NODE_BUDGET;
  const savedCap = P2_NODE_CAP;
  NODE_BUDGET = 100000000;
  P2_NODE_CAP = 100000000;
  const s2 = searchPhase2(cp0, ep0, sp0, 18);
  NODE_BUDGET = savedBudget;
  P2_NODE_CAP = savedCap;
  if (s2 === null) throw new Error('phase 2 found no solution within its diameter');
  return s1.concat(s2);
}

// ---------------------------------------------------------------- main
initTables();
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const cube = fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  const moves = solveCube(cube);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}
