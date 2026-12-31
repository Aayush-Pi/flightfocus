import rawAirways from '../data/airways.json';
import type { Airport, AirwayWaypoint, GeoPoint } from '../types';

const EARTH_RADIUS_KM = 6371.0088;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

const MIN_AIRWAY_ROUTE_KM = 280;
const MIN_ENDPOINT_CLEARANCE_KM = 75;
const MIN_INTER_WAYPOINT_KM = 55;
const MAX_TURN_ANGLE_DEG = 70;
const MAX_DETOUR_RATIO = 1.22;
const MAX_ROUTER_CACHE = 96;

interface RawAirwayNode {
  code: string;
  lat: number;
  lon: number;
  region: string;
}

interface RawAirwayEdge {
  from: string;
  to: string;
  airway: string;
}

interface RawAirwayGraph {
  nodes: RawAirwayNode[];
  edges: RawAirwayEdge[];
}

interface AdjacencyEdge {
  to: string;
  airway: string;
  distKm: number;
}

export interface AirwayRouteResult {
  waypoints: AirwayWaypoint[];
  primaryAirway: string | null;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function normalizeDeg(deg: number): number {
  const m = deg % 360;
  return m < 0 ? m + 360 : m;
}

function angularDiffDeg(a: number, b: number): number {
  return ((b - a + 540) % 360) - 180;
}

function distKm(a: GeoPoint, b: GeoPoint): number {
  const lat1 = a.lat * DEG_TO_RAD;
  const lat2 = b.lat * DEG_TO_RAD;
  const dLat = lat2 - lat1;
  const dLon = (b.lon - a.lon) * DEG_TO_RAD;
  const sLat = Math.sin(dLat * 0.5);
  const sLon = Math.sin(dLon * 0.5);
  const h = sLat * sLat + Math.cos(lat1) * Math.cos(lat2) * sLon * sLon;
  return 2 * EARTH_RADIUS_KM * Math.asin(clamp(Math.sqrt(h), 0, 1));
}

function bearingDeg(a: GeoPoint, b: GeoPoint): number {
  const lat1 = a.lat * DEG_TO_RAD;
  const lat2 = b.lat * DEG_TO_RAD;
  const dLon = (b.lon - a.lon) * DEG_TO_RAD;
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  if (Math.abs(x) < 1e-15 && Math.abs(y) < 1e-15) return 0;
  return normalizeDeg(Math.atan2(y, x) * RAD_TO_DEG);
}

// Build static undirected adjacency graph once on module load (<0.1ms).
const GRAPH = rawAirways as RawAirwayGraph;
const NODE_BY_CODE = new Map<string, RawAirwayNode>();
const ADJACENCY = new Map<string, AdjacencyEdge[]>();

for (const node of GRAPH.nodes) {
  if (!Number.isFinite(node.lat) || !Number.isFinite(node.lon)) continue;
  const code = node.code.trim().toUpperCase();
  NODE_BY_CODE.set(code, { ...node, code });
  ADJACENCY.set(code, []);
}

for (const edge of GRAPH.edges) {
  const fromCode = edge.from.trim().toUpperCase();
  const toCode = edge.to.trim().toUpperCase();
  const a = NODE_BY_CODE.get(fromCode);
  const b = NODE_BY_CODE.get(toCode);
  if (!a || !b || fromCode === toCode) continue;
  const d = distKm(a, b);
  if (!Number.isFinite(d) || d <= 0) continue;
  ADJACENCY.get(fromCode)!.push({ to: toCode, airway: edge.airway, distKm: d });
  ADJACENCY.get(toCode)!.push({ to: fromCode, airway: edge.airway, distKm: d });
}

const ALL_NODES: ReadonlyArray<RawAirwayNode> = Array.from(NODE_BY_CODE.values());
const routeCache = new Map<string, AirwayRouteResult>();

function pickBoundaryNodes(
  anchor: GeoPoint,
  opposite: GeoPoint,
  directKm: number,
  maxCandidates: number,
): RawAirwayNode[] {
  const targetBearing = bearingDeg(anchor, opposite);
  const maxSnapKm = clamp(directKm * 0.48, 350, 1850);
  const scored: Array<{ node: RawAirwayNode; score: number }> = [];

  for (let i = 0; i < ALL_NODES.length; i++) {
    const node = ALL_NODES[i];
    const dAnchor = distKm(anchor, node);
    if (dAnchor < MIN_ENDPOINT_CLEARANCE_KM || dAnchor > maxSnapKm) continue;

    const dOpp = distKm(node, opposite);
    if (dOpp >= directKm * 0.995) continue; // must make forward progress

    const b = bearingDeg(anchor, node);
    const angleOff = Math.abs(angularDiffDeg(targetBearing, b));
    if (angleOff > 58) continue;

    // Prefer close, forward-aligned junction nodes.
    const detourPenalty = dAnchor + dOpp - directKm;
    const score = dAnchor * 0.45 + detourPenalty * 1.4 + angleOff * 6;
    scored.push({ node, score });
  }

  scored.sort((a, b) => a.score - b.score);
  return scored.slice(0, maxCandidates).map((s) => s.node);
}

function runAStar(
  startCode: string,
  goalCode: string,
  goalPoint: GeoPoint,
): AirwayWaypoint[] | null {
  if (startCode === goalCode) {
    const n = NODE_BY_CODE.get(startCode);
    return n ? [{ code: n.code, lat: n.lat, lon: n.lon }] : null;
  }

  const open = new Set<string>([startCode]);
  const closed = new Set<string>();
  const cameFrom = new Map<string, { prev: string; airway: string }>();
  const gScore = new Map<string, number>([[startCode, 0]]);
  const fScore = new Map<string, number>();

  const startNode = NODE_BY_CODE.get(startCode);
  if (!startNode) return null;
  fScore.set(startCode, distKm(startNode, goalPoint));

  while (open.size > 0) {
    let current: string | null = null;
    let bestF = Infinity;
    for (const code of open) {
      const f = fScore.get(code) ?? Infinity;
      if (f < bestF) {
        bestF = f;
        current = code;
      }
    }
    if (!current) break;

    if (current === goalCode) {
      const reversed: AirwayWaypoint[] = [];
      let cursor: string | undefined = current;
      while (cursor) {
        const node = NODE_BY_CODE.get(cursor);
        if (!node) return null;
        const step = cameFrom.get(cursor);
        reversed.push({
          code: node.code,
          lat: node.lat,
          lon: node.lon,
          airway: step?.airway,
        });
        cursor = step?.prev;
      }
      reversed.reverse();
      // Assign the first outgoing airway ID to the entry node as well so HUD shows active airway immediately.
      if (reversed.length >= 2 && !reversed[0].airway && reversed[1].airway) {
        reversed[0].airway = reversed[1].airway;
      }
      return reversed;
    }

    open.delete(current);
    closed.add(current);

    const currG = gScore.get(current) ?? Infinity;
    const neighbors = ADJACENCY.get(current);
    if (!neighbors) continue;

    for (let i = 0; i < neighbors.length; i++) {
      const edge = neighbors[i];
      if (closed.has(edge.to)) continue;
      const tentativeG = currG + edge.distKm;
      if (tentativeG < (gScore.get(edge.to) ?? Infinity)) {
        cameFrom.set(edge.to, { prev: current, airway: edge.airway });
        gScore.set(edge.to, tentativeG);
        const neighborNode = NODE_BY_CODE.get(edge.to)!;
        fScore.set(edge.to, tentativeG + distKm(neighborNode, goalPoint));
        open.add(edge.to);
      }
    }
  }

  return null;
}

/**
 * Mandatory geometry & sanity guard:
 * - Prunes nodes too close to endpoints or neighbors.
 * - Prunes/rejects any node that causes a sharp backtracking turn (> 70 deg).
 * - Rejects any full path exceeding 1.22x great-circle distance.
 */
function sanitizeAirwayPath(
  origin: GeoPoint,
  destination: GeoPoint,
  rawWaypoints: AirwayWaypoint[],
  directKm: number,
): AirwayWaypoint[] {
  if (rawWaypoints.length === 0) return [];

  // 1) Filter invalid coords, near-endpoint clutter, and tight duplicates.
  const filtered: AirwayWaypoint[] = [];
  for (const wp of rawWaypoints) {
    if (!Number.isFinite(wp.lat) || !Number.isFinite(wp.lon)) return [];
    if (distKm(origin, wp) < MIN_ENDPOINT_CLEARANCE_KM) continue;
    if (distKm(wp, destination) < MIN_ENDPOINT_CLEARANCE_KM) continue;
    const prev = filtered[filtered.length - 1];
    if (prev && distKm(prev, wp) < MIN_INTER_WAYPOINT_KM) continue;
    filtered.push({ ...wp });
  }
  if (filtered.length === 0) return [];

  // 2) Iteratively prune any intermediate waypoint that creates a > 70 deg bearing swing.
  let cleaned = filtered;
  for (let pass = 0; pass < 4 && cleaned.length > 0; pass++) {
    let worstIdx = -1;
    let worstTurn = 0;
    for (let i = 0; i < cleaned.length; i++) {
      const prev: GeoPoint = i === 0 ? origin : cleaned[i - 1];
      const curr = cleaned[i];
      const next: GeoPoint = i === cleaned.length - 1 ? destination : cleaned[i + 1];
      const turn = Math.abs(angularDiffDeg(bearingDeg(prev, curr), bearingDeg(curr, next)));
      if (turn > MAX_TURN_ANGLE_DEG && turn > worstTurn) {
        worstTurn = turn;
        worstIdx = i;
      }
    }
    if (worstIdx === -1) break;
    cleaned = cleaned.filter((_, idx) => idx !== worstIdx);
  }

  if (cleaned.length === 0) return [];

  // 3) Final strict verification: every turn <= 70 deg AND total path <= 1.22x great-circle.
  let totalKm = distKm(origin, cleaned[0]);
  for (let i = 0; i < cleaned.length; i++) {
    const prev: GeoPoint = i === 0 ? origin : cleaned[i - 1];
    const curr = cleaned[i];
    const next: GeoPoint = i === cleaned.length - 1 ? destination : cleaned[i + 1];
    const turn = Math.abs(angularDiffDeg(bearingDeg(prev, curr), bearingDeg(curr, next)));
    if (!Number.isFinite(turn) || turn > MAX_TURN_ANGLE_DEG) {
      return [];
    }
    totalKm += distKm(curr, next);
  }

  if (!Number.isFinite(totalKm) || totalKm > directKm * MAX_DETOUR_RATIO) {
    return [];
  }

  return cleaned;
}

function pickPrimaryAirway(waypoints: AirwayWaypoint[]): string | null {
  const counts = new Map<string, number>();
  let best: string | null = null;
  let bestCount = 0;
  for (const wp of waypoints) {
    if (!wp.airway) continue;
    const next = (counts.get(wp.airway) ?? 0) + 1;
    counts.set(wp.airway, next);
    if (next > bestCount) {
      bestCount = next;
      best = wp.airway;
    }
  }
  return best;
}

/**
 * Computes a realistic multi-waypoint airway route between ANY pair of airports
 * using A* on the offline airway graph, subject to strict turn-angle (<= 70 deg)
 * and detour (<= 1.22x great-circle) guards. Cached once per airport pair.
 */
export function routeAirwayPath(origin: Airport, destination: Airport): AirwayRouteResult {
  const key = `${origin.iata.toUpperCase()}->${destination.iata.toUpperCase()}`;
  const cached = routeCache.get(key);
  if (cached) {
    routeCache.delete(key);
    routeCache.set(key, cached);
    return cached;
  }

  const directKm = distKm(origin, destination);
  let result: AirwayRouteResult = { waypoints: [], primaryAirway: null };

  if (directKm >= MIN_AIRWAY_ROUTE_KM) {
    const entries = pickBoundaryNodes(origin, destination, directKm, 3);
    const exits = pickBoundaryNodes(destination, origin, directKm, 3);

    let bestPath: AirwayWaypoint[] = [];
    let bestScore = Infinity;

    for (let i = 0; i < entries.length; i++) {
      for (let j = 0; j < exits.length; j++) {
        const rawPath = runAStar(entries[i].code, exits[j].code, destination);
        if (!rawPath || rawPath.length === 0) continue;

        const safePath = sanitizeAirwayPath(origin, destination, rawPath, directKm);
        if (safePath.length === 0) continue;

        let pathKm = distKm(origin, safePath[0]);
        for (let k = 0; k < safePath.length - 1; k++) {
          pathKm += distKm(safePath[k], safePath[k + 1]);
        }
        pathKm += distKm(safePath[safePath.length - 1], destination);

        // Gently prefer routes with at least 2 airway waypoints while keeping distance tight.
        const multiBonus = safePath.length >= 2 ? -35 : 0;
        const score = pathKm + multiBonus;
        if (score < bestScore) {
          bestScore = score;
          bestPath = safePath;
        }
      }
    }

    if (bestPath.length > 0) {
      result = {
        waypoints: bestPath,
        primaryAirway: pickPrimaryAirway(bestPath),
      };
    }
  }

  if (routeCache.size >= MAX_ROUTER_CACHE) {
    const oldest = routeCache.keys().next().value;
    if (oldest !== undefined) routeCache.delete(oldest);
  }
  routeCache.set(key, result);
  return result;
}
