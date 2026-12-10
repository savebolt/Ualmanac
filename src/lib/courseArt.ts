import type { CourseFamily } from "./courseFamily";
import { nameSeed, nameSum, seededRandom } from "./courseSeed";

export type Mark =
  | { kind: "ring"; x: number; y: number; r: number; rot: number }
  | { kind: "dot"; x: number; y: number; r: number; rot: number }
  | { kind: "arc"; x: number; y: number; r: number; rot: number }
  | { kind: "bar"; x: number; y: number; w: number; h: number; rot: number }
  | { kind: "ray"; x: number; y: number; r: number; rot: number }
  | { kind: "cross"; x: number; y: number; r: number; rot: number }
  | { kind: "node"; x: number; y: number; r: number; rot: number };

/** Each family draws from its own shape vocabulary, so families read differently. */
const VOCAB: Record<CourseFamily, Mark["kind"][]> = {
  math: ["arc", "ring", "bar"],
  science: ["ring", "dot", "arc"],
  health: ["cross", "ring", "bar"],
  computing: ["node", "bar", "dot"],
  humanities: ["bar", "arc", "dot"],
  language: ["bar", "dot", "node"],
  business: ["bar", "node", "ring"],
  arts: ["arc", "ray", "dot"],
  other: ["dot", "ring", "ray"],
};

const COLS = 6;
const ROWS = 2;
const VIEW_W = 240;
const VIEW_H = 56;
const CELL_W = VIEW_W / COLS;
const CELL_H = VIEW_H / ROWS;
const MARKS = 5;

/**
 * Deterministic artwork for a course name. The family picks the vocabulary,
 * the name's character sum picks the grid cells, and the seed picks the size
 * and rotation of each mark.
 */
export function courseArt(name: string, family: CourseFamily): { marks: Mark[]; viewW: number; viewH: number } {
  const rand = seededRandom(nameSeed(name));
  const sum = nameSum(name);
  const vocab = VOCAB[family];
  const cells = COLS * ROWS;
  const marks: Mark[] = [];

  for (let i = 0; i < MARKS; i++) {
    const cell = (sum + i * 7) % cells;
    const col = cell % COLS;
    const row = Math.floor(cell / COLS);
    const x = (col + 0.5) * CELL_W;
    const y = (row + 0.5) * CELL_H;
    const kind = vocab[(sum + i) % vocab.length];
    const rot = Math.round(rand() * 360);
    const size = 5 + rand() * 9;

    if (kind === "bar") {
      marks.push({ kind, x, y, w: 3 + rand() * 4, h: size * 2.4, rot });
    } else {
      marks.push({ kind, x, y, r: size, rot });
    }
  }

  return { marks, viewW: VIEW_W, viewH: VIEW_H };
}
