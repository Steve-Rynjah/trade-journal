/**
 * Deciding what the cursor is over.
 *
 * Handles win over bodies, and later drawings win over earlier ones, which
 * together give the behaviour people expect: you can always grab the corner of
 * the shape you just drew, even when it sits on top of five others.
 */

import {
  distanceToSegment,
  insideRect,
  nearRectEdge,
  styleOf,
  type Drawing,
  type Screen,
} from "@/lib/backtest/drawings";
import { fibGeometry, handlePoints, textBox, type DrawingLayer } from "./drawing-layer";

/** Pixels of forgiveness around a line or handle. Tuned to feel like a mouse, not a pixel hunt. */
const SLOP = 6;
const HANDLE_SLOP = 9;
/**
 * A position's vertical borders get a wider band than a plain line.
 *
 * They are the only way to widen the box, they are competing for space with
 * three handles sitting on the same edge, and 6px of it was a pixel hunt.
 */
const EDGE_SLOP = 11;

export type Hit = {
  drawing: Drawing;
  /**
   * Which handle is being grabbed, or null to move the whole shape.
   *
   * For a position these are the four handles from `handlePoints` — 0 entry,
   * 1 target, 2 stop, 3 right edge — plus 4 for the box's left edge, which is
   * a grabbable border rather than a circle. For everything else it indexes
   * the anchors directly.
   */
  anchor: number | null;
};

/**
 * @param edgesOnly Only the outline, the lines and the handles answer — a click
 *   inside a rectangle or a position box passes through to the chart. This is
 *   what the Cross pointer mode uses, so a marked-up zone can still be read
 *   across and panned from.
 */
export function hitTest(
  layer: DrawingLayer,
  drawings: Drawing[],
  point: Screen,
  edgesOnly = false,
): Hit | null {
  const size = layer.size();
  if (!size) return null;

  // Back to front: the last drawing painted is the one on top.
  for (let i = drawings.length - 1; i >= 0; i--) {
    const drawing = drawings[i];
    if (drawing.locked) continue;

    const resolved: (Screen | null)[] = drawing.points.map((a) => layer.toScreen(a));
    if (resolved.some((s) => s === null)) continue;
    const screen = resolved as Screen[];

    const handles = handlePoints(drawing, screen, layer);
    for (let h = 0; h < handles.length; h++) {
      if (Math.hypot(point.x - handles[h].x, point.y - handles[h].y) <= HANDLE_SLOP) {
        // A stop moved to break even sits exactly under the entry's handle. The
        // entry is already filled, so it is the stop that can still be moved.
        const stacked =
          h === 0 &&
          drawing.initialStop !== undefined &&
          drawing.points[2].price === drawing.points[0].price;
        return { drawing, anchor: stacked ? 2 : h };
      }
    }

    // Before falling through to "move the whole thing", check the vertical
    // borders of a position: that is how the box is widened from either side.
    const edge = positionEdge(drawing, screen, point);
    if (edge !== null) return { drawing, anchor: edge };

    if (drawing.kind === "volume-profile") {
      // The box comes from the candles, not the anchors, so only the layer
      // knows where it is. Like a rectangle: the outline always answers, the
      // inside only in Arrow mode.
      const frame = layer.profileFrame(drawing);
      if (!frame) continue;
      const a = { x: frame.left, y: frame.top };
      const b = { x: frame.right, y: frame.bottom };
      if (nearRectEdge(point, a, b, SLOP) || (!edgesOnly && insideRect(point, a, b))) {
        return { drawing, anchor: null };
      }
      continue;
    }

    if (drawing.kind === "fib-retracement") {
      // Any level line or the swing line grabs the whole thing; in Arrow mode
      // the span between the outermost levels does too.
      const { left, right, lines } = fibGeometry(drawing, screen, layer, size.width);
      const style = styleOf(drawing);
      const inX = point.x >= left - SLOP && point.x <= right + SLOP;
      const onLevel = inX && lines.some((line) => Math.abs(point.y - line.y) <= SLOP);
      const onTrend = style.showTrendLine && distanceToSegment(point, screen[0], screen[1]) <= SLOP;
      const inside =
        !edgesOnly &&
        lines.length > 1 &&
        insideRect(point, { x: left, y: lines[0].y }, { x: right, y: lines[lines.length - 1].y });
      if (onLevel || onTrend || inside) return { drawing, anchor: null };
      continue;
    }

    if (overBody(drawing, screen, point, size, edgesOnly)) return { drawing, anchor: null };
  }

  return null;
}

/**
 * Whether the cursor is on a position box's left or right border.
 *
 * Returns 4 for the left edge and 3 for the right, matching the drag codes the
 * handles use, so widening feels the same whichever side it is done from. The
 * band around the entry line is excluded: that belongs to the entry handle.
 */
function positionEdge(drawing: Drawing, screen: Screen[], point: Screen): number | null {
  if (drawing.kind !== "long-position" && drawing.kind !== "short-position") return null;

  const [entry, target, stop] = screen;
  const left = Math.min(entry.x, target.x);
  const right = Math.max(entry.x, target.x);
  const top = Math.min(entry.y, target.y, stop.y);
  const bottom = Math.max(entry.y, target.y, stop.y);

  if (point.y < top - EDGE_SLOP || point.y > bottom + EDGE_SLOP) return null;

  // The three circles on the left edge own their own pixels; the border owns
  // everything between them.
  const onAHandle = [entry.y, target.y, stop.y].some(
    (y) => Math.abs(point.y - y) <= HANDLE_SLOP,
  );

  const nearLeft = Math.abs(point.x - left) <= EDGE_SLOP;
  const nearRight = Math.abs(point.x - right) <= EDGE_SLOP;

  if (nearLeft && !onAHandle) return 4;
  // Only the entry handle sits on the right edge, so the rest of it is free.
  if (nearRight && Math.abs(point.y - entry.y) > HANDLE_SLOP) return 3;
  return null;
}

function overBody(
  drawing: Drawing,
  screen: Screen[],
  point: Screen,
  size: { width: number; height: number },
  edgesOnly: boolean,
): boolean {
  const style = styleOf(drawing);

  switch (drawing.kind) {
    case "rectangle": {
      const [a, b] = screen;
      const corner = { x: style.extend ? size.width : Math.max(a.x, b.x), y: b.y };
      const origin = { x: style.extendLeft ? 0 : Math.min(a.x, b.x), y: a.y };
      if (nearRectEdge(point, origin, corner, SLOP)) return true;
      return !edgesOnly && insideRect(point, origin, corner);
    }

    case "trendline":
      return distanceToSegment(point, screen[0], screen[1]) <= SLOP;

    case "path":
      for (let i = 0; i < screen.length - 1; i++) {
        if (distanceToSegment(point, screen[i], screen[i + 1]) <= SLOP) return true;
      }
      return false;

    case "horizontal-ray":
      // The ray only exists to the right of its origin, so a click to the left
      // of it — however close in y — is a click on empty chart.
      return (
        point.x >= screen[0].x - SLOP &&
        point.x <= size.width &&
        Math.abs(point.y - screen[0].y) <= SLOP
      );

    case "vertical-line":
      return Math.abs(point.x - screen[0].x) <= SLOP;

    case "text": {
      // The whole box answers in both pointer modes. A label is a small object
      // you move, not a zone you read across, so narrowing it to its outline
      // in Cross mode would only make it a pixel hunt.
      const box = textBox(drawing, screen[0]);
      return insideRect(
        point,
        { x: box.x, y: box.y },
        { x: box.x + box.width, y: box.y + box.height },
        SLOP,
      );
    }

    case "long-position":
    case "short-position": {
      const [entry, target, stop] = screen;
      const left = Math.min(entry.x, target.x);
      const right = Math.max(entry.x, target.x);
      const top = Math.min(entry.y, target.y, stop.y);
      const bottom = Math.max(entry.y, target.y, stop.y);

      if (!edgesOnly) return insideRect(point, { x: left, y: top }, { x: right, y: bottom });

      // The three price levels *are* the box's horizontal edges — target and
      // stop bound it, entry splits it — so testing them covers the outline
      // and the line the trade actually turns on. The vertical borders are
      // already claimed by `positionEdge` above, in both modes.
      if (point.x < left - SLOP || point.x > right + SLOP) return false;
      return [entry.y, target.y, stop.y].some((y) => Math.abs(point.y - y) <= SLOP);
    }

    case "volume-profile":
    case "fib-retracement":
      // Answered in `hitTest`, which has the layer to measure their boxes with.
      return false;
  }
}
