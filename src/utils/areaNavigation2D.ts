import {
  DimensionAnnotation,
  ElectricalPoint,
  ElectricalWire,
  FurnitureItem,
  ArchitecturalOpening,
  ProjectData,
  RoomZone,
} from '../types/design';
import { Calibrated2DCanvasMetrics } from './canvasScale2D';
import { getItemFloor, MergedWallSegment } from './geometry';

export interface Area2DVertex {
  x: number;
  y: number;
}

export interface Area2DBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

export interface Area2DBoundary {
  id: string;
  source: 'room' | 'enclosed-walls';
  roomId?: string;
  name: string;
  floor: number;
  /** Ordered closed boundary vertices in original floor-plan meters */
  polygon: Area2DVertex[];
  bounds: Area2DBounds;
  centroid: Area2DVertex;
  areaSqM: number;
}

export interface Saved2DCameraState {
  zoom: number;
  panOffset: { x: number; y: number };
}

export interface Area2DContextMenuRequest {
  clientX: number;
  clientY: number;
  planX: number;
  planY: number;
  targetArea: Area2DBoundary | null;
  targetPointId?: string | null;
}

export function computePolygonSignedArea(polygon: readonly Area2DVertex[]): number {
  if (polygon.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum * 0.5;
}

export function computePolygonBounds(polygon: readonly Area2DVertex[]): Area2DBounds {
  if (polygon.length === 0) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const pt of polygon) {
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
  }
  return {
    minX,
    minY,
    maxX,
    maxY,
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY),
  };
}

export function computePolygonCentroid(polygon: readonly Area2DVertex[]): Area2DVertex {
  if (polygon.length === 0) return { x: 0, y: 0 };
  const signedArea = computePolygonSignedArea(polygon);
  if (Math.abs(signedArea) < 1e-6) {
    const b = computePolygonBounds(polygon);
    return { x: (b.minX + b.maxX) * 0.5, y: (b.minY + b.maxY) * 0.5 };
  }
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    const cross = a.x * b.y - b.x * a.y;
    cx += (a.x + b.x) * cross;
    cy += (a.y + b.y) * cross;
  }
  const factor = 1 / (6 * signedArea);
  return { x: cx * factor, y: cy * factor };
}

export function pointToSegmentDistance(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-10) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

export function isPointOnPolygonBoundary(
  px: number,
  py: number,
  polygon: readonly Area2DVertex[],
  toleranceM: number
): boolean {
  if (polygon.length < 2) return false;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    if (pointToSegmentDistance(px, py, a.x, a.y, b.x, b.y) <= toleranceM) {
      return true;
    }
  }
  return false;
}

export function isPointInPolygon(
  px: number,
  py: number,
  polygon: readonly Area2DVertex[],
  boundaryToleranceM = 0.02
): boolean {
  if (polygon.length < 3) return false;
  if (boundaryToleranceM > 0 && isPointOnPolygonBoundary(px, py, polygon, boundaryToleranceM)) {
    return true;
  }
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].x;
    const yi = polygon[i].y;
    const xj = polygon[j].x;
    const yj = polygon[j].y;
    const intersects =
      yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

export function isPointInsideArea(
  px: number,
  py: number,
  area: Area2DBoundary,
  marginM = 0.08
): boolean {
  if (
    px < area.bounds.minX - marginM ||
    px > area.bounds.maxX + marginM ||
    py < area.bounds.minY - marginM ||
    py > area.bounds.maxY + marginM
  ) {
    return false;
  }
  return isPointInPolygon(px, py, area.polygon, Math.max(0.02, marginM));
}

function segmentsIntersect2D(
  ax1: number,
  ay1: number,
  ax2: number,
  ay2: number,
  bx1: number,
  by1: number,
  bx2: number,
  by2: number
): boolean {
  const ccw = (p1x: number, p1y: number, p2x: number, p2y: number, p3x: number, p3y: number) =>
    (p3y - p1y) * (p2x - p1x) - (p2y - p1y) * (p3x - p1x);
  const d1 = ccw(ax1, ay1, ax2, ay2, bx1, by1);
  const d2 = ccw(ax1, ay1, ax2, ay2, bx2, by2);
  const d3 = ccw(bx1, by1, bx2, by2, ax1, ay1);
  const d4 = ccw(bx1, by1, bx2, by2, ax2, ay2);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
    return true;
  }
  const eps = 1e-5;
  const onSeg = (px: number, py: number, qx: number, qy: number, rx: number, ry: number) =>
    qx <= Math.max(px, rx) + eps &&
    qx >= Math.min(px, rx) - eps &&
    qy <= Math.max(py, ry) + eps &&
    qy >= Math.min(py, ry) - eps;
  if (Math.abs(d1) < eps && onSeg(ax1, ay1, bx1, by1, ax2, ay2)) return true;
  if (Math.abs(d2) < eps && onSeg(ax1, ay1, bx2, by2, ax2, ay2)) return true;
  if (Math.abs(d3) < eps && onSeg(bx1, by1, ax1, ay1, bx2, by2)) return true;
  if (Math.abs(d4) < eps && onSeg(bx1, by1, ax2, ay2, bx2, by2)) return true;
  return false;
}

/**
 * Returns true if a wall segment, dimension line, or wire segment lies inside,
 * borders, or intersects the selected 2D area boundary.
 */
export function isSegmentRelatedToArea(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  area: Area2DBoundary,
  marginM = 0.22
): boolean {
  const segMinX = Math.min(x1, x2);
  const segMaxX = Math.max(x1, x2);
  const segMinY = Math.min(y1, y2);
  const segMaxY = Math.max(y1, y2);
  if (
    segMaxX < area.bounds.minX - marginM ||
    segMinX > area.bounds.maxX + marginM ||
    segMaxY < area.bounds.minY - marginM ||
    segMinY > area.bounds.maxY + marginM
  ) {
    return false;
  }

  // Check endpoints & interior sample points
  for (const t of [0, 0.25, 0.5, 0.75, 1]) {
    const sx = x1 + (x2 - x1) * t;
    const sy = y1 + (y2 - y1) * t;
    if (isPointInsideArea(sx, sy, area, marginM)) {
      return true;
    }
  }

  // Check direct intersection against any boundary edge
  const poly = area.polygon;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    if (segmentsIntersect2D(x1, y1, x2, y2, a.x, a.y, b.x, b.y)) {
      return true;
    }
  }
  return false;
}

export function roomToAreaBoundary(room: RoomZone): Area2DBoundary {
  const polygon: Area2DVertex[] =
    Array.isArray(room.polygon) && room.polygon.length >= 3
      ? room.polygon.map((p) => ({ x: p.x, y: p.y }))
      : [
          { x: room.x, y: room.y },
          { x: room.x + room.width, y: room.y },
          { x: room.x + room.width, y: room.y + room.height },
          { x: room.x, y: room.y + room.height },
        ];
  const bounds = computePolygonBounds(polygon);
  const centroid = computePolygonCentroid(polygon);
  const areaSqM = Math.max(0.01, Math.abs(computePolygonSignedArea(polygon)));
  return {
    id: `room:${room.id}`,
    source: 'room',
    roomId: room.id,
    name: room.name,
    floor: getItemFloor(room),
    polygon,
    bounds,
    centroid,
    areaSqM,
  };
}

/**
 * Clamps a floor-plan point cleanly inside an active 2D area boundary while preserving
 * exact floor-plan coordinates.
 */
export function clampPointToArea(
  px: number,
  py: number,
  area: Area2DBoundary,
  padM = 0.12
): { x: number; y: number } {
  const minX = area.bounds.minX + Math.min(padM, area.bounds.width * 0.25);
  const maxX = area.bounds.maxX - Math.min(padM, area.bounds.width * 0.25);
  const minY = area.bounds.minY + Math.min(padM, area.bounds.height * 0.25);
  const maxY = area.bounds.maxY - Math.min(padM, area.bounds.height * 0.25);

  let cx = Math.max(minX, Math.min(maxX, px));
  let cy = Math.max(minY, Math.min(maxY, py));

  if (isPointInPolygon(cx, cy, area.polygon, 0.02)) {
    return { x: Number(cx.toFixed(2)), y: Number(cy.toFixed(2)) };
  }

  // Pull smoothly toward area centroid for concave/L-shaped polygons
  const target = isPointInPolygon(area.centroid.x, area.centroid.y, area.polygon, 0.01)
    ? area.centroid
    : {
        x: (area.bounds.minX + area.bounds.maxX) * 0.5,
        y: (area.bounds.minY + area.bounds.maxY) * 0.5,
      };
  for (let step = 1; step <= 10; step++) {
    const t = step / 10;
    const tx = cx + (target.x - cx) * t;
    const ty = cy + (target.y - cy) * t;
    if (isPointInPolygon(tx, ty, area.polygon, 0.01)) {
      cx = tx;
      cy = ty;
      break;
    }
  }
  return { x: Number(cx.toFixed(2)), y: Number(cy.toFixed(2)) };
}

/**
 * Computes exact 2D SVG zoom (%) and panOffset (SVG units) that enlarges the selected
 * area to fit comfortably inside the calibrated 2D CAD canvas viewport.
 */
export function computeAreaFitTransform(
  area: Area2DBoundary,
  metrics: Calibrated2DCanvasMetrics,
  options?: { fillRatio?: number; minZoom?: number; maxZoom?: number }
): Saved2DCameraState {
  const fillRatio = options?.fillRatio ?? 0.76;
  const minZoom = options?.minZoom ?? 65;
  const maxZoom = options?.maxZoom ?? 420;

  const SCALE = metrics.scalePxPerMeter;
  const areaWpx = Math.max(24, area.bounds.width * SCALE);
  const areaHpx = Math.max(24, area.bounds.height * SCALE);

  const rawZoom =
    Math.min((metrics.vbW * fillRatio) / areaWpx, (metrics.vbH * fillRatio) / areaHpx) * 100;
  const zoom = Math.round(Math.max(minZoom, Math.min(maxZoom, rawZoom)));
  const zoomFactor = zoom / 100;

  const centerX = (area.bounds.minX + area.bounds.maxX) * 0.5;
  const centerY = (area.bounds.minY + area.bounds.maxY) * 0.5;
  const targetSheetX = metrics.originX + centerX * SCALE;
  const targetSheetY = metrics.originY + centerY * SCALE;

  return {
    zoom,
    panOffset: {
      x: Math.round((metrics.planCenterX - targetSheetX) * zoomFactor),
      y: Math.round((metrics.planCenterY - targetSheetY) * zoomFactor),
    },
  };
}

// ── Planar Wall-Graph Minimal-Face Extractor (supports custom wall-enclosed areas) ──

interface RawSeg {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

function segmentIntersectionParam(
  a: RawSeg,
  b: RawSeg
): { t: number; u: number; x: number; y: number } | null {
  const rX = a.x2 - a.x1;
  const rY = a.y2 - a.y1;
  const sX = b.x2 - b.x1;
  const sY = b.y2 - b.y1;
  const denom = rX * sY - rY * sX;
  if (Math.abs(denom) < 1e-8) return null;
  const qpX = b.x1 - a.x1;
  const qpY = b.y1 - a.y1;
  const t = (qpX * sY - qpY * sX) / denom;
  const u = (qpX * rY - qpY * rX) / denom;
  const eps = 0.03;
  if (t >= -eps && t <= 1 + eps && u >= -eps && u <= 1 + eps) {
    const tc = Math.max(0, Math.min(1, t));
    const uc = Math.max(0, Math.min(1, u));
    return {
      t: tc,
      u: uc,
      x: a.x1 + tc * rX,
      y: a.y1 + tc * rY,
    };
  }
  return null;
}

/**
 * Extracts bounded interior polygonal faces enclosed by actual wall geometry (custom walls,
 * room walls, and perimeter walls) using planar intersection splitting + DCEL face tracing.
 */
export function extractEnclosedWallAreas(
  mergedWalls: readonly MergedWallSegment[],
  activeFloor: number
): Area2DBoundary[] {
  const segs: RawSeg[] = mergedWalls
    .filter((w) => !w.isHidden && Math.hypot(w.x2 - w.x1, w.y2 - w.y1) >= 0.08)
    .map((w) => ({ x1: w.x1, y1: w.y1, x2: w.x2, y2: w.y2 }));

  if (segs.length < 3) return [];

  const SNAP_TOL = 0.12;
  const splitParams: number[][] = segs.map(() => [0, 1]);

  // 1. Collect all pairwise crossings and T-junction projections
  for (let i = 0; i < segs.length; i++) {
    const a = segs[i];
    const aLen = Math.hypot(a.x2 - a.x1, a.y2 - a.y1);
    for (let j = i + 1; j < segs.length; j++) {
      const b = segs[j];
      const hit = segmentIntersectionParam(a, b);
      if (hit) {
        if (hit.t > 1e-3 && hit.t < 1 - 1e-3) splitParams[i].push(hit.t);
        if (hit.u > 1e-3 && hit.u < 1 - 1e-3) splitParams[j].push(hit.u);
      }

      // Snap endpoints that land directly onto another segment (T-junctions)
      const bLen = Math.hypot(b.x2 - b.x1, b.y2 - b.y1);
      const checkEndpointOnSeg = (
        px: number,
        py: number,
        s: RawSeg,
        sLen: number,
        list: number[]
      ) => {
        if (sLen <= 1e-6) return;
        const dx = s.x2 - s.x1;
        const dy = s.y2 - s.y1;
        const t = ((px - s.x1) * dx + (py - s.y1) * dy) / (sLen * sLen);
        if (t > 0.01 && t < 0.99) {
          const d = Math.hypot(px - (s.x1 + t * dx), py - (s.y1 + t * dy));
          if (d <= SNAP_TOL) list.push(t);
        }
      };

      checkEndpointOnSeg(a.x1, a.y1, b, bLen, splitParams[j]);
      checkEndpointOnSeg(a.x2, a.y2, b, bLen, splitParams[j]);
      checkEndpointOnSeg(b.x1, b.y1, a, aLen, splitParams[i]);
      checkEndpointOnSeg(b.x2, b.y2, a, aLen, splitParams[i]);
    }
  }

  // 2. Cluster vertices within SNAP_TOL into canonical graph nodes
  const nodes: Area2DVertex[] = [];
  const getNodeId = (x: number, y: number): number => {
    for (let i = 0; i < nodes.length; i++) {
      if (Math.hypot(nodes[i].x - x, nodes[i].y - y) <= SNAP_TOL) {
        return i;
      }
    }
    nodes.push({ x: Number(x.toFixed(3)), y: Number(y.toFixed(3)) });
    return nodes.length - 1;
  };

  // 3. Build deduplicated undirected adjacency graph
  const adj = new Map<number, Set<number>>();
  const addEdge = (u: number, v: number) => {
    if (u === v) return;
    if (!adj.has(u)) adj.set(u, new Set());
    if (!adj.has(v)) adj.set(v, new Set());
    adj.get(u)!.add(v);
    adj.get(v)!.add(u);
  };

  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    const ts = [...splitParams[i]].sort((a, b) => a - b);
    const dedupTs: number[] = [];
    for (const t of ts) {
      if (dedupTs.length === 0 || t - dedupTs[dedupTs.length - 1] > 1e-3) {
        dedupTs.push(t);
      }
    }
    for (let k = 0; k < dedupTs.length - 1; k++) {
      const t0 = dedupTs[k];
      const t1 = dedupTs[k + 1];
      const p0x = s.x1 + (s.x2 - s.x1) * t0;
      const p0y = s.y1 + (s.y2 - s.y1) * t0;
      const p1x = s.x1 + (s.x2 - s.x1) * t1;
      const p1y = s.y1 + (s.y2 - s.y1) * t1;
      if (Math.hypot(p1x - p0x, p1y - p0y) < 0.04) continue;
      addEdge(getNodeId(p0x, p0y), getNodeId(p1x, p1y));
    }
  }

  // 4. Prune degree < 2 dangling wall stubs iteratively
  let pruned = true;
  while (pruned) {
    pruned = false;
    for (const [u, neighbors] of Array.from(adj.entries())) {
      if (neighbors.size < 2) {
        for (const v of neighbors) {
          adj.get(v)?.delete(u);
        }
        adj.delete(u);
        pruned = true;
      }
    }
  }

  if (adj.size < 3) return [];

  // 5. Sort outgoing neighbors by angle around each node
  const sortedNeighbors = new Map<number, number[]>();
  for (const [u, neighbors] of adj.entries()) {
    const nu = nodes[u];
    const sorted = Array.from(neighbors).sort((a, b) => {
      const angA = Math.atan2(nodes[a].y - nu.y, nodes[a].x - nu.x);
      const angB = Math.atan2(nodes[b].y - nu.y, nodes[b].x - nu.x);
      return angA - angB;
    });
    sortedNeighbors.set(u, sorted);
  }

  // 6. Trace minimal faces by walking half-edges (u -> v)
  const visitedHalfEdges = new Set<string>();
  const rawFaces: { polygon: Area2DVertex[]; signedArea: number; absArea: number }[] = [];

  for (const [u, neighbors] of sortedNeighbors.entries()) {
    for (const v of neighbors) {
      const startKey = `${u}->${v}`;
      if (visitedHalfEdges.has(startKey)) continue;

      const cycleNodes: number[] = [];
      let currU = u;
      let currV = v;
      let guard = 0;
      let closed = false;

      while (guard < 256) {
        guard++;
        const key = `${currU}->${currV}`;
        if (visitedHalfEdges.has(key)) break;
        visitedHalfEdges.add(key);
        cycleNodes.push(currU);

        const nextList = sortedNeighbors.get(currV);
        if (!nextList || nextList.length === 0) break;
        const backIdx = nextList.indexOf(currU);
        if (backIdx === -1) break;
        // Take the previous neighbor in angle order to hug the minimal interior face tightly
        const nextW = nextList[(backIdx - 1 + nextList.length) % nextList.length];
        currU = currV;
        currV = nextW;
        if (currU === u && currV === v) {
          closed = true;
          break;
        }
      }

      if (!closed || cycleNodes.length < 3) continue;

      // Reject self-repeating pinch cycles where a node repeats
      const uniqueNodes = new Set(cycleNodes);
      if (uniqueNodes.size < 3) continue;

      const poly = cycleNodes.map((id) => nodes[id]);
      const signedArea = computePolygonSignedArea(poly);
      const absArea = Math.abs(signedArea);
      // In screen Y-down coordinates, tracing via (backIdx - 1) yields positive signed area
      // for bounded interior faces and negative signed area for the unbounded outer envelope.
      if (signedArea > 0.25) {
        rawFaces.push({ polygon: poly, signedArea, absArea });
      }
    }
  }

  // 7. Deduplicate faces and build Area2DBoundary objects
  const seenKeys = new Set<string>();
  const areas: Area2DBoundary[] = [];
  rawFaces.sort((a, b) => a.absArea - b.absArea);

  for (const face of rawFaces) {
    const bounds = computePolygonBounds(face.polygon);
    if (bounds.width < 0.35 || bounds.height < 0.35) continue;
    const centroid = computePolygonCentroid(face.polygon);
    const key = `${Math.round(centroid.x * 10)}:${Math.round(centroid.y * 10)}:${Math.round(face.absArea * 10)}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    areas.push({
      id: `enclosed-area:f${activeFloor}:${key}`,
      source: 'enclosed-walls',
      name: `Enclosed Area ${areas.length + 1}`,
      floor: activeFloor,
      polygon: face.polygon,
      bounds,
      centroid,
      areaSqM: Number(face.absArea.toFixed(2)),
    });
  }

  return areas;
}

/**
 * Detects the enclosed room or custom wall-bounded area containing floor-plan point (px, py).
 * Prefers defined rooms (supporting both rectangular and polygonal room outlines), then
 * falls back to planar enclosed regions formed by actual wall geometry.
 */
export function detectEnclosedAreaAtPoint(
  px: number,
  py: number,
  rooms: readonly RoomZone[],
  mergedWalls: readonly MergedWallSegment[],
  activeFloor: number
): Area2DBoundary | null {
  // 1. Check defined rooms (supports exact polygon boundaries as well as rectangles)
  const roomMatches: Area2DBoundary[] = [];
  for (const room of rooms) {
    if (getItemFloor(room) !== activeFloor) continue;
    const boundary = roomToAreaBoundary(room);
    if (isPointInPolygon(px, py, boundary.polygon, 0.02)) {
      roomMatches.push(boundary);
    }
  }
  if (roomMatches.length > 0) {
    roomMatches.sort((a, b) => a.areaSqM - b.areaSqM);
    return roomMatches[0];
  }

  // 2. Fallback: detect custom enclosed areas formed by actual wall geometry
  const wallAreas = extractEnclosedWallAreas(mergedWalls, activeFloor);
  const wallMatches = wallAreas.filter((a) => isPointInPolygon(px, py, a.polygon, 0.02));
  if (wallMatches.length > 0) {
    wallMatches.sort((a, b) => a.areaSqM - b.areaSqM);
    return wallMatches[0];
  }

  return null;
}

/**
 * Keeps an active/selected 2D area synchronized with the latest live project geometry
 * without creating any duplicate room data.
 */
export function refreshAreaFromProject(
  area: Area2DBoundary | null,
  floorProject: ProjectData,
  mergedWalls: readonly MergedWallSegment[],
  activeFloor: number
): Area2DBoundary | null {
  if (!area) return null;
  if (area.floor !== activeFloor) return null;
  if (area.source === 'room' && area.roomId) {
    const liveRoom = floorProject.rooms.find((r) => r.id === area.roomId);
    return liveRoom ? roomToAreaBoundary(liveRoom) : null;
  }
  // For custom wall-enclosed areas, re-verify centroid against live wall faces
  const liveEnclosed = extractEnclosedWallAreas(mergedWalls, activeFloor);
  const matching = liveEnclosed.find((candidate) =>
    isPointInPolygon(area.centroid.x, area.centroid.y, candidate.polygon, 0.05)
  );
  if (matching) {
    return { ...matching, id: area.id, name: area.name };
  }
  return area;
}

// ── Element visibility predicates for clean 2D area isolation ──

export function isElectricalPointInArea(
  pt: ElectricalPoint,
  area: Area2DBoundary
): boolean {
  if (area.roomId && pt.roomId === area.roomId) return true;
  return isPointInsideArea(pt.x, pt.y, area, 0.16);
}

export function isWireInArea(
  wire: ElectricalWire,
  fromPt: ElectricalPoint,
  toPt: ElectricalPoint,
  area: Area2DBoundary
): boolean {
  if (isElectricalPointInArea(fromPt, area) || isElectricalPointInArea(toPt, area)) {
    return true;
  }
  const nodes = [
    { x: fromPt.x, y: fromPt.y },
    ...(wire.waypoints ?? []),
    { x: toPt.x, y: toPt.y },
  ];
  for (let i = 0; i < nodes.length - 1; i++) {
    if (
      isSegmentRelatedToArea(
        nodes[i].x,
        nodes[i].y,
        nodes[i + 1].x,
        nodes[i + 1].y,
        area,
        0.16
      )
    ) {
      return true;
    }
  }
  return false;
}

export function isOpeningInArea(
  opening: ArchitecturalOpening,
  area: Area2DBoundary
): boolean {
  return isPointInsideArea(opening.x, opening.y, area, 0.28);
}

export function isDimensionInArea(
  dim: DimensionAnnotation,
  area: Area2DBoundary
): boolean {
  return isSegmentRelatedToArea(dim.x1, dim.y1, dim.x2, dim.y2, area, 0.28);
}

export function isFurnitureInArea(
  furn: FurnitureItem,
  area: Area2DBoundary
): boolean {
  if (area.roomId && furn.roomId === area.roomId) return true;
  return isPointInsideArea(furn.x, furn.y, area, 0.15);
}
