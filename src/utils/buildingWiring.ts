import { ELECTRICAL_LIBRARY_BY_ID, GENERIC_COMPANY_LABEL } from '../data/electricalLibrary';
import {
  buildPointBoqKey,
  CATALOG_MAP,
  ELECTRICAL_CATALOG,
  M_TO_FT,
  siteToMeters,
} from '../data/presets';
import {
  BoqRow,
  BoqRowOverride,
  BuildingType,
  CableMaterial,
  CircuitId,
  ElectricalItemType,
  ElectricalPoint,
  ElectricalWire,
  FloorKind,
  FloorLevelConfig,
  PhaseDesignation,
  ProjectData,
  StaircaseItem,
  StaircaseType,
  WireCategory,
  WireLineStyle,
  WireRoutingMode,
  WireStandard,
  WireWaypoint,
  WiringDisplayConfig,
} from '../types/design';
import { getItemFloor } from './geometry';

export const DEFAULT_SLAB_THICKNESS_M = 0.22;

export type CircuitCategoryKind = 'lighting' | 'power';

export interface CircuitCableRangeRule {
  kind: CircuitCategoryKind;
  label: string;
  minSqMm: number;
  maxSqMm: number;
  recommendedOptionsSqMm: number[];
  disclaimer: string;
}

export const CIRCUIT_CABLE_RANGES: Record<CircuitCategoryKind, CircuitCableRangeRule> = {
  lighting: {
    kind: 'lighting',
    label: 'Lighting Circuits',
    minSqMm: 1.5,
    maxSqMm: 2.5,
    recommendedOptionsSqMm: [1.5, 2.5],
    disclaimer:
      'Configurable design range (1.5–2.5 sq.mm). Final conductor sizing must be verified against load current, voltage drop, breaker rating, and applicable local wiring standards.',
  },
  power: {
    kind: 'power',
    label: 'Heating / Power Circuits',
    minSqMm: 2.5,
    maxSqMm: 6.0,
    recommendedOptionsSqMm: [2.5, 3.0, 4.0, 6.0],
    disclaimer:
      'Configurable design range (2.5–6.0 sq.mm per IS 694 / IS 732). Final conductor sizing must be verified against appliance load, ambient derating, breaker rating, and applicable local wiring standards.',
  },
};

export function getCircuitKind(circuit: CircuitId | ''): CircuitCategoryKind {
  if (circuit === 'CKT-P1 (Kitchen)' || circuit === 'CKT-P2 (Power 16A)') {
    return 'power';
  }
  return 'lighting';
}

export function getCircuitCableRange(circuit: CircuitId | ''): CircuitCableRangeRule {
  return CIRCUIT_CABLE_RANGES[getCircuitKind(circuit)];
}

export function validateCableSizeForCircuit(
  circuit: CircuitId | '',
  cableSizeSqMm: number | null | undefined
): {
  status: 'ok' | 'unset' | 'out-of-range';
  warning?: string;
  range: CircuitCableRangeRule;
} {
  const range = getCircuitCableRange(circuit);
  if (cableSizeSqMm === null || cableSizeSqMm === undefined || cableSizeSqMm <= 0) {
    return {
      status: 'unset',
      warning: `Cable size not yet configured for ${circuit || 'unassigned circuit'} (typical configurable range: ${range.minSqMm}–${range.maxSqMm} sq.mm).`,
      range,
    };
  }
  if (cableSizeSqMm < range.minSqMm || cableSizeSqMm > range.maxSqMm) {
    return {
      status: 'out-of-range',
      warning: `Configured cable size (${cableSizeSqMm} sq.mm) is outside the configurable ${range.label.toLowerCase()} range (${range.minSqMm}–${range.maxSqMm} sq.mm). Verify breaker protection and load rating.`,
      range,
    };
  }
  return { status: 'ok', range };
}

/** Standard selectable Indian Standard (IS 694 / IS 732) building wire cross-sections (sq.mm). */
export const SELECTABLE_WIRE_SIZES_SQ_MM = [1.5, 2.5, 3, 4, 6] as const;

export interface IndianStandardWirePreset {
  sizeSqMm: (typeof SELECTABLE_WIRE_SIZES_SQ_MM)[number];
  label: string;
  shortUse: string;
  typicalUse: string;
  standardCode: string;
  maxCurrentCuA: number;
  recommendedMcbA: number;
  wireType: string;
  specification: string;
}

export const INDIAN_STANDARD_WIRE_PRESETS: readonly IndianStandardWirePreset[] = [
  {
    sizeSqMm: 1.5,
    label: '1.5 sq.mm',
    shortUse: 'Lights / Fans',
    typicalUse: 'Lighting, Ceiling Fans & 6A Switchboards',
    standardCode: 'IS 694:2010',
    maxCurrentCuA: 14.5,
    recommendedMcbA: 10,
    wireType: 'FR-LSH PVC Insulated Copper',
    specification: 'IS 694 1100V Multi-Strand Cu',
  },
  {
    sizeSqMm: 2.5,
    label: '2.5 sq.mm',
    shortUse: 'Sockets / 6A-16A',
    typicalUse: '6A / 16A Power Sockets & General Outlets',
    standardCode: 'IS 694:2010',
    maxCurrentCuA: 20,
    recommendedMcbA: 16,
    wireType: 'FR-LSH PVC Insulated Copper',
    specification: 'IS 694 1100V Multi-Strand Cu',
  },
  {
    sizeSqMm: 3,
    label: '3 sq.mm',
    shortUse: 'Sub-Circuit',
    typicalUse: 'Kitchen Appliances & Heavy Sub-Circuits',
    standardCode: 'IS 694:2010',
    maxCurrentCuA: 23,
    recommendedMcbA: 20,
    wireType: 'FR-LSH PVC Insulated Copper',
    specification: 'IS 694 1100V Multi-Strand Cu',
  },
  {
    sizeSqMm: 4,
    label: '4 sq.mm',
    shortUse: 'AC / Geyser',
    typicalUse: 'Split AC, Geyser & 16A Heavy Power Line',
    standardCode: 'IS 694:2010',
    maxCurrentCuA: 27,
    recommendedMcbA: 25,
    wireType: 'FR-LSH PVC Insulated Copper',
    specification: 'IS 694 1100V Multi-Strand Cu',
  },
  {
    sizeSqMm: 6,
    label: '6 sq.mm',
    shortUse: 'Main / DB Feeder',
    typicalUse: 'Main / Sub-Main DB Feeder & High Load',
    standardCode: 'IS 694:2010',
    maxCurrentCuA: 34,
    recommendedMcbA: 32,
    wireType: 'FR-LSH PVC Insulated Copper',
    specification: 'IS 694 1100V Multi-Strand Cu',
  },
] as const;

export type CableInstallationCondition =
  | 'concealed-conduit'
  | 'surface-conduit'
  | 'cable-tray';

export interface CableSizingWarning {
  code:
    | 'unset-size'
    | 'overload-ampacity'
    | 'circuit-range'
    | 'voltage-drop'
    | 'installation-derating'
    | 'protection-coordination'
    | 'earth-sizing'
    | 'aluminium-small-size';
  severity: 'error' | 'warning' | 'info';
  message: string;
}

export interface CableSizingEngineeringAssessment {
  cableSizeSqMm: number | null;
  cableMaterial: CableMaterial;
  estimatedLoadW: number;
  estimatedCurrentA: number;
  referenceAmpacityA: number | null;
  deratedAmpacityA: number | null;
  routeLengthM: number;
  voltageDropV: number | null;
  voltageDropPct: number | null;
  maxAllowedDropPct: number;
  recommendedMaxBreakerA: number | null;
  hasCriticalWarning: boolean;
  warnings: CableSizingWarning[];
  disclaimer: string;
}

/**
 * Conservative reference current-carrying capacity (Amps, PVC 70°C copper in conduit at 30°C ambient,
 * IS 732 / IEC 60364-5-52 Method B1 reference) interpolated cleanly for 1, 1.5, 2, 2.5, 3, 4+ sq.mm.
 */
function lookupReferenceAmpacityA(sizeSqMm: number, material: CableMaterial): number {
  const copperTable: Array<[number, number]> = [
    [1.0, 11],
    [1.5, 14.5],
    [2.0, 17.5],
    [2.5, 20],
    [3.0, 23],
    [4.0, 27],
    [6.0, 34],
    [10.0, 46],
    [16.0, 61],
  ];
  let cuAmps = copperTable[0][1];
  if (sizeSqMm >= copperTable[copperTable.length - 1][0]) {
    cuAmps = copperTable[copperTable.length - 1][1];
  } else {
    for (let i = 0; i < copperTable.length - 1; i++) {
      const [s0, a0] = copperTable[i];
      const [s1, a1] = copperTable[i + 1];
      if (sizeSqMm >= s0 && sizeSqMm <= s1) {
        const t = (sizeSqMm - s0) / Math.max(0.001, s1 - s0);
        cuAmps = a0 + (a1 - a0) * t;
        break;
      }
    }
  }
  const matFactor = material === 'Aluminium' ? 0.78 : 1.0;
  return Number((cuAmps * matFactor).toFixed(1));
}

function lookupRecommendedMaxBreakerA(sizeSqMm: number, material: CableMaterial): number {
  const derated = lookupReferenceAmpacityA(sizeSqMm, material) * 0.8;
  const standardBreakers = [6, 10, 13, 16, 20, 25, 32, 40, 50, 63];
  let chosen = 6;
  for (const b of standardBreakers) {
    if (b <= derated + 0.5) {
      chosen = b;
    }
  }
  return chosen;
}

/**
 * Evaluates advisory engineering warnings for cable sizing based on connected load,
 * installation conditions (concealed conduit / ambient / grouping derating),
 * estimated voltage drop over the actual routed length, and MCB/RCCB protection coordination.
 * Explicitly NEVER treats the selected size as automatic safety certification.
 */
export function evaluateCableSizingEngineering(options: {
  cableSizeSqMm: number | null | undefined;
  cableMaterial?: CableMaterial;
  category?: WireCategory;
  circuit?: CircuitId | '';
  loadWatts?: number;
  voltageV?: number;
  routeLengthM?: number;
  installationCondition?: CableInstallationCondition;
}): CableSizingEngineeringAssessment {
  const size =
    typeof options.cableSizeSqMm === 'number' && Number.isFinite(options.cableSizeSqMm) && options.cableSizeSqMm > 0
      ? options.cableSizeSqMm
      : null;
  const material: CableMaterial = options.cableMaterial ?? 'Copper';
  const category: WireCategory = options.category ?? 'phase';
  const circuit: CircuitId | '' = options.circuit ?? '';
  const circuitKind = getCircuitKind(circuit);
  const voltageV = options.voltageV && options.voltageV > 0 ? options.voltageV : 230;
  const routeLengthM = Math.max(0, Number.isFinite(options.routeLengthM ?? 0) ? (options.routeLengthM ?? 0) : 0);
  const installationCondition: CableInstallationCondition =
    options.installationCondition ?? 'concealed-conduit';

  const defaultLoadW =
    typeof options.loadWatts === 'number' && Number.isFinite(options.loadWatts) && options.loadWatts > 0
      ? options.loadWatts
      : circuitKind === 'power'
        ? 2200
        : 600;
  const powerFactor = circuitKind === 'power' ? 0.85 : 0.92;
  const estimatedCurrentA = Number((defaultLoadW / (voltageV * powerFactor)).toFixed(2));
  const maxAllowedDropPct = circuitKind === 'lighting' ? 3.0 : 5.0;

  const warnings: CableSizingWarning[] = [];
  const disclaimer =
    'Advisory engineering check only — selected cable size is NOT automatic safety certification. Final conductor selection must be verified by a qualified electrical engineer for actual load current, ambient temperature, conduit grouping/derating, voltage drop, earth fault loop impedance, and MCB/RCCB protection coordination (IS 732 / IEC 60364 / local codes).';

  if (category === 'communication') {
    warnings.push({
      code: 'installation-derating',
      severity: 'info',
      message:
        'Low-voltage / data cable: maintain physical separation from mains power conduits to avoid electromagnetic interference.',
    });
    return {
      cableSizeSqMm: size,
      cableMaterial: material,
      estimatedLoadW: defaultLoadW,
      estimatedCurrentA: 0,
      referenceAmpacityA: null,
      deratedAmpacityA: null,
      routeLengthM: Number(routeLengthM.toFixed(2)),
      voltageDropV: null,
      voltageDropPct: null,
      maxAllowedDropPct,
      recommendedMaxBreakerA: null,
      hasCriticalWarning: false,
      warnings,
      disclaimer,
    };
  }

  if (size === null) {
    warnings.push({
      code: 'unset-size',
      severity: 'warning',
      message: `Wire size not configured. Select a cross-section (1, 1.5, 2, 2.5, 3, or 4 sq.mm) appropriate for the ${defaultLoadW} W (${estimatedCurrentA} A) design load.`,
    });
    return {
      cableSizeSqMm: null,
      cableMaterial: material,
      estimatedLoadW: defaultLoadW,
      estimatedCurrentA,
      referenceAmpacityA: null,
      deratedAmpacityA: null,
      routeLengthM: Number(routeLengthM.toFixed(2)),
      voltageDropV: null,
      voltageDropPct: null,
      maxAllowedDropPct,
      recommendedMaxBreakerA: null,
      hasCriticalWarning: true,
      warnings,
      disclaimer,
    };
  }

  const refAmpacity = lookupReferenceAmpacityA(size, material);
  const installFactor =
    installationCondition === 'concealed-conduit'
      ? 0.8
      : installationCondition === 'surface-conduit'
        ? 0.88
        : 0.95;
  const deratedAmpacity = Number((refAmpacity * installFactor).toFixed(1));
  const recommendedMaxBreakerA = lookupRecommendedMaxBreakerA(size, material);

  // Single-phase two-wire voltage drop: dV = 2 * I * L * rho / A
  const resistivity = material === 'Aluminium' ? 0.0285 : 0.0178; // Ohm*mm^2/m at ~70°C operating temp
  const voltageDropV =
    routeLengthM > 0 ? Number(((2 * estimatedCurrentA * routeLengthM * resistivity) / size).toFixed(2)) : 0;
  const voltageDropPct =
    routeLengthM > 0 ? Number(((voltageDropV / voltageV) * 100).toFixed(2)) : 0;

  if (material === 'Aluminium' && size < 4) {
    warnings.push({
      code: 'aluminium-small-size',
      severity: 'error',
      message: `Aluminium conductor (${size} sq.mm) below 4 sq.mm is generally restricted for fixed building branch wiring; verify local code or use Copper.`,
    });
  }

  if (category !== 'earth' && estimatedCurrentA > deratedAmpacity) {
    warnings.push({
      code: 'overload-ampacity',
      severity: 'error',
      message: `Load warning: estimated ${estimatedCurrentA} A (${defaultLoadW} W) exceeds derated ${size} sq.mm ${material} capacity (~${deratedAmpacity} A in ${installationCondition.replace('-', ' ')}). Increase cable size or split circuit load.`,
    });
  } else if (category !== 'earth' && estimatedCurrentA > deratedAmpacity * 0.8) {
    warnings.push({
      code: 'overload-ampacity',
      severity: 'warning',
      message: `High thermal utilization: ${estimatedCurrentA} A is >80% of derated ${size} sq.mm capacity (~${deratedAmpacity} A). Consider stepping up cable size for continuous loads.`,
    });
  }

  if (circuit) {
    const cktCheck = validateCableSizeForCircuit(circuit, size);
    if (cktCheck.status === 'out-of-range' && cktCheck.warning) {
      warnings.push({
        code: 'circuit-range',
        severity: size < cktCheck.range.minSqMm ? 'error' : 'warning',
        message: cktCheck.warning,
      });
    }
  } else if (size <= 1.0 && defaultLoadW > 1200) {
    warnings.push({
      code: 'circuit-range',
      severity: 'error',
      message: `1.0 sq.mm wire is typically limited to light/control loads (≤6A). Avoid using 1.0 sq.mm on ${defaultLoadW} W power outlets or heavy appliances.`,
    });
  }

  if (category === 'earth' && size < 1.5) {
    warnings.push({
      code: 'earth-sizing',
      severity: 'warning',
      message: `Protective Earth (PE) conductor (${size} sq.mm) is below the typical 1.5 sq.mm minimum for fixed conduits; verify fault-current adiabatic requirement and continuity.`,
    });
  }

  if (routeLengthM > 0 && voltageDropPct > maxAllowedDropPct) {
    warnings.push({
      code: 'voltage-drop',
      severity: 'error',
      message: `Voltage drop warning: estimated ${voltageDropPct}% (${voltageDropV} V over ${routeLengthM.toFixed(1)} m) exceeds typical ${maxAllowedDropPct}% limit for ${circuitKind} circuits. Increase wire size or shorten route.`,
    });
  } else if (routeLengthM > 0 && voltageDropPct > maxAllowedDropPct * 0.75) {
    warnings.push({
      code: 'voltage-drop',
      severity: 'warning',
      message: `Elevated voltage drop: ~${voltageDropPct}% (${voltageDropV} V over ${routeLengthM.toFixed(1)} m) approaching ${maxAllowedDropPct}% guideline.`,
    });
  }

  warnings.push({
    code: 'protection-coordination',
    severity: 'info',
    message: `Protection & installation check: ensure upstream MCB/RCBO rating (typically ≤${recommendedMaxBreakerA} A for ${size} sq.mm ${material}) satisfies Ib ≤ In ≤ Iz after ambient temperature and conduit grouping derating.`,
  });

  const hasCriticalWarning = warnings.some((w) => w.severity === 'error');
  return {
    cableSizeSqMm: size,
    cableMaterial: material,
    estimatedLoadW: defaultLoadW,
    estimatedCurrentA,
    referenceAmpacityA: refAmpacity,
    deratedAmpacityA: deratedAmpacity,
    routeLengthM: Number(routeLengthM.toFixed(2)),
    voltageDropV,
    voltageDropPct,
    maxAllowedDropPct,
    recommendedMaxBreakerA,
    hasCriticalWarning,
    warnings,
    disclaimer,
  };
}

/**
 * Simplifies raw pointer-drag freehand points using Douglas-Peucker distance tolerance
 * so irregular, diagonal, and curved free-style cable strokes stay smooth and editable
 * without creating hundreds of redundant micro-waypoints.
 */
export function simplifyFreehandWaypoints(
  points: ReadonlyArray<WireWaypoint>,
  toleranceM = 0.08
): WireWaypoint[] {
  if (points.length <= 2) {
    return points.map((p) => ({
      x: Number(p.x.toFixed(2)),
      y: Number(p.y.toFixed(2)),
      ...(typeof p.z === 'number' && Number.isFinite(p.z) ? { z: Number(p.z.toFixed(2)) } : {}),
    }));
  }

  const sqDistToSegment = (p: WireWaypoint, a: WireWaypoint, b: WireWaypoint): number => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    if (dx === 0 && dy === 0) {
      return (p.x - a.x) ** 2 + (p.y - a.y) ** 2;
    }
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)));
    const projX = a.x + t * dx;
    const projY = a.y + t * dy;
    return (p.x - projX) ** 2 + (p.y - projY) ** 2;
  };

  const sqTol = toleranceM * toleranceM;
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;

  const stack: Array<[number, number]> = [[0, points.length - 1]];
  while (stack.length > 0) {
    const [first, last] = stack.pop()!;
    let maxSq = 0;
    let index = -1;
    for (let i = first + 1; i < last; i++) {
      const sq = sqDistToSegment(points[i], points[first], points[last]);
      if (sq > maxSq) {
        maxSq = sq;
        index = i;
      }
    }
    if (maxSq > sqTol && index !== -1) {
      keep[index] = 1;
      stack.push([first, index], [index, last]);
    }
  }

  const simplified: WireWaypoint[] = [];
  for (let i = 0; i < points.length; i++) {
    if (keep[i]) {
      const p = points[i];
      simplified.push({
        x: Number(p.x.toFixed(2)),
        y: Number(p.y.toFixed(2)),
        ...(typeof p.z === 'number' && Number.isFinite(p.z) ? { z: Number(p.z.toFixed(2)) } : {}),
      });
    }
  }
  return simplified;
}

/**
 * Safely generates missing Ground Floor Main Distribution Board (DB-1) and Main Earthing Point (EP-1).
 * Never creates duplicates if a distribution_board or earthing_point already exists in the project.
 */
export function createDefaultDbAndEarthingPoints(
  project: ProjectData
): { added: ElectricalPoint[]; nextPoints: ElectricalPoint[] } {
  const existingPoints = project.points ?? [];
  const hasDb = existingPoints.some((p) => p.itemType === 'distribution_board');
  const hasEarthing = existingPoints.some((p) => p.itemType === 'earthing_point');
  if (hasDb && hasEarthing) {
    return { added: [], nextPoints: existingPoints };
  }

  const floors = getProjectFloors(project);
  const groundFloor = floors.find((f) => f.kind === 'ground' || f.floor === 1)?.floor ?? floors[0]?.floor ?? 1;
  const { lengthM, widthM } = getFloorBoundaryMeters(project, groundFloor);

  const groundRooms = project.rooms.filter(
    (r) =>
      getItemFloor(r) === groundFloor &&
      r.x >= -0.05 &&
      r.y >= -0.05 &&
      r.x + r.width <= lengthM + 0.05 &&
      r.y + r.height <= widthM + 0.05
  );

  // Prefer foyer / hallway / utility / living room near entrance wall; always strictly inside site boundary
  const preferredRoom =
    groundRooms.find((r) => /foyer|entry|hall|corridor|utility|living/i.test(r.name)) ??
    groundRooms[0];

  const safeMarginX = Math.min(0.45, Math.max(0.2, lengthM * 0.08));
  const safeMarginY = Math.min(0.45, Math.max(0.2, widthM * 0.08));
  const clampX = (v: number) =>
    Number(Math.min(Math.max(safeMarginX, v), Math.max(safeMarginX, lengthM - safeMarginX)).toFixed(2));
  const clampY = (v: number) =>
    Number(Math.min(Math.max(safeMarginY, v), Math.max(safeMarginY, widthM - safeMarginY)).toFixed(2));

  const dbX = preferredRoom
    ? clampX(preferredRoom.x + Math.min(0.45, preferredRoom.width * 0.2))
    : clampX(0.65);
  const dbY = preferredRoom
    ? clampY(preferredRoom.y + Math.min(0.45, preferredRoom.height * 0.2))
    : clampY(0.65);
  const epX = clampX(dbX);
  const epY = preferredRoom
    ? clampY(
        dbY + 0.65 <= preferredRoom.y + preferredRoom.height - 0.2
          ? dbY + 0.65
          : Math.max(preferredRoom.y + 0.25, dbY - 0.65)
      )
    : clampY(dbY + 0.75 <= widthM - safeMarginY ? dbY + 0.75 : Math.max(safeMarginY, dbY - 0.75));

  const matchingDbRoom = groundRooms.find(
    (r) => dbX >= r.x - 0.05 && dbX <= r.x + r.width + 0.05 && dbY >= r.y - 0.05 && dbY <= r.y + r.height + 0.05
  );
  const matchingEpRoom = groundRooms.find(
    (r) => epX >= r.x - 0.05 && epX <= r.x + r.width + 0.05 && epY >= r.y - 0.05 && epY <= r.y + r.height + 0.05
  );

  const added: ElectricalPoint[] = [];
  const ts = Date.now();
  const dbId = existingPoints.find((p) => p.itemType === 'distribution_board')?.id ?? `pt-db-${ts}`;

  if (!hasDb) {
    added.push({
      id: dbId,
      floor: groundFloor,
      code: 'DB-1',
      name: 'Main Distribution Board',
      itemType: 'distribution_board',
      category: 'Distribution',
      roomId: matchingDbRoom?.id ?? 'site',
      x: dbX,
      y: dbY,
      z: 1.5,
      rotation: 0,
      wattage: 0,
      voltage: 230,
      circuit: '',
      unitCost: 4850,
      dbConfig: {
        incomingRatingAmps: 63,
        waysCount: 12,
        phaseType: 'Single Phase (1Φ)',
        rccbSensitivityMa: 30,
        associatedCircuits: [
          'CKT-L1 (Lighting)',
          'CKT-L2 (Bedrooms)',
          'CKT-P1 (Kitchen)',
          'CKT-P2 (Power 16A)',
        ],
        enclosureType: 'Double Door Flush Metal DB',
      },
    });
  }

  if (!hasEarthing) {
    added.push({
      id: `pt-ep-${ts + 1}`,
      floor: groundFloor,
      code: 'EP-1',
      name: 'Main Earthing Point',
      itemType: 'earthing_point',
      category: 'Distribution',
      roomId: matchingEpRoom?.id ?? 'site',
      x: epX,
      y: epY,
      z: 0.35,
      rotation: 0,
      wattage: 0,
      voltage: 0,
      circuit: '',
      unitCost: 2600,
      earthingConfig: {
        earthingType: 'Copper Plate',
        targetResistanceOhm: 2.0,
        earthConductorSizeSqMm: 4.0,
        connectedDbId: dbId,
        notes: 'Dedicated earth pit / earthing bus connected to Main DB earth bar.',
      },
    });
  }

  return { added, nextPoints: [...existingPoints, ...added] };
}

export const BUILDING_TYPE_LABELS: Record<BuildingType, string> = {
  single: 'Single Floor',
  duplex: 'Duplex (G + 1)',
  triplex: 'Triplex (G + 2)',
  custom: 'Custom Multi-Storey',
};

export const WIRE_CATEGORY_LABELS: Record<WireCategory, string> = {
  phase: 'Phase Conductor',
  neutral: 'Neutral Conductor',
  earth: 'Earth / PE Conductor',
  control: 'Control Wiring',
  communication: 'Communication / Data',
};

export const WIRE_STANDARD_LABELS: Record<WireStandard, string> = {
  'IS-732': 'IS 732 (India)',
  'IEC-60446': 'IEC 60446 (International)',
  NEC: 'NEC (North America)',
};

export const WIRE_STANDARD_COLORS: Record<WireStandard, Record<WireCategory, string>> = {
  'IS-732': {
    phase: '#EF4444', // Red (Phase L)
    neutral: '#3B82F6', // Blue (Neutral N)
    earth: '#22C55E', // Green (Earth / Ground E)
    control: '#F59E0B', // Amber / Orange
    communication: '#38BDF8', // Sky Blue
  },
  'IEC-60446': {
    phase: '#EF4444', // Red / Brown-L
    neutral: '#3B82F6', // Blue (Neutral N)
    earth: '#22C55E', // Green / PE
    control: '#A855F7', // Violet
    communication: '#22D3EE', // Cyan
  },
  NEC: {
    phase: '#EF4444', // Red / Hot (Phase L)
    neutral: '#3B82F6', // Blue (Neutral N for dark CAD legibility)
    earth: '#22C55E', // Green (Earth / Ground E)
    control: '#FACC15', // Yellow
    communication: '#06B6D4', // Cyan
  },
};

export const CONDUCTOR_COLOR_LEGEND: Record<
  'phase' | 'neutral' | 'earth',
  { label: string; shortLabel: string; color: string }
> = {
  phase: { label: 'Phase (L)', shortLabel: 'L', color: '#EF4444' },
  neutral: { label: 'Neutral (N)', shortLabel: 'N', color: '#3B82F6' },
  earth: { label: 'Earth (E)', shortLabel: 'E', color: '#22C55E' },
};

export const WIRE_CATEGORY_DEFAULTS: Record<
  WireCategory,
  {
    wireType: string;
    phaseDesignation: PhaseDesignation;
    cores: number;
    lineStyle: WireLineStyle;
    lineThickness: number;
  }
> = {
  phase: {
    wireType: 'PVC Insulated Copper (FRLS)',
    phaseDesignation: 'L1 (R)',
    cores: 1,
    lineStyle: 'solid',
    lineThickness: 2.4,
  },
  neutral: {
    wireType: 'PVC Insulated Copper (FRLS)',
    phaseDesignation: 'N',
    cores: 1,
    lineStyle: 'solid',
    lineThickness: 2.0,
  },
  earth: {
    wireType: 'Green Insulated / Bare Copper Earth',
    phaseDesignation: 'PE',
    cores: 1,
    lineStyle: 'dashed',
    lineThickness: 1.8,
  },
  control: {
    wireType: 'Multi-Strand Control Conductor',
    phaseDesignation: 'CTRL',
    cores: 2,
    lineStyle: 'dashed',
    lineThickness: 2.0,
  },
  communication: {
    wireType: 'Cat6 UTP / Low-Voltage Data Cable',
    phaseDesignation: 'DATA',
    cores: 4,
    lineStyle: 'dashed',
    lineThickness: 1.8,
  },
};

export function createDefaultWiringConfig(standard: WireStandard = 'IS-732'): WiringDisplayConfig {
  return {
    standard,
    showWires: true,
    showWireLabels: true,
    showEndpointMarkers: true,
    show3DWires: true,
    showAutoCircuitBus: true,
    showAllFloorsElectrical: false,
    visibleCategories: {
      phase: true,
      neutral: true,
      earth: true,
      control: true,
      communication: true,
    },
  };
}

export function getWiringConfig(project: ProjectData): WiringDisplayConfig {
  const base = createDefaultWiringConfig(project.wiringConfig?.standard ?? 'IS-732');
  if (!project.wiringConfig) return base;
  return {
    ...base,
    ...project.wiringConfig,
    visibleCategories: {
      ...base.visibleCategories,
      ...(project.wiringConfig.visibleCategories ?? {}),
    },
  };
}

export function getDefaultFloorName(floor: number, kind?: FloorKind): string {
  if (kind === 'basement' || floor === 0) return 'Basement';
  if (kind === 'terrace') return 'Terrace';
  if (floor === 1) return 'Ground Floor';
  if (floor === 2) return 'First Floor';
  if (floor === 3) return 'Second Floor';
  if (floor === 4) return 'Third Floor';
  if (floor < 0) return `Basement ${Math.abs(floor) + 1}`;
  return `Floor ${floor - 1}`;
}

export function inferBuildingType(project: ProjectData): BuildingType {
  if (project.buildingType) return project.buildingType;
  const floors = project.floorConfigs;
  if (floors && floors.length > 0) {
    const hasBasementOrTerrace = floors.some((f) => f.kind === 'basement' || f.kind === 'terrace');
    if (hasBasementOrTerrace) return 'custom';
    if (floors.length === 1) return 'single';
    if (floors.length === 2) return 'duplex';
    if (floors.length === 3) return 'triplex';
    return 'custom';
  }
  const n = Math.max(1, Math.round(project.site.floors || 1));
  if (n === 1) return 'single';
  if (n === 2) return 'duplex';
  if (n === 3) return 'triplex';
  return 'custom';
}

export function buildDefaultFloorConfigs(options: {
  buildingType: BuildingType;
  ceilingHeightM: number;
  slabThicknessM?: number;
  customStoreys?: number;
  includeBasement?: boolean;
  includeTerrace?: boolean;
}): FloorLevelConfig[] {
  const slabM = Number((options.slabThicknessM ?? DEFAULT_SLAB_THICKNESS_M).toFixed(2));
  const clearH = Number(Math.max(2.2, options.ceilingHeightM || 3.0).toFixed(2));
  const step = Number((clearH + slabM).toFixed(2));
  const configs: FloorLevelConfig[] = [];

  if (options.buildingType === 'custom' && options.includeBasement) {
    configs.push({
      floor: 0,
      name: 'Basement',
      kind: 'basement',
      elevationM: Number((-step).toFixed(2)),
      floorHeightM: clearH,
      slabThicknessM: slabM,
      visible: true,
    });
  }

  const storeyCount =
    options.buildingType === 'single'
      ? 1
      : options.buildingType === 'duplex'
        ? 2
        : options.buildingType === 'triplex'
          ? 3
          : Math.max(1, Math.min(8, Math.round(options.customStoreys ?? 2)));

  for (let i = 1; i <= storeyCount; i++) {
    configs.push({
      floor: i,
      name: getDefaultFloorName(i, i === 1 ? 'ground' : 'upper'),
      kind: i === 1 ? 'ground' : 'upper',
      elevationM: Number(((i - 1) * step).toFixed(2)),
      floorHeightM: clearH,
      slabThicknessM: slabM,
      visible: true,
    });
  }

  if (options.buildingType === 'custom' && options.includeTerrace) {
    const topFloor = storeyCount + 1;
    configs.push({
      floor: topFloor,
      name: 'Terrace',
      kind: 'terrace',
      elevationM: Number((storeyCount * step).toFixed(2)),
      floorHeightM: 1.2, // parapet height on terrace
      slabThicknessM: slabM,
      visible: true,
    });
  }

  return configs;
}

/**
 * Returns the canonical sorted list of floor configurations for any project (including legacy projects without floorConfigs).
 */
export function getProjectFloors(project: ProjectData): FloorLevelConfig[] {
  const { ceilingM } = siteToMeters(project.site);
  const slabM = project.site.slabThicknessM ?? DEFAULT_SLAB_THICKNESS_M;
  const step = Number((ceilingM + slabM).toFixed(2));

  if (Array.isArray(project.floorConfigs) && project.floorConfigs.length > 0) {
    return [...project.floorConfigs].sort((a, b) => a.elevationM - b.elevationM || a.floor - b.floor);
  }

  const count = Math.max(1, Math.min(8, Math.round(project.site.floors || 1)));
  const derived: FloorLevelConfig[] = [];
  for (let f = 1; f <= count; f++) {
    derived.push({
      floor: f,
      name: getDefaultFloorName(f, f === 1 ? 'ground' : 'upper'),
      kind: f === 1 ? 'ground' : 'upper',
      elevationM: Number(((f - 1) * step).toFixed(2)),
      floorHeightM: Number(ceilingM.toFixed(2)),
      slabThicknessM: slabM,
      visible: true,
    });
  }
  return derived;
}

export function getFloorConfig(project: ProjectData, floorNum: number): FloorLevelConfig {
  const floors = getProjectFloors(project);
  return floors.find((f) => f.floor === floorNum) ?? floors[0];
}

export function getFloorLabel(project: ProjectData, floorNum: number): string {
  const match = getProjectFloors(project).find((f) => f.floor === floorNum);
  return match ? match.name : getDefaultFloorName(floorNum);
}

export function getFloorElevationM(project: ProjectData, floorNum: number): number {
  const match = getProjectFloors(project).find((f) => f.floor === floorNum);
  if (match) return match.elevationM;
  const { ceilingM } = siteToMeters(project.site);
  const slabM = project.site.slabThicknessM ?? DEFAULT_SLAB_THICKNESS_M;
  return Number(((floorNum - 1) * (ceilingM + slabM)).toFixed(2));
}

export interface FloorBoundaryMetrics {
  lengthM: number;
  widthM: number;
  areaSqM: number;
  isCustom: boolean;
  exceedsSite: boolean;
}

/**
 * Returns the authoritative plan boundary (in meters) for a given floor level.
 * Supports independently configured per-floor lengthM / widthM (e.g., upper-floor setbacks
 * or explicit cantilevers) while seamlessly defaulting to site dimensions when omitted.
 */
export function getFloorBoundaryMeters(
  project: ProjectData,
  floorNum: number
): FloorBoundaryMetrics {
  const { lengthM: siteL, widthM: siteW } = siteToMeters(project.site);
  const match = getProjectFloors(project).find((f) => f.floor === floorNum);
  const customL =
    match && typeof match.lengthM === 'number' && Number.isFinite(match.lengthM) && match.lengthM > 0
      ? Number(match.lengthM.toFixed(3))
      : null;
  const customW =
    match && typeof match.widthM === 'number' && Number.isFinite(match.widthM) && match.widthM > 0
      ? Number(match.widthM.toFixed(3))
      : null;

  const lengthM = customL ?? siteL;
  const widthM = customW ?? siteW;
  const isCustom =
    (customL !== null && Math.abs(customL - siteL) > 0.015) ||
    (customW !== null && Math.abs(customW - siteW) > 0.015);
  const exceedsSite = lengthM > siteL + 0.02 || widthM > siteW + 0.02;

  return {
    lengthM,
    widthM,
    areaSqM: Number((lengthM * widthM).toFixed(2)),
    isCustom,
    exceedsSite,
  };
}

export interface GeometryBoundsSummary {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  spanXM: number;
  spanYM: number;
  hasGeometry: boolean;
  exceedsSite: boolean;
}

/**
 * Computes the exact bounding box (in meters) of placed architectural & electrical geometry
 * on a specific floor (or across all floors when floorNum is omitted).
 */
export function computeActualGeometryBounds(
  project: ProjectData,
  floorNum?: number
): GeometryBoundsSummary {
  const { lengthM: siteL, widthM: siteW } = siteToMeters(project.site);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const include = (x: number, y: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };

  const matchFloor = (f?: number) =>
    floorNum === undefined || getItemFloor({ floor: f }) === floorNum;

  (project.rooms ?? []).forEach((r) => {
    if (!matchFloor(r.floor)) return;
    include(r.x, r.y);
    include(r.x + r.width, r.y + r.height);
  });
  (project.customWalls ?? []).forEach((w) => {
    if (!matchFloor(w.floor)) return;
    include(w.x1, w.y1);
    include(w.x2, w.y2);
  });
  (project.points ?? []).forEach((p) => {
    if (!matchFloor(p.floor)) return;
    include(p.x, p.y);
  });
  (project.staircases ?? []).forEach((st) => {
    if (floorNum !== undefined && st.fromFloor !== floorNum && st.toFloor !== floorNum) return;
    const fp = computeStaircaseFootprint(st);
    include(st.x, st.y);
    include(st.x + fp.footprintW, st.y + fp.footprintD);
  });

  if (!Number.isFinite(minX)) {
    return {
      minX: 0,
      minY: 0,
      maxX: siteL,
      maxY: siteW,
      spanXM: siteL,
      spanYM: siteW,
      hasGeometry: false,
      exceedsSite: false,
    };
  }

  const exceedsSite =
    minX < -0.04 || minY < -0.04 || maxX > siteL + 0.04 || maxY > siteW + 0.04;

  return {
    minX: Number(minX.toFixed(3)),
    minY: Number(minY.toFixed(3)),
    maxX: Number(maxX.toFixed(3)),
    maxY: Number(maxY.toFixed(3)),
    spanXM: Number(Math.max(0, maxX - minX).toFixed(3)),
    spanYM: Number(Math.max(0, maxY - minY).toFixed(3)),
    hasGeometry: true,
    exceedsSite,
  };
}

/**
 * Explicit user-triggered non-destructive site-boundary remediation.
 * Expands site.length / site.width (in site.units) so the authoritative site boundary encloses
 * all existing rooms, points, staircases, and configured floor footprints — WITHOUT moving,
 * scaling, or modifying any existing user room or electrical component!
 */
export function fitSiteToActualGeometry(project: ProjectData): {
  project: ProjectData;
  changed: boolean;
  prevLength: number;
  prevWidth: number;
  nextLength: number;
  nextWidth: number;
} {
  const { lengthM: siteL, widthM: siteW } = siteToMeters(project.site);
  const bounds = computeActualGeometryBounds(project);
  const floors = getProjectFloors(project);

  let reqMaxXM = Math.max(siteL, bounds.hasGeometry ? bounds.maxX : siteL);
  let reqMaxYM = Math.max(siteW, bounds.hasGeometry ? bounds.maxY : siteW);

  floors.forEach((fc) => {
    const fb = getFloorBoundaryMeters(project, fc.floor);
    if (fb.lengthM > reqMaxXM) reqMaxXM = fb.lengthM;
    if (fb.widthM > reqMaxYM) reqMaxYM = fb.widthM;
  });

  const units = project.site.units;
  const rawNextL = units === 'ft' ? reqMaxXM * M_TO_FT : reqMaxXM;
  const rawNextW = units === 'ft' ? reqMaxYM * M_TO_FT : reqMaxYM;

  // Round cleanly UP to nearest 0.5 ft (imperial) or 0.1 m (metric) so geometry fits strictly inside
  const step = units === 'ft' ? 0.5 : 0.1;
  const nextLength = Number((Math.ceil((rawNextL - 1e-6) / step) * step).toFixed(2));
  const nextWidth = Number((Math.ceil((rawNextW - 1e-6) / step) * step).toFixed(2));

  const finalLength = Math.max(project.site.length, nextLength);
  const finalWidth = Math.max(project.site.width, nextWidth);
  const changed =
    Math.abs(finalLength - project.site.length) > 1e-4 ||
    Math.abs(finalWidth - project.site.width) > 1e-4;

  if (!changed) {
    return {
      project,
      changed: false,
      prevLength: project.site.length,
      prevWidth: project.site.width,
      nextLength: project.site.length,
      nextWidth: project.site.width,
    };
  }

  return {
    project: {
      ...project,
      site: {
        ...project.site,
        length: finalLength,
        width: finalWidth,
      },
    },
    changed: true,
    prevLength: project.site.length,
    prevWidth: project.site.width,
    nextLength: finalLength,
    nextWidth: finalWidth,
  };
}

export function countElementsOnFloor(project: ProjectData, floorNum: number): number {
  const rooms = project.rooms.filter((r) => getItemFloor(r) === floorNum).length;
  const walls = project.customWalls.filter((w) => getItemFloor(w) === floorNum).length;
  const openings = project.openings.filter((o) => getItemFloor(o) === floorNum).length;
  const furniture = project.furniture.filter((f) => getItemFloor(f) === floorNum).length;
  const points = project.points.filter((p) => getItemFloor(p) === floorNum).length;
  const stairs = (project.staircases ?? []).filter(
    (s) => s.fromFloor === floorNum || s.toFloor === floorNum
  ).length;
  const wires = (project.wires ?? []).filter(
    (w) => w.floor === floorNum || w.fromFloor === floorNum || w.toFloor === floorNum
  ).length;
  return rooms + walls + openings + furniture + points + stairs + wires;
}

export function addFloorToProject(
  project: ProjectData,
  kind: 'upper' | 'basement' | 'terrace' = 'upper'
): { project: ProjectData; newFloor: number } {
  const existing = getProjectFloors(project);
  const { ceilingM } = siteToMeters(project.site);
  const slabM = project.site.slabThicknessM ?? DEFAULT_SLAB_THICKNESS_M;
  const step = Number((ceilingM + slabM).toFixed(2));

  let nextFloorNum: number;
  let elevationM: number;
  let name: string;
  let floorHeightM = Number(ceilingM.toFixed(2));

  if (kind === 'basement') {
    const minFloor = Math.min(...existing.map((f) => f.floor));
    const minElev = Math.min(...existing.map((f) => f.elevationM));
    nextFloorNum = minFloor > 0 ? 0 : minFloor - 1;
    elevationM = Number((minElev - step).toFixed(2));
    name = nextFloorNum === 0 ? 'Basement' : `Basement ${Math.abs(nextFloorNum) + 1}`;
  } else if (kind === 'terrace') {
    const maxFloor = Math.max(...existing.map((f) => f.floor));
    const highest = existing[existing.length - 1];
    nextFloorNum = maxFloor + 1;
    elevationM = Number(
      (highest.elevationM + (highest.kind === 'terrace' ? step : highest.floorHeightM + highest.slabThicknessM)).toFixed(2)
    );
    name = existing.some((f) => f.kind === 'terrace') ? `Terrace ${existing.filter((f) => f.kind === 'terrace').length + 1}` : 'Terrace';
    floorHeightM = 1.2;
  } else {
    // Insert above highest non-terrace floor (and shift any terrace up cleanly)
    const nonTerrace = existing.filter((f) => f.kind !== 'terrace');
    const highestNormal = nonTerrace[nonTerrace.length - 1] ?? existing[existing.length - 1];
    const maxFloor = Math.max(...existing.map((f) => f.floor));
    nextFloorNum = maxFloor + 1;
    elevationM = Number(
      (highestNormal.elevationM + highestNormal.floorHeightM + highestNormal.slabThicknessM).toFixed(2)
    );
    const upperIndex = nonTerrace.filter((f) => f.floor >= 1).length + 1;
    name = getDefaultFloorName(upperIndex, 'upper');
  }

  const created: FloorLevelConfig = {
    floor: nextFloorNum,
    name,
    kind,
    elevationM,
    floorHeightM,
    slabThicknessM: slabM,
    visible: true,
  };

  // If adding an upper floor below an existing terrace, lift the terrace elevation so it stays on top
  const updatedExisting =
    kind === 'upper'
      ? existing.map((f) =>
          f.kind === 'terrace' && f.elevationM <= elevationM + 0.05
            ? { ...f, elevationM: Number((f.elevationM + step).toFixed(2)) }
            : f
        )
      : existing;

  const nextFloors = [...updatedExisting, created].sort(
    (a, b) => a.elevationM - b.elevationM || a.floor - b.floor
  );

  return {
    newFloor: nextFloorNum,
    project: {
      ...project,
      buildingType:
        kind === 'basement' || kind === 'terrace' || nextFloors.length > 3
          ? 'custom'
          : nextFloors.length === 2
            ? 'duplex'
            : nextFloors.length === 3
              ? 'triplex'
              : project.buildingType ?? 'single',
      site: {
        ...project.site,
        floors: nextFloors.length,
      },
      floorConfigs: nextFloors,
    },
  };
}

export function duplicateFloorInProject(
  project: ProjectData,
  sourceFloor: number
): { project: ProjectData; newFloor: number } {
  const { project: withAdded, newFloor } = addFloorToProject(project, 'upper');
  const sourceCfg = getFloorConfig(project, sourceFloor);
  const ts = Date.now();

  const roomIdMap = new Map<string, string>();
  const clonedRooms = project.rooms
    .filter((r) => getItemFloor(r) === sourceFloor)
    .map((r, i) => {
      const id = `rm-f${newFloor}-${ts}-${i}`;
      roomIdMap.set(r.id, id);
      return { ...r, id, floor: newFloor };
    });

  const clonedWalls = project.customWalls
    .filter((w) => getItemFloor(w) === sourceFloor)
    .map((w, i) => ({ ...w, id: `cw-f${newFloor}-${ts}-${i}`, floor: newFloor }));

  const clonedOpenings = project.openings
    .filter((o) => getItemFloor(o) === sourceFloor)
    .map((o, i) => ({ ...o, id: `op-f${newFloor}-${ts}-${i}`, floor: newFloor }));

  const clonedDims = (project.dimensions ?? [])
    .filter((d) => getItemFloor(d) === sourceFloor)
    .map((d, i) => ({ ...d, id: `dim-f${newFloor}-${ts}-${i}`, floor: newFloor }));

  const clonedFurniture = project.furniture
    .filter((f) => getItemFloor(f) === sourceFloor)
    .map((f, i) => ({
      ...f,
      id: `fn-f${newFloor}-${ts}-${i}`,
      floor: newFloor,
      roomId: roomIdMap.get(f.roomId) ?? f.roomId,
    }));

  const pointIdMap = new Map<string, string>();
  const clonedPoints = project.points
    .filter(
      (p) =>
        getItemFloor(p) === sourceFloor &&
        p.itemType !== 'distribution_board' &&
        p.itemType !== 'earthing_point'
    )
    .map((p, i) => {
      const id = `pt-f${newFloor}-${ts}-${i}`;
      pointIdMap.set(p.id, id);
      return {
        ...p,
        id,
        floor: newFloor,
        roomId: roomIdMap.get(p.roomId) ?? p.roomId,
      };
    });

  // Clone same-floor electrical wires preserving source/destination point mapping & cable pricing/GST
  let nextWireSeq = getNextWireSequence(project.wires ?? []);
  const clonedWires: ElectricalWire[] = (project.wires ?? [])
    .filter((w) => w.fromFloor === sourceFloor && w.toFloor === sourceFloor && !w.isInterFloor)
    .map((w, i) => {
      const mappedFrom = pointIdMap.get(w.fromPointId);
      const mappedTo = pointIdMap.get(w.toPointId);
      if (!mappedFrom || !mappedTo) return null;
      const codeNum = nextWireSeq;
      nextWireSeq += 1;
      return {
        ...w,
        id: `wire-f${newFloor}-${ts}-${i}`,
        code: `W-${String(codeNum).padStart(2, '0')}`,
        floor: newFloor,
        fromFloor: newFloor,
        toFloor: newFloor,
        fromPointId: mappedFrom,
        toPointId: mappedTo,
        waypoints: w.waypoints.map((wp) => ({ ...wp })),
      };
    })
    .filter((w): w is ElectricalWire => w !== null);

  const nextFloors = (withAdded.floorConfigs ?? []).map((fc) =>
    fc.floor === newFloor
      ? {
          ...fc,
          name: `${sourceCfg.name} (Copy)`,
          floorHeightM: sourceCfg.floorHeightM,
          slabThicknessM: sourceCfg.slabThicknessM,
          ...(sourceCfg.lengthM !== undefined ? { lengthM: sourceCfg.lengthM } : {}),
          ...(sourceCfg.widthM !== undefined ? { widthM: sourceCfg.widthM } : {}),
        }
      : fc
  );

  return {
    newFloor,
    project: {
      ...withAdded,
      floorConfigs: nextFloors,
      rooms: [...withAdded.rooms, ...clonedRooms],
      customWalls: [...withAdded.customWalls, ...clonedWalls],
      openings: [...withAdded.openings, ...clonedOpenings],
      dimensions: [...(withAdded.dimensions ?? []), ...clonedDims],
      furniture: [...withAdded.furniture, ...clonedFurniture],
      points: [...withAdded.points, ...clonedPoints],
      wires: [...(withAdded.wires ?? []), ...clonedWires],
    },
  };
}

export function removeFloorFromProject(
  project: ProjectData,
  targetFloor: number
): { project: ProjectData; fallbackFloor: number } | null {
  const existing = getProjectFloors(project);
  if (existing.length <= 1) return null;

  const remaining = existing.filter((f) => f.floor !== targetFloor);
  if (remaining.length === existing.length) return null;

  const fallbackFloor =
    remaining.find((f) => f.floor === 1)?.floor ?? remaining[0].floor;

  const removedPointIds = new Set(
    project.points.filter((p) => getItemFloor(p) === targetFloor).map((p) => p.id)
  );

  return {
    fallbackFloor,
    project: {
      ...project,
      site: {
        ...project.site,
        floors: remaining.length,
      },
      floorConfigs: remaining,
      rooms: project.rooms.filter((r) => getItemFloor(r) !== targetFloor),
      customWalls: project.customWalls.filter((w) => getItemFloor(w) !== targetFloor),
      openings: project.openings.filter((o) => getItemFloor(o) !== targetFloor),
      dimensions: (project.dimensions ?? []).filter((d) => getItemFloor(d) !== targetFloor),
      furniture: project.furniture.filter((f) => getItemFloor(f) !== targetFloor),
      points: project.points.filter((p) => getItemFloor(p) !== targetFloor),
      staircases: (project.staircases ?? []).filter(
        (s) => s.fromFloor !== targetFloor && s.toFloor !== targetFloor
      ),
      wires: (project.wires ?? []).filter(
        (w) =>
          w.floor !== targetFloor &&
          w.fromFloor !== targetFloor &&
          w.toFloor !== targetFloor &&
          !removedPointIds.has(w.fromPointId) &&
          !removedPointIds.has(w.toPointId)
      ),
    },
  };
}

export function updateFloorConfigInProject(
  project: ProjectData,
  targetFloor: number,
  patch: Partial<Omit<FloorLevelConfig, 'floor'>>
): ProjectData {
  const existing = getProjectFloors(project);
  const updated = existing
    .map((f) => (f.floor === targetFloor ? { ...f, ...patch } : f))
    .sort((a, b) => a.elevationM - b.elevationM || a.floor - b.floor);

  return {
    ...project,
    floorConfigs: updated,
    site: {
      ...project.site,
      floors: updated.length,
    },
  };
}

/**
 * Safely switches building type (Single/Duplex/Triplex/Custom) by adding any missing default floors
 * without deleting existing user floors or design elements.
 */
export function applyBuildingTypeSafely(
  project: ProjectData,
  nextType: BuildingType
): ProjectData {
  const existing = getProjectFloors(project);
  const { ceilingM } = siteToMeters(project.site);
  const slabM = project.site.slabThicknessM ?? DEFAULT_SLAB_THICKNESS_M;
  const step = Number((ceilingM + slabM).toFixed(2));

  const targetFloors =
    nextType === 'single' ? [1] : nextType === 'duplex' ? [1, 2] : nextType === 'triplex' ? [1, 2, 3] : [1, 2];

  const byNum = new Map<number, FloorLevelConfig>(existing.map((f) => [f.floor, f]));
  for (const fl of targetFloors) {
    if (!byNum.has(fl)) {
      byNum.set(fl, {
        floor: fl,
        name: getDefaultFloorName(fl, fl === 1 ? 'ground' : 'upper'),
        kind: fl === 1 ? 'ground' : 'upper',
        elevationM: Number(((fl - 1) * step).toFixed(2)),
        floorHeightM: Number(ceilingM.toFixed(2)),
        slabThicknessM: slabM,
        visible: true,
      });
    }
  }

  const nextList = Array.from(byNum.values()).sort(
    (a, b) => a.elevationM - b.elevationM || a.floor - b.floor
  );

  return {
    ...project,
    buildingType: nextType,
    floorConfigs: nextList,
    site: {
      ...project.site,
      floors: nextList.length,
    },
  };
}

/**
 * Safely adjusts the project's storey count from Site Parameters without ever orphaning
 * rooms, electrical points, walls, openings, staircases, or wires on higher floors.
 */
export function setProjectFloorCountSafely(
  project: ProjectData,
  requestedFloors: number
): { project: ProjectData; blockedReason?: string } {
  const targetCount = Math.max(1, Math.min(8, Math.round(requestedFloors || 1)));
  let working = project;
  let current = getProjectFloors(working);

  if (targetCount === current.length) {
    return {
      project: {
        ...working,
        floorConfigs: current,
        site: { ...working.site, floors: current.length },
      },
    };
  }

  if (targetCount > current.length) {
    while (current.length < targetCount) {
      const added = addFloorToProject(working, 'upper');
      working = added.project;
      current = getProjectFloors(working);
    }
    return { project: working };
  }

  // Decreasing floors: check top-most floors for existing placed elements first
  const sortedAsc = [...current].sort((a, b) => a.elevationM - b.elevationM || a.floor - b.floor);
  const floorsToRemove = sortedAsc.slice(targetCount);
  const nonEmpty = floorsToRemove.filter((fl) => countElementsOnFloor(working, fl.floor) > 0);
  if (nonEmpty.length > 0) {
    const names = nonEmpty.map((f) => `${f.name} (${countElementsOnFloor(working, f.floor)} items)`).join(', ');
    return {
      project,
      blockedReason: `Cannot reduce floors while elements exist on ${names}. Remove or relocate those floor items in Floor Manager first.`,
    };
  }

  for (let i = floorsToRemove.length - 1; i >= 0; i--) {
    const res = removeFloorFromProject(working, floorsToRemove[i].floor);
    if (res) {
      working = res.project;
    }
  }
  const finalFloors = getProjectFloors(working);
  return {
    project: {
      ...working,
      buildingType:
        finalFloors.some((f) => f.kind === 'basement' || f.kind === 'terrace') || finalFloors.length > 3
          ? 'custom'
          : finalFloors.length === 1
            ? 'single'
            : finalFloors.length === 2
              ? 'duplex'
              : 'triplex',
      floorConfigs: finalFloors,
      site: { ...working.site, floors: finalFloors.length },
    },
  };
}

/**
 * Backward-compatible non-destructive migration for older saved projects loaded from storage/import.
 * Ensures floorConfigs exists and stays synchronized with site.floors.
 * If legacy projects lacked floorConfigs (or had mismatched site.floors) while having valid placed
 * elements on higher floors, expands floorConfigs safely so zero elements are lost or orphaned.
 * Never mutates user-entered site dimensions, rooms, or electrical point coordinates.
 */
export function migrateProjectFloorSchema(project: ProjectData): ProjectData {
  const { ceilingM } = siteToMeters(project.site);
  const slabM = project.site.slabThicknessM ?? DEFAULT_SLAB_THICKNESS_M;
  const step = Number((ceilingM + slabM).toFixed(2));

  // If project already has explicit floorConfigs, preserve it and ensure site.floors matches its length
  if (Array.isArray(project.floorConfigs) && project.floorConfigs.length > 0) {
    const sorted = [...project.floorConfigs].sort(
      (a, b) => a.elevationM - b.elevationM || a.floor - b.floor
    );
    if (project.site.floors !== sorted.length) {
      return {
        ...project,
        floorConfigs: sorted,
        site: {
          ...project.site,
          floors: sorted.length,
        },
      };
    }
    return project;
  }

  // Legacy project without floorConfigs: inspect both site.floors and any referenced floors on items
  const referencedFloors = new Set<number>([1]);
  const declaredCount = Math.max(1, Math.min(8, Math.round(project.site.floors || 1)));
  for (let f = 1; f <= declaredCount; f++) referencedFloors.add(f);

  const collectFloor = (f?: number) => {
    if (typeof f === 'number' && Number.isFinite(f) && f >= -2 && f <= 10) {
      referencedFloors.add(Math.floor(f));
    }
  };
  (project.rooms ?? []).forEach((r) => collectFloor(r.floor));
  (project.customWalls ?? []).forEach((w) => collectFloor(w.floor));
  (project.openings ?? []).forEach((o) => collectFloor(o.floor));
  (project.dimensions ?? []).forEach((d) => collectFloor(d.floor));
  (project.furniture ?? []).forEach((f) => collectFloor(f.floor));
  (project.points ?? []).forEach((p) => collectFloor(p.floor));
  (project.staircases ?? []).forEach((s) => {
    collectFloor(s.fromFloor);
    collectFloor(s.toFloor);
  });
  (project.wires ?? []).forEach((w) => {
    collectFloor(w.floor);
    collectFloor(w.fromFloor);
    collectFloor(w.toFloor);
  });

  const sortedNums = Array.from(referencedFloors).sort((a, b) => a - b);
  const configs: FloorLevelConfig[] = sortedNums.map((fl) => ({
    floor: fl,
    name: getDefaultFloorName(fl, fl === 0 ? 'basement' : fl === 1 ? 'ground' : 'upper'),
    kind: fl <= 0 ? 'basement' : fl === 1 ? 'ground' : 'upper',
    elevationM: Number(((fl - 1) * step).toFixed(2)),
    floorHeightM: Number(ceilingM.toFixed(2)),
    slabThicknessM: slabM,
    visible: true,
  }));

  return {
    ...project,
    buildingType:
      project.buildingType ??
      (configs.some((f) => f.kind === 'basement' || f.kind === 'terrace') || configs.length > 3
        ? 'custom'
        : configs.length === 1
          ? 'single'
          : configs.length === 2
            ? 'duplex'
            : 'triplex'),
    floorConfigs: configs,
    site: {
      ...project.site,
      floors: configs.length,
    },
  };
}

// ============================================================
// STAIRCASE GEOMETRY & HELPERS
// ============================================================

export function computeStaircaseFootprint(stair: StaircaseItem): {
  footprintW: number;
  footprintD: number;
  flightRun: number;
} {
  const steps = Math.max(4, Math.round(stair.steps));
  const tread = Math.max(0.18, stair.treadDepth);
  const w = Math.max(0.75, stair.width);

  if (stair.type === 'straight') {
    const run = Number((steps * tread).toFixed(2));
    return { footprintW: run, footprintD: w, flightRun: run };
  }
  if (stair.type === 'l-shaped') {
    const firstSteps = Math.floor(steps / 2);
    const secondSteps = steps - firstSteps;
    const lw = Math.max(w, stair.landingWidth);
    const ld = Math.max(w, stair.landingDepth);
    return {
      footprintW: Number((firstSteps * tread + lw).toFixed(2)),
      footprintD: Number((ld + secondSteps * tread).toFixed(2)),
      flightRun: Number((firstSteps * tread).toFixed(2)),
    };
  }
  if (stair.type === 'u-shaped') {
    const halfSteps = Math.ceil(steps / 2);
    const ld = Math.max(w, stair.landingDepth);
    const wellGap = 0.16;
    return {
      footprintW: Number((halfSteps * tread + ld).toFixed(2)),
      footprintD: Number((w * 2 + wellGap).toFixed(2)),
      flightRun: Number((halfSteps * tread).toFixed(2)),
    };
  }
  // spiral
  const diameter = Number(Math.max(1.4, w * 2 + 0.25).toFixed(2));
  return { footprintW: diameter, footprintD: diameter, flightRun: diameter };
}

export function createDefaultStaircase(
  project: ProjectData,
  fromFloor: number,
  x: number,
  y: number,
  type: StaircaseType = 'straight'
): StaircaseItem {
  const floors = getProjectFloors(project);
  const fromIdx = floors.findIndex((f) => f.floor === fromFloor);
  const nextUpper = fromIdx >= 0 && fromIdx + 1 < floors.length ? floors[fromIdx + 1] : null;
  const toFloor = nextUpper ? nextUpper.floor : fromFloor + 1;

  const fromElev = getFloorElevationM(project, fromFloor);
  const toElev = nextUpper
    ? nextUpper.elevationM
    : fromElev + siteToMeters(project.site).ceilingM + DEFAULT_SLAB_THICKNESS_M;
  const totalRise = Math.max(2.0, Math.abs(toElev - fromElev));
  const targetRiser = 0.175;
  const steps = Math.max(8, Math.min(28, Math.round(totalRise / targetRiser)));
  const riserHeight = Number((totalRise / steps).toFixed(3));
  const count = (project.staircases ?? []).length + 1;

  return {
    id: `st-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: `Staircase ${count}`,
    type,
    fromFloor,
    toFloor,
    x: Number(x.toFixed(2)),
    y: Number(y.toFixed(2)),
    rotation: 0,
    width: 1.05,
    riserHeight,
    treadDepth: 0.27,
    steps,
    landingWidth: 1.1,
    landingDepth: 1.1,
  };
}

// ============================================================
// INTERACTIVE ELECTRICAL WIRING ENGINE
// ============================================================

export interface WireCompatibilityResult {
  compatible: boolean;
  warning?: string;
  reason?: string;
}

/**
 * Checks whether two electrical terminals can be connected with the chosen wire category.
 * Prevents self-loops, accidental inter-floor wiring unless permitted, and invalid terminal mismatches.
 */
export function checkTerminalCompatibility(
  fromPt: ElectricalPoint,
  toPt: ElectricalPoint,
  category: WireCategory,
  allowInterFloor = false
): WireCompatibilityResult {
  if (fromPt.id === toPt.id) {
    return {
      compatible: false,
      reason: 'Cannot connect an electrical component to itself.',
    };
  }

  const fromFloor = getItemFloor(fromPt);
  const toFloor = getItemFloor(toPt);
  if (fromFloor !== toFloor && !allowInterFloor) {
    return {
      compatible: false,
      reason: `Endpoints are on different floors (${fromFloor} vs ${toFloor}). Enable Inter-Floor Riser mode to connect across levels.`,
    };
  }

  // Communication cables should not connect directly to high-power appliances/geysers/ACs
  const highPowerTypes = new Set(['split_ac', 'geyser', 'refrigerator', 'socket_16a', 'appliance']);
  if (
    category === 'communication' &&
    (highPowerTypes.has(fromPt.itemType) || highPowerTypes.has(toPt.itemType))
  ) {
    return {
      compatible: false,
      reason: 'Incompatible terminals: Communication/Data wiring cannot terminate directly on high-power 16A/appliance terminals.',
    };
  }

  // Control wiring typically links switches/switchboards to fixtures or fans
  if (
    category === 'control' &&
    highPowerTypes.has(fromPt.itemType) &&
    highPowerTypes.has(toPt.itemType)
  ) {
    return {
      compatible: true,
      warning: 'Control wire between two heavy power loads — verify relay/contactor isolation.',
    };
  }

  return { compatible: true };
}

export function isDuplicateWireConnection(
  wires: ElectricalWire[],
  fromPointId: string,
  toPointId: string,
  category: WireCategory
): boolean {
  return wires.some(
    (w) =>
      w.category === category &&
      ((w.fromPointId === fromPointId && w.toPointId === toPointId) ||
        (w.fromPointId === toPointId && w.toPointId === fromPointId))
  );
}

export function generateAutoRouteWaypoints(
  fromPt: { x: number; y: number },
  toPt: { x: number; y: number },
  mode: 'horizontal-first' | 'vertical-first' = 'horizontal-first'
): WireWaypoint[] {
  const dx = Math.abs(toPt.x - fromPt.x);
  const dy = Math.abs(toPt.y - fromPt.y);
  if (dx < 0.12 || dy < 0.12) return [];
  if (mode === 'horizontal-first') {
    return [{ x: Number(toPt.x.toFixed(2)), y: Number(fromPt.y.toFixed(2)) }];
  }
  return [{ x: Number(fromPt.x.toFixed(2)), y: Number(toPt.y.toFixed(2)) }];
}

/**
 * Counts how many room interiors a horizontal or vertical segment strictly passes through.
 * Segments hugging wall borders (within 0.28m of a room edge) are treated as wall-aligned (0 crossings).
 */
function countRoomInteriorCrossings(
  a: { x: number; y: number },
  b: { x: number; y: number },
  rooms: Array<{ x: number; y: number; width: number; height: number }>
): number {
  let crossings = 0;
  const margin = 0.26;
  const minX = Math.min(a.x, b.x);
  const maxX = Math.max(a.x, b.x);
  const minY = Math.min(a.y, b.y);
  const maxY = Math.max(a.y, b.y);

  for (const r of rooms) {
    if (r.width <= margin * 2.2 || r.height <= margin * 2.2) continue;
    const ix1 = r.x + margin;
    const ix2 = r.x + r.width - margin;
    const iy1 = r.y + margin;
    const iy2 = r.y + r.height - margin;

    if (Math.abs(a.y - b.y) < 0.05) {
      // Horizontal segment
      if (a.y > iy1 && a.y < iy2 && maxX > ix1 && minX < ix2) {
        crossings += 1;
      }
    } else if (Math.abs(a.x - b.x) < 0.05) {
      // Vertical segment
      if (a.x > ix1 && a.x < ix2 && maxY > iy1 && minY < iy2) {
        crossings += 1;
      }
    } else {
      // Diagonal fallback check at midpoint
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      if (mx > ix1 && mx < ix2 && my > iy1 && my < iy2) {
        crossings += 1;
      }
    }
  }
  return crossings;
}

/**
 * Generates an orthogonal wall-hugging, obstacle-aware route that prefers perimeter / corridor
 * and room-wall tracks instead of cutting across room interiors.
 */
export function generateWallAlignedWaypoints(
  fromPt: { x: number; y: number },
  toPt: { x: number; y: number },
  rooms: Array<{ x: number; y: number; width: number; height: number }>,
  lengthM: number,
  widthM: number
): WireWaypoint[] {
  const dx = Math.abs(toPt.x - fromPt.x);
  const dy = Math.abs(toPt.y - fromPt.y);
  if (dx < 0.15 && dy < 0.15) return [];

  const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));
  const maxXBound = Math.max(0.4, lengthM - 0.22);
  const maxYBound = Math.max(0.4, widthM - 0.22);
  const candidateYSet = new Set<number>([
    Number(clamp(fromPt.y, 0.22, maxYBound).toFixed(2)),
    Number(clamp(toPt.y, 0.22, maxYBound).toFixed(2)),
    0.25,
    Number(clamp(widthM - 0.25, 0.25, maxYBound).toFixed(2)),
  ]);
  const candidateXSet = new Set<number>([
    Number(clamp(fromPt.x, 0.22, maxXBound).toFixed(2)),
    Number(clamp(toPt.x, 0.22, maxXBound).toFixed(2)),
    0.25,
    Number(clamp(lengthM - 0.25, 0.25, maxXBound).toFixed(2)),
  ]);

  rooms.forEach((r) => {
    candidateYSet.add(Number(clamp(r.y + 0.18, 0.22, maxYBound).toFixed(2)));
    candidateYSet.add(Number(clamp(r.y + r.height - 0.18, 0.22, maxYBound).toFixed(2)));
    candidateXSet.add(Number(clamp(r.x + 0.18, 0.22, maxXBound).toFixed(2)));
    candidateXSet.add(Number(clamp(r.x + r.width - 0.18, 0.22, maxXBound).toFixed(2)));
  });

  const cleanWaypoints = (wps: WireWaypoint[]): WireWaypoint[] => {
    const out: WireWaypoint[] = [];
    for (const wp of wps) {
      if (Math.hypot(wp.x - fromPt.x, wp.y - fromPt.y) <= 0.1) continue;
      if (Math.hypot(wp.x - toPt.x, wp.y - toPt.y) <= 0.1) continue;
      const prev = out[out.length - 1];
      if (prev && Math.hypot(wp.x - prev.x, wp.y - prev.y) <= 0.1) continue;
      out.push(wp);
    }
    return out;
  };

  const scorePath = (wps: WireWaypoint[]): number => {
    const pts = [fromPt, ...wps, toPt];
    let len = 0;
    let crossings = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      len += Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
      crossings += countRoomInteriorCrossings(pts[i], pts[i + 1], rooms);
    }
    // Strongly prefer fewer room-interior crossings, then shorter geometric path, then fewer bends
    return crossings * 8.5 + len + wps.length * 0.12;
  };

  const candidates: WireWaypoint[][] = [
    cleanWaypoints([{ x: Number(toPt.x.toFixed(2)), y: Number(fromPt.y.toFixed(2)) }]),
    cleanWaypoints([{ x: Number(fromPt.x.toFixed(2)), y: Number(toPt.y.toFixed(2)) }]),
  ];

  candidateYSet.forEach((cy) => {
    candidates.push(
      cleanWaypoints([
        { x: Number(fromPt.x.toFixed(2)), y: cy },
        { x: Number(toPt.x.toFixed(2)), y: cy },
      ])
    );
  });
  candidateXSet.forEach((cx) => {
    candidates.push(
      cleanWaypoints([
        { x: cx, y: Number(fromPt.y.toFixed(2)) },
        { x: cx, y: Number(toPt.y.toFixed(2)) },
      ])
    );
  });

  let best = candidates[0];
  let bestScore = scorePath(best);
  for (let i = 1; i < candidates.length; i++) {
    const sc = scorePath(candidates[i]);
    if (sc < bestScore) {
      bestScore = sc;
      best = candidates[i];
    }
  }
  return best;
}

export function validateWireRoutePath(
  fromPt: ElectricalPoint | undefined,
  toPt: ElectricalPoint | undefined,
  waypoints: WireWaypoint[],
  project: ProjectData
): { valid: boolean; reason?: string; lengthM: number } {
  if (!fromPt || !toPt) {
    return { valid: false, reason: 'Source or destination electrical point does not exist.', lengthM: 0 };
  }
  if (fromPt.id === toPt.id) {
    return { valid: false, reason: 'Cable source and destination cannot be the same component.', lengthM: 0 };
  }
  for (const wp of waypoints) {
    if (!Number.isFinite(wp.x) || !Number.isFinite(wp.y)) {
      return { valid: false, reason: 'Cable route contains invalid waypoint coordinates.', lengthM: 0 };
    }
  }

  const tempWire: ElectricalWire = {
    id: 'tmp',
    code: 'TMP',
    floor: getItemFloor(fromPt),
    fromPointId: fromPt.id,
    toPointId: toPt.id,
    fromFloor: getItemFloor(fromPt),
    toFloor: getItemFloor(toPt),
    isInterFloor: getItemFloor(fromPt) !== getItemFloor(toPt),
    waypoints,
    circuit: fromPt.circuit || toPt.circuit,
    category: 'phase',
    wireType: 'PVC Insulated Copper (FRLS)',
    cableMaterial: 'Copper',
    cableSizeSqMm: null,
    cores: 1,
    phaseDesignation: 'L1 (R)',
    color: '#EF4444',
    lineThickness: 2,
    lineStyle: 'solid',
    status: 'connected',
  };
  const lengthM = computeWireLengthMeters(tempWire, project);
  const planDist = Math.hypot(toPt.x - fromPt.x, toPt.y - fromPt.y);
  if (lengthM <= 0.05 || (planDist < 0.02 && waypoints.length === 0 && getItemFloor(fromPt) === getItemFloor(toPt))) {
    return {
      valid: false,
      reason: 'Cable route length is zero or degenerate. Place distinct points or routing waypoints.',
      lengthM: 0,
    };
  }
  return { valid: true, lengthM };
}

/**
 * Computes the next non-colliding W-XX wire sequence number even after wires are deleted.
 */
export function getNextWireSequence(wires: ElectricalWire[]): number {
  let maxNum = 0;
  for (const w of wires) {
    const m = /^W-(\d+)$/i.exec(w.code?.trim() ?? '');
    if (m) {
      const parsed = Number(m[1]);
      if (Number.isFinite(parsed) && parsed > maxNum) {
        maxNum = parsed;
      }
    }
  }
  return Math.max(maxNum, wires.length) + 1;
}

/**
 * Extracts all linked cable product metadata, pricing, and GST fields from a CircuitCableConfig
 * without fabricating missing values.
 */
export function buildCircuitCableWireFields(
  cfg?: Partial<{
    productId?: string;
    manufacturer?: string;
    brand?: string;
    productName?: string;
    productCategory?: string;
    modelNumber?: string;
    specification?: string;
    unit?: string;
    unitPricePerM?: number | null;
    mrpPerM?: number | null;
    discountPercent?: number | null;
    gstPercent?: number | null;
    variantSku?: string;
    variantLabel?: string;
    priceCapturedAt?: string;
    datasheetUrl?: string;
  }>
): Partial<ElectricalWire> {
  if (!cfg || !cfg.productId) return {};
  return {
    productId: cfg.productId,
    manufacturer: cfg.manufacturer,
    brand: cfg.brand,
    productName: cfg.productName,
    productCategory: cfg.productCategory,
    modelNumber: cfg.modelNumber,
    specification: cfg.specification,
    unit: cfg.unit,
    unitPricePerM: cfg.unitPricePerM ?? null,
    mrpPerM: cfg.mrpPerM ?? null,
    discountPercent: cfg.discountPercent ?? null,
    gstPercent: cfg.gstPercent ?? null,
    ...(cfg.variantSku ? { variantSku: cfg.variantSku } : {}),
    ...(cfg.variantLabel ? { variantLabel: cfg.variantLabel } : {}),
    ...(cfg.priceCapturedAt ? { priceCapturedAt: cfg.priceCapturedAt } : {}),
    ...(cfg.datasheetUrl ? { datasheetUrl: cfg.datasheetUrl } : {}),
  };
}

export function createElectricalWire(options: {
  project: ProjectData;
  fromPoint: ElectricalPoint;
  toPoint: ElectricalPoint;
  waypoints?: WireWaypoint[];
  routingMode?: WireRoutingMode;
  category?: WireCategory;
  circuit?: CircuitId | '';
  wireType?: string;
  cores?: number;
  phaseDesignation?: PhaseDesignation;
  cableMaterial?: CableMaterial;
  cableSizeSqMm?: number | null;
  productId?: string;
  manufacturer?: string;
  brand?: string;
  productName?: string;
  productCategory?: string;
  modelNumber?: string;
  specification?: string;
  unitPricePerM?: number | null;
  gstPercent?: number | null;
}): ElectricalWire {
  const cfg = getWiringConfig(options.project);
  const category = options.category ?? 'phase';
  const catDefaults = WIRE_CATEGORY_DEFAULTS[category];
  const fromFloor = getItemFloor(options.fromPoint);
  const toFloor = getItemFloor(options.toPoint);
  const existing = options.project.wires ?? [];
  const nextIdx = getNextWireSequence(existing);

  return {
    id: `wire-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    code: `W-${String(nextIdx).padStart(2, '0')}`,
    floor: fromFloor,
    fromPointId: options.fromPoint.id,
    toPointId: options.toPoint.id,
    fromFloor,
    toFloor,
    isInterFloor: fromFloor !== toFloor,
    waypoints: (options.waypoints ?? []).map((wp) => ({
      x: Number(wp.x.toFixed(2)),
      y: Number(wp.y.toFixed(2)),
      ...(typeof wp.z === 'number' && Number.isFinite(wp.z)
        ? { z: Number(Math.max(0.05, wp.z).toFixed(2)) }
        : {}),
    })),
    routingMode: options.routingMode ?? 'orthogonal',
    circuit: options.circuit !== undefined ? options.circuit : options.fromPoint.circuit,
    category,
    wireType: options.wireType?.trim() || catDefaults.wireType,
    cableMaterial: options.cableMaterial ?? 'Copper',
    cableSizeSqMm: options.cableSizeSqMm !== undefined ? options.cableSizeSqMm : null,
    cores: options.cores ?? catDefaults.cores,
    phaseDesignation: options.phaseDesignation ?? catDefaults.phaseDesignation,
    color: WIRE_STANDARD_COLORS[cfg.standard][category],
    lineThickness: catDefaults.lineThickness,
    lineStyle: catDefaults.lineStyle,
    status: 'connected',
    ...(options.productId ? { productId: options.productId } : {}),
    ...(options.manufacturer ? { manufacturer: options.manufacturer } : {}),
    ...(options.brand ? { brand: options.brand } : {}),
    ...(options.productName ? { productName: options.productName } : {}),
    ...(options.productCategory ? { productCategory: options.productCategory } : {}),
    ...(options.modelNumber ? { modelNumber: options.modelNumber } : {}),
    ...(options.specification ? { specification: options.specification } : {}),
    ...(options.unitPricePerM !== undefined ? { unitPricePerM: options.unitPricePerM } : {}),
    ...(options.gstPercent !== undefined ? { gstPercent: options.gstPercent } : {}),
    assumptionNote:
      options.cableSizeSqMm === undefined || options.cableSizeSqMm === null
        ? 'Cable cross-section not yet specified — select sq.mm based on circuit breaker & load calculation.'
        : undefined,
  };
}

const isControlOrJunctionHub = (pt: ElectricalPoint): boolean =>
  pt.itemType === 'switchboard' ||
  pt.itemType === 'switch' ||
  /switchboard|switch\s*box|junction/i.test(pt.name || '');

const isDedicatedDirectFromDbLoad = (pt: ElectricalPoint): boolean =>
  pt.itemType === 'split_ac' || pt.itemType === 'geyser';

/**
 * Generates real, editable obstacle-aware orthogonal 3-conductor cable runs:
 *   - Phase (L) – Red
 *   - Neutral (N) – Blue
 *   - Earth/Ground (E) – Green
 *
 * Routes all three conductors separately and continuously along actual electrical pathways
 * following real circuit topology:
 *   EP-1 -> DB-1 (main earthing)
 *   DB-1 -> Switchboards / Switches / Junction Boxes (circuit feed)
 *   Switchboards / Junction Boxes -> Connected Loads (lights, fans, sockets, etc.)
 *   DB-1 -> Dedicated Heavy Loads (ACs, geysers, or circuits without local switchboards)
 *
 * Preserves all existing user-routed cables untouched, completes any missing L/N/E conductors,
 * and never creates duplicate connections.
 */
export function autoRouteUnwiredCables(project: ProjectData): {
  nextWires: ElectricalWire[];
  addedCount: number;
  skippedCount: number;
} {
  const existing = [...(project.wires ?? [])];
  const dbPt = project.points.find((p) => p.itemType === 'distribution_board');
  const epPt = project.points.find((p) => p.itemType === 'earthing_point');
  if (!dbPt) {
    return { nextWires: existing, addedCount: 0, skippedCount: 0 };
  }

  let addedCount = 0;
  let skippedCount = 0;
  const workingWires = [...existing];
  const wiringCfg = getWiringConfig(project);

  const connectedByCategory: Record<'phase' | 'neutral' | 'earth', Set<string>> = {
    phase: new Set<string>(),
    neutral: new Set<string>(),
    earth: new Set<string>(),
  };

  const registerWireConnectivity = (wire: Pick<ElectricalWire, 'category' | 'fromPointId' | 'toPointId'>) => {
    if (wire.category === 'phase' || wire.category === 'neutral' || wire.category === 'earth') {
      connectedByCategory[wire.category].add(wire.fromPointId);
      connectedByCategory[wire.category].add(wire.toPointId);
    }
  };
  workingWires.forEach(registerWireConnectivity);

  const pushWire = (
    fromPt: ElectricalPoint,
    toPt: ElectricalPoint,
    category: WireCategory,
    circuit: CircuitId | '',
    sizeSqMm: number | null,
    material: CableMaterial
  ) => {
    if (fromPt.id === toPt.id) return;
    if (isDuplicateWireConnection(workingWires, fromPt.id, toPt.id, category)) {
      skippedCount += 1;
      return;
    }
    const floorRooms = project.rooms.filter((r) => getItemFloor(r) === getItemFloor(toPt));
    const flBounds = getFloorBoundaryMeters(project, getItemFloor(toPt));
    const waypoints = generateWallAlignedWaypoints(
      fromPt,
      toPt,
      floorRooms,
      flBounds.lengthM,
      flBounds.widthM
    );
    const check = validateWireRoutePath(fromPt, toPt, waypoints, project);
    if (!check.valid) {
      skippedCount += 1;
      return;
    }
    const catDefaults = WIRE_CATEGORY_DEFAULTS[category];
    const fromFloor = getItemFloor(fromPt);
    const toFloor = getItemFloor(toPt);
    const seq = getNextWireSequence(workingWires);
    const cktCfg = circuit ? project.circuitCableConfigs?.[circuit] : undefined;
    const servedFloor =
      fromPt.itemType === 'distribution_board' || fromPt.itemType === 'earthing_point'
        ? toFloor
        : fromFloor;
    const created: ElectricalWire = {
      id: `wire-auto-${Date.now()}-${seq}-${Math.random().toString(36).slice(2, 5)}`,
      code: `W-${String(seq).padStart(2, '0')}`,
      floor: servedFloor,
      fromPointId: fromPt.id,
      toPointId: toPt.id,
      fromFloor,
      toFloor,
      isInterFloor: fromFloor !== toFloor,
      waypoints,
      circuit,
      category,
      wireType: catDefaults.wireType,
      cableMaterial: material,
      cableSizeSqMm: sizeSqMm,
      cores: catDefaults.cores,
      phaseDesignation: catDefaults.phaseDesignation,
      color: WIRE_STANDARD_COLORS[wiringCfg.standard][category],
      lineThickness: catDefaults.lineThickness,
      lineStyle: catDefaults.lineStyle,
      status: 'connected',
      ...buildCircuitCableWireFields(cktCfg),
    };
    workingWires.push(created);
    registerWireConnectivity(created);
    addedCount += 1;
  };

  const pushThreeConductors = (
    fromPt: ElectricalPoint,
    toPt: ElectricalPoint,
    circuit: CircuitId | '',
    phaseSizeSqMm: number,
    earthSizeSqMm: number,
    material: CableMaterial
  ) => {
    if (!connectedByCategory.phase.has(toPt.id) || !isDuplicateWireConnection(workingWires, fromPt.id, toPt.id, 'phase')) {
      if (!connectedByCategory.phase.has(toPt.id)) {
        pushWire(fromPt, toPt, 'phase', circuit, phaseSizeSqMm, material);
      }
    }
    if (!connectedByCategory.neutral.has(toPt.id)) {
      pushWire(fromPt, toPt, 'neutral', circuit, phaseSizeSqMm, material);
    }
    if (!connectedByCategory.earth.has(toPt.id)) {
      pushWire(fromPt, toPt, 'earth', circuit, earthSizeSqMm, material);
    }
  };

  const needsAnyConductor = (pt: ElectricalPoint): boolean =>
    !connectedByCategory.phase.has(pt.id) ||
    !connectedByCategory.neutral.has(pt.id) ||
    !connectedByCategory.earth.has(pt.id);

  // 1. Bond EP-1 -> DB-1 with Earth conductor
  if (epPt) {
    const earthSize = epPt.earthingConfig?.earthConductorSizeSqMm ?? 4.0;
    pushWire(epPt, dbPt, 'earth', 'CKT-P2 (Power 16A)', earthSize, 'Copper');
  }

  // 2. Group branch points by (floor, circuit) and route DB -> Switchboards/Junctions -> Loads
  const branchPoints = project.points.filter(
    (p) => p.itemType !== 'distribution_board' && p.itemType !== 'earthing_point'
  );

  const groups = new Map<string, ElectricalPoint[]>();
  branchPoints.forEach((pt) => {
    const key = `${getItemFloor(pt)}::${pt.circuit || 'UNASSIGNED'}`;
    const arr = groups.get(key) ?? [];
    arr.push(pt);
    groups.set(key, arr);
  });

  const routeNearestChain = (
    startAnchor: ElectricalPoint,
    targets: ElectricalPoint[],
    circuit: CircuitId | '',
    phaseSize: number,
    earthSize: number,
    mat: CableMaterial
  ) => {
    const remaining = targets.filter(needsAnyConductor);
    let currentAnchor = startAnchor;
    while (remaining.length > 0) {
      let bestIdx = 0;
      let bestDist = Infinity;
      for (let i = 0; i < remaining.length; i++) {
        const d = Math.hypot(remaining[i].x - currentAnchor.x, remaining[i].y - currentAnchor.y);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      }
      const nextPt = remaining.splice(bestIdx, 1)[0];
      pushThreeConductors(currentAnchor, nextPt, circuit, phaseSize, earthSize, mat);
      currentAnchor = nextPt;
    }
  };

  const pickNearestHub = (pt: ElectricalPoint, candidates: ElectricalPoint[]): ElectricalPoint | null => {
    if (candidates.length === 0) return null;
    let best = candidates[0];
    let bestDist = Math.hypot(best.x - pt.x, best.y - pt.y);
    for (let i = 1; i < candidates.length; i++) {
      const d = Math.hypot(candidates[i].x - pt.x, candidates[i].y - pt.y);
      if (d < bestDist) {
        bestDist = d;
        best = candidates[i];
      }
    }
    return best;
  };

  groups.forEach((pts) => {
    const ckt = (pts[0]?.circuit || '') as CircuitId | '';
    const cktCfg = ckt ? project.circuitCableConfigs?.[ckt] : undefined;
    const defaultSize = cktCfg?.cableSizeSqMm ?? (getCircuitKind(ckt) === 'power' ? 2.5 : 1.5);
    const earthSize = Math.min(defaultSize, 2.5);
    const mat: CableMaterial = cktCfg?.cableMaterial ?? 'Copper';

    const circuitHubs = pts.filter(isControlOrJunctionHub);
    const circuitLoads = pts.filter((p) => !isControlOrJunctionHub(p));

    // Stage A: Feed DB -> Switchboards / Switches / Junction Boxes on this circuit (all 3 conductors: L, N, E)
    if (circuitHubs.length > 0) {
      routeNearestChain(dbPt, circuitHubs, ckt, defaultSize, earthSize, mat);
    }

    // Stage B: Assign each load to its governing same-circuit Switchboard/Junction hub (or DB for dedicated/direct loads)
    const loadsByAnchor = new Map<string, { anchor: ElectricalPoint; loads: ElectricalPoint[] }>();
    const addLoadToAnchor = (anchor: ElectricalPoint, load: ElectricalPoint) => {
      const entry = loadsByAnchor.get(anchor.id);
      if (entry) {
        entry.loads.push(load);
      } else {
        loadsByAnchor.set(anchor.id, { anchor, loads: [load] });
      }
    };

    circuitLoads.forEach((load) => {
      if (!needsAnyConductor(load)) return;

      const sameRoomCircuitHubs = circuitHubs.filter(
        (h) => load.roomId && h.roomId === load.roomId
      );

      if (isDedicatedDirectFromDbLoad(load)) {
        // Dedicated power loads (AC / Geyser) run directly from DB unless a dedicated local switch is on the same circuit & room
        const anchor = pickNearestHub(load, sameRoomCircuitHubs) ?? dbPt;
        addLoadToAnchor(anchor, load);
        return;
      }

      // Prefer a switchboard/switch on the same circuit & same room, else same circuit on same floor, else DB directly
      const governingHub =
        pickNearestHub(load, sameRoomCircuitHubs) ??
        pickNearestHub(load, circuitHubs) ??
        dbPt;

      addLoadToAnchor(governingHub, load);
    });

    // Route continuous 3-conductor branches from each anchor to its assigned loads
    loadsByAnchor.forEach(({ anchor, loads }) => {
      routeNearestChain(anchor, loads, ckt, defaultSize, earthSize, mat);
    });
  });

  return { nextWires: workingWires, addedCount, skippedCount };
}

export const DEFAULT_INSTALLATION_ALLOWANCE_PCT = 10;
export const MIN_WIRE_ALLOWANCE_PCT = 0;
export const MAX_WIRE_ALLOWANCE_PCT = 50;
export const WIRE_TERMINATION_DEVICE_M = 0.15;
export const WIRE_TERMINATION_DB_M = 0.3;

export function clampWireAllowancePct(
  value: unknown,
  fallback: number = DEFAULT_INSTALLATION_ALLOWANCE_PCT
): number {
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value)
        : NaN;
  if (!Number.isFinite(parsed)) {
    return Math.max(MIN_WIRE_ALLOWANCE_PCT, Math.min(MAX_WIRE_ALLOWANCE_PCT, fallback));
  }
  return Math.max(
    MIN_WIRE_ALLOWANCE_PCT,
    Math.min(MAX_WIRE_ALLOWANCE_PCT, Number(parsed.toFixed(2)))
  );
}

export function resolveProjectWireAllowancePct(
  project: Pick<ProjectData, 'wireAllowancePct'> | null | undefined,
  explicitOverridePct?: number
): number {
  if (typeof explicitOverridePct === 'number' && Number.isFinite(explicitOverridePct)) {
    return clampWireAllowancePct(explicitOverridePct);
  }
  if (typeof project?.wireAllowancePct === 'number' && Number.isFinite(project.wireAllowancePct)) {
    return clampWireAllowancePct(project.wireAllowancePct);
  }
  return DEFAULT_INSTALLATION_ALLOWANCE_PCT;
}

export interface WireLengthBreakdown {
  /** Calibrated horizontal routed length along XY waypoints in meters. */
  horizontalM: number;
  /** Vertical ceiling/wall conduit drops + inter-floor riser length in meters. */
  verticalDropsM: number;
  /** Exact calibrated base routed length (horizontalM + verticalDropsM) in meters. */
  baseRouteM: number;
  /** Exact calibrated base routed length in feet. */
  baseRouteFt: number;
  /** Termination tail allowance at both endpoints (DB / switch / load) in meters, kept separate from baseRouteM. */
  terminationM: number;
  /** Termination tail allowance in feet. */
  terminationFt: number;
  /** Installation allowance percentage applied to base route length (e.g. 10%). */
  allowancePct: number;
  /** Installation allowance (bends, dressing, slack) in meters, kept separate from baseRouteM. */
  allowanceM: number;
  /** Installation allowance in feet. */
  allowanceFt: number;
  /** Total procurement/installation conductor length (baseRouteM + terminationM + allowanceM) in meters. */
  totalM: number;
  /** Total procurement/installation conductor length in feet. */
  totalFt: number;
}

const round2 = (val: number): number => (Number.isFinite(val) ? Number(val.toFixed(2)) : 0);

/**
 * Computes detailed calibrated conductor length breakdown from actual drawing coordinates:
 *  - Horizontal routed path (from -> waypoints -> to)
 *  - Vertical drops (ceiling/wall drops + inter-floor vertical riser)
 *  - Base Route = horizontal + vertical drops
 *  - Termination lengths (separate)
 *  - Installation allowance (separate)
 *  - Total Required = Base Route + Termination + Installation Allowance
 * All values are returned in both metres and feet.
 */
/**
 * Evaluates a smooth Catmull-Rom 3D spline through `points` (tension 0.5).
 * Used identically for 2D curved path length, 3D length calculation, and smooth geometry.
 */
export function sampleCurvedPath3D(
  points: ReadonlyArray<{ x: number; y: number; z: number }>,
  samplesPerSegment = 12
): Array<{ x: number; y: number; z: number }> {
  if (points.length <= 2) return points.map((p) => ({ ...p }));
  const out: Array<{ x: number; y: number; z: number }> = [];
  const n = points.length;
  for (let i = 0; i < n - 1; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(n - 1, i + 2)];
    const steps = i === n - 2 ? samplesPerSegment : samplesPerSegment - 1;
    for (let s = 0; s <= steps; s++) {
      const t = s / samplesPerSegment;
      const t2 = t * t;
      const t3 = t2 * t;
      const interp = (v0: number, v1: number, v2: number, v3: number) =>
        0.5 *
        (2 * v1 +
          (-v0 + v2) * t +
          (2 * v0 - 5 * v1 + 4 * v2 - v3) * t2 +
          (-v0 + 3 * v1 - 3 * v2 + v3) * t3);
      out.push({
        x: interp(p0.x, p1.x, p2.x, p3.x),
        y: interp(p0.y, p1.y, p2.y, p3.y),
        z: interp(p0.z, p1.z, p2.z, p3.z),
      });
    }
  }
  return out;
}

/**
 * Generates an SVG path string (Catmull-Rom converted to cubic Bézier segments) for curved 2D wires.
 */
export function buildSmoothSvgPath(points: ReadonlyArray<{ x: number; y: number }>): string {
  if (points.length === 0) return '';
  if (points.length === 1) return `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  if (points.length === 2) {
    return `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)} L ${points[1].x.toFixed(1)} ${points[1].y.toFixed(1)}`;
  }
  const cmds: string[] = [`M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`];
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    cmds.push(
      `C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`
    );
  }
  return cmds.join(' ');
}

export function computeWireLengthBreakdown(
  wire: ElectricalWire,
  project: ProjectData,
  installationAllowancePct: number = DEFAULT_INSTALLATION_ALLOWANCE_PCT
): WireLengthBreakdown {
  const fromPt = project.points.find((p) => p.id === wire.fromPointId);
  const toPt = project.points.find((p) => p.id === wire.toPointId);
  const safeAllowancePct = Math.max(
    0,
    Math.min(50, Number.isFinite(installationAllowancePct) ? installationAllowancePct : DEFAULT_INSTALLATION_ALLOWANCE_PCT)
  );

  const emptyBreakdown = (): WireLengthBreakdown => ({
    horizontalM: 0,
    verticalDropsM: 0,
    baseRouteM: 0,
    baseRouteFt: 0,
    terminationM: 0,
    terminationFt: 0,
    allowancePct: safeAllowancePct,
    allowanceM: 0,
    allowanceFt: 0,
    totalM: 0,
    totalFt: 0,
  });

  if (!fromPt || !toPt) {
    return emptyBreakdown();
  }

  const { ceilingM } = siteToMeters(project.site);
  const defaultCeiling = Number.isFinite(ceilingM) && ceilingM > 0 ? ceilingM : 3.0;
  const fromFloorCfg = getFloorConfig(project, getItemFloor(fromPt));
  const toFloorCfg = getFloorConfig(project, getItemFloor(toPt));
  const fromElev = Number.isFinite(fromFloorCfg?.elevationM) ? fromFloorCfg.elevationM : 0;
  const toElev = Number.isFinite(toFloorCfg?.elevationM) ? toFloorCfg.elevationM : 0;
  const fromFloorH =
    Number.isFinite(fromFloorCfg?.floorHeightM) && fromFloorCfg.floorHeightM > 0
      ? fromFloorCfg.floorHeightM
      : defaultCeiling;
  const fromPtZ = Number.isFinite(fromPt.z) ? fromPt.z : 1.2;
  const toPtZ = Number.isFinite(toPt.z) ? toPt.z : 1.2;

  const fromAbsZ = fromElev + fromPtZ;
  const toAbsZ = toElev + toPtZ;
  const routeZ = Math.max(fromAbsZ, toAbsZ, fromElev + fromFloorH - 0.15);
  const sameFloor = getItemFloor(fromPt) === getItemFloor(toPt);
  const waypoints = wire.waypoints ?? [];
  const hasExplicitWaypointZ = waypoints.some(
    (wp) => typeof wp.z === 'number' && Number.isFinite(wp.z)
  );
  const isCurved = wire.routingMode === 'curved' && waypoints.length > 0;

  let planLength = 0;
  let verticalDrops = 0;
  let baseRouteRaw = 0;

  if (hasExplicitWaypointZ || isCurved) {
    // Full 3D route evaluation (X, Y, Z) with exact curved arc sampling when routingMode === 'curved'
    const routeNodes3D: Array<{ x: number; y: number; z: number }> = [];
    const firstWpZ =
      waypoints.length > 0 && typeof waypoints[0].z === 'number' && Number.isFinite(waypoints[0].z)
        ? fromElev + waypoints[0].z
        : sameFloor
          ? routeZ
          : fromAbsZ;
    const lastWp = waypoints[waypoints.length - 1];
    const lastWpZ =
      lastWp && typeof lastWp.z === 'number' && Number.isFinite(lastWp.z)
        ? (sameFloor ? fromElev : toElev) + lastWp.z
        : sameFloor
          ? routeZ
          : toAbsZ;

    routeNodes3D.push({ x: fromPt.x, y: fromPt.y, z: firstWpZ });
    waypoints.forEach((wp) => {
      const wpAbsZ =
        typeof wp.z === 'number' && Number.isFinite(wp.z)
          ? fromElev + wp.z
          : sameFloor
            ? routeZ
            : fromAbsZ;
      routeNodes3D.push({ x: wp.x, y: wp.y, z: wpAbsZ });
    });
    routeNodes3D.push({ x: toPt.x, y: toPt.y, z: lastWpZ });

    const evaluatedPath = isCurved ? sampleCurvedPath3D(routeNodes3D, 12) : routeNodes3D;

    let total3DRun = 0;
    let totalVerticalAlongRun = 0;
    for (let i = 0; i < evaluatedPath.length - 1; i++) {
      const dx = evaluatedPath[i + 1].x - evaluatedPath[i].x;
      const dy = evaluatedPath[i + 1].y - evaluatedPath[i].y;
      const dz = evaluatedPath[i + 1].z - evaluatedPath[i].z;
      const segXY = Math.hypot(dx, dy);
      const seg3D = Math.hypot(dx, dy, dz);
      if (!Number.isFinite(seg3D) || !Number.isFinite(segXY)) {
        return emptyBreakdown();
      }
      planLength += segXY;
      totalVerticalAlongRun += Math.abs(dz);
      total3DRun += seg3D;
    }

    const endpointDrops =
      Math.abs(firstWpZ - fromAbsZ) +
      Math.abs(lastWpZ - toAbsZ) +
      (sameFloor ? 0 : 0.6);

    verticalDrops = endpointDrops + totalVerticalAlongRun;
    baseRouteRaw = total3DRun + endpointDrops;
  } else {
    const nodes: { x: number; y: number }[] = [
      { x: fromPt.x, y: fromPt.y },
      ...waypoints,
      { x: toPt.x, y: toPt.y },
    ];

    for (let i = 0; i < nodes.length - 1; i++) {
      const seg = Math.hypot(nodes[i + 1].x - nodes[i].x, nodes[i + 1].y - nodes[i].y);
      if (!Number.isFinite(seg)) {
        return emptyBreakdown();
      }
      planLength += seg;
    }

    // Include vertical conduit drops from ceiling routing plane (or inter-floor elevation delta)
    verticalDrops = sameFloor
      ? Math.abs(routeZ - fromAbsZ) + Math.abs(routeZ - toAbsZ)
      : Math.abs(toAbsZ - fromAbsZ) + 0.6;

    baseRouteRaw = planLength + verticalDrops;
  }

  const fromTerm =
    fromPt.itemType === 'distribution_board' || fromPt.itemType === 'earthing_point'
      ? WIRE_TERMINATION_DB_M
      : WIRE_TERMINATION_DEVICE_M;
  const toTerm =
    toPt.itemType === 'distribution_board' || toPt.itemType === 'earthing_point'
      ? WIRE_TERMINATION_DB_M
      : WIRE_TERMINATION_DEVICE_M;
  const terminationRaw = fromTerm + toTerm;
  const allowanceRaw = baseRouteRaw * (safeAllowancePct / 100);

  const horizontalM = round2(planLength);
  const verticalDropsM = round2(verticalDrops);
  const baseRouteM = round2(baseRouteRaw);
  const terminationM = round2(terminationRaw);
  const allowanceM = round2(allowanceRaw);
  const totalM = round2(baseRouteM + terminationM + allowanceM);

  return {
    horizontalM,
    verticalDropsM,
    baseRouteM,
    baseRouteFt: round2(baseRouteM * M_TO_FT),
    terminationM,
    terminationFt: round2(terminationM * M_TO_FT),
    allowancePct: safeAllowancePct,
    allowanceM,
    allowanceFt: round2(allowanceM * M_TO_FT),
    totalM,
    totalFt: round2(totalM * M_TO_FT),
  };
}

/**
 * Computes exact calibrated base polyline wire length in meters, including horizontal routing
 * segments, vertical ceiling/wall drops, and inter-floor vertical riser height if spanning storeys.
 */
export function computeWireLengthMeters(wire: ElectricalWire, project: ProjectData): number {
  return computeWireLengthBreakdown(wire, project, 0).baseRouteM;
}

export interface ConductorQuantityTotals {
  wireCount: number;
  horizontalM: number;
  verticalDropsM: number;
  baseRouteM: number;
  baseRouteFt: number;
  terminationM: number;
  terminationFt: number;
  allowanceM: number;
  allowanceFt: number;
  totalM: number;
  totalFt: number;
}

export interface ConductorQuantitySummary extends ConductorQuantityTotals {
  category: WireCategory | 'other';
  label: string;
  color: string;
}

export interface CircuitWireQuantitySummary {
  circuit: string;
  phase: ConductorQuantitySummary;
  neutral: ConductorQuantitySummary;
  earth: ConductorQuantitySummary;
  other: ConductorQuantitySummary;
  subtotal: ConductorQuantityTotals;
  hasAllThreeConductors: boolean;
}

export interface DetailedWireQuantityReport {
  installationAllowancePct: number;
  circuits: CircuitWireQuantitySummary[];
  totalsByConductor: {
    phase: ConductorQuantitySummary;
    neutral: ConductorQuantitySummary;
    earth: ConductorQuantitySummary;
    other: ConductorQuantitySummary;
  };
  grandTotal: ConductorQuantityTotals;
  wireCount: number;
  isCompleteThreeConductor: boolean;
}

const makeEmptyConductorSummary = (
  category: WireCategory | 'other',
  label: string,
  color: string
): ConductorQuantitySummary => ({
  category,
  label,
  color,
  wireCount: 0,
  horizontalM: 0,
  verticalDropsM: 0,
  baseRouteM: 0,
  baseRouteFt: 0,
  terminationM: 0,
  terminationFt: 0,
  allowanceM: 0,
  allowanceFt: 0,
  totalM: 0,
  totalFt: 0,
});

const accumulateBreakdown = (target: ConductorQuantityTotals, b: WireLengthBreakdown) => {
  target.wireCount += 1;
  target.horizontalM = round2(target.horizontalM + b.horizontalM);
  target.verticalDropsM = round2(target.verticalDropsM + b.verticalDropsM);
  target.baseRouteM = round2(target.baseRouteM + b.baseRouteM);
  target.terminationM = round2(target.terminationM + b.terminationM);
  target.allowanceM = round2(target.allowanceM + b.allowanceM);
  target.totalM = round2(target.baseRouteM + target.terminationM + target.allowanceM);
  target.baseRouteFt = round2(target.baseRouteM * M_TO_FT);
  target.terminationFt = round2(target.terminationM * M_TO_FT);
  target.allowanceFt = round2(target.allowanceM * M_TO_FT);
  target.totalFt = round2(target.totalM * M_TO_FT);
};

/**
 * Computes a complete real-world electrical wire quantity report grouped by circuit,
 * separating Phase (L), Neutral (N), and Earth (E) conductors individually, with
 * Base Route (Horizontal + Vertical), Termination, Installation Allowance, and Total
 * quantities calculated from calibrated drawing coordinates in both metres and feet.
 */
export function computeDetailedWireQuantityReport(
  project: ProjectData,
  options?: {
    floor?: number;
    installationAllowancePct?: number;
  }
): DetailedWireQuantityReport {
  const allowancePct = Math.max(
    0,
    Math.min(
      50,
      Number.isFinite(options?.installationAllowancePct)
        ? (options?.installationAllowancePct as number)
        : DEFAULT_INSTALLATION_ALLOWANCE_PCT
    )
  );

  const wiringCfg = getWiringConfig(project);
  const stdColors = WIRE_STANDARD_COLORS[wiringCfg.standard];

  const allWires = (project.wires ?? []).filter((w) => {
    if (options?.floor === undefined) return true;
    const wFrom = w.fromFloor ?? w.floor ?? 1;
    const wTo = w.toFloor ?? w.floor ?? 1;
    return wFrom === options.floor || wTo === options.floor || (w.floor ?? 1) === options.floor;
  });

  const circuitMap = new Map<string, CircuitWireQuantitySummary>();
  const ensureCircuit = (circuitKey: string): CircuitWireQuantitySummary => {
    let entry = circuitMap.get(circuitKey);
    if (!entry) {
      entry = {
        circuit: circuitKey,
        phase: makeEmptyConductorSummary('phase', 'Phase (L)', stdColors.phase),
        neutral: makeEmptyConductorSummary('neutral', 'Neutral (N)', stdColors.neutral),
        earth: makeEmptyConductorSummary('earth', 'Earth (E)', stdColors.earth),
        other: makeEmptyConductorSummary('other', 'Control / Data', stdColors.control),
        subtotal: {
          wireCount: 0,
          horizontalM: 0,
          verticalDropsM: 0,
          baseRouteM: 0,
          baseRouteFt: 0,
          terminationM: 0,
          terminationFt: 0,
          allowanceM: 0,
          allowanceFt: 0,
          totalM: 0,
          totalFt: 0,
        },
        hasAllThreeConductors: false,
      };
      circuitMap.set(circuitKey, entry);
    }
    return entry;
  };

  const totalsByConductor = {
    phase: makeEmptyConductorSummary('phase', 'Phase (L)', stdColors.phase),
    neutral: makeEmptyConductorSummary('neutral', 'Neutral (N)', stdColors.neutral),
    earth: makeEmptyConductorSummary('earth', 'Earth (E)', stdColors.earth),
    other: makeEmptyConductorSummary('other', 'Control / Data', stdColors.control),
  };

  const grandTotal: ConductorQuantityTotals = {
    wireCount: 0,
    horizontalM: 0,
    verticalDropsM: 0,
    baseRouteM: 0,
    baseRouteFt: 0,
    terminationM: 0,
    terminationFt: 0,
    allowanceM: 0,
    allowanceFt: 0,
    totalM: 0,
    totalFt: 0,
  };

  allWires.forEach((wire) => {
    const breakdown = computeWireLengthBreakdown(wire, project, allowancePct);
    if (breakdown.baseRouteM <= 0) return;

    const circuitKey = wire.circuit || 'Unassigned Circuit';
    const cktEntry = ensureCircuit(circuitKey);

    if (wire.category === 'phase') {
      accumulateBreakdown(cktEntry.phase, breakdown);
      accumulateBreakdown(totalsByConductor.phase, breakdown);
    } else if (wire.category === 'neutral') {
      accumulateBreakdown(cktEntry.neutral, breakdown);
      accumulateBreakdown(totalsByConductor.neutral, breakdown);
    } else if (wire.category === 'earth') {
      accumulateBreakdown(cktEntry.earth, breakdown);
      accumulateBreakdown(totalsByConductor.earth, breakdown);
    } else {
      accumulateBreakdown(cktEntry.other, breakdown);
      accumulateBreakdown(totalsByConductor.other, breakdown);
    }

    accumulateBreakdown(cktEntry.subtotal, breakdown);
    accumulateBreakdown(grandTotal, breakdown);
  });

  const circuits = Array.from(circuitMap.values())
    .map((c) => ({
      ...c,
      hasAllThreeConductors: c.phase.wireCount > 0 && c.neutral.wireCount > 0 && c.earth.wireCount > 0,
    }))
    .sort((a, b) => a.circuit.localeCompare(b.circuit));

  const isCompleteThreeConductor =
    circuits.length > 0 &&
    circuits.every((c) => {
      // Pure earthing bond circuits (only EP->DB earth without phase/neutral loads) still count cleanly
      if (c.phase.wireCount === 0 && c.neutral.wireCount === 0 && c.earth.wireCount > 0) {
        return true;
      }
      return c.hasAllThreeConductors;
    });

  return {
    installationAllowancePct: allowancePct,
    circuits,
    totalsByConductor,
    grandTotal,
    wireCount: grandTotal.wireCount,
    isCompleteThreeConductor,
  };
}

// ============================================================
// VALIDATION & ERROR HANDLING ENGINE (BUILDING + ELECTRICAL)
// ============================================================

export interface ValidationIssue {
  id: string;
  domain: 'building' | 'electrical';
  severity: 'error' | 'warning' | 'info';
  floor?: number;
  entityRef?: { kind: 'room' | 'staircase' | 'wire' | 'point'; id: string };
  message: string;
}

export function validateBuildingAndElectrical(project: ProjectData): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const floors = getProjectFloors(project);
  const floorNums = new Set(floors.map((f) => f.floor));
  const { lengthM, widthM, ceilingM } = siteToMeters(project.site);
  const siteFootprintArea = lengthM * widthM;
  const BOUND_EPS = 0.04; // 4cm tolerance for rounding

  // 0. Building: Authoritative Site Dimensions & Floor Count Consistency
  if (!Number.isFinite(lengthM) || lengthM <= 0 || !Number.isFinite(widthM) || widthM <= 0) {
    issues.push({
      id: 'site-dims-invalid',
      domain: 'building',
      severity: 'error',
      message: `Site dimensions (${project.site.length} × ${project.site.width} ${project.site.units}) must be positive finite numbers.`,
    });
  }
  if (!Number.isFinite(ceilingM) || ceilingM < 1.8) {
    issues.push({
      id: 'site-ceiling-invalid',
      domain: 'building',
      severity: 'error',
      message: `Ceiling height (${project.site.ceilingHeight} ${project.site.units}) is below minimum habitable clearance.`,
    });
  }
  if (Array.isArray(project.floorConfigs) && project.floorConfigs.length !== project.site.floors) {
    issues.push({
      id: 'site-floorcount-mismatch',
      domain: 'building',
      severity: 'error',
      message: `Site floor count (${project.site.floors}) does not match configured floor definitions (${project.floorConfigs.length}).`,
    });
  }

  // 1. Building: Check floor elevations & per-floor authoritative footprints
  for (let i = 0; i < floors.length; i++) {
    const f = floors[i];
    if (!Number.isFinite(f.elevationM)) {
      issues.push({
        id: `fl-elev-nan-${f.floor}`,
        domain: 'building',
        severity: 'error',
        floor: f.floor,
        message: `${f.name}: Floor elevation is invalid.`,
      });
    }
    if (f.lengthM !== undefined && (!Number.isFinite(f.lengthM) || f.lengthM <= 0)) {
      issues.push({
        id: `fl-len-invalid-${f.floor}`,
        domain: 'building',
        severity: 'error',
        floor: f.floor,
        message: `${f.name}: Custom floor length must be a positive number.`,
      });
    }
    if (f.widthM !== undefined && (!Number.isFinite(f.widthM) || f.widthM <= 0)) {
      issues.push({
        id: `fl-wid-invalid-${f.floor}`,
        domain: 'building',
        severity: 'error',
        floor: f.floor,
        message: `${f.name}: Custom floor width must be a positive number.`,
      });
    }
    const flBounds = getFloorBoundaryMeters(project, f.floor);
    if (flBounds.exceedsSite) {
      if (project.site.allowFloorExceedSite) {
        issues.push({
          id: `fl-overhang-allowed-${f.floor}`,
          domain: 'building',
          severity: 'info',
          floor: f.floor,
          message: `${f.name}: Floor footprint (${flBounds.lengthM.toFixed(2)}m × ${flBounds.widthM.toFixed(2)}m) exceeds site boundary (${lengthM.toFixed(2)}m × ${widthM.toFixed(2)}m) under explicit cantilever/overhang opt-in.`,
        });
      } else {
        issues.push({
          id: `fl-exceeds-site-${f.floor}`,
          domain: 'building',
          severity: 'error',
          floor: f.floor,
          message: `${f.name}: Floor footprint (${flBounds.lengthM.toFixed(2)}m × ${flBounds.widthM.toFixed(2)}m) exceeds site boundary (${lengthM.toFixed(2)}m × ${widthM.toFixed(2)}m). Expand site or enable overhang opt-in.`,
        });
      }
    }
    if (f.kind !== 'terrace' && f.floorHeightM < 2.0) {
      issues.push({
        id: `fl-height-low-${f.floor}`,
        domain: 'building',
        severity: 'warning',
        floor: f.floor,
        message: `${f.name}: Clear floor height (${f.floorHeightM.toFixed(2)}m) is below typical 2.4m residential minimum.`,
      });
    }
    if (i > 0) {
      const prev = floors[i - 1];
      const delta = f.elevationM - prev.elevationM;
      if (delta < 0.05) {
        issues.push({
          id: `fl-elev-overlap-${prev.floor}-${f.floor}`,
          domain: 'building',
          severity: 'error',
          floor: f.floor,
          message: `${f.name} elevation (${f.elevationM.toFixed(2)}m) collides with ${prev.name} (${prev.elevationM.toFixed(2)}m).`,
        });
      } else if (prev.kind !== 'terrace' && delta < prev.floorHeightM) {
        issues.push({
          id: `fl-elev-tight-${prev.floor}-${f.floor}`,
          domain: 'building',
          severity: 'warning',
          floor: f.floor,
          message: `Floor-to-floor spacing between ${prev.name} and ${f.name} (${delta.toFixed(2)}m) is less than ${prev.name} clear height (${prev.floorHeightM.toFixed(2)}m).`,
        });
      }
    }
  }

  // 2. Building: Missing floor associations, per-floor boundary overflows & overlapping rooms
  project.rooms.forEach((rm) => {
    const fl = getItemFloor(rm);
    const flBounds = getFloorBoundaryMeters(project, fl);
    if (!floorNums.has(fl)) {
      issues.push({
        id: `rm-missing-fl-${rm.id}`,
        domain: 'building',
        severity: 'error',
        floor: fl,
        entityRef: { kind: 'room', id: rm.id },
        message: `Room "${rm.name}" references floor level ${fl}, which is not configured in this project.`,
      });
    }
    if (
      rm.x < -BOUND_EPS ||
      rm.y < -BOUND_EPS ||
      rm.x + rm.width > flBounds.lengthM + BOUND_EPS ||
      rm.y + rm.height > flBounds.widthM + BOUND_EPS
    ) {
      const scopeLabel = flBounds.isCustom ? `${getFloorLabel(project, fl)} boundary` : 'authoritative site boundary';
      issues.push({
        id: `rm-oob-${rm.id}`,
        domain: 'building',
        severity: 'error',
        floor: fl,
        entityRef: { kind: 'room', id: rm.id },
        message: `Room "${rm.name}" (${rm.width.toFixed(2)}m × ${rm.height.toFixed(2)}m at ${rm.x.toFixed(2)},${rm.y.toFixed(2)}) exceeds the ${scopeLabel} (${flBounds.lengthM.toFixed(2)}m × ${flBounds.widthM.toFixed(2)}m).`,
      });
    }
  });

  // Check custom walls, openings, dimensions, furniture floor references & boundaries
  (project.customWalls ?? []).forEach((w) => {
    const fl = getItemFloor(w);
    const flBounds = getFloorBoundaryMeters(project, fl);
    if (!floorNums.has(fl)) {
      issues.push({
        id: `cw-missing-fl-${w.id}`,
        domain: 'building',
        severity: 'error',
        floor: fl,
        message: `Custom wall "${w.id}" references unconfigured floor level ${fl}.`,
      });
    }
    if (
      Math.min(w.x1, w.x2) < -BOUND_EPS ||
      Math.min(w.y1, w.y2) < -BOUND_EPS ||
      Math.max(w.x1, w.x2) > flBounds.lengthM + BOUND_EPS ||
      Math.max(w.y1, w.y2) > flBounds.widthM + BOUND_EPS
    ) {
      issues.push({
        id: `cw-oob-${w.id}`,
        domain: 'building',
        severity: 'error',
        floor: fl,
        message: `Custom wall "${w.id}" on ${getFloorLabel(project, fl)} extends outside floor boundary (${flBounds.lengthM.toFixed(2)}m × ${flBounds.widthM.toFixed(2)}m).`,
      });
    }
  });
  (project.openings ?? []).forEach((o) => {
    const fl = getItemFloor(o);
    if (!floorNums.has(fl)) {
      issues.push({
        id: `op-missing-fl-${o.id}`,
        domain: 'building',
        severity: 'error',
        floor: fl,
        message: `${o.kind === 'door' ? 'Door' : 'Window'} "${o.id}" references unconfigured floor level ${fl}.`,
      });
    }
  });
  (project.dimensions ?? []).forEach((d) => {
    const fl = getItemFloor(d);
    if (!floorNums.has(fl)) {
      issues.push({
        id: `dim-missing-fl-${d.id}`,
        domain: 'building',
        severity: 'error',
        floor: fl,
        message: `Dimension annotation "${d.id}" references unconfigured floor level ${fl}.`,
      });
    }
  });
  (project.furniture ?? []).forEach((f) => {
    const fl = getItemFloor(f);
    if (!floorNums.has(fl)) {
      issues.push({
        id: `fn-missing-fl-${f.id}`,
        domain: 'building',
        severity: 'error',
        floor: fl,
        message: `Furniture "${f.kind}" (${f.id}) references unconfigured floor level ${fl}.`,
      });
    }
  });

  floors.forEach((flCfg) => {
    const flBounds = getFloorBoundaryMeters(project, flCfg.floor);
    const flRooms = project.rooms.filter((r) => getItemFloor(r) === flCfg.floor);
    const flArea = flRooms.reduce((s, r) => s + r.width * r.height, 0);
    if (flBounds.areaSqM > 0 && flArea > flBounds.areaSqM + 0.35) {
      const boundName = flBounds.isCustom ? 'floor footprint' : 'site footprint';
      issues.push({
        id: `fl-area-overflow-${flCfg.floor}`,
        domain: 'building',
        severity: 'error',
        floor: flCfg.floor,
        message: `${flCfg.name}: Total room built-up area (${flArea.toFixed(1)} sq.m) exceeds ${boundName} (${flBounds.areaSqM.toFixed(1)} sq.m).`,
      });
    }
    if (!project.site.allowFloorExceedSite && siteFootprintArea > 0 && flArea > siteFootprintArea + 0.35 && flBounds.isCustom) {
      issues.push({
        id: `fl-site-area-overflow-${flCfg.floor}`,
        domain: 'building',
        severity: 'error',
        floor: flCfg.floor,
        message: `${flCfg.name}: Room area (${flArea.toFixed(1)} sq.m) exceeds site area (${siteFootprintArea.toFixed(1)} sq.m) without overhang authorization.`,
      });
    }

    for (let i = 0; i < flRooms.length; i++) {
      for (let j = i + 1; j < flRooms.length; j++) {
        const a = flRooms[i];
        const b = flRooms[j];
        const ox = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
        const oy = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
        if (ox > 0.04 && oy > 0.04) {
          issues.push({
            id: `rm-overlap-${a.id}-${b.id}`,
            domain: 'building',
            severity: 'warning',
            floor: flCfg.floor,
            entityRef: { kind: 'room', id: a.id },
            message: `${flCfg.name}: "${a.name}" overlaps "${b.name}".`,
          });
        }
      }
    }
  });

  // 3. Building: Staircase level & geometry checks
  (project.staircases ?? []).forEach((st) => {
    if (!floorNums.has(st.fromFloor) || !floorNums.has(st.toFloor)) {
      issues.push({
        id: `st-missing-fl-${st.id}`,
        domain: 'building',
        severity: 'error',
        floor: st.fromFloor,
        entityRef: { kind: 'staircase', id: st.id },
        message: `${st.name}: Connects a floor level that does not exist in this building.`,
      });
    } else if (st.fromFloor === st.toFloor) {
      issues.push({
        id: `st-same-fl-${st.id}`,
        domain: 'building',
        severity: 'error',
        floor: st.fromFloor,
        entityRef: { kind: 'staircase', id: st.id },
        message: `${st.name}: Starting floor and destination floor cannot be identical.`,
      });
    } else {
      const rise = Math.abs(
        getFloorElevationM(project, st.toFloor) - getFloorElevationM(project, st.fromFloor)
      );
      const actualRiser = rise / Math.max(1, st.steps);
      if (actualRiser > 0.22 || actualRiser < 0.12) {
        issues.push({
          id: `st-riser-${st.id}`,
          domain: 'building',
          severity: 'warning',
          floor: st.fromFloor,
          entityRef: { kind: 'staircase', id: st.id },
          message: `${st.name}: Computed riser (${(actualRiser * 1000).toFixed(0)}mm for ${st.steps} steps over ${rise.toFixed(2)}m) is outside typical 140–195mm comfort range.`,
        });
      }
    }
  });

  // 4. Electrical: Component floor associations, per-floor boundary checks & Wire integrity
  const pointById = new Map(project.points.map((p) => [p.id, p]));
  project.points.forEach((pt) => {
    const fl = getItemFloor(pt);
    const flBounds = getFloorBoundaryMeters(project, fl);
    if (!floorNums.has(fl)) {
      issues.push({
        id: `pt-missing-fl-${pt.id}`,
        domain: 'electrical',
        severity: 'error',
        floor: fl,
        entityRef: { kind: 'point', id: pt.id },
        message: `Electrical component ${pt.code} (${pt.name}) references unconfigured floor level ${fl}.`,
      });
    }
    if (
      pt.x < -BOUND_EPS ||
      pt.y < -BOUND_EPS ||
      pt.x > flBounds.lengthM + BOUND_EPS ||
      pt.y > flBounds.widthM + BOUND_EPS
    ) {
      const scopeLabel = flBounds.isCustom ? `${getFloorLabel(project, fl)} boundary` : 'site boundary';
      issues.push({
        id: `pt-oob-${pt.id}`,
        domain: 'electrical',
        severity: 'error',
        floor: fl,
        entityRef: { kind: 'point', id: pt.id },
        message: `Electrical component ${pt.code} (${pt.x.toFixed(2)}m, ${pt.y.toFixed(2)}m) lies outside ${scopeLabel} (${flBounds.lengthM.toFixed(2)}m × ${flBounds.widthM.toFixed(2)}m).`,
      });
    }
  });

  const wires = project.wires ?? [];
  const seenPairs = new Map<string, string>();
  const earthedPointIds = new Set<string>();
  const wiredPointIds = new Set<string>();

  wires.forEach((w) => {
    const fromPt = pointById.get(w.fromPointId);
    const toPt = pointById.get(w.toPointId);

    if (!floorNums.has(w.floor) || !floorNums.has(w.fromFloor) || !floorNums.has(w.toFloor)) {
      issues.push({
        id: `wire-missing-fl-${w.id}`,
        domain: 'electrical',
        severity: 'error',
        floor: w.floor,
        entityRef: { kind: 'wire', id: w.id },
        message: `Wire ${w.code}: References an unconfigured floor level (${w.fromFloor} → ${w.toFloor}).`,
      });
    }

    if (!fromPt || !toPt) {
      issues.push({
        id: `wire-dangling-${w.id}`,
        domain: 'electrical',
        severity: 'error',
        floor: w.floor,
        entityRef: { kind: 'wire', id: w.id },
        message: `Wire ${w.code}: Disconnected endpoint — source or destination component no longer exists.`,
      });
      return;
    }

    wiredPointIds.add(fromPt.id);
    wiredPointIds.add(toPt.id);

    const lenM = computeWireLengthMeters(w, project);
    if (lenM <= 0.05) {
      issues.push({
        id: `wire-zero-len-${w.id}`,
        domain: 'electrical',
        severity: 'error',
        floor: w.floor,
        entityRef: { kind: 'wire', id: w.id },
        message: `Wire ${w.code} (${fromPt.code} → ${toPt.code}): Invalid or zero-length cable route (${lenM.toFixed(2)} m).`,
      });
    }

    if (w.category === 'earth') {
      earthedPointIds.add(fromPt.id);
      earthedPointIds.add(toPt.id);
    }

    const compat = checkTerminalCompatibility(fromPt, toPt, w.category, Boolean(w.isInterFloor));
    if (!compat.compatible) {
      issues.push({
        id: `wire-compat-${w.id}`,
        domain: 'electrical',
        severity: 'error',
        floor: w.floor,
        entityRef: { kind: 'wire', id: w.id },
        message: `Wire ${w.code}: ${compat.reason}`,
      });
    }

    const pairKey = [w.fromPointId, w.toPointId].sort().join('::') + '::' + w.category;
    if (seenPairs.has(pairKey)) {
      issues.push({
        id: `wire-dup-${w.id}`,
        domain: 'electrical',
        severity: 'warning',
        floor: w.floor,
        entityRef: { kind: 'wire', id: w.id },
        message: `Wire ${w.code}: Duplicate ${WIRE_CATEGORY_LABELS[w.category]} between ${fromPt.code} and ${toPt.code}.`,
      });
    } else {
      seenPairs.set(pairKey, w.id);
    }

    if (!w.circuit) {
      issues.push({
        id: `wire-nocircuit-${w.id}`,
        domain: 'electrical',
        severity: 'warning',
        floor: w.floor,
        entityRef: { kind: 'wire', id: w.id },
        message: `Wire ${w.code} (${fromPt.code} → ${toPt.code}): No circuit assigned.`,
      });
    }

    if (w.cableSizeSqMm === null || w.cableSizeSqMm <= 0) {
      issues.push({
        id: `wire-nosize-${w.id}`,
        domain: 'electrical',
        severity: 'warning',
        floor: w.floor,
        entityRef: { kind: 'wire', id: w.id },
        message: `Wire ${w.code}: Cable size (sq.mm) not specified — design input required.`,
      });
    } else if (w.category === 'phase' || w.category === 'neutral') {
      const check = validateCableSizeForCircuit(w.circuit, w.cableSizeSqMm);
      if (check.status === 'out-of-range' && check.warning) {
        issues.push({
          id: `wire-size-range-${w.id}`,
          domain: 'electrical',
          severity: 'warning',
          floor: w.floor,
          entityRef: { kind: 'wire', id: w.id },
          message: `Wire ${w.code}: ${check.warning}`,
        });
      }
    }
  });

  // 4b. Check configured circuit-level cable sizes against category ranges
  if (project.circuitCableConfigs) {
    Object.values(project.circuitCableConfigs).forEach((cfg) => {
      if (!cfg || cfg.cableSizeSqMm === null || cfg.cableSizeSqMm === undefined) return;
      const check = validateCableSizeForCircuit(cfg.circuit, cfg.cableSizeSqMm);
      if (check.status === 'out-of-range' && check.warning) {
        issues.push({
          id: `ckt-size-range-${cfg.circuit}`,
          domain: 'electrical',
          severity: 'warning',
          message: `${cfg.circuit}: ${check.warning}`,
        });
      }
    });
  }

  // 4c. Check Distribution Board & Earthing Point presence when electrical points exist
  const branchPoints = project.points.filter(
    (p) => p.itemType !== 'distribution_board' && p.itemType !== 'earthing_point'
  );
  if (project.points.length > 0) {
    const hasDb = project.points.some((p) => p.itemType === 'distribution_board');
    const hasEarthing = project.points.some((p) => p.itemType === 'earthing_point');
    if (!hasDb) {
      issues.push({
        id: 'proj-missing-db',
        domain: 'electrical',
        severity: 'error',
        message: 'No Main Distribution Board (DB-1) placed in this project. Use "Add Missing DB & Earthing" in Electrical Library.',
      });
    }
    if (!hasEarthing) {
      issues.push({
        id: 'proj-missing-ep',
        domain: 'electrical',
        severity: 'error',
        message: 'No Main Earthing Point (EP-1) placed in this project. Use "Add Missing DB & Earthing" in Electrical Library.',
      });
    }
  }

  // 4d. Check cable routing completeness
  if (branchPoints.length > 0 && wires.length === 0) {
    issues.push({
      id: 'proj-no-routed-cables',
      domain: 'electrical',
      severity: 'warning',
      message: `No cables have been routed yet for ${branchPoints.length} branch electrical points (total routed cable length = 0.00 m). Use Route Cable Tool or Auto-Route from DB.`,
    });
  } else if (branchPoints.length > 0 && wires.length > 0) {
    const unwiredBranch = branchPoints.filter((p) => !wiredPointIds.has(p.id));
    if (unwiredBranch.length > 0) {
      issues.push({
        id: 'proj-partial-routing',
        domain: 'electrical',
        severity: 'info',
        message: `${unwiredBranch.length} of ${branchPoints.length} branch electrical points do not yet have a routed cable connection.`,
      });
    }
  }

  // 5. Electrical: Earthing check for high-power appliances / 16A sockets when wires exist
  if (wires.length > 0) {
    const earthRequiredTypes = new Set(['split_ac', 'geyser', 'refrigerator', 'socket_16a', 'appliance']);
    project.points.forEach((pt) => {
      if (earthRequiredTypes.has(pt.itemType) && !earthedPointIds.has(pt.id)) {
        issues.push({
          id: `pt-noearth-${pt.id}`,
          domain: 'electrical',
          severity: 'warning',
          floor: getItemFloor(pt),
          entityRef: { kind: 'point', id: pt.id },
          message: `${pt.code} (${pt.name}) on ${getFloorLabel(project, getItemFloor(pt))}: No Earth (PE) conductor connected yet.`,
        });
      }
    });
  }

  // 6. Informational engineering governance notice
  issues.push({
    id: 'info-cable-sizing-disclaimer',
    domain: 'electrical',
    severity: 'info',
    message:
      'Cable sizing ranges (1.5–2.5 sq.mm lighting; 2.5–4.0 sq.mm power) are configurable design inputs. Verify final breaker coordination, voltage drop, and IS 732 / NEC compliance before site execution.',
  });

  return issues;
}

export interface FloorSummaryRow {
  floor: number;
  name: string;
  kind: FloorKind;
  elevationM: number;
  floorHeightM: number;
  slabThicknessM: number;
  floorLengthM: number;
  floorWidthM: number;
  isCustomBoundary: boolean;
  floorFootprintAreaSqM: number;
  roomCount: number;
  builtUpAreaSqM: number;
  stairVoidAreaSqM: number;
  excludedOpenAreaSqM: number;
  overflowAreaSqM: number;
  pointCount: number;
  branchPointCount: number;
  distributionCount: number;
  wireCount: number;
  routedLengthM: number;
  loadWatts: number;
  isOrphaned?: boolean;
}

export interface ReconciledCircuitRow {
  circuit: string;
  kind: 'lighting' | 'power' | 'distribution' | 'unassigned';
  pointCount: number;
  loadWatts: number;
  loadKw: number;
  currentAmps: number;
  cableSizeSqMm: number | null;
  cableMaterial: CableMaterial;
  routedWireCount: number;
  routedLengthM: number;
  rangeLabel: string;
  statusNote: string;
}

export interface ReconciledComponentRow {
  itemType: string;
  name: string;
  category: string;
  quantity: number;
  totalWattage: number;
  estimatedCost: number;
}

export interface ReconciledElectricalSchedule {
  siteLengthM: number;
  siteWidthM: number;
  siteFootprintAreaSqM: number;
  buildingFootprintAreaSqM: number;
  totalFloorFootprintAreaSqM: number;
  totalSiteGrossAreaSqM: number;
  totalBuiltUpAreaSqM: number;
  validFloorBuiltUpAreaSqM: number;
  totalExcludedOpenAreaSqM: number;
  orphanedRoomAreaSqM: number;
  actualGeometrySpanXM: number;
  actualGeometrySpanYM: number;
  totalElectricalItems: number;
  branchLoadPointsCount: number;
  distributionEquipmentCount: number;
  totalConnectedLoadWatts: number;
  totalConnectedLoadKw: number;
  estimatedCurrentAmps: number;
  floorRows: FloorSummaryRow[];
  orphanedFloorRow: FloorSummaryRow | null;
  circuitRows: ReconciledCircuitRow[];
  componentRows: ReconciledComponentRow[];
  totalWires: number;
  interFloorWireCount: number;
  totalWireLengthM: number;
  wireLengthByCategory: Record<WireCategory, number>;
  dbPoints: ElectricalPoint[];
  earthingPoints: ElectricalPoint[];
  issues: ValidationIssue[];
  errorCount: number;
  warningCount: number;
  infoCount: number;
}

export interface BuildingElectricalSummary {
  buildingType: BuildingType;
  buildingTypeLabel: string;
  floorCount: number;
  totalBuiltUpAreaSqM: number;
  totalPoints: number;
  totalWires: number;
  interFloorWireCount: number;
  activeCircuitCount: number;
  totalWireLengthM: number;
  wireLengthByCategory: Record<WireCategory, number>;
  floorRows: FloorSummaryRow[];
  issues: ValidationIssue[];
}

const STANDARD_CIRCUITS: CircuitId[] = [
  'CKT-L1 (Lighting)',
  'CKT-L2 (Bedrooms)',
  'CKT-P1 (Kitchen)',
  'CKT-P2 (Power 16A)',
];

/**
 * Single authoritative engineering reconciliation engine used by PDF Drawing Export,
 * Excel BOQ Export, and Diagnostics so every table and cover metric reconciles 100%.
 *
 * Definitions:
 * - Total Electrical Items = Branch Load Points + Distribution Equipment (DB + Earthing)
 * - Sum of Floor Schedule pointCount (+ Orphaned Floor row if any) === Total Electrical Items
 * - Sum of Circuit Schedule pointCount (including Distribution & Unassigned rows) === Total Electrical Items
 * - Sum of Component Summary quantity === Total Electrical Items
 * - Sum of loadWatts across Floors, Circuits, and Components === Total Connected Load (W)
 */
export function computeReconciledElectricalSchedule(
  project: ProjectData
): ReconciledElectricalSchedule {
  const { lengthM, widthM } = siteToMeters(project.site);
  const floors = getProjectFloors(project);
  const floorNums = new Set(floors.map((f) => f.floor));
  const wires = project.wires ?? [];

  const wireLengthByCategory: Record<WireCategory, number> = {
    phase: 0,
    neutral: 0,
    earth: 0,
    control: 0,
    communication: 0,
  };

  const wireLengthMap = new Map<string, number>();
  let totalWireLengthM = 0;
  let interFloorWireCount = 0;

  wires.forEach((w) => {
    const len = computeWireLengthMeters(w, project);
    wireLengthMap.set(w.id, len);
    wireLengthByCategory[w.category] += len;
    totalWireLengthM += len;
    if (w.isInterFloor || w.fromFloor !== w.toFloor) interFloorWireCount += 1;
  });

  (Object.keys(wireLengthByCategory) as WireCategory[]).forEach((k) => {
    wireLengthByCategory[k] = Number(wireLengthByCategory[k].toFixed(2));
  });

  const isDistEquip = (p: ElectricalPoint) =>
    p.itemType === 'distribution_board' || p.itemType === 'earthing_point';

  const dbPoints = project.points.filter((p) => p.itemType === 'distribution_board');
  const earthingPoints = project.points.filter((p) => p.itemType === 'earthing_point');
  const branchPoints = project.points.filter((p) => !isDistEquip(p));

  const floorRows: FloorSummaryRow[] = floors.map((fc) => {
    const flBounds = getFloorBoundaryMeters(project, fc.floor);
    const flRooms = project.rooms.filter((r) => getItemFloor(r) === fc.floor);
    const flPoints = project.points.filter((p) => getItemFloor(p) === fc.floor);
    const flDist = flPoints.filter(isDistEquip).length;
    const flWires = wires.filter((w) => w.floor === fc.floor);
    const flWireLen = flWires.reduce((s, w) => s + (wireLengthMap.get(w.id) ?? 0), 0);
    const builtUpAreaSqM = Number(flRooms.reduce((s, r) => s + r.width * r.height, 0).toFixed(2));
    // Staircase slab cutouts arriving at this upper floor (excluding ground floor base)
    const stairVoidAreaSqM = Number(
      (project.staircases ?? [])
        .filter((st) => st.toFloor === fc.floor && st.fromFloor !== fc.floor)
        .reduce((s, st) => {
          const fp = computeStaircaseFootprint(st);
          return s + fp.footprintW * fp.footprintD;
        }, 0)
        .toFixed(2)
    );
    const excludedOpenAreaSqM = Number(Math.max(0, flBounds.areaSqM - builtUpAreaSqM).toFixed(2));
    const overflowAreaSqM = Number(Math.max(0, builtUpAreaSqM - flBounds.areaSqM).toFixed(2));

    return {
      floor: fc.floor,
      name: fc.name,
      kind: fc.kind,
      elevationM: fc.elevationM,
      floorHeightM: fc.floorHeightM,
      slabThicknessM: fc.slabThicknessM,
      floorLengthM: flBounds.lengthM,
      floorWidthM: flBounds.widthM,
      isCustomBoundary: flBounds.isCustom,
      floorFootprintAreaSqM: flBounds.areaSqM,
      roomCount: flRooms.length,
      builtUpAreaSqM,
      stairVoidAreaSqM,
      excludedOpenAreaSqM,
      overflowAreaSqM,
      pointCount: flPoints.length,
      branchPointCount: flPoints.length - flDist,
      distributionCount: flDist,
      wireCount: flWires.length,
      routedLengthM: Number(flWireLen.toFixed(2)),
      loadWatts: flPoints.reduce((s, p) => s + p.wattage, 0),
    };
  });

  // Explicitly capture any orphaned-floor elements so Floor Schedule NEVER silently drops them
  const orphanedRooms = project.rooms.filter((r) => !floorNums.has(getItemFloor(r)));
  const orphanedPoints = project.points.filter((p) => !floorNums.has(getItemFloor(p)));
  const orphanedWires = wires.filter((w) => !floorNums.has(w.floor));
  const orphanedRoomAreaSqM = Number(
    orphanedRooms.reduce((s, r) => s + r.width * r.height, 0).toFixed(2)
  );
  const orphanedFloorRow: FloorSummaryRow | null =
    orphanedRooms.length > 0 || orphanedPoints.length > 0 || orphanedWires.length > 0
      ? {
          floor: -999,
          name: 'Unconfigured Floor (Error)',
          kind: 'upper',
          elevationM: 0,
          floorHeightM: 0,
          slabThicknessM: 0,
          floorLengthM: 0,
          floorWidthM: 0,
          isCustomBoundary: false,
          floorFootprintAreaSqM: 0,
          roomCount: orphanedRooms.length,
          builtUpAreaSqM: orphanedRoomAreaSqM,
          stairVoidAreaSqM: 0,
          excludedOpenAreaSqM: 0,
          overflowAreaSqM: orphanedRoomAreaSqM,
          pointCount: orphanedPoints.length,
          branchPointCount: orphanedPoints.filter((p) => !isDistEquip(p)).length,
          distributionCount: orphanedPoints.filter(isDistEquip).length,
          wireCount: orphanedWires.length,
          routedLengthM: Number(
            orphanedWires.reduce((s, w) => s + (wireLengthMap.get(w.id) ?? 0), 0).toFixed(2)
          ),
          loadWatts: orphanedPoints.reduce((s, p) => s + p.wattage, 0),
          isOrphaned: true,
        }
      : null;

  // Build reconciled Circuit Schedule rows (branch circuits + unassigned + distribution equipment)
  const circuitOrder: string[] = [...STANDARD_CIRCUITS];
  branchPoints.forEach((p) => {
    if (p.circuit && !circuitOrder.includes(p.circuit)) {
      circuitOrder.push(p.circuit);
    }
  });

  const circuitRows: ReconciledCircuitRow[] = [];
  for (const ckt of circuitOrder) {
    const pts = branchPoints.filter((p) => p.circuit === ckt);
    const cktWires = wires.filter((w) => w.circuit === ckt);
    const routedLen = Number(
      cktWires.reduce((s, w) => s + (wireLengthMap.get(w.id) ?? 0), 0).toFixed(2)
    );
    const watts = pts.reduce((s, p) => s + p.wattage, 0);
    const cfg = project.circuitCableConfigs?.[ckt as CircuitId];
    const wireSampleSize = cktWires.find((w) => w.cableSizeSqMm && w.cableSizeSqMm > 0)?.cableSizeSqMm ?? null;
    const effectiveSize = cfg?.cableSizeSqMm ?? wireSampleSize;
    const range = getCircuitCableRange(ckt as CircuitId);
    const check = validateCableSizeForCircuit(ckt as CircuitId, effectiveSize);
    const statusNote =
      pts.length === 0
        ? 'Spare / No load'
        : check.status === 'out-of-range'
          ? 'Verify size'
          : check.status === 'unset'
            ? 'Size unset'
            : cktWires.length === 0
              ? 'Not routed'
              : 'OK';

    circuitRows.push({
      circuit: ckt,
      kind: getCircuitKind(ckt as CircuitId),
      pointCount: pts.length,
      loadWatts: watts,
      loadKw: Number((watts / 1000).toFixed(2)),
      currentAmps: Number((watts / 230).toFixed(1)),
      cableSizeSqMm: effectiveSize,
      cableMaterial: cfg?.cableMaterial ?? 'Copper',
      routedWireCount: cktWires.length,
      routedLengthM: routedLen,
      rangeLabel: `${range.minSqMm}–${range.maxSqMm} mm²`,
      statusNote,
    });
  }

  // Unassigned branch points (if any exist without circuit)
  const unassignedBranch = branchPoints.filter((p) => !p.circuit);
  const unassignedWires = wires.filter((w) => !w.circuit);
  if (unassignedBranch.length > 0 || unassignedWires.length > 0) {
    const watts = unassignedBranch.reduce((s, p) => s + p.wattage, 0);
    const routedLen = Number(
      unassignedWires.reduce((s, w) => s + (wireLengthMap.get(w.id) ?? 0), 0).toFixed(2)
    );
    circuitRows.push({
      circuit: 'Unassigned Circuit',
      kind: 'unassigned',
      pointCount: unassignedBranch.length,
      loadWatts: watts,
      loadKw: Number((watts / 1000).toFixed(2)),
      currentAmps: Number((watts / 230).toFixed(1)),
      cableSizeSqMm: null,
      cableMaterial: 'Copper',
      routedWireCount: unassignedWires.length,
      routedLengthM: routedLen,
      rangeLabel: 'Assign circuit',
      statusNote: 'Action req.',
    });
  }

  // Distribution & Earthing Equipment row (always reconciled explicitly so sum(circuitRows) === totalElectricalItems)
  const distPoints = [...dbPoints, ...earthingPoints];
  if (distPoints.length > 0) {
    const distWatts = distPoints.reduce((s, p) => s + p.wattage, 0);
    circuitRows.push({
      circuit: 'Distribution & Earthing (DB / EP)',
      kind: 'distribution',
      pointCount: distPoints.length,
      loadWatts: distWatts,
      loadKw: Number((distWatts / 1000).toFixed(2)),
      currentAmps: Number((distWatts / 230).toFixed(1)),
      cableSizeSqMm: earthingPoints[0]?.earthingConfig?.earthConductorSizeSqMm ?? null,
      cableMaterial: 'Copper',
      routedWireCount: 0,
      routedLengthM: 0,
      rangeLabel: 'Main / PE',
      statusNote: dbPoints.length > 0 && earthingPoints.length > 0 ? 'DB + PE Ready' : 'Incomplete',
    });
  }

  // Reconciled component summary grouped by itemType
  const compMap = new Map<string, ReconciledComponentRow>();
  project.points.forEach((pt) => {
    const existing = compMap.get(pt.itemType);
    if (existing) {
      existing.quantity += 1;
      existing.totalWattage += pt.wattage;
      existing.estimatedCost += pt.unitCost;
    } else {
      compMap.set(pt.itemType, {
        itemType: pt.itemType,
        name: pt.name.split('—')[0].trim() || pt.itemType,
        category: pt.category,
        quantity: 1,
        totalWattage: pt.wattage,
        estimatedCost: pt.unitCost,
      });
    }
  });
  const componentRows = Array.from(compMap.values());

  const totalConnectedLoadWatts = project.points.reduce((s, p) => s + p.wattage, 0);
  const validFloorBuiltUpAreaSqM = Number(
    floorRows.reduce((s, r) => s + r.builtUpAreaSqM, 0).toFixed(2)
  );
  const totalBuiltUpAreaSqM = Number((validFloorBuiltUpAreaSqM + orphanedRoomAreaSqM).toFixed(2));
  const siteFootprintAreaSqM = Number((lengthM * widthM).toFixed(2));
  const totalFloorFootprintAreaSqM = Number(
    floorRows.reduce((s, r) => s + r.floorFootprintAreaSqM, 0).toFixed(2)
  );
  const groundRow = floorRows.find((r) => r.kind === 'ground' || r.floor === 1) ?? floorRows[0];
  const buildingFootprintAreaSqM = Number(
    (groundRow?.floorFootprintAreaSqM ?? siteFootprintAreaSqM).toFixed(2)
  );
  const totalExcludedOpenAreaSqM = Number(
    floorRows.reduce((s, r) => s + r.excludedOpenAreaSqM, 0).toFixed(2)
  );
  const totalSiteGrossAreaSqM = totalFloorFootprintAreaSqM;
  const geomBounds = computeActualGeometryBounds(project);

  const issues = validateBuildingAndElectrical(project);
  const errorCount = issues.filter((i) => i.severity === 'error').length;
  const warningCount = issues.filter((i) => i.severity === 'warning').length;
  const infoCount = issues.filter((i) => i.severity === 'info').length;

  return {
    siteLengthM: Number(lengthM.toFixed(3)),
    siteWidthM: Number(widthM.toFixed(3)),
    siteFootprintAreaSqM,
    buildingFootprintAreaSqM,
    totalFloorFootprintAreaSqM,
    totalSiteGrossAreaSqM,
    totalBuiltUpAreaSqM,
    validFloorBuiltUpAreaSqM,
    totalExcludedOpenAreaSqM,
    orphanedRoomAreaSqM,
    actualGeometrySpanXM: geomBounds.spanXM,
    actualGeometrySpanYM: geomBounds.spanYM,
    totalElectricalItems: project.points.length,
    branchLoadPointsCount: branchPoints.length,
    distributionEquipmentCount: distPoints.length,
    totalConnectedLoadWatts,
    totalConnectedLoadKw: Number((totalConnectedLoadWatts / 1000).toFixed(2)),
    estimatedCurrentAmps: Number((totalConnectedLoadWatts / 230).toFixed(1)),
    floorRows,
    orphanedFloorRow,
    circuitRows,
    componentRows,
    totalWires: wires.length,
    interFloorWireCount,
    totalWireLengthM: Number(totalWireLengthM.toFixed(2)),
    wireLengthByCategory,
    dbPoints,
    earthingPoints,
    issues,
    errorCount,
    warningCount,
    infoCount,
  };
}

export function computeBuildingElectricalSummary(project: ProjectData): BuildingElectricalSummary {
  const reconciled = computeReconciledElectricalSchedule(project);
  const buildingType = inferBuildingType(project);
  const activeCircuitCount = reconciled.circuitRows.filter(
    (c) => (c.kind === 'lighting' || c.kind === 'power') && (c.pointCount > 0 || c.routedWireCount > 0)
  ).length;

  return {
    buildingType,
    buildingTypeLabel: BUILDING_TYPE_LABELS[buildingType],
    floorCount: reconciled.floorRows.length,
    totalBuiltUpAreaSqM: reconciled.totalBuiltUpAreaSqM,
    totalPoints: reconciled.totalElectricalItems,
    totalWires: reconciled.totalWires,
    interFloorWireCount: reconciled.interFloorWireCount,
    activeCircuitCount,
    totalWireLengthM: reconciled.totalWireLengthM,
    wireLengthByCategory: reconciled.wireLengthByCategory,
    floorRows: reconciled.orphanedFloorRow
      ? [...reconciled.floorRows, reconciled.orphanedFloorRow]
      : reconciled.floorRows,
    issues: reconciled.issues,
  };
}

// ============================================================
// AUTHORITATIVE RECONCILED ELECTRICAL BOQ ENGINE (PDF + EXCEL)
// ============================================================

export type BoqPriceSource = 'catalogue' | 'project' | 'override' | 'missing';

export interface ReconciledBoqRow {
  kind: 'component' | 'cable' | 'manual';
  productCategory: string;
  /** Canonical BOQ row key (matches buildPointBoqKey for component rows, or addedBoqRows id for manual rows) */
  boqKey?: string;
  itemType?: ElectricalItemType | 'custom';
  libraryItemId?: string;
  productId?: string;
  manufacturerId?: string | null;
  manufacturer: string;
  brand: string;
  productName: string;
  model: string;
  specification: string;
  variantId?: string | null;
  variantSku?: string;
  variantLabel?: string;
  ratedLoadW: number;
  totalLoadW: number;
  circuits: string;
  cableSize: string;
  unit: string;
  quantity: number;
  mrp?: number | null;
  discountPercent?: number | null;
  unitPrice: number | null;
  priceSource: BoqPriceSource;
  gstPercent: number | null;
  subtotal: number | null;
  gstAmount: number | null;
  total: number | null;
  priceCapturedAt?: string;
  notes: string;
  linkedPointIds?: string[];
  hasManualOverride?: boolean;
  quantityDelta?: number;
  wattageDelta?: number;
  /** Raw live design values before summaryOverrides (component rows only) */
  liveSnapshot?: {
    productName: string;
    category: string;
    quantity: number;
    unitPrice: number;
    totalWattage: number;
    estimatedCost: number;
    manufacturerId?: string | null;
    manufacturer?: string;
  };
}

export interface ReconciledBoqCategorySubtotal {
  category: string;
  itemLines: number;
  totalQty: number;
  unit: string;
  totalLoadW: number;
  subtotal: number;
  gstAmount: number;
  total: number;
  unpricedLines: number;
}

export interface ReconciledFloorBoq {
  floor: number;
  floorName: string;
  elevationM: number;
  isOrphaned?: boolean;
  rows: ReconciledBoqRow[];
  componentQty: number;
  cableLengthM: number;
  loadWatts: number;
  subtotalConfigured: number;
  gstConfigured: number;
  grandTotalConfigured: number;
  unpricedRowCount: number;
}

export interface ReconciledBoqResult {
  allowancePercent: number;
  rows: ReconciledBoqRow[];
  categorySubtotals: ReconciledBoqCategorySubtotal[];
  floorBoqs: ReconciledFloorBoq[];
  orphanedFloorBoq: ReconciledFloorBoq | null;
  totalComponentQty: number;
  totalCableLengthM: number;
  totalLoadWatts: number;
  /** Exact subtotal/GST/grand total for Smart BOQ items (component + manual rows) */
  itemsSubtotalConfigured: number;
  itemsGstConfigured: number;
  itemsGrandTotalConfigured: number;
  /** Exact subtotal/GST/grand total for priced cable schedule rows (0 when cables are unpriced) */
  cableSubtotalConfigured: number;
  cableGstConfigured: number;
  cableGrandTotalConfigured: number;
  subtotalConfigured: number;
  totalGstConfigured: number;
  grandTotalConfigured: number;
  unpricedRowCount: number;
  overrideRowCount: number;
}

export interface EffectiveSmartBoqRow extends BoqRow {
  key: string;
  unitPrice: number;
  priceSource: BoqPriceSource;
  gstAmount: number | null;
  totalWithGst: number;
  isCustom: boolean;
  hasManualOverride: boolean;
  quantityDelta: number;
  wattageDelta: number;
  live?: BoqRow;
}

export interface EffectiveSmartBoqTotals {
  totalPoints: number;
  totalWatts: number;
  totalKw: number;
  estimatedAmps: number;
  subtotalInr: number;
  configuredGstInr: number;
  grandTotalInr: number;
  cableSubtotalInr: number;
  cableGstInr: number;
  consolidatedSubtotalInr: number;
  consolidatedGstInr: number;
  consolidatedGrandTotalInr: number;
}

export interface EffectiveSmartBoqResult {
  rows: EffectiveSmartBoqRow[];
  totals: EffectiveSmartBoqTotals;
  reconciledBoq: ReconciledBoqResult;
  wireConsumption: WireConsumptionSummary;
  wireAllowancePct: number;
}

export interface EffectiveBoqSnapshotRow {
  key: string;
  kind: 'component' | 'manual';
  productName: string;
  category: string;
  manufacturer: string;
  manufacturerId?: string | null;
  brand?: string;
  modelNumber?: string;
  specification?: string;
  unit: string;
  quantity: number;
  unitPrice: number;
  totalWattage: number;
  estimatedCost: number;
  gstPercent: number | null;
  gstAmount: number | null;
  totalWithGst: number;
  priceSource: BoqPriceSource;
  isCustom: boolean;
  hasManualOverride: boolean;
}

export interface EffectiveBoqSnapshot {
  projectName: string;
  projectRefCode: string;
  wireAllowancePct: number;
  rows: EffectiveBoqSnapshotRow[];
  cableRows: Array<{
    productName: string;
    category: string;
    manufacturer: string;
    cableSize: string;
    unit: string;
    quantity: number;
    unitPrice: number | null;
    subtotal: number | null;
    gstPercent: number | null;
    gstAmount: number | null;
    total: number | null;
  }>;
  wireConsumption: WireConsumptionSummary;
  totals: EffectiveSmartBoqTotals;
}

function isPlainItemTypeBoqPoint(
  pt: Pick<ElectricalPoint, 'productId' | 'libraryItemId' | 'manufacturerId' | 'manufacturer' | 'variantSku'>
): boolean {
  return (
    !pt.productId &&
    !pt.libraryItemId &&
    !pt.manufacturerId &&
    !(pt.manufacturer && pt.manufacturer.trim()) &&
    !pt.variantSku
  );
}

function isBoqKeyDeleted(
  boqRowKey: string,
  pt: Pick<
    ElectricalPoint,
    'itemType' | 'productId' | 'libraryItemId' | 'manufacturerId' | 'manufacturer' | 'variantSku'
  >,
  deletedKeys: Set<string>
): boolean {
  if (deletedKeys.has(boqRowKey)) return true;
  if (isPlainItemTypeBoqPoint(pt) && deletedKeys.has(pt.itemType)) return true;
  return false;
}

function findBoqRowOverride(
  boqRowKey: string,
  pt: Pick<
    ElectricalPoint,
    'itemType' | 'productId' | 'libraryItemId' | 'manufacturerId' | 'manufacturer' | 'variantSku'
  >,
  boqEdits?: Record<string, BoqRowOverride>
): BoqRowOverride | undefined {
  if (!boqEdits) return undefined;
  if (Object.prototype.hasOwnProperty.call(boqEdits, boqRowKey)) {
    return boqEdits[boqRowKey];
  }
  if (isPlainItemTypeBoqPoint(pt) && Object.prototype.hasOwnProperty.call(boqEdits, pt.itemType)) {
    return boqEdits[pt.itemType];
  }
  return undefined;
}

function resolveBoqPointRate(
  pt: ElectricalPoint,
  boqUnitPriceOverride?: number
): {
  price: number | null;
  source: BoqPriceSource;
  note: string;
} {
  if (
    typeof boqUnitPriceOverride === 'number' &&
    Number.isFinite(boqUnitPriceOverride) &&
    boqUnitPriceOverride >= 0
  ) {
    return {
      price: Number(boqUnitPriceOverride.toFixed(2)),
      source: 'override',
      note: 'BOQ Price/Unit override',
    };
  }
  if (
    typeof pt.manualPriceOverride === 'number' &&
    Number.isFinite(pt.manualPriceOverride) &&
    pt.manualPriceOverride >= 0
  ) {
    return {
      price: Number(pt.manualPriceOverride.toFixed(2)),
      source: 'override',
      note: 'Manual override',
    };
  }
  if (typeof pt.unitCost === 'number' && Number.isFinite(pt.unitCost) && pt.unitCost > 0) {
    return {
      price: Number(pt.unitCost.toFixed(2)),
      source: pt.productId ? 'catalogue' : 'project',
      note: pt.productId ? 'Linked product catalogue' : 'Project rate',
    };
  }
  return {
    price: null,
    source: 'missing',
    note: 'Rate not configured — enter verified supplier rate',
  };
}

function resolveBoqPointSpec(pt: ElectricalPoint): string {
  if (pt.specification) return pt.specification;
  if (pt.itemType === 'distribution_board' && pt.dbConfig) {
    return `${pt.dbConfig.phaseType}, ${pt.dbConfig.incomingRatingAmps}A Incomer, ${pt.dbConfig.waysCount} Ways, ${pt.dbConfig.rccbSensitivityMa}mA RCCB`;
  }
  if (pt.itemType === 'earthing_point' && pt.earthingConfig) {
    return `${pt.earthingConfig.earthingType}, Target <= ${pt.earthingConfig.targetResistanceOhm} Ohm, ${pt.earthingConfig.earthConductorSizeSqMm} sq.mm Earth Conductor`;
  }
  return `${pt.wattage}W · ${pt.voltage}V · ${pt.circuit || 'Unassigned Circuit'}`;
}

function buildBoqRowsForSubset(
  points: ElectricalPoint[],
  wires: ElectricalWire[],
  project: ProjectData,
  allowancePct: number,
  applyProjectDeltas: boolean = true
): ReconciledBoqRow[] {
  const overrides = project.summaryOverrides ?? {};
  const deletedKeys = new Set(overrides.deletedBoqKeys ?? []);
  const boqEdits = overrides.boqEdits;

  interface ComponentGroupAcc {
    boqKey: string;
    representativePt: ElectricalPoint;
    liveQty: number;
    liveTotalWattage: number;
    liveEstimatedCost: number;
    gstPercent: number | null;
    circuitSet: Set<string>;
    linkedPointIds: string[];
  }

  const grouped = new Map<string, ComponentGroupAcc>();

  points.forEach((pt) => {
    const effectivePtCost =
      typeof pt.manualPriceOverride === 'number' &&
      Number.isFinite(pt.manualPriceOverride) &&
      pt.manualPriceOverride >= 0
        ? pt.manualPriceOverride
        : pt.unitCost;
    const boqRowKey = buildPointBoqKey(pt, Number(effectivePtCost.toFixed(2)));

    if (isBoqKeyDeleted(boqRowKey, pt, deletedKeys)) {
      return;
    }

    const circuitLabel =
      pt.itemType === 'distribution_board' || pt.itemType === 'earthing_point'
        ? 'Main Distribution / PE'
        : pt.circuit || 'Unassigned';
    const ptGst =
      typeof pt.gstPercent === 'number' && Number.isFinite(pt.gstPercent) && pt.gstPercent >= 0
        ? pt.gstPercent
        : null;

    const existing = grouped.get(boqRowKey);
    if (existing) {
      existing.liveQty += 1;
      existing.liveTotalWattage += pt.wattage;
      existing.liveEstimatedCost = Number((existing.liveEstimatedCost + effectivePtCost).toFixed(2));
      existing.circuitSet.add(circuitLabel);
      existing.linkedPointIds.push(pt.id);
      if (existing.gstPercent === null && ptGst !== null) {
        existing.gstPercent = ptGst;
      }
    } else {
      grouped.set(boqRowKey, {
        boqKey: boqRowKey,
        representativePt: pt,
        liveQty: 1,
        liveTotalWattage: pt.wattage,
        liveEstimatedCost: Number(effectivePtCost.toFixed(2)),
        gstPercent: ptGst,
        circuitSet: new Set<string>([circuitLabel]),
        linkedPointIds: [pt.id],
      });
    }
  });

  const catalogOrder: Array<ElectricalItemType | 'custom'> = ELECTRICAL_CATALOG.map(
    (c) => c.itemType
  );

  const componentRows: ReconciledBoqRow[] = Array.from(grouped.values())
    .sort(
      (a, b) =>
        catalogOrder.indexOf(a.representativePt.itemType) -
        catalogOrder.indexOf(b.representativePt.itemType)
    )
    .map((grp) => {
      const pt = grp.representativePt;
      const boqEdit = findBoqRowOverride(grp.boqKey, pt, boqEdits);
      const catMeta = CATALOG_MAP[pt.itemType];
      const libItem = pt.libraryItemId ? ELECTRICAL_LIBRARY_BY_ID[pt.libraryItemId] : undefined;

      const liveUnitPrice =
        grp.liveQty > 0 ? Number((grp.liveEstimatedCost / grp.liveQty).toFixed(2)) : 0;
      const quantityDelta =
        applyProjectDeltas &&
        typeof boqEdit?.quantityDelta === 'number' &&
        Number.isFinite(boqEdit.quantityDelta)
          ? boqEdit.quantityDelta
          : 0;
      const wattageDelta =
        applyProjectDeltas &&
        typeof boqEdit?.wattageDelta === 'number' &&
        Number.isFinite(boqEdit.wattageDelta)
          ? boqEdit.wattageDelta
          : 0;

      const effectiveQty = Math.max(0, grp.liveQty + quantityDelta);
      const effectiveTotalLoadW = Math.max(0, grp.liveTotalWattage + wattageDelta);
      const ratedLoadW =
        grp.liveQty > 0 ? Math.round(grp.liveTotalWattage / grp.liveQty) : pt.wattage;

      let price: number | null;
      let source: BoqPriceSource;
      let note: string;

      if (
        typeof boqEdit?.unitPrice === 'number' &&
        Number.isFinite(boqEdit.unitPrice) &&
        boqEdit.unitPrice >= 0
      ) {
        price = Number(boqEdit.unitPrice.toFixed(2));
        source = 'override';
        note = 'BOQ Price/Unit override';
      } else if (
        applyProjectDeltas &&
        typeof boqEdit?.costDelta === 'number' &&
        Number.isFinite(boqEdit.costDelta)
      ) {
        price =
          effectiveQty > 0
            ? Number((Math.max(0, grp.liveEstimatedCost + boqEdit.costDelta) / effectiveQty).toFixed(2))
            : liveUnitPrice;
        source = 'override';
        note = 'BOQ cost override';
      } else {
        const rateInfo = resolveBoqPointRate(pt);
        price = rateInfo.price;
        source = rateInfo.source;
        note = rateInfo.note;
      }

      const defaultCategory =
        pt.libraryCategory || (libItem ? libItem.category : catMeta ? catMeta.boqCategory : pt.category);
      const defaultProductName = pt.productId
        ? pt.name
        : pt.librarySubcategory || (libItem ? libItem.name : catMeta?.productName ?? pt.name);
      const defaultManufacturer = pt.manufacturer?.trim() || GENERIC_COMPANY_LABEL;

      const category =
        boqEdit?.category !== undefined && boqEdit.category.trim() !== ''
          ? boqEdit.category
          : boqEdit?.category !== undefined
            ? boqEdit.category
            : defaultCategory;
      const productName = boqEdit?.productName !== undefined ? boqEdit.productName : defaultProductName;
      const manufacturerId =
        boqEdit?.manufacturerId !== undefined ? boqEdit.manufacturerId : pt.manufacturerId;
      const manufacturer =
        boqEdit?.manufacturer !== undefined
          ? boqEdit.manufacturer.trim() || GENERIC_COMPANY_LABEL
          : defaultManufacturer;
      const brand =
        pt.brand?.trim() ||
        (manufacturer !== GENERIC_COMPANY_LABEL ? manufacturer : GENERIC_COMPANY_LABEL);
      const model = boqEdit?.modelNumber?.trim() || pt.modelNumber?.trim() || 'Not specified';
      const spec = boqEdit?.specification?.trim() || resolveBoqPointSpec(pt);
      const unit = pt.unit?.trim() || libItem?.unit || 'Nos';

      const rawMrp = boqEdit?.mrp !== undefined ? boqEdit.mrp : pt.mrp;
      const mrp =
        typeof rawMrp === 'number' && Number.isFinite(rawMrp) && rawMrp > 0
          ? Number(rawMrp.toFixed(2))
          : null;
      const rawDiscount =
        boqEdit?.discountPercent !== undefined ? boqEdit.discountPercent : pt.discountPercent;
      const discountPercent =
        typeof rawDiscount === 'number' && Number.isFinite(rawDiscount) && rawDiscount >= 0
          ? Number(rawDiscount.toFixed(2))
          : mrp !== null && price !== null && mrp > price
            ? Number((((mrp - price) / mrp) * 100).toFixed(2))
            : null;
      const rawGst = boqEdit?.gstPercent !== undefined ? boqEdit.gstPercent : grp.gstPercent;
      const gstPct =
        typeof rawGst === 'number' && Number.isFinite(rawGst) && rawGst >= 0 ? rawGst : null;

      const subtotal = price !== null ? Number((effectiveQty * price).toFixed(2)) : null;
      const gstAmt =
        subtotal !== null && gstPct !== null
          ? Number(((subtotal * gstPct) / 100).toFixed(2))
          : null;
      const total = subtotal !== null ? Number((subtotal + (gstAmt ?? 0)).toFixed(2)) : null;

      const noteParts: string[] = [
        discountPercent !== null && discountPercent > 0
          ? `${note} (${discountPercent}% off MRP)`
          : note,
      ];
      if (quantityDelta !== 0) {
        noteParts.push(
          `Qty override (${grp.liveQty} ${quantityDelta > 0 ? '+' : ''}${quantityDelta} = ${effectiveQty})`
        );
      }

      return {
        kind: 'component' as const,
        boqKey: grp.boqKey,
        itemType: pt.itemType,
        ...(pt.libraryItemId ? { libraryItemId: pt.libraryItemId } : {}),
        ...(boqEdit?.productId ?? pt.productId ? { productId: boqEdit?.productId ?? pt.productId } : {}),
        ...(manufacturerId !== undefined ? { manufacturerId } : {}),
        productCategory: category,
        manufacturer,
        brand,
        productName,
        model,
        specification: spec,
        ...(boqEdit?.variantId !== undefined
          ? { variantId: boqEdit.variantId }
          : pt.variantId !== undefined
            ? { variantId: pt.variantId }
            : {}),
        ...(boqEdit?.variantSku ?? pt.variantSku
          ? { variantSku: boqEdit?.variantSku ?? pt.variantSku }
          : {}),
        ...(boqEdit?.variantLabel ?? pt.variantLabel
          ? { variantLabel: boqEdit?.variantLabel ?? pt.variantLabel }
          : {}),
        ratedLoadW,
        totalLoadW: effectiveTotalLoadW,
        circuits: Array.from(grp.circuitSet).join(', '),
        cableSize: '—',
        unit,
        quantity: effectiveQty,
        mrp,
        discountPercent,
        unitPrice: price,
        priceSource: source,
        gstPercent: gstPct,
        subtotal,
        gstAmount: gstAmt,
        total,
        priceCapturedAt: boqEdit?.priceCapturedAt ?? pt.priceCapturedAt,
        notes: noteParts.join(' · '),
        linkedPointIds: grp.linkedPointIds,
        hasManualOverride: Boolean(boqEdit),
        quantityDelta,
        wattageDelta,
        liveSnapshot: {
          productName: defaultProductName,
          category: defaultCategory,
          quantity: grp.liveQty,
          unitPrice: liveUnitPrice,
          totalWattage: grp.liveTotalWattage,
          estimatedCost: grp.liveEstimatedCost,
          manufacturerId: pt.manufacturerId,
          manufacturer: pt.manufacturer,
        },
      };
    });

  // Group routed cables strictly from actual computed wire lengths (> 0m only when valid routes exist)
  const wireGroups = new Map<
    string,
    {
      manufacturer: string;
      brand: string;
      productCategory: string;
      productName: string;
      model: string;
      spec: string;
      cableSize: string;
      unit: string;
      circuitSet: Set<string>;
      rawLengthM: number;
      mrp: number | null;
      discountPercent: number | null;
      unitPrice: number | null;
      gstPercent: number | null;
      priceCapturedAt?: string;
    }
  >();

  wires.forEach((w) => {
    const lenM = computeWireLengthMeters(w, project);
    if (lenM <= 0) return;
    const cktCfg = w.circuit ? project.circuitCableConfigs?.[w.circuit] : undefined;
    const effectiveSize = w.cableSizeSqMm ?? cktCfg?.cableSizeSqMm ?? null;
    const sizeLabel =
      effectiveSize !== null && effectiveSize > 0 ? `${effectiveSize} sq.mm` : 'Not specified';
    const manufacturer =
      w.manufacturer?.trim() || cktCfg?.manufacturer?.trim() || 'Not specified';
    const brand =
      w.brand?.trim() ||
      cktCfg?.brand?.trim() ||
      (manufacturer !== 'Not specified' ? manufacturer : 'Not specified');
    const productCategory =
      w.productCategory?.trim() || cktCfg?.productCategory?.trim() || 'Cables & Wires';
    const linkedName = w.productName?.trim() || cktCfg?.productName?.trim();
    const productName = linkedName
      ? `${linkedName} (${WIRE_CATEGORY_LABELS[w.category]})`
      : `${WIRE_CATEGORY_LABELS[w.category]} — ${w.wireType}`;
    const model = w.modelNumber?.trim() || cktCfg?.modelNumber?.trim() || 'Not specified';
    const linkedSpec = w.specification?.trim() || cktCfg?.specification?.trim();
    const spec = linkedSpec
      ? `${linkedSpec} · ${w.cableMaterial}, ${w.cores}C, ${w.phaseDesignation}`
      : `${w.cableMaterial}, ${w.cores}C, ${w.phaseDesignation}`;
    const unit = w.unit?.trim() || cktCfg?.unit?.trim() || 'm';
    const rawUnitPrice =
      w.unitPricePerM !== undefined ? w.unitPricePerM : cktCfg?.unitPricePerM;
    const unitPrice =
      typeof rawUnitPrice === 'number' && Number.isFinite(rawUnitPrice) && rawUnitPrice > 0
        ? Number(rawUnitPrice.toFixed(2))
        : null;
    const rawMrp = w.mrpPerM !== undefined ? w.mrpPerM : cktCfg?.mrpPerM;
    const mrp =
      typeof rawMrp === 'number' && Number.isFinite(rawMrp) && rawMrp > 0
        ? Number(rawMrp.toFixed(2))
        : null;
    const rawDiscount =
      w.discountPercent !== undefined ? w.discountPercent : cktCfg?.discountPercent;
    const discountPercent =
      typeof rawDiscount === 'number' && Number.isFinite(rawDiscount) && rawDiscount >= 0
        ? Number(rawDiscount.toFixed(2))
        : mrp !== null && unitPrice !== null && mrp > unitPrice
          ? Number((((mrp - unitPrice) / mrp) * 100).toFixed(2))
          : null;
    const rawGst = w.gstPercent !== undefined ? w.gstPercent : cktCfg?.gstPercent;
    const gstPercent =
      typeof rawGst === 'number' && Number.isFinite(rawGst) && rawGst >= 0 ? rawGst : null;
    const priceCapturedAt = w.priceCapturedAt ?? cktCfg?.priceCapturedAt;
    const cktName = w.circuit || 'Unassigned';

    const key = [
      manufacturer,
      brand,
      model,
      productName,
      sizeLabel,
      w.category,
      w.cableMaterial,
      unitPrice ?? 'NA',
      discountPercent ?? 'NA',
      gstPercent ?? 'NA',
    ].join('||');
    const ex = wireGroups.get(key);
    if (ex) {
      ex.rawLengthM += lenM;
      ex.circuitSet.add(cktName);
    } else {
      wireGroups.set(key, {
        manufacturer,
        brand,
        productCategory,
        productName,
        model,
        spec,
        cableSize: sizeLabel,
        unit,
        circuitSet: new Set([cktName]),
        rawLengthM: lenM,
        mrp,
        discountPercent,
        unitPrice,
        gstPercent,
        priceCapturedAt,
      });
    }
  });

  const rows: ReconciledBoqRow[] = [...componentRows];

  wireGroups.forEach((wg) => {
    const rawM = Number(wg.rawLengthM.toFixed(2));
    const qtyM = Number((rawM * (1 + allowancePct / 100)).toFixed(2));
    const sub = wg.unitPrice !== null ? Number((wg.unitPrice * qtyM).toFixed(2)) : null;
    const gstAmt =
      sub !== null && wg.gstPercent !== null
        ? Number(((sub * wg.gstPercent) / 100).toFixed(2))
        : null;
    const total = sub !== null ? Number((sub + (gstAmt ?? 0)).toFixed(2)) : null;
    const priceSource: BoqPriceSource =
      wg.unitPrice !== null ? (wg.manufacturer !== 'Not specified' ? 'catalogue' : 'project') : 'missing';

    rows.push({
      kind: 'cable',
      productCategory: wg.productCategory,
      manufacturer: wg.manufacturer,
      brand: wg.brand,
      productName: wg.productName,
      model: wg.model,
      specification: wg.spec,
      ratedLoadW: 0,
      totalLoadW: 0,
      circuits: Array.from(wg.circuitSet).join(', '),
      cableSize: wg.cableSize,
      unit: wg.unit,
      quantity: qtyM,
      mrp: wg.mrp,
      discountPercent: wg.discountPercent,
      unitPrice: wg.unitPrice,
      priceSource,
      gstPercent: wg.gstPercent,
      subtotal: sub,
      gstAmount: gstAmt,
      total,
      priceCapturedAt: wg.priceCapturedAt,
      notes:
        wg.unitPrice === null
          ? `Routed ${rawM.toFixed(2)}m${allowancePct > 0 ? ` (+${allowancePct}% allowance)` : ''} · Rate not configured`
          : allowancePct > 0
            ? `Routed ${rawM.toFixed(2)}m + ${allowancePct}% procurement allowance`
            : `Calculated from routed wire geometry (${rawM.toFixed(2)}m)`,
    });
  });

  return rows;
}

/**
 * Single authoritative BOQ reconciliation engine shared by Smart BOQ UI,
 * Contractor Quotation Snapshots, Excel BOQ Export (all sheets), and PDF Summary & BOQ Sheet (S-01).
 * Guarantees 100% reconciliation of quantities, manual overrides (quantityDelta, wattageDelta,
 * deletedBoqKeys, addedBoqRows, rate/label/category/manufacturer overrides), loads, cable lengths,
 * GST, floor-wise subtotals, and consolidated grand totals — never inventing missing prices.
 */
export function computeReconciledBoq(
  project: ProjectData,
  options: { cableAllowancePercent?: number } = {}
): ReconciledBoqResult {
  const allowancePercent = Math.max(0, Math.min(30, options.cableAllowancePercent ?? 0));
  const floors = getProjectFloors(project);
  const floorNums = new Set(floors.map((f) => f.floor));
  const wires = project.wires ?? [];

  const rows = buildBoqRowsForSubset(project.points, wires, project, allowancePercent, true);

  // Include explicit user-added custom / central-catalogue BOQ rows from Project Summary if present
  (project.summaryOverrides?.addedBoqRows ?? []).forEach((row, idx) => {
    const qty = Math.max(0, Number(row.quantity) || 0);
    const totalLoadW = Math.max(0, Number(row.totalWattage) || 0);
    const unitRate =
      typeof row.unitPrice === 'number' && Number.isFinite(row.unitPrice) && row.unitPrice >= 0
        ? Number(row.unitPrice.toFixed(2))
        : qty > 0 && row.estimatedCost > 0
          ? Number((row.estimatedCost / qty).toFixed(2))
          : null;
    const computedCost =
      unitRate !== null
        ? Number((qty * unitRate).toFixed(2))
        : row.estimatedCost > 0
          ? Number(row.estimatedCost.toFixed(2))
          : null;
    const gstPct =
      typeof row.gstPercent === 'number' && Number.isFinite(row.gstPercent) && row.gstPercent >= 0
        ? row.gstPercent
        : null;
    const gstAmt =
      computedCost !== null && gstPct !== null
        ? Number(((computedCost * gstPct) / 100).toFixed(2))
        : null;
    const grandTotal =
      computedCost !== null ? Number((computedCost + (gstAmt ?? 0)).toFixed(2)) : null;
    const mrp =
      typeof row.mrp === 'number' && Number.isFinite(row.mrp) && row.mrp > 0
        ? Number(row.mrp.toFixed(2))
        : null;
    const discountPercent =
      typeof row.discountPercent === 'number' &&
      Number.isFinite(row.discountPercent) &&
      row.discountPercent >= 0
        ? Number(row.discountPercent.toFixed(2))
        : mrp !== null && unitRate !== null && mrp > unitRate
          ? Number((((mrp - unitRate) / mrp) * 100).toFixed(2))
          : null;

    const rowKey = row.id ?? `custom-boq-${idx}`;
    rows.push({
      kind: 'manual',
      boqKey: rowKey,
      itemType: row.itemType,
      ...(row.libraryItemId ? { libraryItemId: row.libraryItemId } : {}),
      ...(row.productId ? { productId: row.productId } : {}),
      ...(row.manufacturerId !== undefined ? { manufacturerId: row.manufacturerId } : {}),
      productCategory: row.category || 'Custom',
      manufacturer: row.manufacturer?.trim() || GENERIC_COMPANY_LABEL,
      brand: row.brand?.trim() || row.manufacturer?.trim() || GENERIC_COMPANY_LABEL,
      productName: row.productName,
      model: row.modelNumber?.trim() || 'Not specified',
      specification:
        row.specification?.trim() ||
        (totalLoadW > 0 ? `${totalLoadW}W total` : 'User-added BOQ row'),
      ...(row.variantId !== undefined ? { variantId: row.variantId } : {}),
      ...(row.variantSku ? { variantSku: row.variantSku } : {}),
      ...(row.variantLabel ? { variantLabel: row.variantLabel } : {}),
      ratedLoadW: qty > 0 ? Math.round(totalLoadW / qty) : 0,
      totalLoadW,
      circuits: 'Manual',
      cableSize: '—',
      unit: row.unit?.trim() || 'Nos',
      quantity: qty,
      mrp,
      discountPercent,
      unitPrice: unitRate,
      priceSource:
        unitRate !== null ? (row.productId ? 'catalogue' : 'override') : 'missing',
      gstPercent: gstPct,
      subtotal: computedCost,
      gstAmount: gstAmt,
      total: grandTotal,
      priceCapturedAt: row.priceCapturedAt,
      notes: row.productId
        ? discountPercent !== null && discountPercent > 0
          ? `Central catalogue BOQ item (${discountPercent}% off MRP)`
          : 'Central catalogue BOQ item'
        : 'Manual override row',
      hasManualOverride: true,
      quantityDelta: 0,
      wattageDelta: 0,
    });
  });

  // Category subtotals
  const catMap = new Map<string, ReconciledBoqCategorySubtotal>();
  rows.forEach((r) => {
    const prev = catMap.get(r.productCategory) ?? {
      category: r.productCategory,
      itemLines: 0,
      totalQty: 0,
      unit: r.unit,
      totalLoadW: 0,
      subtotal: 0,
      gstAmount: 0,
      total: 0,
      unpricedLines: 0,
    };
    prev.itemLines += 1;
    prev.totalQty = Number((prev.totalQty + r.quantity).toFixed(2));
    prev.totalLoadW += r.totalLoadW;
    if (r.subtotal !== null && r.total !== null) {
      prev.subtotal = Number((prev.subtotal + r.subtotal).toFixed(2));
      prev.gstAmount = Number((prev.gstAmount + (r.gstAmount ?? 0)).toFixed(2));
      prev.total = Number((prev.total + r.total).toFixed(2));
    } else {
      prev.unpricedLines += 1;
    }
    catMap.set(r.productCategory, prev);
  });

  const summarizeSubset = (
    floor: number,
    floorName: string,
    elevationM: number,
    pts: ElectricalPoint[],
    flWires: ElectricalWire[],
    isOrphaned?: boolean
  ): ReconciledFloorBoq => {
    // Floor subsets honor deletedBoqKeys and rate/label overrides without duplicating project-wide quantityDelta across floors
    const flRows = buildBoqRowsForSubset(pts, flWires, project, allowancePercent, false);
    let sub = 0;
    let gst = 0;
    let grand = 0;
    let unpriced = 0;
    let cableM = 0;
    let compQty = 0;
    let loadW = 0;
    flRows.forEach((r) => {
      if (r.kind === 'component') {
        compQty += r.quantity;
        loadW += r.totalLoadW;
      }
      if (r.kind === 'cable') cableM += r.quantity;
      if (r.subtotal !== null && r.total !== null) {
        sub += r.subtotal;
        gst += r.gstAmount ?? 0;
        grand += r.total;
      } else {
        unpriced += 1;
      }
    });
    return {
      floor,
      floorName,
      elevationM,
      isOrphaned,
      rows: flRows,
      componentQty: compQty,
      cableLengthM: Number(cableM.toFixed(2)),
      loadWatts: loadW,
      subtotalConfigured: Number(sub.toFixed(2)),
      gstConfigured: Number(gst.toFixed(2)),
      grandTotalConfigured: Number(grand.toFixed(2)),
      unpricedRowCount: unpriced,
    };
  };

  const floorBoqs: ReconciledFloorBoq[] = floors.map((fc) =>
    summarizeSubset(
      fc.floor,
      fc.name,
      fc.elevationM,
      project.points.filter((p) => getItemFloor(p) === fc.floor),
      wires.filter((w) => w.floor === fc.floor)
    )
  );

  const orphanPts = project.points.filter((p) => !floorNums.has(getItemFloor(p)));
  const orphanWires = wires.filter((w) => !floorNums.has(w.floor));
  const orphanedFloorBoq =
    orphanPts.length > 0 || orphanWires.length > 0
      ? summarizeSubset(-999, 'Unconfigured Floor (Error)', 0, orphanPts, orphanWires, true)
      : null;

  let itemsSubtotalConfigured = 0;
  let itemsGstConfigured = 0;
  let itemsGrandTotalConfigured = 0;
  let cableSubtotalConfigured = 0;
  let cableGstConfigured = 0;
  let cableGrandTotalConfigured = 0;
  let unpricedRowCount = 0;
  let overrideRowCount = 0;
  let totalComponentQty = 0;
  let totalCableLengthM = 0;
  let totalLoadWatts = 0;

  rows.forEach((r) => {
    if (r.kind === 'component' || r.kind === 'manual') {
      totalComponentQty += r.quantity;
    }
    if (r.kind === 'cable') {
      totalCableLengthM += r.quantity;
    }
    totalLoadWatts += r.totalLoadW;
    if (r.priceSource === 'override' || r.hasManualOverride) {
      overrideRowCount += 1;
    }
    if (r.subtotal !== null && r.total !== null) {
      if (r.kind === 'cable') {
        cableSubtotalConfigured += r.subtotal;
        cableGstConfigured += r.gstAmount ?? 0;
        cableGrandTotalConfigured += r.total;
      } else {
        itemsSubtotalConfigured += r.subtotal;
        itemsGstConfigured += r.gstAmount ?? 0;
        itemsGrandTotalConfigured += r.total;
      }
    } else {
      unpricedRowCount += 1;
    }
  });

  const roundedItemsSub = Number(itemsSubtotalConfigured.toFixed(2));
  const roundedItemsGst = Number(itemsGstConfigured.toFixed(2));
  const roundedItemsGrand = Number(itemsGrandTotalConfigured.toFixed(2));
  const roundedCableSub = Number(cableSubtotalConfigured.toFixed(2));
  const roundedCableGst = Number(cableGstConfigured.toFixed(2));
  const roundedCableGrand = Number(cableGrandTotalConfigured.toFixed(2));

  return {
    allowancePercent,
    rows,
    categorySubtotals: Array.from(catMap.values()),
    floorBoqs,
    orphanedFloorBoq,
    totalComponentQty,
    totalCableLengthM: Number(totalCableLengthM.toFixed(2)),
    totalLoadWatts,
    itemsSubtotalConfigured: roundedItemsSub,
    itemsGstConfigured: roundedItemsGst,
    itemsGrandTotalConfigured: roundedItemsGrand,
    cableSubtotalConfigured: roundedCableSub,
    cableGstConfigured: roundedCableGst,
    cableGrandTotalConfigured: roundedCableGrand,
    subtotalConfigured: Number((roundedItemsSub + roundedCableSub).toFixed(2)),
    totalGstConfigured: Number((roundedItemsGst + roundedCableGst).toFixed(2)),
    grandTotalConfigured: Number((roundedItemsGrand + roundedCableGrand).toFixed(2)),
    unpricedRowCount,
    overrideRowCount,
  };
}

/**
 * Single unified Smart BOQ projection built directly on top of computeReconciledBoq()
 * and computeWireConsumptionSummary(). Used by ProjectSummaryPage.tsx and
 * buildEffectiveBoqSnapshot() so displayed rows, totals, GST, exports, and
 * contractor quotation snapshots always match identically.
 */
export function computeEffectiveSmartBoq(
  project: ProjectData,
  options?: { wireProcurementAllowancePct?: number }
): EffectiveSmartBoqResult {
  const wireAllowancePct = resolveProjectWireAllowancePct(
    project,
    options?.wireProcurementAllowancePct
  );
  const reconciledBoq = computeReconciledBoq(project);
  const wireConsumption = computeWireConsumptionSummary(project, {
    procurementAllowancePct: wireAllowancePct,
  });

  const itemRows: EffectiveSmartBoqRow[] = reconciledBoq.rows
    .filter((r) => r.kind === 'component' || r.kind === 'manual')
    .map((r, idx) => {
      const key = r.boqKey ?? `${r.kind}-${idx}`;
      const unitPrice = r.unitPrice ?? 0;
      const estimatedCost = r.subtotal ?? 0;
      const gstAmount = r.gstAmount ?? null;
      const totalWithGst = r.total ?? estimatedCost;
      const isCustom = r.kind === 'manual';
      const displayManufacturer =
        r.manufacturer && r.manufacturer !== GENERIC_COMPANY_LABEL ? r.manufacturer : undefined;
      const live: BoqRow | undefined =
        !isCustom && r.liveSnapshot
          ? {
              id: key,
              itemType: r.itemType ?? 'custom',
              productName: r.liveSnapshot.productName,
              category: r.liveSnapshot.category,
              quantity: r.liveSnapshot.quantity,
              unit: r.unit,
              unitPrice: r.liveSnapshot.unitPrice,
              totalWattage: r.liveSnapshot.totalWattage,
              estimatedCost: r.liveSnapshot.estimatedCost,
              ...(r.linkedPointIds ? { linkedPointIds: r.linkedPointIds } : {}),
              ...(r.libraryItemId ? { libraryItemId: r.libraryItemId } : {}),
              ...(r.productId ? { productId: r.productId } : {}),
              ...(r.liveSnapshot.manufacturerId !== undefined
                ? { manufacturerId: r.liveSnapshot.manufacturerId }
                : {}),
              ...(r.liveSnapshot.manufacturer
                ? { manufacturer: r.liveSnapshot.manufacturer }
                : {}),
            }
          : undefined;

      return {
        id: key,
        key,
        itemType: r.itemType ?? 'custom',
        ...(r.libraryItemId ? { libraryItemId: r.libraryItemId } : {}),
        ...(r.productId ? { productId: r.productId } : {}),
        ...(r.manufacturerId !== undefined ? { manufacturerId: r.manufacturerId } : {}),
        ...(displayManufacturer ? { manufacturer: displayManufacturer } : {}),
        ...(r.brand && r.brand !== GENERIC_COMPANY_LABEL ? { brand: r.brand } : {}),
        ...(r.model && r.model !== 'Not specified' ? { modelNumber: r.model } : {}),
        ...(r.specification ? { specification: r.specification } : {}),
        ...(r.variantId !== undefined ? { variantId: r.variantId } : {}),
        ...(r.variantSku ? { variantSku: r.variantSku } : {}),
        ...(r.variantLabel ? { variantLabel: r.variantLabel } : {}),
        ...(r.linkedPointIds ? { linkedPointIds: r.linkedPointIds } : {}),
        productName: r.productName,
        category: r.productCategory,
        unit: r.unit,
        quantity: r.quantity,
        unitPrice,
        mrp: r.mrp ?? null,
        discountPercent: r.discountPercent ?? null,
        gstPercent: r.gstPercent,
        priceCapturedAt: r.priceCapturedAt,
        totalWattage: r.totalLoadW,
        estimatedCost,
        priceSource: r.priceSource,
        gstAmount,
        totalWithGst,
        isCustom,
        hasManualOverride: Boolean(r.hasManualOverride),
        quantityDelta: r.quantityDelta ?? 0,
        wattageDelta: r.wattageDelta ?? 0,
        ...(live ? { live } : {}),
      };
    });

  const totalWatts = reconciledBoq.totalLoadWatts;
  const totals: EffectiveSmartBoqTotals = {
    totalPoints: reconciledBoq.totalComponentQty,
    totalWatts,
    totalKw: Number((totalWatts / 1000).toFixed(2)),
    estimatedAmps: Number((totalWatts / 230).toFixed(1)),
    subtotalInr: reconciledBoq.itemsSubtotalConfigured,
    configuredGstInr: reconciledBoq.itemsGstConfigured,
    grandTotalInr: reconciledBoq.itemsGrandTotalConfigured,
    cableSubtotalInr: reconciledBoq.cableSubtotalConfigured,
    cableGstInr: reconciledBoq.cableGstConfigured,
    consolidatedSubtotalInr: reconciledBoq.subtotalConfigured,
    consolidatedGstInr: reconciledBoq.totalGstConfigured,
    consolidatedGrandTotalInr: reconciledBoq.grandTotalConfigured,
  };

  return {
    rows: itemRows,
    totals,
    reconciledBoq,
    wireConsumption,
    wireAllowancePct,
  };
}

/**
 * Builds an immutable, JSON-serializable BOQ & Wire Consumption snapshot directly
 * from computeEffectiveSmartBoq() for Contractor Quotation persistence.
 * Guarantees zero recalculation drift between the Smart BOQ screen and saved quotations.
 */
export function buildEffectiveBoqSnapshot(
  project: ProjectData,
  options?: { wireProcurementAllowancePct?: number }
): EffectiveBoqSnapshot {
  const smartBoq = computeEffectiveSmartBoq(project, options);
  const rows: EffectiveBoqSnapshotRow[] = smartBoq.rows.map((row) => ({
    key: row.key,
    kind: row.isCustom ? 'manual' : 'component',
    productName: row.productName,
    category: row.category,
    manufacturer: row.manufacturer?.trim() || GENERIC_COMPANY_LABEL,
    ...(row.manufacturerId !== undefined ? { manufacturerId: row.manufacturerId } : {}),
    ...(row.brand ? { brand: row.brand } : {}),
    ...(row.modelNumber ? { modelNumber: row.modelNumber } : {}),
    ...(row.specification ? { specification: row.specification } : {}),
    unit: row.unit || 'Nos',
    quantity: row.quantity,
    unitPrice: row.unitPrice,
    totalWattage: row.totalWattage,
    estimatedCost: row.estimatedCost,
    gstPercent: row.gstPercent ?? null,
    gstAmount: row.gstAmount,
    totalWithGst: row.totalWithGst,
    priceSource: row.priceSource,
    isCustom: row.isCustom,
    hasManualOverride: row.hasManualOverride,
  }));

  const cableRows = smartBoq.reconciledBoq.rows
    .filter((r) => r.kind === 'cable')
    .map((r) => ({
      productName: r.productName,
      category: r.productCategory,
      manufacturer: r.manufacturer,
      cableSize: r.cableSize,
      unit: r.unit,
      quantity: r.quantity,
      unitPrice: r.unitPrice,
      subtotal: r.subtotal,
      gstPercent: r.gstPercent,
      gstAmount: r.gstAmount,
      total: r.total,
    }));

  return {
    projectName: project.name,
    projectRefCode: project.refCode,
    wireAllowancePct: smartBoq.wireAllowancePct,
    rows,
    cableRows,
    wireConsumption: smartBoq.wireConsumption,
    totals: smartBoq.totals,
  };
}

// ============================================================
// BOQ WIRE CONSUMPTION SUMMARY (ALL FLOORS, DEDUPLICATED)
// ============================================================

export interface WireConsumptionRow {
  key: string;
  wireType: string;
  category: WireCategory;
  cableSizeSqMm: number | null;
  cableSizeLabel: string;
  cableMaterial: CableMaterial;
  routeCount: number;
  calculatedRouteCount: number;
  uncalculatedRouteCount: number;
  floors: number[];
  /** Actual installed wire length strictly from saved wiring route geometry (null if unavailable). */
  installedLengthM: number | null;
  /** Procurement allowance kept strictly separate from installedLengthM (null if unavailable). */
  procurementAllowanceM: number | null;
}

export interface WireConsumptionSummary {
  procurementAllowancePct: number;
  rows: WireConsumptionRow[];
  totalSavedRoutes: number;
  uniqueRouteCount: number;
  calculatedRouteCount: number;
  uncalculatedRouteCount: number;
  duplicateRoutesExcluded: number;
  floorsCovered: number[];
  /** Overall installed wire length across all floors (null if unavailable — display "Not calculated"). */
  overallInstalledLengthM: number | null;
  /** Overall procurement allowance kept strictly separate from installed length (null if unavailable). */
  overallProcurementAllowanceM: number | null;
}

/**
 * Computes the authoritative BOQ Wire Consumption Summary from actual saved wiring routes
 * and calibrated drawing geometry across ALL project floors.
 * - Deduplicates repeated wire IDs and duplicate undirected (fromPointId, toPointId, category) routes.
 * - Groups strictly by wire type, cable size, and cable material.
 * - Keeps procurement allowance strictly separate from actual installed wire length.
 * - Returns null lengths (never invented values) when wiring geometry is unavailable.
 */
export function computeWireConsumptionSummary(
  project: ProjectData,
  options?: { procurementAllowancePct?: number }
): WireConsumptionSummary {
  const allowancePct = resolveProjectWireAllowancePct(
    project,
    options?.procurementAllowancePct
  );

  const rawWires = project.wires ?? [];
  const pointById = new Map((project.points ?? []).map((p) => [p.id, p]));

  const seenWireIds = new Set<string>();
  const seenRouteKeys = new Set<string>();
  const floorsSet = new Set<number>();

  let duplicateRoutesExcluded = 0;
  let uniqueRouteCount = 0;
  let calculatedRouteCount = 0;
  let uncalculatedRouteCount = 0;

  interface MutableGroup {
    key: string;
    wireType: string;
    category: WireCategory;
    cableSizeSqMm: number | null;
    cableSizeLabel: string;
    cableMaterial: CableMaterial;
    routeCount: number;
    calculatedRouteCount: number;
    uncalculatedRouteCount: number;
    floors: Set<number>;
    installedSumM: number;
  }

  const groups = new Map<string, MutableGroup>();

  rawWires.forEach((w) => {
    if (!w) return;

    // Deduplicate identical wire IDs
    if (w.id && seenWireIds.has(w.id)) {
      duplicateRoutesExcluded += 1;
      return;
    }
    if (w.id) {
      seenWireIds.add(w.id);
    }

    // Deduplicate identical undirected endpoint routes for the same conductor category
    const hasEndpoints = Boolean(w.fromPointId && w.toPointId);
    if (hasEndpoints) {
      const pairKey = [w.fromPointId, w.toPointId].sort().join('<->');
      const routeKey = `${pairKey}||${w.category}`;
      if (seenRouteKeys.has(routeKey)) {
        duplicateRoutesExcluded += 1;
        return;
      }
      seenRouteKeys.add(routeKey);
    }

    uniqueRouteCount += 1;

    const fromPt = pointById.get(w.fromPointId);
    const toPt = pointById.get(w.toPointId);
    const wFromFloor = Number.isFinite(w.fromFloor) ? w.fromFloor : Number.isFinite(w.floor) ? w.floor : 1;
    const wToFloor = Number.isFinite(w.toFloor) ? w.toFloor : wFromFloor;
    floorsSet.add(wFromFloor);
    floorsSet.add(wToFloor);

    const cktCfg = w.circuit ? project.circuitCableConfigs?.[w.circuit] : undefined;
    const rawSize = w.cableSizeSqMm ?? cktCfg?.cableSizeSqMm ?? null;
    const cableSizeSqMm =
      typeof rawSize === 'number' && Number.isFinite(rawSize) && rawSize > 0 ? rawSize : null;
    const cableSizeLabel = cableSizeSqMm !== null ? `${cableSizeSqMm} sq.mm` : 'Not specified';

    const linkedName = w.productName?.trim() || cktCfg?.productName?.trim();
    const wireTypeLabel = linkedName
      ? `${linkedName} (${WIRE_CATEGORY_LABELS[w.category]})`
      : `${WIRE_CATEGORY_LABELS[w.category]} — ${w.wireType || WIRE_CATEGORY_DEFAULTS[w.category].wireType}`;

    const material: CableMaterial = w.cableMaterial || cktCfg?.cableMaterial || 'Unspecified';
    const groupKey = `${wireTypeLabel}||${cableSizeLabel}||${material}`;

    let group = groups.get(groupKey);
    if (!group) {
      group = {
        key: groupKey,
        wireType: wireTypeLabel,
        category: w.category,
        cableSizeSqMm,
        cableSizeLabel,
        cableMaterial: material,
        routeCount: 0,
        calculatedRouteCount: 0,
        uncalculatedRouteCount: 0,
        floors: new Set<number>(),
        installedSumM: 0,
      };
      groups.set(groupKey, group);
    }

    group.routeCount += 1;
    group.floors.add(wFromFloor);
    group.floors.add(wToFloor);

    const hasValidGeometry =
      Boolean(fromPt && toPt) &&
      Number.isFinite(fromPt!.x) &&
      Number.isFinite(fromPt!.y) &&
      Number.isFinite(toPt!.x) &&
      Number.isFinite(toPt!.y) &&
      (w.waypoints ?? []).every((wp) => Number.isFinite(wp.x) && Number.isFinite(wp.y));

    if (!hasValidGeometry) {
      group.uncalculatedRouteCount += 1;
      uncalculatedRouteCount += 1;
      return;
    }

    const breakdown = computeWireLengthBreakdown(w, project, allowancePct);
    if (!Number.isFinite(breakdown.baseRouteM) || breakdown.baseRouteM <= 0) {
      group.uncalculatedRouteCount += 1;
      uncalculatedRouteCount += 1;
      return;
    }

    group.calculatedRouteCount += 1;
    calculatedRouteCount += 1;
    group.installedSumM += breakdown.baseRouteM;
  });

  const rows: WireConsumptionRow[] = Array.from(groups.values())
    .sort((a, b) => {
      const sa = a.cableSizeSqMm ?? Number.POSITIVE_INFINITY;
      const sb = b.cableSizeSqMm ?? Number.POSITIVE_INFINITY;
      if (sa !== sb) return sa - sb;
      return a.wireType.localeCompare(b.wireType);
    })
    .map((g) => {
      const installedLengthM =
        g.calculatedRouteCount > 0 ? round2(g.installedSumM) : null;
      const procurementAllowanceM =
        installedLengthM !== null ? round2(installedLengthM * (allowancePct / 100)) : null;
      return {
        key: g.key,
        wireType: g.wireType,
        category: g.category,
        cableSizeSqMm: g.cableSizeSqMm,
        cableSizeLabel: g.cableSizeLabel,
        cableMaterial: g.cableMaterial,
        routeCount: g.routeCount,
        calculatedRouteCount: g.calculatedRouteCount,
        uncalculatedRouteCount: g.uncalculatedRouteCount,
        floors: Array.from(g.floors).sort((a, b) => a - b),
        installedLengthM,
        procurementAllowanceM,
      };
    });

  const overallInstalledLengthM =
    calculatedRouteCount > 0
      ? round2(rows.reduce((sum, r) => sum + (r.installedLengthM ?? 0), 0))
      : null;
  const overallProcurementAllowanceM =
    overallInstalledLengthM !== null
      ? round2(overallInstalledLengthM * (allowancePct / 100))
      : null;

  return {
    procurementAllowancePct: allowancePct,
    rows,
    totalSavedRoutes: rawWires.length,
    uniqueRouteCount,
    calculatedRouteCount,
    uncalculatedRouteCount,
    duplicateRoutesExcluded,
    floorsCovered: Array.from(floorsSet).sort((a, b) => a - b),
    overallInstalledLengthM,
    overallProcurementAllowanceM,
  };
}

// ============================================================================
// AutoCAD LINE / POLYLINE Interactive Cable-Routing Helpers
// ============================================================================

export interface PolylineSegmentMetrics {
  segmentLengthsM: number[];
  totalLengthM: number;
  lastSegmentLengthM: number;
  lastSegmentAngleDeg: number;
}

/**
 * Computes exact Euclidean segment lengths, cumulative polyline total length (sum of all connected segments),
 * and the active rubber-band segment length & angle (0°–360°) with zero orthogonal clamping.
 */
export function computePolylineSegmentMetrics(
  nodes: ReadonlyArray<{ x: number; y: number }>
): PolylineSegmentMetrics {
  if (nodes.length < 2) {
    return {
      segmentLengthsM: [],
      totalLengthM: 0,
      lastSegmentLengthM: 0,
      lastSegmentAngleDeg: 0,
    };
  }
  const segmentLengthsM: number[] = [];
  let totalLengthM = 0;
  let lastDx = 0;
  let lastDy = 0;
  for (let i = 0; i < nodes.length - 1; i++) {
    const dx = nodes[i + 1].x - nodes[i].x;
    const dy = nodes[i + 1].y - nodes[i].y;
    const segLen = Math.hypot(dx, dy);
    segmentLengthsM.push(segLen);
    totalLengthM += segLen;
    if (i === nodes.length - 2) {
      lastDx = dx;
      lastDy = dy;
    }
  }
  const lastSegmentLengthM = segmentLengthsM[segmentLengthsM.length - 1] ?? 0;
  // Standard CAD angle: 0° = +X (East), 90° = -Y (North on screen) normalized to [0, 360)
  let angleDeg = (Math.atan2(-lastDy, lastDx) * 180) / Math.PI;
  if (angleDeg < 0) angleDeg += 360;
  return {
    segmentLengthsM,
    totalLengthM,
    lastSegmentLengthM,
    lastSegmentAngleDeg: Number(angleDeg.toFixed(1)),
  };
}

/**
 * Resolves the AutoCAD POLYLINE start point when the user clicks anywhere on the 2D canvas:
 * - If within `snapRadiusM` of an electrical component, anchors directly on that component (0 initial waypoints).
 * - Otherwise anchors `fromPoint` to the nearest available electrical component AND places the exact
 *   clicked canvas coordinate as the first intermediate vertex so endpoints always remain connected to components.
 */
export function resolvePolylineStartPoint(
  clickCoord: { x: number; y: number },
  points: ReadonlyArray<ElectricalPoint>,
  options?: { snapRadiusM?: number; defaultZ?: number }
): {
  fromPoint: ElectricalPoint;
  initialWaypoints: WireWaypoint[];
  snappedToComponent: boolean;
} | null {
  if (points.length === 0) return null;
  const snapRadiusM = options?.snapRadiusM ?? 0.55;
  let nearest: ElectricalPoint = points[0];
  let nearestDist = Math.hypot(nearest.x - clickCoord.x, nearest.y - clickCoord.y);
  for (let i = 1; i < points.length; i++) {
    const d = Math.hypot(points[i].x - clickCoord.x, points[i].y - clickCoord.y);
    if (d < nearestDist) {
      nearestDist = d;
      nearest = points[i];
    }
  }
  if (nearestDist <= snapRadiusM) {
    return {
      fromPoint: nearest,
      initialWaypoints: [],
      snappedToComponent: true,
    };
  }
  const firstWp: WireWaypoint = {
    x: Number(clickCoord.x.toFixed(2)),
    y: Number(clickCoord.y.toFixed(2)),
    ...(options?.defaultZ !== undefined ? { z: options.defaultZ } : {}),
  };
  return {
    fromPoint: nearest,
    initialWaypoints: [firstWp],
    snappedToComponent: false,
  };
}

/**
 * Appends a free-angle polyline vertex to the active route without forcing H/V constraints,
 * ignoring zero-distance duplicate clicks (`< minDistM`).
 */
export function appendPolylineVertex(
  waypoints: ReadonlyArray<WireWaypoint>,
  anchorPoint: { x: number; y: number },
  clickCoord: { x: number; y: number },
  options?: { defaultZ?: number; minDistM?: number }
): WireWaypoint[] {
  const minDistM = options?.minDistM ?? 0.04;
  const last = waypoints.length > 0 ? waypoints[waypoints.length - 1] : anchorPoint;
  const nx = Number(clickCoord.x.toFixed(2));
  const ny = Number(clickCoord.y.toFixed(2));
  if (Math.hypot(nx - last.x, ny - last.y) < minDistM) {
    return [...waypoints];
  }
  return [
    ...waypoints,
    {
      x: nx,
      y: ny,
      ...(options?.defaultZ !== undefined ? { z: options.defaultZ } : {}),
    },
  ];
}

/**
 * Cleans up an active polyline's intermediate vertices when finishing via Enter or double-click:
 * - On double-click, removes a redundant near-identical trailing vertex caused by the second click.
 * - Trims a trailing vertex only if it sits right on top of the destination electrical component.
 */
export function finalizePolylineWaypoints(
  waypoints: ReadonlyArray<WireWaypoint>,
  targetPoint: { x: number; y: number },
  isDoubleClick: boolean
): WireWaypoint[] {
  let result = [...waypoints];
  if (
    isDoubleClick &&
    result.length >= 2 &&
    Math.hypot(
      result[result.length - 1].x - result[result.length - 2].x,
      result[result.length - 1].y - result[result.length - 2].y
    ) < 0.12
  ) {
    result = result.slice(0, -1);
  }
  if (
    result.length > 0 &&
    Math.hypot(
      result[result.length - 1].x - targetPoint.x,
      result[result.length - 1].y - targetPoint.y
    ) < 0.25
  ) {
    result = result.slice(0, -1);
  }
  return result;
}


