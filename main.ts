// THE WORLD TODAY — front page for Friday 4 December 2026.
// Entry for make.fun bounty news-image-20261204:
// "Sum up 4 December's world news in one image".
//
// Pure-Node renderer: main.ts draws the whole 1024x1024 front page
// with the Node standard library only (fs, path, zlib, crypto) — no
// Python, no Pillow, no third-party code, no network, no clock, no
// randomness. It embeds its own 5x7 bitmap font (designed fresh for
// this entry) and a small PNG encoder (zlib deflate + CRC32), so the
// same bytes come out on every run, including on the grader's bare
// node image, where the old Python/PIL renderer could not run.
//
// Usage:
//   MAKEFUN_OUTPUT_DIR=/output node main.ts
// Without MAKEFUN_OUTPUT_DIR the page goes to /output/entry.png,
// the path the bounty expects. Paths never depend on the working
// directory: nothing is read from disk at all, and the only write
// is the output file inside MAKEFUN_OUTPUT_DIR.

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as zlib from "node:zlib";

const W = 1024;
const H = 1024;
const MARGIN = 40;

type RGB = [number, number, number];
const PAPER: RGB = [253, 251, 244];
const INK: RGB = [17, 17, 17];
const RED: RGB = [139, 26, 26];
const GREY: RGB = [96, 94, 88];
const RULEC: RGB = [170, 164, 148];

// ---------------------------------------------------------------- PNG ---

const CRC_TABLE: Uint32Array = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

// RGB, 8-bit, filter 0 on every scanline. zlib level 9 is
// deterministic, so identical pixels always give identical bytes.
function encodePNG(pixels: Uint8Array, w: number, h: number): Buffer {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const rowStart = y * (w * 3 + 1);
    raw[rowStart] = 0;
    raw.set(pixels.subarray(y * w * 3, (y + 1) * w * 3), rowStart + 1);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

// ------------------------------------------------------------- canvas ---

class Page {
  readonly data = new Uint8Array(W * H * 3);

  constructor() {
    for (let i = 0; i < W * H; i++) {
      this.data[i * 3] = PAPER[0];
      this.data[i * 3 + 1] = PAPER[1];
      this.data[i * 3 + 2] = PAPER[2];
    }
  }

  set(x: number, y: number, c: RGB): void {
    if (x < 0 || x >= W || y < 0 || y >= H) return;
    const i = (y * W + x) * 3;
    this.data[i] = c[0];
    this.data[i + 1] = c[1];
    this.data[i + 2] = c[2];
  }

  rect(x: number, y: number, w: number, h: number, c: RGB): void {
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(W, Math.ceil(x + w));
    const y1 = Math.min(H, Math.ceil(y + h));
    for (let yy = y0; yy < y1; yy++) {
      for (let xx = x0; xx < x1; xx++) this.set(xx, yy, c);
    }
  }

  frame(x: number, y: number, w: number, h: number, c: RGB, t = 1): void {
    this.rect(x, y, w, t, c);
    this.rect(x, y + h - t, w, t, c);
    this.rect(x, y, t, h, c);
    this.rect(x + w - t, y, t, h, c);
  }

  hline(x0: number, x1: number, y: number, c: RGB, thick = 1): void {
    this.rect(x0, y, x1 - x0, thick, c);
  }

  line(x0: number, y0: number, x1: number, y1: number, c: RGB): void {
    const dx = Math.abs(x1 - x0);
    const dy = -Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1;
    const sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    let x = x0;
    let y = y0;
    for (;;) {
      this.set(x, y, c);
      if (x === x1 && y === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) {
        err += dy;
        x += sx;
      }
      if (e2 <= dx) {
        err += dx;
        y += sy;
      }
    }
  }

  // Scanline-filled polygon; vertices as [x, y] pairs.
  poly(pts: Array<[number, number]>, c: RGB): void {
    let minY = Infinity;
    let maxY = -Infinity;
    for (const [, y] of pts) {
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    for (let y = Math.ceil(minY); y <= Math.floor(maxY); y++) {
      const xs: number[] = [];
      for (let i = 0; i < pts.length; i++) {
        const [x0, y0] = pts[i];
        const [x1, y1] = pts[(i + 1) % pts.length];
        if ((y0 <= y && y1 > y) || (y1 <= y && y0 > y)) {
          xs.push(x0 + ((y - y0) * (x1 - x0)) / (y1 - y0));
        }
      }
      xs.sort((a, b) => a - b);
      for (let i = 0; i + 1 < xs.length; i += 2) {
        const xa = Math.ceil(xs[i]);
        const xb = Math.floor(xs[i + 1]);
        for (let x = xa; x <= xb; x++) this.set(x, y, c);
      }
    }
  }
}

// ------------------------------------------------------ bitmap font ---
// A 5x7 pixel font, one glyph per character: 7 rows of 5 cells,
// "#" on, "." off, rows joined with "|". Lowercase letters sit on
// rows 2-6 (x-height), with ascenders to row 0 and descenders to
// row 6. Glyphs are scaled by an integer factor when drawn.

const GLYPHS: Record<string, string> = {
  " ": ".....|.....|.....|.....|.....|.....|.....",
  A: ".###.|#...#|#...#|#####|#...#|#...#|#...#",
  B: "####.|#...#|#...#|####.|#...#|#...#|####.",
  C: ".####|#....|#....|#....|#....|#....|.####",
  D: "####.|#...#|#...#|#...#|#...#|#...#|####.",
  E: "#####|#....|#....|####.|#....|#....|#####",
  F: "#####|#....|#....|####.|#....|#....|#....",
  G: ".####|#....|#....|#.###|#...#|#...#|.###.",
  H: "#...#|#...#|#...#|#####|#...#|#...#|#...#",
  I: ".###.|..#..|..#..|..#..|..#..|..#..|.###.",
  J: "..###|...#.|...#.|...#.|...#.|#..#.|.##..",
  K: "#...#|#..#.|#.#..|##...|#.#..|#..#.|#...#",
  L: "#....|#....|#....|#....|#....|#....|#####",
  M: "#...#|##.##|#.#.#|#.#.#|#...#|#...#|#...#",
  N: "#...#|##..#|#.#.#|#..##|#...#|#...#|#...#",
  O: ".###.|#...#|#...#|#...#|#...#|#...#|.###.",
  P: "####.|#...#|#...#|####.|#....|#....|#....",
  Q: ".###.|#...#|#...#|#...#|#.#.#|#..#.|.##.#",
  R: "####.|#...#|#...#|####.|#.#..|#..#.|#...#",
  S: ".####|#....|#....|.###.|....#|....#|####.",
  T: "#####|..#..|..#..|..#..|..#..|..#..|..#..",
  U: "#...#|#...#|#...#|#...#|#...#|#...#|.###.",
  V: "#...#|#...#|#...#|#...#|#...#|.#.#.|..#..",
  W: "#...#|#...#|#...#|#.#.#|#.#.#|##.##|#...#",
  X: "#...#|.#.#.|..#..|..#..|..#..|.#.#.|#...#",
  Y: "#...#|#...#|.#.#.|..#..|..#..|..#..|..#..",
  Z: "#####|....#|...#.|..#..|.#...|#....|#####",
  a: ".....|.....|.####|....#|.####|#...#|.###.",
  b: "#....|#....|####.|#...#|#...#|#...#|####.",
  c: ".....|.....|.####|#....|#....|#....|.####",
  d: "....#|....#|.####|#...#|#...#|#...#|.####",
  e: ".....|.....|.###.|#...#|#####|#....|.###.",
  f: "..##.|.#...|.#...|####.|.#...|.#...|.#...",
  g: ".....|.....|.####|#...#|#...#|.####|....#",
  h: "#....|#....|####.|#...#|#...#|#...#|#...#",
  i: ".....|..#..|.....|.##..|..#..|..#..|.###.",
  j: ".....|...#.|.....|..##.|...#.|...#.|.##..",
  k: "#....|#....|#..#.|#.#..|##...|#.#..|#..#.",
  l: ".##..|..#..|..#..|..#..|..#..|..#..|.###.",
  m: ".....|.....|##.#.|#.#.#|#.#.#|#.#.#|#.#.#",
  n: ".....|.....|####.|#...#|#...#|#...#|#...#",
  o: ".....|.....|.###.|#...#|#...#|#...#|.###.",
  p: ".....|.....|####.|#...#|#...#|####.|#....",
  q: ".....|.....|.####|#...#|#...#|.####|...##",
  r: ".....|.....|#.##.|##..#|#....|#....|#....",
  s: ".....|.....|.####|#....|.###.|....#|####.",
  t: "..#..|..#..|####.|..#..|..#..|..#..|..##.",
  u: ".....|.....|#...#|#...#|#...#|#..##|.##.#",
  v: ".....|.....|#...#|#...#|#...#|.#.#.|..#..",
  w: ".....|.....|#...#|#.#.#|#.#.#|#.#.#|.#.#.",
  x: ".....|.....|#...#|.#.#.|..#..|.#.#.|#...#",
  y: ".....|.....|#...#|#...#|.####|....#|.###.",
  z: ".....|.....|#####|...#.|..#..|.#...|#####",
  "0": ".###.|#...#|#..##|#.#.#|##..#|#...#|.###.",
  "1": "..#..|.##..|..#..|..#..|..#..|..#..|.###.",
  "2": ".###.|#...#|....#|...#.|..#..|.#...|#####",
  "3": "####.|....#|....#|.###.|....#|....#|####.",
  "4": "...#.|..##.|.#.#.|#..#.|#####|...#.|...#.",
  "5": "#####|#....|####.|....#|....#|#...#|.###.",
  "6": ".###.|#....|#....|####.|#...#|#...#|.###.",
  "7": "#####|....#|...#.|...#.|..#..|..#..|..#..",
  "8": ".###.|#...#|#...#|.###.|#...#|#...#|.###.",
  "9": ".###.|#...#|#...#|.####|....#|....#|.###.",
  ".": ".....|.....|.....|.....|.....|.##..|.##..",
  ",": ".....|.....|.....|.....|.##..|.##..|.#...",
  ";": ".....|.....|.##..|.....|.##..|.##..|.#...",
  ":": ".....|.....|.##..|.....|.##..|.....|.....",
  "!": "..#..|..#..|..#..|..#..|..#..|.....|..#..",
  "?": ".###.|#...#|....#|...#.|..#..|.....|..#..",
  "-": ".....|.....|.....|#####|.....|.....|.....",
  "\u2013": ".....|.....|.....|.###.|.....|.....|.....",
  "\u2014": ".....|.....|.....|#####|.....|.....|.....",
  "'": "..#..|..#..|.#...|.....|.....|.....|.....",
  '"': ".#.#.|.#.#.|.#.#.|.....|.....|.....|.....",
  "(": "...#.|..#..|.#...|.#...|.#...|..#..|...#.",
  ")": ".#...|..#..|...#.|...#.|...#.|..#..|.#...",
  "/": "....#|....#|...#.|..#..|.#...|#....|#....",
  $: "..#..|.####|#.#..|.###.|..#.#|####.|..#..",
  "%": "##..#|##.#.|...#.|..#..|.#...|#.#.#|#..##",
  "&": ".###.|#...#|#...#|.#...|#.#.#|#..#.|.##.#",
  "+": ".....|..#..|..#..|#####|..#..|..#..|.....",
  "=": ".....|.....|#####|.....|#####|.....|.....",
  "\u2022": ".....|.....|.###.|.###.|.###.|.....|.....",
};

function glyphRows(ch: string): string[] {
  const g = GLYPHS[ch] ?? GLYPHS["?"];
  return g.split("|");
}

// Bold widens every on-pixel by a little; the advance stays 6*scale.
function boldExtra(scale: number, bold: boolean): number {
  return bold ? (scale >= 6 ? 2 : 1) : 0;
}

function textWidth(s: string, scale: number, bold = false): number {
  if (s.length === 0) return 0;
  return s.length * 6 * scale - scale + boldExtra(scale, bold);
}

function drawText(
  p: Page,
  x: number,
  y: number,
  s: string,
  scale: number,
  color: RGB,
  bold = false,
): number {
  const extra = boldExtra(scale, bold);
  let cx = x;
  for (const ch of s) {
    const rows = glyphRows(ch);
    for (let r = 0; r < 7; r++) {
      const row = rows[r];
      for (let col = 0; col < 5; col++) {
        if (row[col] === "#") {
          p.rect(cx + col * scale, y + r * scale, scale + extra, scale, color);
        }
      }
    }
    cx += 6 * scale;
  }
  return textWidth(s, scale, bold);
}

function wrapText(text: string, width: number, scale: number, bold = false): string[] {
  const lines: string[] = [];
  let cur = "";
  for (const word of text.split(" ")) {
    const trial = cur ? cur + " " + word : word;
    if (textWidth(trial, scale, bold) <= width || cur === "") {
      cur = trial;
    } else {
      lines.push(cur);
      cur = word;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

// Draw wrapped left-aligned text; return y below the last line.
function para(
  p: Page,
  x: number,
  y: number,
  width: number,
  text: string,
  scale: number,
  leading: number,
  color: RGB = INK,
  bold = false,
): number {
  for (const line of wrapText(text, width, scale, bold)) {
    drawText(p, x, y, line, scale, color, bold);
    y += leading;
  }
  return y;
}

// A red kicker line above a story; returns the y below it.
function kicker(p: Page, x: number, y: number, text: string): number {
  drawText(p, x, y, text, 2, RED, true);
  return y + 18;
}

function rule(p: Page, x0: number, x1: number, y: number, thick = 1): void {
  p.hline(x0, x1, y, RULEC, thick);
}

// ------------------------------------------------------------- motifs ---

// Small Falcon 9 silhouette: body, nose, fins, flame, ground line.
function drawRocket(p: Page, cx: number, top: number, h: number): void {
  const bodyW = 16;
  const bodyH = Math.floor(h * 0.62);
  const x0 = cx - bodyW / 2;
  const y0 = top;
  p.poly(
    [
      [x0, y0 + 14],
      [cx, y0],
      [x0 + bodyW, y0 + 14],
    ],
    INK,
  );
  p.rect(x0, y0 + 14, bodyW, bodyH, INK);
  p.poly(
    [
      [x0, y0 + 14 + bodyH],
      [x0 - 8, y0 + 14 + bodyH + 12],
      [x0, y0 + 14 + bodyH + 6],
    ],
    INK,
  );
  p.poly(
    [
      [x0 + bodyW, y0 + 14 + bodyH],
      [x0 + bodyW + 8, y0 + 14 + bodyH + 12],
      [x0 + bodyW, y0 + 14 + bodyH + 6],
    ],
    INK,
  );
  const fy = y0 + 14 + bodyH + 8;
  p.poly(
    [
      [cx - 5, fy],
      [cx + 5, fy],
      [cx, fy + 18],
    ],
    RED,
  );
  p.hline(cx - 22, cx + 22, fy + 24, GREY, 1);
}

// Small satellite: bus, two panels, dish, antenna.
function drawSatellite(p: Page, cx: number, cy: number): void {
  p.rect(cx - 14, cy - 10, 28, 20, INK);
  p.frame(cx - 46, cy - 8, 30, 16, INK, 2);
  p.frame(cx + 16, cy - 8, 30, 16, INK, 2);
  p.hline(cx - 46, cx - 16, cy, INK, 1);
  p.hline(cx + 16, cx + 46, cy, INK, 1);
  p.line(cx, cy - 10, cx, cy - 26, INK);
  p.rect(cx - 4, cy - 32, 8, 8, RED);
  p.line(cx + 14, cy - 16, cx + 24, cy - 26, INK);
  p.line(cx + 24, cy - 26, cx + 34, cy - 16, INK);
  p.line(cx + 34, cy - 16, cx + 14, cy - 16, INK);
}

// 4x4 board fragment with a white king and a red queen.
function drawChessboard(p: Page, x: number, y: number, sq = 12): void {
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      if ((r + c) % 2 === 0) {
        p.rect(x + c * sq, y + r * sq, sq, sq, INK);
      }
    }
  }
  drawText(p, x + 1 * sq + 1, y + 0 * sq - 2, "K", 2, PAPER);
  drawText(p, x + 2 * sq + 1, y + 3 * sq - 2, "Q", 2, RED);
  p.frame(x, y, 4 * sq, 4 * sq, INK, 1);
}

// ------------------------------------------------------------ content ---
// The day's news, Friday 4 December 2026. These strings are the
// entry's data: the same stories as the first build of this entry.

const LEAD_HEADLINE = "Kremlin envoy heads to Miami for peace talks";
const LEAD_STANDFIRST =
  "Dmitriev to meet Witkoff and Kushner on Saturday as Washington " +
  "pushes its plan to end the war, after Moscow talks ended in deadlock.";
const LEAD_COL_A =
  "A Kremlin envoy will travel to Florida to discuss the US plan " +
  "to end the war in Ukraine, a US official said on Thursday, in " +
  "the latest round of shuttle diplomacy by the Trump administration.";
const LEAD_COL_B =
  "Kirill Dmitriev, who heads Russia's sovereign wealth fund, is " +
  "due to meet US envoy Steve Witkoff and Jared Kushner in Miami " +
  "on Saturday, after talks with Kyiv and European officials in Berlin.";

const SPACE_HEADLINE = "Two Falcon 9s fly on a single day";
const SPACE_BODY =
  "SpaceX launches MDA's CHORUS radar satellites from Cape " +
  "Canaveral at dawn, then flies the classified NROL-132 mission " +
  "from Vandenberg in the afternoon.";
const ASAT_HEADLINE = "Pentagon: China tested a weapon in orbit";
const ASAT_BODY =
  "China tested a kinetic space weapon in low orbit in late " +
  "October, the Pentagon confirmed this week, after Reuters first " +
  "reported the test. Beijing has not confirmed it.";

const TUSK_HEADLINE = "Tusk: my calls were tapped";
const TUSK_BODY =
  "Poland's PM says the previous PiS government wiretapped him, " +
  "his family and his lawyer \u2014 even while he led the European " +
  "Council. Prosecutors say 578 people were monitored.";
const CHESS_HEADLINE = "Sindarov still two clear";
const CHESS_BODY =
  "Game 8 in Geneva ended in a 41-move draw, leaving challenger " +
  "Javokhir Sindarov 5\u20133 up on champion D. Gukesh. Game 9 is today.";
const FUEL_HEADLINE = "Russia runs low on petrol";
const FUEL_BODY =
  "Refining has fallen to its lowest in over 20 years after " +
  "Ukrainian drone strikes, with petrol output down about a " +
  "quarter in November. Pumps ration fuel.";

const ALSO_TODAY =
  "Kim Jong Un ends his state visit to China, the first by a North " +
  "Korean leader in 44 years.  \u2022  The UAE quits the Quad group on " +
  "Sudan.  \u2022  The UN seeks $2.8bn to fight hunger in the Horn of Africa.";
const FOOTER =
  "THE WORLD TODAY  \u2022  Friday 4 December 2026  \u2022  Sources: AP, Reuters, " +
  "Chess.com, Florida Today, Rigzone, CNN";

// Build the front page: masthead, lead story, two space stories,
// three stories in a row, an "also today" strip and the footer.
// The y cursor flows down the page; every story's height follows
// from its wrapped lines, so nothing is placed by guesswork.
function build(p: Page): void {
  const x0 = MARGIN;
  const x1 = W - MARGIN;

  // ---- top line ---------------------------------------------------
  drawText(p, x0, 22, "FRIDAY, 4 DECEMBER 2026", 2, INK, true);
  const right = "WORLD EDITION  \u2022  No. 339";
  drawText(p, x1 - textWidth(right, 2, true), 22, right, 2, INK, true);

  // ---- masthead ---------------------------------------------------
  const title = "THE WORLD TODAY";
  const tw = textWidth(title, 9, true);
  drawText(p, Math.floor((W - tw) / 2), 38, title, 9, INK, true);
  rule(p, x0, x1, 114, 3);
  rule(p, x0, x1, 120, 1);

  // ---- lead story: Miami peace talks ------------------------------
  let y = 130;
  y = kicker(p, x0, y, "UKRAINE  \u2022  PEACE TALKS");
  y = para(p, x0, y, x1 - x0, LEAD_HEADLINE, 5, 42, INK, true);
  y += 4;
  y = para(p, x0, y, x1 - x0, LEAD_STANDFIRST, 2, 19, GREY);
  y += 6;
  const colW = 462;
  const yA = para(p, x0, y, colW, LEAD_COL_A, 2, 17);
  const yB = para(p, x0 + colW + 20, y, colW, LEAD_COL_B, 2, 17);
  y = Math.max(yA, yB) + 6;
  rule(p, x0, x1, y, 1);

  // ---- second row: two stories ------------------------------------
  const row2Y = y + 12;
  const half = 462;
  // SpaceX, left
  drawRocket(p, x0 + 24, row2Y, 40);
  kicker(p, x0 + 56, row2Y + 6, "SPACE  \u2022  DOUBLE LAUNCH DAY");
  let hy = para(p, x0, row2Y + 72, half, SPACE_HEADLINE, 4, 30, INK, true);
  const leftBottom = para(p, x0, hy + 4, half, SPACE_BODY, 2, 17);
  // China space weapon, right
  const rx = x0 + half + 20;
  drawSatellite(p, rx + 24, row2Y + 34);
  kicker(p, rx + 80, row2Y + 6, "SPACE  \u2022  ORBITAL WEAPONS");
  hy = para(p, rx, row2Y + 72, half, ASAT_HEADLINE, 4, 30, INK, true);
  const rightBottom = para(p, rx, hy + 4, half, ASAT_BODY, 2, 17);
  y = Math.max(leftBottom, rightBottom) + 10;
  rule(p, x0, x1, y, 1);

  // ---- third row: three stories -----------------------------------
  const row3Y = y + 12;
  const third = 300;
  const gap = 22;
  // Tusk / Pegasus
  let cx = x0;
  let ky = kicker(p, cx, row3Y, "POLAND  \u2022  PEGASUS");
  hy = para(p, cx, ky, third, TUSK_HEADLINE, 3, 23, INK, true);
  const b1 = para(p, cx, hy + 4, third, TUSK_BODY, 2, 17);
  // Chess
  cx = x0 + third + gap;
  ky = kicker(p, cx, row3Y, "CHESS  \u2022  GENEVA");
  drawChessboard(p, cx, ky + 4, 12);
  hy = para(p, cx, ky + 4 + 48 + 6, third, CHESS_HEADLINE, 3, 23, INK, true);
  const b2 = para(p, cx, hy + 4, third, CHESS_BODY, 2, 17);
  // Russian fuel
  cx = x0 + 2 * (third + gap);
  ky = kicker(p, cx, row3Y, "ENERGY  \u2022  RUSSIA");
  hy = para(p, cx, ky, third, FUEL_HEADLINE, 3, 23, INK, true);
  const b3 = para(p, cx, hy + 4, third, FUEL_BODY, 2, 17);
  y = Math.max(b1, b2, b3) + 6;
  rule(p, x0, x1, y, 1);

  // ---- bottom strip: also today -----------------------------------
  y += 10;
  y = kicker(p, x0, y, "ALSO TODAY");
  y = para(p, x0, y, x1 - x0, ALSO_TODAY, 2, 17);
  rule(p, x0, x1, H - 46, 1);
  const fw = textWidth(FOOTER, 1);
  drawText(p, Math.floor((W - fw) / 2), H - 36, FOOTER, 1, GREY);
}

function outputDir(): string {
  const fromEnv = process.env.MAKEFUN_OUTPUT_DIR;
  if (fromEnv && fromEnv.trim().length > 0) return fromEnv;
  return "/output";
}

function main(): void {
  const outDir = outputDir();
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, "entry.png");

  const page = new Page();
  build(page);
  const png = encodePNG(page.data, W, H);

  if (png.length > 1024 * 1024) {
    throw new Error(`entry.png is ${png.length} bytes, over the 1 MiB limit`);
  }

  fs.writeFileSync(outPath, png);

  // Minimal PNG check: signature + IHDR width/height must be 1024x1024.
  const head = fs.readFileSync(outPath);
  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (!head.subarray(0, 8).equals(pngSig) || head.toString("ascii", 12, 16) !== "IHDR") {
    throw new Error("entry.png is not a valid PNG");
  }
  const width = head.readUInt32BE(16);
  const height = head.readUInt32BE(20);
  if (width !== 1024 || height !== 1024) {
    throw new Error(`entry.png is ${width}x${height}, expected 1024x1024`);
  }

  // Outputs are collected by another user: leave the file world-readable.
  fs.chmodSync(outPath, 0o644);
  const mode = fs.statSync(outPath).mode & 0o777;
  if (mode !== 0o644) {
    throw new Error(`entry.png has mode ${mode.toString(8)}, expected 644`);
  }

  const sha256 = createHash("sha256").update(png).digest("hex");
  console.log(`wrote ${outPath} (${png.length} bytes, 1024x1024, sha256 ${sha256})`);
}

main();
