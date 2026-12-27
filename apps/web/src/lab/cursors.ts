// The canvas's own pointers, 32 by 32, as CSS cursor values. Ink with a cream edge; the two change places on dark looks.
import { TONES } from "./art/palette.js";

const INK = "#2f3647";
const CREAM = "#fffaf0";
const GREEN = "#2f8a5b";
const hex = (color: number): string => `#${color.toString(16).padStart(6, "0")}`;
const path = (d: string, fill: string, stroke: string, width: number): string => `<path d="${d}" fill="${fill}" stroke="${stroke}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`;
const both = (d: string): string => path(d, INK, CREAM, 4.6) + path(d, INK, INK, 1.4);
const lines = (d: string, width: number): string => path(d, "none", CREAM, width + 3.4) + path(d, "none", INK, width);
const ARROW = "M4 3.5L4 21.5L8.6 17.4L11.7 24.2L15.3 22.5L12.2 15.9L18.3 15.5Z";
const pointer = both(ARROW);
const badge = (fill: number, side: number, inner: string): string => `<circle cx="23.5" cy="23.5" r="7.7" fill="${CREAM}"/><circle cx="23.5" cy="23.5" r="6.3" fill="${hex(side)}"/><circle cx="23.5" cy="23" r="5.9" fill="${hex(fill)}"/>${inner}`;
// Four open chevrons round a dot: wide when free to move, drawn in on a solid grip when something is held.
const chevrons = (far: number, spread: number): string => lines([[0, -1], [1, 0], [0, 1], [-1, 0]].map(([u = 0, v = 0]) => {
  const at = (a: number, b: number) => `${16 + u * a - v * b} ${16 + v * a + u * b}`;
  return `M${at(far - spread, -spread)}L${at(far, 0)}L${at(far - spread, spread)}`;
}).join(""), 2.4);
// One palm for the open and the closed hand; only the fingers and thumb change.
const PALM = "M9 20Q16 18.8 24 20Q24 28.4 16.8 28.4Q13.2 28.4 11 25.8L9 23.4Z";
const hand = (fingers: string): string => path(fingers, "none", CREAM, 7.2) + path(PALM, CREAM, CREAM, 5) + path(fingers, "none", INK, 3.8) + path(PALM, INK, INK, 1.6);
const grip = (radius: number): string => `<circle cx="16" cy="16" r="${radius}" fill="${INK}" stroke="${CREAM}" stroke-width="1.7"/>`;
const ends = [[19, 26.5], [26.5, 19]];
const rope = "M19 26.5L26.5 19";

// A straight arrow with two heads, for making something larger along one of four ways.
const stretch = (degrees: number, keyword: string) => ({ hot: "16 16", keyword, art: `<g transform="rotate(${degrees} 16 16)">${both("M3.5 16L10 10V14.2H22V10L28.5 16L22 22V17.8H10V22Z")}</g>` });

// `hot` is the exact point that clicks; `keyword` is what a browser without the picture shows.
const CURSORS = {
  select: { hot: "4 3", keyword: "default", art: pointer },
  link: { hot: "4 3", keyword: "pointer", art: path(ARROW, GREEN, CREAM, 4.6) + path(ARROW, GREEN, GREEN, 1.4) },
  pan: { hot: "16 21", keyword: "grab", art: hand("M10.1 20L8 9.8M14.4 20L13.6 6M18.9 20L19.7 6.4M22.9 19L25.2 10.4M12 25L4.8 18.2") },
  panning: { hot: "16 21", keyword: "grabbing", art: hand("M10 20L9.8 15.8M14.3 20V14.4M18.7 20V14.4M22.9 19L23 15.8M12 25L7.4 21.4") },
  hold: { hot: "16 16", keyword: "grabbing", art: chevrons(11.4, 2.8) + grip(6) },
  place: { hot: "4 3", keyword: "copy", art: pointer + badge(TONES.green.rim, TONES.green.side, path("M23.5 19.9V26.1M20.4 23H26.6", "none", "#fff", 2.2)) },
  tie: { hot: "4 3", keyword: "crosshair", art: pointer + path(rope, "none", CREAM, 7) + ends.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="3" fill="${CREAM}" stroke="${CREAM}" stroke-width="5"/>`).join("") + path(rope, "none", INK, 2.2) + ends.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="2.8" fill="${hex(TONES.amber.rim)}" stroke="${INK}" stroke-width="1.8"/>`).join("") },
  delete: { hot: "4 3", keyword: "pointer", art: pointer + badge(TONES.red.rim, TONES.red.side, path("M21.1 20.6L25.9 25.4M25.9 20.6L21.1 25.4", "none", "#fff", 2.2)) },
  ruler: { hot: "12 12", keyword: "crosshair", art: lines("M12 3V8.5M12 15.5V21M3 12H8.5M15.5 12H21", 2.2) + `<circle cx="12" cy="12" r="1.5" fill="${INK}"/>` + both("M16.2 25L25 16.2L28.6 19.8L19.8 28.6Z") + path("M19.1 22.1L21 24M22.1 19.1L24 21", "none", CREAM, 1.5) },
  bend: { hot: "16 16", keyword: "move", art: lines("M7 21C9 12 19 9 25 10.5", 2.8) + both("M3.5 19.5L6 26.5L11 21.5Z") + both("M23 6L28.5 11.5L21.5 14.5Z") },
  stretch0: stretch(0, "ew-resize"),
  stretch45: stretch(45, "nwse-resize"),
  stretch90: stretch(90, "ns-resize"),
  stretch135: stretch(135, "nesw-resize"),
} as const;

export type CursorName = keyof typeof CURSORS;

const built = new Map<string, string>();

export function cursorCss(name: CursorName, dark: boolean): string {
  const key = `${name} ${dark}`;
  let css = built.get(key);

  if (css === undefined) {
    const { hot, keyword, art } = CURSORS[name];
    const drawn = dark ? art.replaceAll(INK, "#ink").replaceAll(CREAM, INK).replaceAll("#ink", CREAM) : art;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32">${drawn}</svg>`;
    css = `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${hot}, ${keyword}`;
    built.set(key, css);
  }

  return css;
}
