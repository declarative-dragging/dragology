import * as _ from "lodash-es";
import { useMemo, useState } from "react";
import { demo } from "../demo";
import {
  ConfigCheckbox,
  ConfigPanel,
  ConfigSelect,
  DemoDraggable,
  DemoNotes,
  DemoWithConfig,
} from "../demo/ui";
import { Draggable } from "../draggable";
import { DragSpecBuilder } from "../DragSpec";
import { Vec2, Vec2able } from "../math/vec2";
import { Svgx } from "../svgx";
import { draggableLine, path, scale, translate } from "../svgx/helpers";

// # Catalan objects
//
// The canonical representation is a full binary tree with n internal
// nodes. Each internal node has a persistent `id` (it corresponds to a
// triangle, a tree node, a hump of the Dyck path, and a pair of
// parentheses) and a persistent `edgeId` for the edge to its parent (it
// corresponds to a diagonal and a tree edge). A rotation keeps both
// nodes' `id`s and swaps their `edgeId`s – that's what makes the flipped
// diagonal animate as a single object.

type Leaf = { type: "leaf" };
type Node = {
  type: "node";
  id: string;
  edgeId: string;
  /**
   * Which way round the diagonal for this edge is drawn (angle + 180°).
   * Geometrically meaningless, but it decides which way the diagonal
   * rotates when it flips – see `flipVariants`.
   */
  edgeReversed: boolean;
  /**
   * Whether the tree-view line for this edge is drawn parent→child
   * instead of child→parent. Toggled every time the edge is rotated, so
   * that the line's two ends stay attached to the same two nodes while
   * the nodes swap roles.
   */
  edgeFlipped: boolean;
  /**
   * Which edge of this node's triangle was involved in the most recent
   * flip. The triangle's corners are listed active-edge-first, so that
   * during a flip its shared edge interpolates exactly like the
   * diagonal. Set on both the start and end states of a move by
   * `flipVariants`.
   */
  active: Side;
  left: Tree;
  right: Tree;
};
type Tree = Leaf | Node;
type Side = "top" | "left" | "right";

type State = { root: Node };

const LEAF: Leaf = { type: "leaf" };

const LETTERS = "abcdefg";

type Shape = number | [Shape, Shape];

function treeFromShape(shape: Shape): Tree {
  if (typeof shape === "number") return LEAF;
  return {
    type: "node",
    id: "",
    edgeId: "",
    edgeReversed: false,
    edgeFlipped: false,
    active: "top",
    left: treeFromShape(shape[0]),
    right: treeFromShape(shape[1]),
  };
}

/** Assign ids in preorder: n0, n1, ...; edge ids e1, e2, ... (root: "root"). */
function relabel(root: Node): Node {
  let count = 0;
  function go(t: Tree): Tree {
    if (t.type === "leaf") return t;
    const k = count++;
    return {
      type: "node",
      id: `n${k}`,
      edgeId: k === 0 ? "root" : `e${k}`,
      edgeReversed: false,
      edgeFlipped: false,
      active: "top",
      left: go(t.left),
      right: go(t.right),
    };
  }
  return go(root) as Node;
}

const initialShapes: Record<number, Shape> = {
  3: [
    [0, 1],
    [2, 3],
  ],
  4: [
    [0, [1, 2]],
    [3, 4],
  ],
  5: [
    [0, [1, 2]],
    [[3, 4], 5],
  ],
};

function initialState(n: number): State {
  return { root: relabel(treeFromShape(initialShapes[n]) as Node) };
}

function leafCount(t: Tree): number {
  return t.type === "leaf" ? 1 : leafCount(t.left) + leafCount(t.right);
}

function nodeCount(t: Tree): number {
  return t.type === "leaf" ? 0 : 1 + nodeCount(t.left) + nodeCount(t.right);
}

/**
 * Rotate the node with id `target` up above its parent.
 *   x(y(A,B),C) → y(A,x(B,C))     x(A,y(B,C)) → y(x(A,B),C)
 * Node ids stay put; edges (id + orientation) are swapped between x and y.
 */
function rotateUp(t: Tree, target: string): Tree {
  if (t.type === "leaf") return t;
  const { left, right } = t;
  if (left.type === "node" && left.id === target) {
    const y = left;
    return {
      ...y,
      edgeId: t.edgeId,
      edgeReversed: t.edgeReversed,
      edgeFlipped: t.edgeFlipped,
      left: y.left,
      right: {
        ...t,
        edgeId: y.edgeId,
        edgeReversed: y.edgeReversed,
        edgeFlipped: !y.edgeFlipped,
        left: y.right,
        right: t.right,
      },
    };
  }
  if (right.type === "node" && right.id === target) {
    const y = right;
    return {
      ...y,
      edgeId: t.edgeId,
      edgeReversed: t.edgeReversed,
      edgeFlipped: t.edgeFlipped,
      left: {
        ...t,
        edgeId: y.edgeId,
        edgeReversed: y.edgeReversed,
        edgeFlipped: !y.edgeFlipped,
        left: t.left,
        right: y.left,
      },
      right: y.right,
    };
  }
  return { ...t, left: rotateUp(left, target), right: rotateUp(right, target) };
}

function setNode(t: Tree, nodeId: string, props: Partial<Node>): Tree {
  if (t.type === "leaf") return t;
  if (t.id === nodeId) return { ...t, ...props };
  return {
    ...t,
    left: setNode(t.left, nodeId, props),
    right: setNode(t.right, nodeId, props),
  };
}

type Move = { from: State; to: State };

/**
 * Rotating `target` up above its parent, as a pair of states to
 * interpolate between. `from` renders identically to `state` but with
 * the two triangles next to the flipped diagonal marked `active` on
 * that edge, so their corners pair up with the diagonal's ends.
 *
 * There are two ways the diagonal's ends can travel to the ends of the
 * new diagonal. With one of them each neighboring triangle keeps its
 * own corners and just follows the diagonal (`to[0]`); with the other
 * the diagonal sweeps straight through both triangles, which collapse
 * to a sliver at the midpoint and re-emerge (`to[1]`). Which is which
 * is fixed by the tree: the good one always pairs the diagonal's
 * lower-indexed end with the new diagonal's higher-indexed end, i.e.
 * it toggles `edgeReversed`. The variants differ only in that bit.
 */
function flipVariants(
  state: State,
  target: string,
): { from: State; to: [State, State] } {
  const before = analyze(state.root);
  const y = before.get(target)!;
  const x = y.parent!;
  const side = y.side!;
  const fromRoot = setNode(
    setNode(state.root, x.id, { active: side }),
    target,
    {
      active: "top",
    },
  ) as Node;

  // after the rotation, x hangs off y on the other side
  const rotated = setNode(
    setNode(rotateUp(state.root, target), target, {
      active: side === "right" ? "left" : "right",
    }),
    x.id,
    { active: "top" },
  ) as Node;
  // the flipped diagonal is y's old edge, now on x; rotateUp carried
  // its `edgeReversed` bit along unchanged
  const rev = (analyze(rotated).get(x.id)!.node as Node).edgeReversed;
  const keep: State = { root: rotated };
  const swap: State = {
    root: setNode(rotated, x.id, { edgeReversed: !rev }) as Node,
  };
  return { from: { root: fromRoot }, to: [swap, keep] };
}

function flipMove(state: State, target: string): Move {
  const { from, to } = flipVariants(state, target);
  return { from, to: to[0] };
}

type NodeInfo = {
  node: Node;
  parent: Node | null;
  side: "left" | "right" | null;
  depth: number;
  /** first leaf index in this node's span */
  lo: number;
  /** last leaf index in this node's span */
  hi: number;
  /** first leaf index of the right subtree */
  split: number;
  /** in-order index among all 2n+1 nodes (leaves have index 2i) */
  inorder: number;
};

function analyze(root: Node): Map<string, NodeInfo> {
  const infos = new Map<string, NodeInfo>();
  let leaf = 0;
  let inorder = 0;
  function visit(
    t: Tree,
    parent: Node | null,
    side: "left" | "right" | null,
    depth: number,
  ) {
    if (t.type === "leaf") {
      leaf++;
      inorder++;
      return;
    }
    const lo = leaf;
    visit(t.left, t, "left", depth + 1);
    const split = leaf;
    const io = inorder++;
    visit(t.right, t, "right", depth + 1);
    infos.set(t.id, {
      node: t,
      parent,
      side,
      depth,
      lo,
      hi: leaf - 1,
      split,
      inorder: io,
    });
  }
  visit(root, null, null, 0);
  return infos;
}

/** Dyck word via w(node) = w(left) U w(right) D. */
type Step = { dir: "U" | "D"; id: string };
function dyckSteps(t: Tree): Step[] {
  if (t.type === "leaf") return [];
  return [
    ...dyckSteps(t.left),
    { dir: "U", id: t.id },
    ...dyckSteps(t.right),
    { dir: "D", id: t.id },
  ];
}

function shapeKey(t: Tree): string {
  return dyckSteps(t)
    .map((s) => s.dir)
    .join("");
}

// # Colors
//
// Only nodes are colored (pastel triangles, tree nodes, Dyck bands,
// paren pairs). Edges (diagonals, tree edges) are all one neutral color:
// a node's color is canonical, while an edge's identity isn't (going
// around a cycle of flips permutes them), so coloring edges makes them
// shift hue or shuffle.

const NODE_FILLS = ["#fde68a", "#bbf7d0", "#bfdbfe", "#fbcfe8", "#ddd6fe"];
const NODE_STROKES = ["#ca8a04", "#15803d", "#1d4ed8", "#be185d", "#6d28d9"];
const EDGE_COLOR = "#334155";

const idNum = (id: string) => parseInt(id.slice(1), 10);
const nodeFill = (id: string) => NODE_FILLS[idNum(id) % NODE_FILLS.length];
const nodeStroke = (id: string) =>
  NODE_STROKES[idNum(id) % NODE_STROKES.length];

// # The Tamari lattice
//
// Drawn as a linear projection of Loday's realization of the
// associahedron (node i in in-order ↦ c_i = |left leaves|·|right
// leaves|), so drawn edges are shadows of the polytope's edges and each
// edge class stays parallel. Height is a functional Σ w_i·c_i with w
// increasing, which is strictly monotone along rotations, so every edge
// points up: the left comb is at the bottom, the right comb at the top.
// The projection is chosen to keep every vertex well clear of the other
// vertices and of edges it isn't on – a layered layout can't, because
// the lattice isn't graded and some edges skip levels.

type LatticeVertex = { key: string; tree: Node; pos: Vec2 };
type Lattice = {
  vertices: LatticeVertex[];
  byKey: Map<string, LatticeVertex>;
  /** [key, key, class]: class = which two in-order positions rotate */
  edges: [string, string, string][];
  /** every edge class, in legend order */
  classes: string[];
};

// # Edge classes
//
// A rotation involves two internal nodes; their in-order positions
// (i, j) are unchanged by the rotation, and in Loday's realization every
// rotation of the same (i, j) is an edge parallel to e_j − e_i. So
// coloring lattice edges by (i, j) is fixed, and parallel edges of the
// associahedron share a color.

const CLASS_COLORS = [
  "#e11d48",
  "#2563eb",
  "#16a34a",
  "#d97706",
  "#9333ea",
  "#0891b2",
  "#db2777",
  "#65a30d",
  "#7c3aed",
  "#ea580c",
];

/** In-order position (0-based, among internal nodes) of a node. */
const slot = (info: NodeInfo) => (info.inorder - 1) / 2;

function edgeClass(child: NodeInfo, parent: NodeInfo): string {
  const [i, j] = _.sortBy([slot(child), slot(parent)]);
  return `${i}-${j}`;
}

function allEdgeClasses(n: number): string[] {
  return _.range(n).flatMap((i) => _.range(i + 1, n).map((j) => `${i}-${j}`));
}

function classColor(cls: string, classes: string[]) {
  return CLASS_COLORS[classes.indexOf(cls) % CLASS_COLORS.length];
}

function allTrees(n: number): Tree[] {
  if (n === 0) return [LEAF];
  const result: Tree[] = [];
  for (let k = 0; k < n; k++) {
    for (const left of allTrees(k)) {
      for (const right of allTrees(n - 1 - k)) {
        result.push({
          type: "node",
          id: "",
          edgeId: "",
          edgeReversed: false,
          edgeFlipped: false,
          active: "top",
          left,
          right,
        });
      }
    }
  }
  return result;
}

function lodayCoords(root: Node): number[] {
  const coords: number[] = [];
  function go(t: Tree) {
    if (t.type === "leaf") return;
    go(t.left);
    coords.push(leafCount(t.left) * leafCount(t.right));
    go(t.right);
  }
  go(root);
  return coords;
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const latticeCache = new Map<string, Lattice>();

function getLattice(
  n: number,
  width: number,
  height: number,
  vertexR: number,
): Lattice {
  const cacheKey = `${n}-${width}-${height}-${vertexR}`;
  const cached = latticeCache.get(cacheKey);
  if (cached) return cached;

  const trees = allTrees(n).map((t) => relabel(t as Node));
  const keys = trees.map(shapeKey);
  const coords = trees.map(lodayCoords);
  const keyIndex = new Map(keys.map((k, i) => [k, i]));
  const edges: [string, string, string][] = [];
  trees.forEach((tree, i) => {
    const infos = analyze(tree);
    for (const info of infos.values()) {
      if (info.side !== "left") continue;
      // rotating a left child up is a right rotation: goes up in Tamari
      const j = keyIndex.get(shapeKey(rotateUp(tree, info.node.id)))!;
      edges.push([
        keys[i],
        keys[j],
        edgeClass(info, infos.get(info.parent!.id)!),
      ]);
    }
  });

  const ends = edges.map(([a, b]) => [keyIndex.get(a)!, keyIndex.get(b)!]);

  // Project onto functionals wx (horizontal) and wy (vertical), scaled
  // to fill the box. Every edge points up for any strictly increasing
  // wy: a rotation moves Loday's point along e_j − e_i with i < j.
  const project = (w: number[], size: number) => {
    const raw = coords.map((c) => _.sum(c.map((v, i) => v * w[i])));
    const [lo, hi] = [_.min(raw)!, _.max(raw)!];
    return raw.map((v) => ((v - lo) / (hi - lo || 1)) * size);
  };
  // Don't stretch small lattices across the whole width.
  const drawnWidth = Math.min(width, 1.5 * height);
  const layout = (wx: number[], wy: number[]) => {
    const xs = project(wx, drawnWidth);
    const ys = project(wy, height);
    return xs.map((x, i) => Vec2(x + (width - drawnWidth) / 2, height - ys[i]));
  };

  /** Distance from point `p` to the segment from `a` to `b`. */
  const segDist = (p: Vec2, a: Vec2, b: Vec2) => {
    const ab = b.sub(a);
    const t = _.clamp(p.sub(a).dot(ab) / ab.len2(), 0, 1);
    return a.add(ab.mul(t)).dist(p);
  };

  // Room around the tightest vertex: its distance to the nearest edge
  // it isn't on, or half its distance to the nearest other vertex.
  const clearance = (pts: Vec2[]) => {
    let min = Infinity;
    for (let i = 0; i < trees.length; i++) {
      for (let j = i + 1; j < trees.length; j++) {
        min = Math.min(min, pts[i].dist(pts[j]) / 2);
      }
      for (const [a, b] of ends) {
        if (a === i || b === i) continue;
        min = Math.min(min, segDist(pts[i], pts[a], pts[b]));
      }
    }
    return min;
  };

  // Edges run from lower to upper vertex. Score how steep the flattest
  // one is alongside clearance, so none lies nearly flat.
  const minRise = (pts: Vec2[]) =>
    Math.min(...ends.map(([a, b]) => pts[a].y - pts[b].y));

  // Mirroring a tree reverses its Loday coordinates and turns the
  // lattice upside down. A palindromic wx, and a wy whose steps are
  // palindromic, make the drawing mirror-symmetric top to bottom, with
  // both combs on one vertical. So search over the free halves.
  const half = Math.ceil(n / 2);
  const stepHalf = Math.ceil((n - 1) / 2);
  const palindrome = (h: number[], len: number) =>
    _.range(len).map((i) => h[Math.min(i, len - 1 - i)]);
  const weights = (xh: number[], yh: number[]) => {
    const steps = palindrome(yh, n - 1);
    return {
      wx: palindrome(xh, n),
      wy: _.range(n).map((i) => _.sum(steps.slice(0, i))),
    };
  };

  // Random search, then hill-climb from the roomiest. Seeded, so the
  // layout is the same every time.
  const rand = mulberry32(n);
  let bestX = _.range(half).map((i) => i * i);
  let bestY = _.range(stepHalf).map(() => 1);
  let best = -Infinity;
  const consider = (xh: number[], yh: number[]) => {
    if (yh.some((v) => v <= 0.02)) return;
    const { wx, wy } = weights(xh, yh);
    const l = layout(wx, wy);
    const score = Math.min(clearance(l), minRise(l));
    if (score > best) [best, bestX, bestY] = [score, xh, yh];
  };
  for (let trial = 0; trial < 1500; trial++) {
    consider(
      _.range(half).map(() => rand() - 0.5),
      _.range(stepHalf).map(() => 0.05 + rand()),
    );
  }
  for (let step = 0; step < 1500; step++) {
    const size = 0.2 * (1 - step / 1500);
    consider(
      bestX.map((v) => v + (rand() - 0.5) * size),
      bestY.map((v) => v + (rand() - 0.5) * size),
    );
  }
  const { wx, wy } = weights(bestX, bestY);
  const pts = layout(wx, wy);

  // A flat projection can't always leave enough room (n = 5 is a 4D
  // polytope), so then nudge vertices off whatever they crowd, keeping
  // every edge pointing up. Vertices move in mirror pairs, reflected
  // across the middle, to keep the symmetry.
  const coordIndex = new Map(coords.map((c, i) => [c.join(), i]));
  const mirror = coords.map((c) => coordIndex.get([...c].reverse().join())!);
  const needVE = vertexR + 5;
  const needVV = 2 * vertexR + 8;
  const incident = trees.map((_t, i) =>
    ends.filter(([a, b]) => a === i || b === i),
  );
  const hinge = (need: number, d: number) => Math.max(0, need - d) ** 2;
  // the penalty terms that involve vertex v
  const crowding = (v: number) => {
    let p = 0;
    for (let j = 0; j < trees.length; j++) {
      if (j !== v) p += hinge(needVV, pts[v].dist(pts[j]));
    }
    for (const [a, b] of ends) {
      if (a !== v && b !== v)
        p += hinge(needVE, segDist(pts[v], pts[a], pts[b]));
    }
    for (const [a, b] of incident[v]) {
      for (let j = 0; j < trees.length; j++) {
        if (j !== a && j !== b)
          p += hinge(needVE, segDist(pts[j], pts[a], pts[b]));
      }
    }
    return p;
  };
  const riseFloor = minRise(pts);
  const pointsUp = (v: number) =>
    incident[v].every(([a, b]) => pts[a].y - pts[b].y >= riseFloor);
  const dirs = [
    Vec2(1, 0),
    Vec2(-1, 0),
    Vec2(0, 1),
    Vec2(0, -1),
    Vec2(1, 1),
    Vec2(1, -1),
    Vec2(-1, 1),
    Vec2(-1, -1),
  ];
  const box = Vec2(width, height);
  for (let step = 8; step >= 0.5; step /= 2) {
    for (let pass = 0; pass < 40; pass++) {
      let moved = false;
      for (let v = 0; v < trees.length; v++) {
        const m = mirror[v];
        if (m < v) continue;
        const pairCrowding = () => crowding(v) + (m === v ? 0 : crowding(m));
        let current = pairCrowding();
        if (current === 0) continue;
        for (const dir of dirs) {
          // a self-mirror vertex stays on the middle line
          if (m === v && dir.y !== 0) continue;
          const saved = [pts[v], pts[m]];
          pts[v] = saved[0].add(dir.mul(step)).clamp(Vec2(0), box);
          if (m !== v) pts[m] = Vec2(pts[v].x, height - pts[v].y);
          const next = pointsUp(v) && pointsUp(m) ? pairCrowding() : Infinity;
          if (next < current) {
            current = next;
            moved = true;
          } else {
            [pts[v], pts[m]] = saved;
          }
        }
      }
      if (!moved) break;
    }
  }

  const vertices = trees.map((tree, i) => ({
    key: keys[i],
    tree,
    pos: pts[i],
  }));
  const lattice: Lattice = {
    vertices,
    byKey: new Map(vertices.map((v) => [v.key, v])),
    edges,
    classes: allEdgeClasses(n),
  };
  latticeCache.set(cacheKey, lattice);
  return lattice;
}

// # Layout

const W = 700;

const POLY_C = Vec2(125, 150);
const POLY_R = 95;

const TREE_ORIGIN = Vec2(270, 60);
const TREE_W = 200;
const TREE_DY = 30;

const DYCK_ORIGIN = Vec2(510, 180);
const DYCK_W = 170;

const PAIR_ORIGIN = Vec2(520, 305);
const PAIR_W = 170;

// The binary tree's parentheses sit among its leaves: from a leaf to
// the nearest paren beside it, and between neighboring parens.
const PAREN_PAD = 9;
const PAREN_ADV = 6.5;

// The balanced parentheses and the plane tree hang below the pairing,
// sharing its x axis.
const BALANCED_Y = PAIR_ORIGIN.y + 20;
const PLANE_Y = BALANCED_Y + 45;
const PLANE_DY = 24;

const latOrigin = (n: number) => Vec2(40, PLANE_Y + n * PLANE_DY + 65);
const LAT_W = 560;
const LEVEL_DY = 46;
const latticeHeight = (n: number) => ((n * (n - 1)) / 2) * LEVEL_DY;
const canvasHeight = (n: number) => latOrigin(n).y + latticeHeight(n) + 30;

function polygonVertex(k: number, m: number, r = POLY_R): Vec2 {
  return Vec2.polarDeg(r, 90 + 180 / m + (k * 360) / m);
}

function polygonView(
  state: State,
  infos: Map<string, NodeInfo>,
  d: DragSpecBuilder<State>,
  n: number,
): Svgx {
  const m = n + 2;
  const V = _.range(m).map((k) => polygonVertex(k, m));
  const nodes = [...infos.values()];
  return (
    <g transform={translate(POLY_C)}>
      {/* triangles */}
      {nodes.map(({ node, lo, split, hi }) => {
        // corners: the active edge's two ends (A end first), then apex
        let ends: [number, number, boolean];
        let apex: number;
        if (node.active === "left" && node.left.type === "node") {
          ends = [lo, split, node.left.edgeReversed];
          apex = hi + 1;
        } else if (node.active === "right" && node.right.type === "node") {
          ends = [split, hi + 1, node.right.edgeReversed];
          apex = lo;
        } else {
          ends = [lo, hi + 1, node.edgeReversed];
          apex = split;
        }
        const [u, v, rev] = ends;
        const corners = rev ? [v, u, apex] : [u, v, apex];
        return (
          <polygon
            id={`tri-${node.id}`}
            points={path(...corners.map((k) => V[k]))}
            fill={nodeFill(node.id)}
            stroke="none"
          />
        );
      })}
      {/* outline */}
      <polygon
        points={path(...V)}
        fill="none"
        stroke="#334155"
        strokeWidth={1.5}
      />
      {/* root edge */}
      <line
        {...V[0].xy1()}
        {...V[m - 1].xy2()}
        stroke="#334155"
        strokeWidth={4}
      />
      {/* side labels */}
      {_.range(n + 1).map((i) => {
        // the side's midpoint, pushed 16px outward from the center
        const mid = V[i].mid(V[i + 1]);
        return (
          <text
            transform={translate(mid.add(mid.withLen(16)))}
            textAnchor="middle"
            dominantBaseline="middle"
            fontSize={13}
            fontStyle="italic"
            fill="#475569"
          >
            {LETTERS[i]}
          </text>
        );
      })}
      {/* diagonals */}
      {nodes
        .filter(({ parent }) => parent !== null)
        .map(({ node, lo, hi }) => {
          // The grab line is drawn by `draggableLine`, so a point grabbed
          // partway along the diagonal goes to the same fraction along
          // the flipped one. The two ways of pairing the ends then give
          // different targets, so `d.closest` can tell which way the
          // user is swinging it.
          const [pa, pb] = node.edgeReversed
            ? [V[hi + 1], V[lo]]
            : [V[lo], V[hi + 1]];
          const onDrag = () => {
            const { from, to } = flipVariants(state, node.id);
            return d.closest(to.map((t) => d.between([from, t])));
          };
          return (
            <g id={`diag-${node.edgeId}`}>
              <line
                {...pa.xy1()}
                {...pb.xy2()}
                stroke={EDGE_COLOR}
                strokeWidth={3.5}
                strokeLinecap="round"
              />
              <line
                id={`diag-${node.edgeId}-grab`}
                {...draggableLine(pa, pb)}
                stroke="transparent"
                strokeWidth={16}
                strokeLinecap="round"
                dragologyOnDrag={onDrag}
              />
            </g>
          );
        })}
    </g>
  );
}

/**
 * The rotations that move one of a node's parens in the bracketing. At
 * most one each way, so the pointer's direction picks one. An opening
 * paren moves just as the node's Dyck hump does.
 */
function parenMoves(
  state: State,
  info: NodeInfo,
  kind: "open" | "close",
): Move[] {
  if (kind === "open") return humpMoves(state, info);
  const moves: Move[] = [];
  // ")" slides right: this node is a left child
  if (info.side === "left") moves.push(flipMove(state, info.node.id));
  // ")" slides left: this node's right child is internal
  if (info.node.right.type === "node")
    moves.push(flipMove(state, info.node.right.id));
  return moves;
}

/**
 * How far a node's parens sit from its first and last leaves, in px. A
 * gap between two leaves holds the closing parens of the nodes ending on
 * its left (innermost nearest the leaf) and the opening parens of those
 * starting on its right (likewise), so the bracketing reads left to
 * right among the leaves.
 */
function parenPositions(infos: Map<string, NodeInfo>, info: NodeInfo) {
  const all = [...infos.values()];
  // nodes nested inside this one that share its first (last) leaf
  const opensInside = all.filter(
    (o) => o.lo === info.lo && o.depth > info.depth,
  ).length;
  const closesInside = all.filter(
    (o) => o.hi === info.hi && o.depth > info.depth,
  ).length;
  return {
    open: PAREN_PAD + opensInside * PAREN_ADV,
    close: PAREN_PAD + closesInside * PAREN_ADV,
  };
}

function treeView(
  state: State,
  infos: Map<string, NodeInfo>,
  d: DragSpecBuilder<State>,
  n: number,
  draggedId: string | null,
): Svgx {
  const ux = TREE_W / (2 * n);
  const leafDepth = n;
  const posOf = (inorder: number, depth: number) =>
    Vec2(inorder * ux, depth * TREE_DY);
  const nodePos = (id: string) => {
    const info = infos.get(id)!;
    return posOf(info.inorder, info.depth);
  };
  const nodes = [...infos.values()];
  const R = 9;
  return (
    <g transform={translate(TREE_ORIGIN)}>
      {/* edges to internal children */}
      {nodes
        .filter(({ parent }) => parent !== null)
        .map(({ node, parent }) => {
          // Child→parent, except that `edgeFlipped` toggles on every
          // rotation of this edge (which swaps the roles of its two
          // nodes), so each end of the line stays with its node.
          const ends = [nodePos(node.id), nodePos(parent!.id)];
          const [a, b] = node.edgeFlipped ? ends.reverse() : ends;
          return (
            <line
              id={`edge-${node.edgeId}`}
              {...a.xy1()}
              {...b.xy2()}
              stroke={EDGE_COLOR}
              strokeWidth={3}
              strokeLinecap="round"
            />
          );
        })}
      {/* edges to leaves */}
      {nodes.flatMap(({ node, lo, split }) =>
        (
          [
            [node.left, lo],
            [node.right, split],
          ] as const
        )
          .filter(([child]) => child.type === "leaf")
          .map(([, leafIndex]) => {
            const a = nodePos(node.id);
            // stop short of the letter, clear of the parens beside it
            const leaf = posOf(2 * leafIndex, leafDepth);
            const b = leaf.sub(leaf.sub(a).withLen(11));
            return (
              <line
                id={`leafedge-${leafIndex}`}
                {...a.xy1()}
                {...b.xy2()}
                stroke="#94a3b8"
                strokeWidth={1.5}
              />
            );
          }),
      )}
      {/* leaves */}
      {_.range(n + 1).map((i) => (
        <text
          transform={translate(posOf(2 * i, leafDepth))}
          textAnchor="middle"
          dominantBaseline="middle"
          fontSize={14}
          fontStyle="italic"
          fill="#475569"
        >
          {LETTERS[i]}
        </text>
      ))}
      {/* parentheses */}
      {nodes.map((info) => {
        const { node, lo, hi } = info;
        const pos = parenPositions(infos, info);
        const paren = (kind: "open" | "close", at: Vec2) => {
          const moves = parenMoves(state, info, kind);
          const drag = moves.length > 0 && (() => slideSpec(d, moves));
          return (
            <g
              id={`paren-${kind}-${node.id}`}
              transform={translate(at)}
              style={{ cursor: drag ? "grab" : "default" }}
              dragologyOnDrag={drag}
            >
              <rect
                transform={translate(-PAREN_ADV / 2, -12)}
                width={PAREN_ADV}
                height={24}
                fill="transparent"
              />
              <text
                textAnchor="middle"
                dominantBaseline="middle"
                fontSize={16}
                fontWeight={600}
                fill={nodeStroke(node.id)}
              >
                {kind === "open" ? "(" : ")"}
              </text>
            </g>
          );
        };
        return (
          <g id={`paren-${node.id}`}>
            {paren("open", posOf(2 * lo, leafDepth).sub(Vec2(pos.open, 0)))}
            {paren("close", posOf(2 * hi, leafDepth).add(Vec2(pos.close, 0)))}
          </g>
        );
      })}
      {/* internal nodes */}
      {nodes.map(({ node, parent }) => (
        <g
          id={`node-${node.id}`}
          transform={translate(nodePos(node.id))}
          dragologyZIndex={draggedId === `node-${node.id}` ? 2 : 1}
          style={{ cursor: parent ? "grab" : "default" }}
          dragologyOnDrag={
            parent !== null &&
            (() => {
              const m = flipMove(state, node.id);
              // On completing the rotation, chain into a new drag from
              // there, so one drag can rotate a node up several levels.
              return d
                .between([m.from, m.to])
                .withSnapRadius(1, { chain: true });
            })
          }
        >
          <circle
            r={R}
            fill={nodeFill(node.id)}
            stroke={nodeStroke(node.id)}
            strokeWidth={2}
          />
        </g>
      ))}
    </g>
  );
}

/**
 * The rotations that move a node's Dyck hump (equivalently, its arc in
 * the pairing). At most one each way, so the pointer's direction picks
 * one.
 */
function humpMoves(state: State, info: NodeInfo): Move[] {
  const moves: Move[] = [];
  // hump slides down-right: this node is a right child
  if (info.side === "right") moves.push(flipMove(state, info.node.id));
  // hump slides up-left: this node's left child is internal
  if (info.node.left.type === "node")
    moves.push(flipMove(state, info.node.left.id));
  return moves;
}

/** Drag through `moves`, chaining into the next drag on completing one. */
function slideSpec(d: DragSpecBuilder<State>, moves: Move[]) {
  return d
    .closest(moves.map((m) => d.between([m.from, m.to])))
    .withSnapRadius(1, { chain: true });
}

type DyckTiles = "strips" | "bands";

function dyckView(
  state: State,
  infos: Map<string, NodeInfo>,
  d: DragSpecBuilder<State>,
  n: number,
  tiles: DyckTiles,
): Svgx {
  const u = DYCK_W / (2 * n);
  const steps = dyckSteps(state.root);
  const pts: Vec2[] = [Vec2(0)];
  steps.forEach((s, i) => {
    pts.push(pts[i].add(Vec2(u, s.dir === "U" ? -u : u)));
  });
  const segsById = new Map<string, { a: number; b: number }[]>();
  steps.forEach((s, i) => {
    if (!segsById.has(s.id)) segsById.set(s.id, []);
    segsById.get(s.id)!.push({ a: i, b: i + 1 });
  });
  const humps = [...infos.values()].map((info) => ({
    info,
    moves: humpMoves(state, info),
  }));
  return (
    <g transform={translate(DYCK_ORIGIN)}>
      {/* grid */}
      {_.range(n + 1).map((k) => (
        <line
          x1={0}
          y1={-k * u}
          x2={2 * n * u}
          y2={-k * u}
          stroke="#e2e8f0"
          strokeWidth={1}
        />
      ))}
      {_.range(2 * n + 1).map((k) => (
        <line
          x1={k * u}
          y1={0}
          x2={k * u}
          y2={-n * u}
          stroke="#e2e8f0"
          strokeWidth={1}
        />
      ))}
      <line
        x1={0}
        y1={0}
        x2={2 * n * u}
        y2={0}
        stroke="#334155"
        strokeWidth={2}
      />
      {/* humps */}
      {humps.map(({ info, moves }) => {
        const segs = segsById.get(info.node.id)!;
        const anchor = pts[segs[0].a];
        // The area under the path tiles into one piece per node, either:
        // - a strip along the axis its hump slides on, from its up-step
        //   diagonally down to the baseline (a down-step keeps
        //   x + height fixed and an up-step adds 2, so each diagonal
        //   band of width 2 holds exactly one up-step), or
        // - a unit-high band from its up-step to its down-step, with
        //   nested humps sitting on top of it.
        const h = -anchor.y;
        const w = pts[segs[1].b].x - anchor.x;
        return (
          <g
            id={`dyck-${info.node.id}`}
            transform={translate(anchor)}
            style={{ cursor: moves.length > 0 ? "grab" : "default" }}
            dragologyOnDrag={moves.length > 0 && (() => slideSpec(d, moves))}
          >
            <polygon
              points={
                tiles === "strips"
                  ? path([0, 0], [u, -u], [h + 2 * u, h], [h, h])
                  : path([0, 0], [w, 0], [w - u, -u], [u, -u])
              }
              fill={nodeFill(info.node.id)}
            />
            {segs.map(({ a, b }) => {
              const line = (stroke: string, strokeWidth: number) => (
                <line
                  {...pts[a].sub(anchor).xy1()}
                  {...pts[b].sub(anchor).xy2()}
                  stroke={stroke}
                  strokeWidth={strokeWidth}
                  strokeLinecap="round"
                />
              );
              return (
                <g>
                  {line("transparent", 16)}
                  {line("#475569", 2.5)}
                </g>
              );
            })}
          </g>
        );
      })}
    </g>
  );
}

// The pairing matches each up-step of the Dyck path with its down-step:
// one arc per node, nested like the humps. Its arcs are the plane tree's
// nodes (below), so it takes the same drags.
function pairingView(
  state: State,
  infos: Map<string, NodeInfo>,
  d: DragSpecBuilder<State>,
  n: number,
  mode: PlaneDrag,
): Svgx {
  const u = PAIR_W / (2 * n);
  const pointX = (k: number) => (k + 0.5) * u;
  const { span } = planeLayout(state.root);
  const arc = (id: string) => {
    const { i, j } = span.get(id)!;
    const r = (pointX(j) - pointX(i)) / 2;
    return { c: pointX(i) + r, r };
  };
  return (
    <g transform={translate(PAIR_ORIGIN)}>
      {[...span.keys()].map((id) => {
        const { c, r } = arc(id);
        const drag = arcDrag(state, infos, d, mode, id);
        return (
          <g
            id={`arc-${id}`}
            // a unit semicircle, placed and sized by the transform so a
            // grabbed point follows the arc as it moves and resizes
            transform={translate(c, 0) + scale(r)}
            // nested arcs draw over the ones around them
            dragologyZIndex={span.get(id)!.depth}
            style={{ cursor: drag ? "grab" : "default" }}
            dragologyOnDrag={drag}
          >
            <path
              d="M -1 0 A 1 1 0 0 1 1 0 Z"
              fill={nodeFill(id)}
              stroke={nodeStroke(id)}
              strokeWidth={2}
              vectorEffect="non-scaling-stroke"
            />
          </g>
        );
      })}
      {/* the points, over every arc (arcs are layers, stacked by depth) */}
      <g id="pair-points" dragologyZIndex={n + 1}>
        {_.range(2 * n).map((k) => (
          <circle
            transform={translate(pointX(k), 0)}
            r={2.5}
            fill={EDGE_COLOR}
          />
        ))}
      </g>
    </g>
  );
}

/** The drag of an arc in the pairing, or of a pair of balanced parens. */
function arcDrag(
  state: State,
  infos: Map<string, NodeInfo>,
  d: DragSpecBuilder<State>,
  mode: PlaneDrag,
  id: string,
) {
  return mode === "subtree"
    ? () => d.between(subtreeMoves(state, id))
    : planeDrag(state, infos, d, mode, id);
}

// The Dyck path written as balanced parentheses, "(" for an up-step and
// ")" for a down-step. Each matched pair is one node: its arc in the
// pairing joins the two parens, which sit right under the arc's ends.
function balancedView(
  state: State,
  infos: Map<string, NodeInfo>,
  d: DragSpecBuilder<State>,
  n: number,
  mode: PlaneDrag,
): Svgx {
  const u = PAIR_W / (2 * n);
  const pointX = (k: number) => (k + 0.5) * u;
  const { span } = planeLayout(state.root);
  // Each paren carries the pair's drag itself: the group around the pair
  // doesn't move, so it can't be what the drag tracks.
  const paren = (
    id: string,
    text: string,
    k: number,
    drag: ReturnType<typeof arcDrag>,
  ) => (
    <g
      id={`balanced-${text === "(" ? "open" : "close"}-${id}`}
      transform={translate(pointX(k), 0)}
      style={{ cursor: drag ? "grab" : "default" }}
      dragologyOnDrag={drag}
    >
      <rect
        transform={translate(-u / 2, -14)}
        width={u}
        height={28}
        fill="transparent"
      />
      <text
        textAnchor="middle"
        dominantBaseline="middle"
        fontSize={20}
        fontWeight={600}
        fill={nodeStroke(id)}
      >
        {text}
      </text>
    </g>
  );
  return (
    <g transform={translate(PAIR_ORIGIN.x, BALANCED_Y)}>
      {[...span.entries()].map(([id, { i, j }]) => {
        const drag = arcDrag(state, infos, d, mode, id);
        return (
          <g id={`balanced-${id}`}>
            {paren(id, "(", i, drag)}
            {paren(id, ")", j, drag)}
          </g>
        );
      })}
    </g>
  );
}

// The plane tree (ordered tree with n + 1 nodes, any number of children
// per node): each node's children are its right subtree, and its
// preceding siblings are its left subtree. So the Dyck path is the
// tree's depth-first walk (up into a node, down out of it), and each
// node sits centered under its arc in the pairing. The root is the one
// extra node. A rotation moves a node into its preceding sibling as
// that sibling's last child, or, the other way, moves a last child out
// to just after its parent – the same moves as sliding the arc.

/** A plane-tree node; `node` is null for the root. */
type PlaneNode = { node: Node | null; children: PlaneNode[] };

function planeForest(t: Tree): PlaneNode[] {
  if (t.type === "leaf") return [];
  return [...planeForest(t.left), { node: t, children: planeForest(t.right) }];
}

function binaryFromForest(forest: PlaneNode[]): Tree {
  if (forest.length === 0) return LEAF;
  const last = forest[forest.length - 1];
  return {
    ...last.node!,
    left: binaryFromForest(forest.slice(0, -1)),
    right: binaryFromForest(last.children),
  };
}

/**
 * Every state from moving node `id`, with its subtree, to any spot in
 * the plane tree: as any child of any node outside the subtree. Every
 * node keeps its id; if a different node ends up as the binary root, it
 * trades edge ids with the old root, since "root" is the root's edge.
 */
function subtreeMoves(state: State, id: string): State[] {
  let moved: PlaneNode | null = null;
  const remove = (p: PlaneNode): PlaneNode => ({
    ...p,
    children: p.children
      .filter((c) => {
        if (c.node!.id !== id) return true;
        moved = c;
        return false;
      })
      .map(remove),
  });
  const rest = remove({ node: null, children: planeForest(state.root) });
  const subtree = moved!;
  const insertions = (p: PlaneNode): PlaneNode[] => [
    ..._.range(p.children.length + 1).map((i) => ({
      ...p,
      children: [...p.children.slice(0, i), subtree, ...p.children.slice(i)],
    })),
    ...p.children.flatMap((c, i) =>
      insertions(c).map((variant) => ({
        ...p,
        children: p.children.map((other, j) => (j === i ? variant : other)),
      })),
    ),
  ];
  return insertions(rest).map((plane) => {
    let root = binaryFromForest(plane.children) as Node;
    if (root.id !== state.root.id) {
      root = setNode(root, state.root.id, { edgeId: root.edgeId }) as Node;
      root = { ...root, edgeId: "root" };
    }
    return { root };
  });
}

type PlaneDrag = "rotate" | "subtree";

/**
 * The plane tree's shape: each node's children in order ("root" for
 * the root), and each node's span of the Dyck path (its up-step i and
 * down-step j) and depth (1 for the root's children).
 */
function planeLayout(root: Node) {
  const span = new Map<string, { i: number; j: number; depth: number }>();
  const childrenOf = new Map<string, string[]>([["root", []]]);
  const stack: { id: string; i: number }[] = [{ id: "root", i: -1 }];
  dyckSteps(root).forEach((s, k) => {
    if (s.dir === "U") {
      childrenOf.get(stack[stack.length - 1].id)!.push(s.id);
      childrenOf.set(s.id, []);
      stack.push({ id: s.id, i: k });
    } else {
      const { i } = stack.pop()!;
      span.set(s.id, { i, j: k, depth: stack.length });
    }
  });
  return { span, childrenOf };
}

/** The drag of a plane-tree node, or of its arc in the pairing. */
function planeDrag(
  state: State,
  infos: Map<string, NodeInfo>,
  d: DragSpecBuilder<State>,
  mode: PlaneDrag,
  id: string,
) {
  if (id === "root") return undefined;
  if (mode === "subtree") {
    return () =>
      d.closest(subtreeMoves(state, id)).withFloating({ ghost: true });
  }
  const moves = humpMoves(state, infos.get(id)!);
  return moves.length > 0 ? () => slideSpec(d, moves) : undefined;
}

function planeTreeView(
  state: State,
  infos: Map<string, NodeInfo>,
  d: DragSpecBuilder<State>,
  n: number,
  draggedId: string | null,
  mode: PlaneDrag,
): Svgx {
  const u = PAIR_W / (2 * n);
  const { span, childrenOf } = planeLayout(state.root);
  // each node sits under the middle of its arc, (i + 0.5)u to (j + 0.5)u
  const pos = new Map<string, Vec2>([["root", Vec2(n * u, 0)]]);
  for (const [id, { i, j, depth }] of span) {
    pos.set(id, Vec2(((i + j + 1) / 2) * u, depth * PLANE_DY));
  }
  // To move a subtree, each node's group holds its children's, so the
  // whole subtree floats with it. Rotations reparent nodes mid-drag, so
  // there every node is positioned on its own.
  const nested = mode === "subtree";
  const R = 7;
  // Edges stop at the circles' outer edges rather than running under
  // them, so they don't show through when the ghost of a dragged subtree
  // draws each of its layers half-transparent.
  const edge = (parent: string, child: string, frame: Vec2) => {
    const a = pos.get(parent)!.sub(frame);
    const b = pos.get(child)!.sub(frame);
    const gap = b.sub(a).withLen(R + 1);
    return (
      <line
        id={`plane-edge-${child}`}
        {...a.add(gap).xy1()}
        {...b.sub(gap).xy2()}
        stroke={EDGE_COLOR}
        strokeWidth={2.5}
      />
    );
  };
  const nodeGroup = (id: string, frame: Vec2): Svgx => {
    const p = pos.get(id)!;
    const kids = childrenOf.get(id)!;
    const drag = planeDrag(state, infos, d, mode, id);
    return (
      <g
        id={`plane-${id}`}
        transform={translate(p.sub(frame))}
        dragologyZIndex={draggedId === `plane-${id}` ? 2 : 1}
        style={{ cursor: drag ? "grab" : "default" }}
        dragologyOnDrag={drag}
      >
        {nested && kids.map((c) => edge(id, c, p))}
        <circle
          r={R}
          fill={id === "root" ? "white" : nodeFill(id)}
          stroke={id === "root" ? EDGE_COLOR : nodeStroke(id)}
          strokeWidth={2}
        />
        {nested && kids.map((c) => nodeGroup(c, p))}
      </g>
    );
  };
  return (
    <g transform={translate(PAIR_ORIGIN.x, PLANE_Y)}>
      {nested
        ? nodeGroup("root", Vec2(0))
        : [...childrenOf.entries()].flatMap(([id, kids]) => [
            ...kids.map((c) => edge(id, c, Vec2(0))),
            nodeGroup(id, Vec2(0)),
          ])}
    </g>
  );
}

function miniTriangulation(tree: Node, r: number): Svgx {
  const n = nodeCount(tree);
  const m = n + 2;
  const V = _.range(m).map((k) => polygonVertex(k, m, r));
  const infos = analyze(tree);
  return (
    <g>
      <polygon
        points={path(...V)}
        fill="white"
        stroke="#94a3b8"
        strokeWidth={1}
      />
      <line
        {...V[0].xy1()}
        {...V[m - 1].xy2()}
        stroke="#64748b"
        strokeWidth={2}
      />
      {[...infos.values()]
        .filter(({ parent }) => parent !== null)
        .map(({ lo, hi }) => (
          <line
            {...V[lo].xy1()}
            {...V[hi + 1].xy2()}
            stroke="#64748b"
            strokeWidth={1.2}
          />
        ))}
    </g>
  );
}

function latticeView(
  state: State,
  infos: Map<string, NodeInfo>,
  d: DragSpecBuilder<State>,
  n: number,
  draggedId: string | null,
  showColors: boolean,
): Svgx {
  const miniR = n <= 4 ? 14 : 11;
  const lattice = getLattice(n, LAT_W, latticeHeight(n), miniR);
  const LAT_ORIGIN = latOrigin(n);
  const currentKey = shapeKey(state.root);
  const current = lattice.byKey.get(currentKey)!;
  const moves = [...infos.values()]
    .filter(({ parent }) => parent !== null)
    .map((info) => ({ move: flipMove(state, info.node.id) }));
  return (
    <g transform={translate(LAT_ORIGIN)}>
      {lattice.edges.map(([a, b, cls]) => {
        const va = lattice.byKey.get(a)!;
        const vb = lattice.byKey.get(b)!;
        return (
          <line
            {...va.pos.xy1()}
            {...vb.pos.xy2()}
            stroke={showColors ? classColor(cls, lattice.classes) : "#cbd5e1"}
            strokeWidth={1.5}
            opacity={showColors ? 0.45 : 1}
          />
        );
      })}
      {/* legend: edge color = which two operator slots re-associate */}
      {showColors && (
        <g transform={translate(LAT_W + 10, 0)}>
          {lattice.classes.map((cls, k) => {
            const [i, j] = cls.split("-").map(Number);
            return (
              <g transform={translate(0, k * 18)}>
                <line
                  x1={0}
                  y1={0}
                  x2={18}
                  y2={0}
                  stroke={classColor(cls, lattice.classes)}
                  strokeWidth={3}
                  strokeLinecap="round"
                />
                <text
                  transform={translate(24, 0)}
                  dominantBaseline="middle"
                  fontSize={11}
                  fill="#64748b"
                >
                  {`${LETTERS[i]}·${LETTERS[i + 1]}, ${LETTERS[j]}·${LETTERS[j + 1]}`}
                </text>
              </g>
            );
          })}
        </g>
      )}
      {lattice.vertices.map((v) => (
        <g transform={translate(v.pos)}>{miniTriangulation(v.tree, miniR)}</g>
      ))}
      <g
        id="token"
        transform={translate(current.pos)}
        dragologyZIndex={draggedId === "token" ? "/1" : 1}
        style={{ cursor: "grab" }}
        dragologyOnDrag={() =>
          // One two-point between per edge; the nearest edge wins, and
          // once the token is partway out an edge it stays on that edge.
          // On reaching a neighbor, snap there and chain into a new drag
          // from it, so one drag can walk several edges.
          d
            .closest(
              moves.map((m) => d.between([m.move.from, m.move.to])),
              { lockPast: 20 },
            )
            .withSnapRadius(1, { chain: true })
        }
      >
        <circle
          r={miniR + 5}
          fill="rgba(51, 65, 85, 0.06)"
          stroke="#0f172a"
          strokeWidth={2.5}
        />
      </g>
    </g>
  );
}

function label(pos: Vec2able, text: string): Svgx {
  return (
    <text
      transform={translate(pos)}
      fontSize={11}
      fontWeight={600}
      letterSpacing={1}
      fill="#94a3b8"
    >
      {text.toUpperCase()}
    </text>
  );
}

function makeDraggable(
  n: number,
  showLatticeColors: boolean,
  dyckTiles: DyckTiles,
  planeDrag: PlaneDrag,
): Draggable<State> {
  return ({ state, d, draggedId }) => {
    const infos = analyze(state.root);
    return (
      <g fontFamily="system-ui, sans-serif">
        {label(Vec2(20, 30), "triangulation")}
        {polygonView(state, infos, d, n)}
        {label(Vec2(TREE_ORIGIN.x - 10, 30), "binary tree")}
        {treeView(state, infos, d, n, draggedId)}
        {label(Vec2(DYCK_ORIGIN.x - 10, 30), "dyck path")}
        {dyckView(state, infos, d, n, dyckTiles)}
        {label(Vec2(PAIR_ORIGIN.x - 10, 215), "pairing")}
        {pairingView(state, infos, d, n, planeDrag)}
        {balancedView(state, infos, d, n, planeDrag)}
        {label(Vec2(PAIR_ORIGIN.x - 10, PLANE_Y - 22), "plane tree")}
        {planeTreeView(state, infos, d, n, draggedId, planeDrag)}
        {label(Vec2(20, latOrigin(n).y - 30), "tamari lattice")}
        {latticeView(state, infos, d, n, draggedId, showLatticeColors)}
      </g>
    );
  };
}

export default demo(
  () => {
    const [n, setN] = useState(4);
    const [showLatticeColors, setShowLatticeColors] = useState(false);
    const [dyckTiles, setDyckTiles] = useState<DyckTiles>("strips");
    const [planeDrag, setPlaneDrag] = useState<PlaneDrag>("subtree");
    const draggable = useMemo(
      () => makeDraggable(n, showLatticeColors, dyckTiles, planeDrag),
      [n, showLatticeColors, dyckTiles, planeDrag],
    );
    return (
      <DemoWithConfig>
        <div>
          <DemoNotes>
            Eight views of one Catalan object, all drawn from a single state.
            Drag a <b>diagonal</b> to flip it, drag a <b>tree node</b> up to
            rotate it, slide a <b>hump</b> of the Dyck path diagonally (a
            rotation moves a whole excursion past a down-step – the Tamari move,
            not a single peak flip), or slide a <b>parenthesis</b> among the
            tree&apos;s leaves. The <b>plane tree</b> is a general tree: n + 1
            nodes, any number of children each. It&apos;s the pairing&apos;s
            nesting, with each node under its arc. Drag a node and its subtree
            to any spot, or slide an <b>arc</b> between the spots it can move
            to. That&apos;s not one rotation, so the other views can change a
            lot, but every node keeps its color. (With &ldquo;Plane tree &amp;
            arc drag&rdquo; set to &ldquo;rotations&rdquo;, nodes and arcs move
            only by rotations: into the left sibling, or a last child out past
            its parent.) The <b>balanced parens</b> under the pairing spell out
            the Dyck path, one matched pair per arc, and drag like their arcs.
            Every view animates the same move. Colors follow identity: each tree
            node shares its color with its triangle, its tile of the Dyck path,
            its parens among the leaves, its arc in the pairing, its pair of
            balanced parens, and its plane-tree node. Below, the Tamari lattice:
            drag the ring along edges to walk the flip graph (left comb at the
            bottom, right comb at the top). With &ldquo;Color lattice
            edges&rdquo; on, edges are colored by which two operator slots the
            rotation re-associates – in Loday&apos;s associahedron these are
            exactly the parallel classes of edges. (These colors are unrelated
            to the ones above.)
          </DemoNotes>
          <DemoDraggable
            key={n}
            draggable={draggable}
            initialState={initialState(n)}
            width={W}
            height={canvasHeight(n)}
          />
        </div>
        <ConfigPanel>
          <ConfigSelect
            label="n"
            value={n}
            onChange={setN}
            options={[3, 4, 5] as const}
          />
          <ConfigCheckbox
            value={showLatticeColors}
            onChange={setShowLatticeColors}
          >
            Color lattice edges
          </ConfigCheckbox>
          <ConfigSelect
            label="Dyck tiles"
            value={dyckTiles}
            onChange={setDyckTiles}
            options={["strips", "bands"] as const}
            stringifyOption={(t) =>
              t === "strips" ? "diagonal strips" : "horizontal bands"
            }
          />
          <ConfigSelect
            label="Plane tree & arc drag"
            value={planeDrag}
            onChange={setPlaneDrag}
            options={["rotate", "subtree"] as const}
            stringifyOption={(m) =>
              m === "rotate" ? "rotations" : "move subtrees anywhere"
            }
          />
        </ConfigPanel>
      </DemoWithConfig>
    );
  },
  {
    // The band tiling and rotation drags are only reachable from the
    // config panel.
    fuzz: [
      ...(["strips", "bands"] as const).map((tiles) => ({
        name: tiles,
        draggable: makeDraggable(4, false, tiles, "rotate"),
        initialState: initialState(4),
      })),
      {
        name: "subtree",
        draggable: makeDraggable(4, false, "strips", "subtree"),
        initialState: initialState(4),
      },
    ],
    tags: [
      "d.between",
      "d.closest",
      "spec.withSnapRadius [chain]",
      "math",
      "fancy",
    ],
  },
);
