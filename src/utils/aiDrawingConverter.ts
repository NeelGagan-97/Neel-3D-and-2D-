import { ELECTRICAL_CATALOG, FT_TO_M, M_TO_FT, siteToMeters } from '../data/presets';
import {
  AiDrawingAnalyzeResponse,
  AiDrawingImportMeta,
  AiDrawingType,
  BuildingBoundsNorm,
  CalibrationConfig,
  DetectedColumn,
  DetectedDimension,
  DetectedFurniture,
  DetectedFurnitureKind,
  DetectedLegendEntry,
  DetectedOpening,
  DetectedRoom,
  DetectedStaircase,
  DetectedSymbolInstance,
  DetectedTextLabel,
  DetectedWall,
  DetectedWiringPath,
  DetectionStatus,
  DrawingLayerState,
  DrawingMeasurementUnit,
  DrawingProjectMetadata,
  ImportedColumn2D,
  ImportedTextAnnotation2D,
  IntermediateDrawingModel,
  NormalizedPoint,
  OverallBuildingDimensions,
  PdfVectorExtractionResult,
  ReconstructionQualityReport,
  ReferenceOverlayConfig,
  RoomDimensionValidation,
  SymbolMappingDefinition,
  SymbolTargetDomain,
  UnsupportedDrawingElement,
  UploadedDrawingSource,
} from '../types/aiDrawing';
import {
  ArchitecturalOpening,
  CustomWall,
  DimensionAnnotation,
  ElectricalPoint,
  ElectricalWire,
  FurnitureItem,
  ProjectData,
  RoomType,
  RoomZone,
  StaircaseItem,
} from '../types/design';
import { buildDefaultFloorConfigs, DEFAULT_SLAB_THICKNESS_M } from './buildingWiring';
import { createDefaultDrawingLayers } from '../services/symbolMappingStorage';
import { parseDimensionTextToMeters } from './pdfVectorExtractor';

export const AUTO_APPROVE_CONFIDENCE_THRESHOLD = 0.72;
const DEFAULT_UNSCALED_SPAN_METERS = 15; // Clearly marked uncalibrated & estimated — never silently presented as true scale

const VALID_ROOM_TYPES: Set<RoomType> = new Set([
  'living',
  'hall',
  'kitchen',
  'master-bedroom',
  'bedroom',
  'second-bedroom',
  'guest-bedroom',
  'bathroom',
  'common-bathroom',
  'dining',
  'pooja',
  'balcony',
  'utility',
  'store',
  'study',
  'custom',
]);

const VALID_DOMAINS: Set<SymbolTargetDomain> = new Set([
  'lighting',
  'fan',
  'switch',
  'socket',
  'appliance',
  'distribution',
  'architectural',
  'custom',
]);

export function clamp01(value: unknown, fallback = 0.5): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.max(0, Math.min(1, n));
}

export function round2(value: number): number {
  return Number(value.toFixed(2));
}

/**
 * Converts a linear architectural measurement from mm, cm, m, in, or ft into meters.
 */
export function convertUnitToMeters(value: number, unit: DrawingMeasurementUnit): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  switch (unit) {
    case 'mm':
      return value / 1000;
    case 'cm':
      return value / 100;
    case 'm':
      return value;
    case 'in':
      return value * 0.0254;
    case 'ft':
      return value * FT_TO_M;
    default:
      return value;
  }
}

/**
 * Creates an explicit uncalibrated configuration when scale has NOT been verified by the user.
 * Never fabricates building dimensions from PDF paper page size.
 */
export function createUncalibratedConfig(
  imageWidthPx: number,
  imageHeightPx: number,
  unit: DrawingMeasurementUnit
): CalibrationConfig {
  const safeW = Math.max(1, imageWidthPx);
  const safeH = Math.max(1, imageHeightPx);
  const aspect = safeH / safeW;
  const widthM = DEFAULT_UNSCALED_SPAN_METERS;
  const heightM = round2(Math.max(4, Math.min(40, widthM * aspect)));

  return {
    calibrated: false,
    method: 'uncalibrated-estimated',
    unit,
    drawingWidthMeters: widthM,
    drawingHeightMeters: heightM,
    pixelsPerMeter: null,
    note: 'Scale is NOT calibrated. Dimensions are uncalibrated proportional estimates until you complete 2-point scale calibration.',
  };
}

/**
 * Computes the normalized [minX, minY, maxX, maxY] footprint envelope of the building
 * from approved walls (or all non-rejected walls / rooms when walls are sparse).
 */
export function computeBuildingFootprintBounds(
  walls: DetectedWall[],
  rooms: DetectedRoom[] = []
): BuildingBoundsNorm | null {
  const approvedWalls = walls.filter((w) => w.status === 'approved');
  const sourceWalls =
    approvedWalls.length >= 4
      ? approvedWalls
      : walls.filter((w) => w.status !== 'rejected');

  if (sourceWalls.length >= 2) {
    let minX = 1;
    let maxX = 0;
    let minY = 1;
    let maxY = 0;
    for (const w of sourceWalls) {
      minX = Math.min(minX, clamp01(w.x1), clamp01(w.x2));
      maxX = Math.max(maxX, clamp01(w.x1), clamp01(w.x2));
      minY = Math.min(minY, clamp01(w.y1), clamp01(w.y2));
      maxY = Math.max(maxY, clamp01(w.y1), clamp01(w.y2));
    }
    if (maxX - minX >= 0.04 && maxY - minY >= 0.04) {
      return {
        minX: Number(minX.toFixed(4)),
        minY: Number(minY.toFixed(4)),
        maxX: Number(maxX.toFixed(4)),
        maxY: Number(maxY.toFixed(4)),
      };
    }
  }

  const activeRooms = rooms.filter((r) => r.status !== 'rejected');
  if (activeRooms.length > 0) {
    let minX = 1;
    let maxX = 0;
    let minY = 1;
    let maxY = 0;
    for (const r of activeRooms) {
      minX = Math.min(minX, clamp01(r.x));
      maxX = Math.max(maxX, clamp01(r.x + r.width));
      minY = Math.min(minY, clamp01(r.y));
      maxY = Math.max(maxY, clamp01(r.y + r.height));
    }
    if (maxX - minX >= 0.04 && maxY - minY >= 0.04) {
      return {
        minX: Number(minX.toFixed(4)),
        minY: Number(minY.toFixed(4)),
        maxX: Number(maxX.toFixed(4)),
        maxY: Number(maxY.toFixed(4)),
      };
    }
  }

  return null;
}

/**
 * Computes real-world drawing scale from two user-picked reference points and a known real distance.
 * When buildingBoundsNorm is supplied, also computes exact calibrated site/building dimensions
 * (excluding blank sheet margins).
 */
export function computeTwoPointCalibration(params: {
  pointA: NormalizedPoint;
  pointB: NormalizedPoint;
  knownDistanceValue: number;
  unit: DrawingMeasurementUnit;
  imageWidthPx: number;
  imageHeightPx: number;
  buildingBoundsNorm?: BuildingBoundsNorm | null;
  targetSiteWidthMeters?: number;
  targetSiteHeightMeters?: number;
}): { ok: true; calibration: CalibrationConfig } | { ok: false; error: string } {
  const safeW = Math.max(1, params.imageWidthPx);
  const safeH = Math.max(1, params.imageHeightPx);

  if (!Number.isFinite(params.knownDistanceValue) || params.knownDistanceValue <= 0) {
    return { ok: false, error: 'Known distance must be a positive number.' };
  }

  const knownDistanceMeters = convertUnitToMeters(params.knownDistanceValue, params.unit);
  if (knownDistanceMeters < 0.05 || knownDistanceMeters > 500) {
    return {
      ok: false,
      error: 'Known calibration distance must be between 0.05 m and 500 m.',
    };
  }

  const dxPx = (clamp01(params.pointB.x) - clamp01(params.pointA.x)) * safeW;
  const dyPx = (clamp01(params.pointB.y) - clamp01(params.pointA.y)) * safeH;
  const pixelDist = Math.hypot(dxPx, dyPx);

  if (pixelDist < 8) {
    return {
      ok: false,
      error: 'Calibration points are too close together. Select two well-separated points along a known wall or dimension line.',
    };
  }

  const pixelsPerMeter = pixelDist / knownDistanceMeters;
  const drawingWidthMeters = round2(safeW / pixelsPerMeter);
  const drawingHeightMeters = round2(safeH / pixelsPerMeter);

  if (drawingWidthMeters > 500 || drawingHeightMeters > 500) {
    return {
      ok: false,
      error: 'Derived drawing span exceeds 500 m. Please check your selected unit and reference distance.',
    };
  }

  const bounds = params.buildingBoundsNorm ?? undefined;
  const calibratedSiteWidthMeters = bounds
    ? round2((bounds.maxX - bounds.minX) * drawingWidthMeters)
    : undefined;
  const calibratedSiteHeightMeters = bounds
    ? round2((bounds.maxY - bounds.minY) * drawingHeightMeters)
    : undefined;

  return {
    ok: true,
    calibration: {
      calibrated: true,
      method: 'two-point',
      unit: params.unit,
      pointA: { x: clamp01(params.pointA.x), y: clamp01(params.pointA.y) },
      pointB: { x: clamp01(params.pointB.x), y: clamp01(params.pointB.y) },
      knownDistanceValue: params.knownDistanceValue,
      knownDistanceMeters: round2(knownDistanceMeters),
      buildingBoundsNorm: bounds,
      calibratedSiteWidthMeters,
      calibratedSiteHeightMeters,
      targetSiteWidthMeters: params.targetSiteWidthMeters,
      targetSiteHeightMeters: params.targetSiteHeightMeters,
      drawingWidthMeters,
      drawingHeightMeters,
      pixelsPerMeter: round2(pixelsPerMeter),
      pixelsPerMeterX: round2(pixelsPerMeter),
      pixelsPerMeterY: round2(pixelsPerMeter),
      note: calibratedSiteWidthMeters && calibratedSiteHeightMeters
        ? `Calibrated via 2-point reference (${params.knownDistanceValue} ${params.unit}). Building footprint: ${calibratedSiteWidthMeters} m × ${calibratedSiteHeightMeters} m (${round2(calibratedSiteWidthMeters * M_TO_FT)} ft × ${round2(calibratedSiteHeightMeters * M_TO_FT)} ft).`
        : `Calibrated via 2-point reference (${params.knownDistanceValue} ${params.unit} = ${round2(knownDistanceMeters)} m). Full canvas span: ${drawingWidthMeters} m × ${drawingHeightMeters} m.`,
    },
  };
}

/**
 * Dual-Axis Building / Site Scale Calibration (e.g. 30 ft Horizontal × 60 ft Vertical).
 * Calibrates horizontal X and vertical Y independently using the building footprint bounds
 * (or explicit horizontal/vertical reference points) so generated site dimensions match the
 * ground-truth drawing dimensions exactly (e.g., 30 ft × 60 ft) without blank-sheet margin error.
 */
export function computeDualAxisSiteCalibration(params: {
  knownWidthValue: number;
  knownHeightValue: number;
  unit: DrawingMeasurementUnit;
  imageWidthPx: number;
  imageHeightPx: number;
  buildingBoundsNorm: BuildingBoundsNorm;
  pointAX?: NormalizedPoint;
  pointBX?: NormalizedPoint;
  pointAY?: NormalizedPoint;
  pointBY?: NormalizedPoint;
}): { ok: true; calibration: CalibrationConfig } | { ok: false; error: string } {
  const safeW = Math.max(1, params.imageWidthPx);
  const safeH = Math.max(1, params.imageHeightPx);

  if (
    !Number.isFinite(params.knownWidthValue) ||
    params.knownWidthValue <= 0 ||
    !Number.isFinite(params.knownHeightValue) ||
    params.knownHeightValue <= 0
  ) {
    return {
      ok: false,
      error: 'Both horizontal width and vertical length must be positive numbers.',
    };
  }

  const widthMeters = convertUnitToMeters(params.knownWidthValue, params.unit);
  const heightMeters = convertUnitToMeters(params.knownHeightValue, params.unit);
  if (widthMeters < 1 || widthMeters > 500 || heightMeters < 1 || heightMeters > 500) {
    return {
      ok: false,
      error: 'Overall building dimensions must be between 1 m and 500 m.',
    };
  }

  const bounds: BuildingBoundsNorm = {
    minX: clamp01(params.buildingBoundsNorm.minX, 0),
    minY: clamp01(params.buildingBoundsNorm.minY, 0),
    maxX: clamp01(params.buildingBoundsNorm.maxX, 1),
    maxY: clamp01(params.buildingBoundsNorm.maxY, 1),
  };

  const refSpanXNorm =
    params.pointAX && params.pointBX
      ? Math.abs(clamp01(params.pointBX.x) - clamp01(params.pointAX.x))
      : bounds.maxX - bounds.minX;
  const refSpanYNorm =
    params.pointAY && params.pointBY
      ? Math.abs(clamp01(params.pointBY.y) - clamp01(params.pointAY.y))
      : bounds.maxY - bounds.minY;

  if (refSpanXNorm < 0.04 || refSpanYNorm < 0.04) {
    return {
      ok: false,
      error: 'Building footprint span is too small to calibrate. Ensure exterior walls are detected or traced first.',
    };
  }

  const pxSpanX = refSpanXNorm * safeW;
  const pxSpanY = refSpanYNorm * safeH;
  const pixelsPerMeterX = pxSpanX / widthMeters;
  const pixelsPerMeterY = pxSpanY / heightMeters;
  const pixelsPerMeter = (pixelsPerMeterX + pixelsPerMeterY) * 0.5;

  const drawingWidthMeters = round2(safeW / pixelsPerMeterX);
  const drawingHeightMeters = round2(safeH / pixelsPerMeterY);

  if (drawingWidthMeters > 800 || drawingHeightMeters > 800) {
    return {
      ok: false,
      error: 'Derived sheet dimensions exceed 800 m. Verify units and building boundary walls.',
    };
  }

  const siteW = Number(widthMeters.toFixed(4));
  const siteH = Number(heightMeters.toFixed(4));

  return {
    ok: true,
    calibration: {
      calibrated: true,
      method: 'dual-axis',
      unit: params.unit,
      pointA: params.pointAX ?? { x: bounds.minX, y: bounds.minY },
      pointB: params.pointBX ?? { x: bounds.maxX, y: bounds.minY },
      pointAY: params.pointAY ?? { x: bounds.minX, y: bounds.minY },
      pointBY: params.pointBY ?? { x: bounds.minX, y: bounds.maxY },
      knownDistanceValue: params.knownWidthValue,
      knownDistanceMeters: round2(widthMeters),
      knownWidthValue: params.knownWidthValue,
      knownHeightValue: params.knownHeightValue,
      knownWidthMeters: round2(widthMeters),
      knownHeightMeters: round2(heightMeters),
      buildingBoundsNorm: bounds,
      calibratedSiteWidthMeters: siteW,
      calibratedSiteHeightMeters: siteH,
      targetSiteWidthMeters: siteW,
      targetSiteHeightMeters: siteH,
      drawingWidthMeters,
      drawingHeightMeters,
      pixelsPerMeter: round2(pixelsPerMeter),
      pixelsPerMeterX: round2(pixelsPerMeterX),
      pixelsPerMeterY: round2(pixelsPerMeterY),
      note: `Dual-axis calibrated site dimensions: ${params.knownWidthValue} ${params.unit} × ${params.knownHeightValue} ${params.unit} (${round2(siteW)} m × ${round2(siteH)} m).`,
    },
  };
}

/**
 * Applies user-confirmed native CAD/BIM physical scale (e.g. DXF $INSUNITS or IFC SI units).
 * Never auto-applied silently — called only when the user explicitly confirms the detected dimension.
 */
export function createConfirmedNativeUnitCalibration(params: {
  widthMeters: number;
  heightMeters: number;
  unit: DrawingMeasurementUnit;
  imageWidthPx: number;
  imageHeightPx: number;
  sourceLabel?: string;
  buildingBoundsNorm?: BuildingBoundsNorm | null;
}): { ok: true; calibration: CalibrationConfig } | { ok: false; error: string } {
  const safeW = Math.max(1, params.imageWidthPx);
  const safeH = Math.max(1, params.imageHeightPx);
  const wM = round2(params.widthMeters);
  const hM = round2(params.heightMeters);
  if (!Number.isFinite(wM) || !Number.isFinite(hM) || wM < 0.5 || hM < 0.5 || wM > 500 || hM > 500) {
    return {
      ok: false,
      error: 'Detected native CAD/BIM span is outside valid architectural bounds (0.5 m – 500 m). Please use 2-point scale calibration.',
    };
  }
  const pixelsPerMeter = round2((safeW / wM + safeH / hM) * 0.5);
  return {
    ok: true,
    calibration: {
      calibrated: true,
      method: 'declared-scale',
      unit: params.unit,
      knownDistanceValue: wM,
      knownDistanceMeters: wM,
      buildingBoundsNorm: params.buildingBoundsNorm ?? undefined,
      calibratedSiteWidthMeters: wM,
      calibratedSiteHeightMeters: hM,
      targetSiteWidthMeters: wM,
      targetSiteHeightMeters: hM,
      drawingWidthMeters: wM,
      drawingHeightMeters: hM,
      pixelsPerMeter,
      pixelsPerMeterX: round2(safeW / wM),
      pixelsPerMeterY: round2(safeH / hM),
      note: `Confirmed native ${params.sourceLabel || 'CAD/BIM'} scale (${params.unit}): ${wM} m × ${hM} m (${pixelsPerMeter} px/m).`,
    },
  };
}

export function createEmptyIntermediateModel(pageNumber = 1): IntermediateDrawingModel {
  return {
    version: 1,
    analyzedAt: new Date().toISOString(),
    providerModel: 'manual-workspace',
    sourcePage: pageNumber,
    walls: [],
    rooms: [],
    openings: [],
    columns: [],
    staircases: [],
    furniture: [],
    symbols: [],
    wiringPaths: [],
    dimensions: [],
    textLabels: [],
    legendEntries: [],
    titleBlock: {},
    warnings: [],
    summary: 'Manual review canvas ready. Run local Intelligent Architectural Conversion or trace/place 2D objects directly on the drawing.',
  };
}

/**
 * Normalizes the JSON output of the local, API-free Python Intelligent Architectural Conversion
 * engine into a clean, reviewable IntermediateDrawingModel.
 */
export function buildModelFromLocalConversion(params: {
  detectedFormat: string;
  pageNumber: number;
  isVectorNative: boolean;
  unsupportedElements?: UnsupportedDrawingElement[];
  rawModel: {
    sourceKind?: IntermediateDrawingModel['sourceKind'];
    walls?: DetectedWall[];
    rooms?: DetectedRoom[];
    openings?: DetectedOpening[];
    columns?: DetectedColumn[];
    staircases?: DetectedStaircase[];
    furniture?: DetectedFurniture[];
    symbols?: DetectedSymbolInstance[];
    wiringPaths?: DetectedWiringPath[];
    dimensions?: DetectedDimension[];
    textLabels?: DetectedTextLabel[];
    legendEntries?: DetectedLegendEntry[];
    titleBlock?: IntermediateDrawingModel['titleBlock'];
    overallBuildingDimensions?: OverallBuildingDimensions | null;
    unsupportedElements?: UnsupportedDrawingElement[];
    warnings?: string[];
    summary?: string;
  };
}): IntermediateDrawingModel {
  const raw = params.rawModel || {};
  const defaultOrigin = params.isVectorNative ? 'pdf-vector' : 'raster-cv';

  const walls: DetectedWall[] = (Array.isArray(raw.walls) ? raw.walls : []).map((w, idx) => ({
    id: w.id || `loc-wall-${idx + 1}`,
    x1: clamp01(w.x1, 0),
    y1: clamp01(w.y1, 0),
    x2: clamp01(w.x2, 0),
    y2: clamp01(w.y2, 0),
    wallKind: w.wallKind === 'external' ? 'external' : 'internal',
    thicknessMeters:
      typeof w.thicknessMeters === 'number' && Number.isFinite(w.thicknessMeters)
        ? Math.max(0.05, Math.min(1.0, round2(w.thicknessMeters)))
        : w.wallKind === 'external'
          ? 0.23
          : 0.15,
    isCurvedSegment: Boolean(w.isCurvedSegment),
    curveGroupId: w.curveGroupId,
    confidence: clamp01(w.confidence, 0.78),
    status: w.status === 'approved' || w.status === 'uncertain' || w.status === 'rejected' ? w.status : 'approved',
    source: w.source === 'manual' ? 'manual' : 'ai',
    origin: w.origin || defaultOrigin,
    note: w.note,
  }));

  const rooms: DetectedRoom[] = (Array.isArray(raw.rooms) ? raw.rooms : []).map((r, idx) => ({
    id: r.id || `loc-room-${idx + 1}`,
    name: (r.name || `Room ${idx + 1}`).trim(),
    roomType: normalizeRoomType(r.roomType || r.name),
    x: clamp01(r.x, 0),
    y: clamp01(r.y, 0),
    width: Math.max(0.02, Math.min(1, Number(r.width) || 0.1)),
    height: Math.max(0.02, Math.min(1, Number(r.height) || 0.1)),
    polygon: Array.isArray(r.polygon) && r.polygon.length >= 3
      ? r.polygon.map((p) => ({ x: clamp01(p.x, 0), y: clamp01(p.y, 0) }))
      : undefined,
    labelledWidthMeters:
      typeof r.labelledWidthMeters === 'number' && Number.isFinite(r.labelledWidthMeters)
        ? round2(r.labelledWidthMeters)
        : undefined,
    labelledHeightMeters:
      typeof r.labelledHeightMeters === 'number' && Number.isFinite(r.labelledHeightMeters)
        ? round2(r.labelledHeightMeters)
        : undefined,
    labelledDimensionText: typeof r.labelledDimensionText === 'string' ? r.labelledDimensionText : undefined,
    confidence: clamp01(r.confidence, 0.75),
    status: r.status === 'approved' || r.status === 'uncertain' || r.status === 'rejected' ? r.status : 'approved',
    source: r.source === 'manual' ? 'manual' : 'ai',
    origin: r.origin || defaultOrigin,
    note: r.note,
  }));

  const validSwings = new Set(['left-in', 'right-in', 'left-out', 'right-out', 'double', 'sliding']);
  const openings: DetectedOpening[] = (Array.isArray(raw.openings) ? raw.openings : []).map((o, idx) => ({
    id: o.id || `loc-open-${idx + 1}`,
    kind: o.kind === 'window' ? 'window' : 'door',
    x: clamp01(o.x, 0.5),
    y: clamp01(o.y, 0.5),
    widthNorm: Math.max(0.015, Math.min(0.35, Number(o.widthNorm) || 0.06)),
    rotationDeg: Number.isFinite(Number(o.rotationDeg)) ? Math.round(Number(o.rotationDeg)) : 0,
    swingDirection:
      o.kind === 'door' && typeof o.swingDirection === 'string' && validSwings.has(o.swingDirection)
        ? (o.swingDirection as DetectedOpening['swingDirection'])
        : o.kind === 'door'
          ? 'left-in'
          : undefined,
    confidence: clamp01(o.confidence, 0.72),
    status: o.status === 'approved' || o.status === 'uncertain' || o.status === 'rejected' ? o.status : 'approved',
    source: o.source === 'manual' ? 'manual' : 'ai',
    note: o.note,
  }));

  const staircases: DetectedStaircase[] = (Array.isArray(raw.staircases) ? raw.staircases : []).map((s, idx) => ({
    id: s.id || `loc-stair-${idx + 1}`,
    label: s.label || `Staircase ${idx + 1}`,
    x: clamp01(s.x, 0),
    y: clamp01(s.y, 0),
    widthNorm: Math.max(0.02, Math.min(0.5, Number(s.widthNorm) || 0.08)),
    heightNorm: Math.max(0.02, Math.min(0.5, Number(s.heightNorm) || 0.14)),
    rotationDeg: Number.isFinite(Number(s.rotationDeg)) ? Math.round(Number(s.rotationDeg)) : 0,
    steps: typeof s.steps === 'number' && s.steps >= 3 ? Math.round(s.steps) : 14,
    confidence: clamp01(s.confidence, 0.72),
    status: s.status === 'approved' || s.status === 'uncertain' || s.status === 'rejected' ? s.status : 'approved',
    source: s.source === 'manual' ? 'manual' : 'ai',
  }));

  const columns: DetectedColumn[] = (Array.isArray(raw.columns) ? raw.columns : []).map((c, idx) => ({
    id: c.id || `loc-col-${idx + 1}`,
    label: c.label || `C${idx + 1}`,
    x: clamp01(c.x, 0),
    y: clamp01(c.y, 0),
    widthNorm: Math.max(0.008, Math.min(0.15, Number(c.widthNorm) || 0.02)),
    heightNorm: Math.max(0.008, Math.min(0.15, Number(c.heightNorm) || 0.02)),
    confidence: clamp01(c.confidence, 0.76),
    status: c.status === 'approved' || c.status === 'uncertain' || c.status === 'rejected' ? c.status : 'approved',
    source: c.source === 'manual' ? 'manual' : 'ai',
  }));

  const dimensions: DetectedDimension[] = (Array.isArray(raw.dimensions) ? raw.dimensions : []).map((d, idx) => ({
    id: d.id || `loc-dim-${idx + 1}`,
    x1: clamp01(d.x1, 0),
    y1: clamp01(d.y1, 0),
    x2: clamp01(d.x2, 0),
    y2: clamp01(d.y2, 0),
    labelText: String(d.labelText || '').trim(),
    parsedMeters: typeof d.parsedMeters === 'number' && Number.isFinite(d.parsedMeters) ? d.parsedMeters : undefined,
    unitDetected: d.unitDetected,
    measurementKind: d.measurementKind === 'exact' ? 'exact' : 'estimated',
    confidence: clamp01(d.confidence, 0.75),
    status: d.status === 'approved' || d.status === 'uncertain' || d.status === 'rejected' ? d.status : 'approved',
    source: d.source === 'manual' ? 'manual' : 'ai',
    origin: d.origin || defaultOrigin,
  }));

  const textLabels: DetectedTextLabel[] = (Array.isArray(raw.textLabels) ? raw.textLabels : []).map((t, idx) => ({
    id: t.id || `loc-txt-${idx + 1}`,
    text: String(t.text || '').trim(),
    x: clamp01(t.x, 0),
    y: clamp01(t.y, 0),
    kind: t.kind || 'annotation',
    confidence: clamp01(t.confidence, 0.72),
    status: t.status === 'approved' || t.status === 'uncertain' || t.status === 'rejected' ? t.status : 'approved',
    source: t.source === 'manual' ? 'manual' : 'ai',
  }));

  const mergedUnsupported = [
    ...(params.unsupportedElements ?? []),
    ...(raw.unsupportedElements ?? []),
  ].filter(
    (item, index, arr) =>
      arr.findIndex((other) => other.entityType === item.entityType && other.reason === item.reason) === index
  );

  return {
    version: 1,
    analyzedAt: new Date().toISOString(),
    providerModel: `local-api-free-${params.detectedFormat.toLowerCase()}`,
    sourcePage: params.pageNumber,
    sourceKind: raw.sourceKind || (params.isVectorNative ? 'vector-pdf' : 'raster-image'),
    walls,
    rooms,
    openings,
    columns,
    staircases,
    furniture: Array.isArray(raw.furniture) ? raw.furniture : [],
    symbols: Array.isArray(raw.symbols) ? raw.symbols : [],
    wiringPaths: Array.isArray(raw.wiringPaths) ? raw.wiringPaths : [],
    dimensions,
    textLabels,
    legendEntries: Array.isArray(raw.legendEntries) ? raw.legendEntries : [],
    titleBlock: raw.titleBlock || {},
    overallBuildingDimensions: raw.overallBuildingDimensions ?? undefined,
    unsupportedElements: mergedUnsupported.length > 0 ? mergedUnsupported : undefined,
    warnings: Array.isArray(raw.warnings) ? raw.warnings : [],
    summary:
      raw.summary ||
      `Local API-free conversion (${params.detectedFormat}): ${walls.length} walls, ${rooms.length} rooms, ${openings.length} openings, ${staircases.length} staircases.`,
  };
}

function normalizeRoomType(raw: unknown): RoomType {
  if (typeof raw !== 'string') return 'custom';
  const cleaned = raw.trim().toLowerCase().replace(/\s+/g, '-') as RoomType;
  if (VALID_ROOM_TYPES.has(cleaned)) return cleaned;
  if (cleaned.includes('master-bed') || cleaned.includes('m-bed') || cleaned.includes('mbr')) return 'master-bedroom';
  if (cleaned.includes('bed')) return 'bedroom';
  if (cleaned.includes('common-bath') || cleaned.includes('common-toilet')) return 'common-bathroom';
  if (cleaned.includes('bath') || cleaned.includes('toilet') || cleaned.includes('wc')) return 'bathroom';
  if (cleaned.includes('kitchen')) return 'kitchen';
  if (cleaned.includes('living') || cleaned.includes('lounge')) return 'living';
  if (cleaned.includes('dining')) return 'dining';
  if (cleaned.includes('balcony') || cleaned.includes('terrace') || cleaned.includes('veranda') || cleaned.includes('porch')) return 'balcony';
  if (cleaned.includes('study') || cleaned.includes('office')) return 'study';
  if (cleaned.includes('store')) return 'store';
  if (cleaned.includes('utility') || cleaned.includes('wash') || cleaned.includes('parking') || cleaned.includes('garage') || cleaned.includes('portico')) return 'utility';
  if (cleaned.includes('pooja') || cleaned.includes('puja') || cleaned.includes('prayer')) return 'pooja';
  if (cleaned.includes('hall') || cleaned.includes('foyer')) return 'hall';
  return 'custom';
}

function resolveUserSymbolMapping(
  raw: { symbolMappingId?: string; symbolName?: string; symbolCode?: string },
  symbolLibrary: SymbolMappingDefinition[]
): SymbolMappingDefinition | undefined {
  const enabled = symbolLibrary.filter((s) => s.enabled);
  if (raw.symbolMappingId) {
    const byId = enabled.find((s) => s.id === raw.symbolMappingId);
    if (byId) return byId;
  }
  const code = (raw.symbolCode ?? '').trim().toLowerCase();
  if (code) {
    const byCode = enabled.find((s) => s.code.trim().toLowerCase() === code);
    if (byCode) return byCode;
  }
  const name = (raw.symbolName ?? '').trim().toLowerCase();
  if (name) {
    const byName = enabled.find((s) => s.name.trim().toLowerCase() === name);
    if (byName) return byName;
  }
  return undefined;
}

function statusFromConfidence(confidence: number, forceUncertain = false): DetectionStatus {
  if (forceUncertain) return 'uncertain';
  return confidence >= AUTO_APPROVE_CONFIDENCE_THRESHOLD ? 'approved' : 'uncertain';
}

/**
 * Normalizes raw vision AI response into a safe, strongly-typed IntermediateDrawingModel.
 * - Uses user's symbol definitions as the primary reference.
 * - Marks low-confidence (< 0.72) or unmapped symbols as 'uncertain' (never silently auto-approved).
 * - Flags near-duplicate overlapping walls and symbols so users can review/deduplicate.
 */
export function normalizeAiAnalysisResponse(
  rawAnalysis: AiDrawingAnalyzeResponse['rawAnalysis'],
  symbolLibrary: SymbolMappingDefinition[],
  pageNumber: number,
  providerModel: string,
  analyzedAt = new Date().toISOString()
): IntermediateDrawingModel {
  const warnings: string[] = Array.isArray(rawAnalysis.warnings)
    ? rawAnalysis.warnings.filter((w): w is string => typeof w === 'string' && w.trim().length > 0)
    : [];

  // Walls (preserving angled & curved segments cleanly)
  const walls: DetectedWall[] = (Array.isArray(rawAnalysis.walls) ? rawAnalysis.walls : [])
    .map((w, idx): DetectedWall | null => {
      const x1 = clamp01(w.x1, -1);
      const y1 = clamp01(w.y1, -1);
      const x2 = clamp01(w.x2, -1);
      const y2 = clamp01(w.y2, -1);
      const isCurved = Boolean(w.isCurvedSegment);
      if (Math.hypot(x2 - x1, y2 - y1) < (isCurved ? 0.003 : 0.006)) return null;
      const confidence = clamp01(w.confidence, 0.6);
      return {
        id: `ai-wall-${idx + 1}`,
        x1,
        y1,
        x2,
        y2,
        wallKind: w.wallKind === 'external' ? 'external' : 'internal',
        isCurvedSegment: isCurved || undefined,
        confidence,
        status: statusFromConfidence(confidence),
        source: 'ai',
        origin: 'vision-ai',
        note: typeof w.note === 'string' ? w.note.trim() : undefined,
      };
    })
    .filter((item): item is DetectedWall => item !== null);

  // Flag near-duplicate overlapping walls (skipping tight curved chords)
  for (let i = 0; i < walls.length; i += 1) {
    for (let j = i + 1; j < walls.length; j += 1) {
      const a = walls[i];
      const b = walls[j];
      const tol = a.isCurvedSegment || b.isCurvedSegment ? 0.004 : 0.014;
      const sameDir =
        Math.hypot(a.x1 - b.x1, a.y1 - b.y1) < tol &&
        Math.hypot(a.x2 - b.x2, a.y2 - b.y2) < tol;
      const revDir =
        Math.hypot(a.x1 - b.x2, a.y1 - b.y2) < tol &&
        Math.hypot(a.x2 - b.x1, a.y2 - b.y1) < tol;
      if (sameDir || revDir) {
        b.isDuplicateCandidate = true;
        b.status = 'uncertain';
        b.note = [b.note, 'Near-duplicate overlapping wall'].filter(Boolean).join(' — ');
      }
    }
  }

  // Rooms (preserving exact normalized polygon vertices for irregular/angled/curved spaces)
  const rooms: DetectedRoom[] = (Array.isArray(rawAnalysis.rooms) ? rawAnalysis.rooms : [])
    .map((r, idx): DetectedRoom | null => {
      const rawPolygon = Array.isArray(r.polygon)
        ? r.polygon
            .filter((p): p is NormalizedPoint => Boolean(p && typeof p.x === 'number' && typeof p.y === 'number'))
            .map((p) => ({ x: clamp01(p.x, 0), y: clamp01(p.y, 0) }))
        : undefined;
      const validPolygon = rawPolygon && rawPolygon.length >= 3 ? rawPolygon : undefined;

      let x = clamp01(r.x, 0);
      let y = clamp01(r.y, 0);
      let width = Math.min(1 - x, clamp01(r.width, 0));
      let height = Math.min(1 - y, clamp01(r.height, 0));

      if (validPolygon) {
        const xs = validPolygon.map((p) => p.x);
        const ys = validPolygon.map((p) => p.y);
        const minX = Math.min(...xs);
        const maxX = Math.max(...xs);
        const minY = Math.min(...ys);
        const maxY = Math.max(...ys);
        if (maxX - minX >= 0.02 && maxY - minY >= 0.02) {
          x = minX;
          y = minY;
          width = maxX - minX;
          height = maxY - minY;
        }
      }

      if (width < 0.015 || height < 0.015) return null;
      const confidence = clamp01(r.confidence, 0.6);
      return {
        id: `ai-room-${idx + 1}`,
        name: String(r.name || `Room ${idx + 1}`).trim().slice(0, 60),
        roomType: normalizeRoomType(r.roomType),
        x,
        y,
        width,
        height,
        polygon: validPolygon,
        confidence,
        status: statusFromConfidence(confidence),
        source: 'ai',
        origin: 'vision-ai',
        note: typeof r.note === 'string' ? r.note.trim() : undefined,
      };
    })
    .filter((item): item is DetectedRoom => item !== null);

  // Openings
  const openings: DetectedOpening[] = (Array.isArray(rawAnalysis.openings) ? rawAnalysis.openings : [])
    .map((o, idx): DetectedOpening => {
      const confidence = clamp01(o.confidence, 0.6);
      return {
        id: `ai-open-${idx + 1}`,
        kind: o.kind === 'window' ? 'window' : 'door',
        x: clamp01(o.x, 0.5),
        y: clamp01(o.y, 0.5),
        widthNorm: Math.max(0.015, Math.min(0.3, clamp01(o.widthNorm, 0.05))),
        rotationDeg: Number.isFinite(o.rotationDeg) ? Math.round(o.rotationDeg) % 360 : 0,
        confidence,
        status: statusFromConfidence(confidence),
        source: 'ai',
        note: typeof o.note === 'string' ? o.note.trim() : undefined,
      };
    });

  // Columns
  const columns: DetectedColumn[] = (Array.isArray(rawAnalysis.columns) ? rawAnalysis.columns : [])
    .map((c, idx): DetectedColumn => {
      const confidence = clamp01(c.confidence, 0.6);
      return {
        id: `ai-col-${idx + 1}`,
        label: String(c.label || `C${idx + 1}`).trim().slice(0, 24),
        x: clamp01(c.x, 0.5),
        y: clamp01(c.y, 0.5),
        widthNorm: Math.max(0.008, Math.min(0.1, clamp01(c.widthNorm, 0.02))),
        heightNorm: Math.max(0.008, Math.min(0.1, clamp01(c.heightNorm, 0.02))),
        confidence,
        status: statusFromConfidence(confidence),
        source: 'ai',
      };
    });

  // Staircases
  const staircases: DetectedStaircase[] = (
    Array.isArray(rawAnalysis.staircases) ? rawAnalysis.staircases : []
  ).map((s, idx): DetectedStaircase => {
    const confidence = clamp01(s.confidence, 0.6);
    return {
      id: `ai-stair-${idx + 1}`,
      label: String(s.label || `Staircase ${idx + 1}`).trim().slice(0, 40),
      x: clamp01(s.x, 0.1),
      y: clamp01(s.y, 0.1),
      widthNorm: Math.max(0.03, Math.min(0.4, clamp01(s.widthNorm, 0.12))),
      heightNorm: Math.max(0.03, Math.min(0.4, clamp01(s.heightNorm, 0.16))),
      rotationDeg: Number.isFinite(s.rotationDeg) ? Math.round(s.rotationDeg) % 360 : 0,
      steps: typeof s.steps === 'number' && s.steps >= 4 && s.steps <= 40 ? Math.round(s.steps) : 14,
      confidence,
      status: statusFromConfidence(confidence),
      source: 'ai',
    };
  });

  // Furniture
  const validFurnitureKinds = new Set<DetectedFurnitureKind>([
    'sofa',
    'bed',
    'dining-table',
    'kitchen-counter',
    'vanity',
    'tv-unit',
    'desk',
  ]);
  const furniture: DetectedFurniture[] = (
    Array.isArray(rawAnalysis.furniture) ? rawAnalysis.furniture : []
  ).map((f, idx): DetectedFurniture => {
    const confidence = clamp01(f.confidence, 0.62);
    const kind = validFurnitureKinds.has(f.kind as DetectedFurnitureKind)
      ? (f.kind as DetectedFurnitureKind)
      : 'desk';
    return {
      id: `ai-furn-${idx + 1}`,
      kind,
      label: String(f.label || kind).trim().slice(0, 48),
      x: clamp01(f.x, 0.5),
      y: clamp01(f.y, 0.5),
      widthNorm: Math.max(0.015, Math.min(0.35, clamp01(f.widthNorm, 0.06))),
      heightNorm: Math.max(0.015, Math.min(0.35, clamp01(f.heightNorm, 0.04))),
      rotationDeg: Number.isFinite(f.rotationDeg) ? Math.round(f.rotationDeg) % 360 : 0,
      confidence,
      status: statusFromConfidence(confidence),
      source: 'ai',
      origin: 'vision-ai',
      note: typeof f.note === 'string' ? f.note.trim() : undefined,
    };
  });

  // Symbols — matched against user's SymbolMappingDefinition[] as primary truth
  const symbols: DetectedSymbolInstance[] = (
    Array.isArray(rawAnalysis.symbols) ? rawAnalysis.symbols : []
  ).map((s, idx): DetectedSymbolInstance => {
    const matched = resolveUserSymbolMapping(s, symbolLibrary);
    const confidence = clamp01(s.confidence, 0.5);
    const domain: SymbolTargetDomain = matched
      ? matched.domain
      : VALID_DOMAINS.has(s.domain)
      ? s.domain
      : 'custom';

    // CRITICAL: Unmapped symbols are ALWAYS marked 'uncertain' so user must map or approve explicitly
    const forceUncertain = !matched;
    return {
      id: `ai-sym-${idx + 1}`,
      symbolMappingId: matched?.id ?? null,
      symbolName: matched?.name ?? String(s.symbolName || 'Unmapped Symbol').trim().slice(0, 80),
      symbolCode: matched?.code ?? String(s.symbolCode || 'UNK').trim().toUpperCase().slice(0, 24),
      domain,
      electricalItemType: matched?.electricalItemType,
      electricalCategory: matched?.electricalCategory,
      x: clamp01(s.x, 0.5),
      y: clamp01(s.y, 0.5),
      rotationDeg: Number.isFinite(s.rotationDeg) ? Math.round(s.rotationDeg) % 360 : 0,
      confidence,
      status: statusFromConfidence(confidence, forceUncertain),
      source: 'ai',
      origin: 'vision-ai',
      matchedByUserLegend: Boolean(matched),
      note: matched
        ? typeof s.note === 'string'
          ? s.note.trim()
          : undefined
        : [typeof s.note === 'string' ? s.note.trim() : '', 'Not matched to a user-defined symbol; assign mapping before approval']
            .filter(Boolean)
            .join(' — '),
    };
  });

  // Flag near-duplicate overlapping symbols
  for (let i = 0; i < symbols.length; i += 1) {
    for (let j = i + 1; j < symbols.length; j += 1) {
      const a = symbols[i];
      const b = symbols[j];
      if (
        a.symbolCode === b.symbolCode &&
        Math.hypot(a.x - b.x, a.y - b.y) < 0.012
      ) {
        b.isDuplicateCandidate = true;
        b.status = 'uncertain';
        b.note = [b.note, 'Near-duplicate symbol location'].filter(Boolean).join(' — ');
      }
    }
  }

  // Wiring paths
  const wiringPaths: DetectedWiringPath[] = (
    Array.isArray(rawAnalysis.wiringPaths) ? rawAnalysis.wiringPaths : []
  )
    .map((wp, idx): DetectedWiringPath | null => {
      const pts = Array.isArray(wp.points)
        ? wp.points.map((p) => ({ x: clamp01(p.x, 0.5), y: clamp01(p.y, 0.5) }))
        : [];
      if (pts.length < 2) return null;
      const confidence = clamp01(wp.confidence, 0.55);
      return {
        id: `ai-wire-${idx + 1}`,
        label: String(wp.label || `Wire Run ${idx + 1}`).trim().slice(0, 40),
        points: pts,
        circuitHint: typeof wp.circuitHint === 'string' ? wp.circuitHint.trim() : undefined,
        confidence,
        status: statusFromConfidence(confidence),
        source: 'ai',
      };
    })
    .filter((item): item is DetectedWiringPath => item !== null);

  // Dimensions
  const dimensions: DetectedDimension[] = (
    Array.isArray(rawAnalysis.dimensions) ? rawAnalysis.dimensions : []
  )
    .map((d, idx): DetectedDimension | null => {
      const x1 = clamp01(d.x1, 0);
      const y1 = clamp01(d.y1, 0);
      const x2 = clamp01(d.x2, 0);
      const y2 = clamp01(d.y2, 0);
      if (Math.hypot(x2 - x1, y2 - y1) < 0.01) return null;
      const confidence = clamp01(d.confidence, 0.6);
      const labelText = String(d.labelText || '').trim().slice(0, 40);
      const parsedMeters = labelText ? parseDimensionTextToMeters(labelText)?.meters : undefined;
      return {
        id: `ai-dim-${idx + 1}`,
        x1,
        y1,
        x2,
        y2,
        labelText,
        confidence,
        status: statusFromConfidence(confidence),
        source: 'ai',
        origin: 'vision-ai',
        parsedMeters,
        measurementKind: parsedMeters && confidence >= 0.72 ? 'exact' : 'estimated',
      };
    })
    .filter((item): item is DetectedDimension => item !== null);

  // Text labels
  const textLabels: DetectedTextLabel[] = (
    Array.isArray(rawAnalysis.textLabels) ? rawAnalysis.textLabels : []
  )
    .map((t, idx): DetectedTextLabel | null => {
      const text = String(t.text || '').trim().slice(0, 120);
      if (!text) return null;
      const confidence = clamp01(t.confidence, 0.7);
      const kind =
        t.kind === 'room-label' ||
        t.kind === 'annotation' ||
        t.kind === 'title-block' ||
        t.kind === 'legend-text'
          ? t.kind
          : 'annotation';
      return {
        id: `ai-txt-${idx + 1}`,
        text,
        x: clamp01(t.x, 0.5),
        y: clamp01(t.y, 0.5),
        kind,
        confidence,
        status: statusFromConfidence(confidence),
        source: 'ai',
      };
    })
    .filter((item): item is DetectedTextLabel => item !== null);

  const legendEntries: DetectedLegendEntry[] = (
    Array.isArray(rawAnalysis.legendEntries) ? rawAnalysis.legendEntries : []
  ).map((le, idx) => ({
    id: `ai-leg-${idx + 1}`,
    code: String(le.code || `L${idx + 1}`).trim().slice(0, 24),
    label: String(le.label || 'Legend Entry').trim().slice(0, 80),
    description: String(le.description || '').trim().slice(0, 200),
    confidence: clamp01(le.confidence, 0.65),
  }));

  const unmappedCount = symbols.filter((s) => !s.matchedByUserLegend).length;
  if (unmappedCount > 0) {
    warnings.push(
      `${unmappedCount} detected symbol(s) did not match your defined symbol library and are marked Uncertain for manual review.`
    );
  }

  return {
    version: 1,
    analyzedAt,
    providerModel,
    sourcePage: pageNumber,
    walls,
    rooms,
    openings,
    columns,
    staircases,
    furniture,
    symbols,
    wiringPaths,
    dimensions,
    textLabels,
    legendEntries,
    titleBlock: rawAnalysis.titleBlock ?? {},
    warnings,
    summary:
      typeof rawAnalysis.summary === 'string' && rawAnalysis.summary.trim()
        ? rawAnalysis.summary.trim()
        : 'AI drawing analysis completed. Review uncertain items and verify scale calibration before generating the 2D model.',
  };
}

/**
 * Builds an editable IntermediateDrawingModel directly from native PDF vector geometry & text extraction,
 * preserving every straight, angled, and tessellated curved wall without bounding-box simplification.
 */
export function buildVectorSeedModel(
  extraction: PdfVectorExtractionResult,
  symbolLibrary: SymbolMappingDefinition[],
  analyzedAt = new Date().toISOString()
): IntermediateDrawingModel {
  const isRasterCv = extraction.sourceKind !== 'vector-pdf';
  const walls: DetectedWall[] = extraction.wallSegments.map((seg, idx) => {
    const rawConf = typeof seg.confidence === 'number' ? seg.confidence : isRasterCv ? 0.65 : 0.96;
    const isNoiseOrDup = Boolean(seg.isDuplicateCandidate);
    const status: DetectedWall['status'] = !isRasterCv
      ? 'approved'
      : isNoiseOrDup
        ? 'rejected'
        : rawConf >= 0.76
          ? 'approved'
          : 'uncertain';

    return {
      id: `${isRasterCv ? 'cv' : 'vec'}-wall-${idx + 1}`,
      x1: seg.x1,
      y1: seg.y1,
      x2: seg.x2,
      y2: seg.y2,
      wallKind: seg.wallKind,
      isCurvedSegment: seg.isCurvedSegment || undefined,
      curveGroupId: seg.curveGroupId,
      confidence: rawConf,
      status,
      source: 'ai',
      origin: isRasterCv ? 'raster-cv' : 'pdf-vector',
      isDuplicateCandidate: isNoiseOrDup || undefined,
      note:
        seg.classificationNote ||
        (isRasterCv
          ? seg.isAngled
            ? 'Raster CV angled wall candidate — review against source image'
            : 'Raster CV wall candidate — review against source image'
          : seg.isCurvedSegment
            ? 'Direct PDF curved vector chord'
            : seg.isAngled
              ? 'Direct PDF angled vector wall'
              : 'Direct PDF vector wall'),
    };
  });

  const columns: DetectedColumn[] = (extraction.columns ?? []).map((col, idx) => ({
    id: `vec-col-${idx + 1}`,
    label: col.label || `C${idx + 1}`,
    x: col.x,
    y: col.y,
    widthNorm: col.widthNorm,
    heightNorm: col.heightNorm,
    confidence: 0.92,
    status: 'approved',
    source: 'ai',
  }));

  const textLabels: DetectedTextLabel[] = extraction.textItems
    .filter((t) => t.kind !== 'dimension')
    .map((t, idx) => ({
      id: `vec-txt-${idx + 1}`,
      text: t.text,
      x: t.x,
      y: t.y,
      kind:
        t.kind === 'room-label' || t.kind === 'title-block' || t.kind === 'legend-text'
          ? t.kind
          : 'annotation',
      confidence: 0.95,
      status: t.kind === 'legend-text' || t.kind === 'title-block' ? 'rejected' : 'approved',
      source: 'ai',
    }));

  const legendEntries: DetectedLegendEntry[] = extraction.legendEntries.map((le, idx) => ({
    id: `vec-leg-${idx + 1}`,
    code: le.code,
    label: le.label,
    description: le.description,
    confidence: 0.94,
  }));

  // Detect symbol callout tags placed on the drawing (e.g. "DL-1", "LP-1", "DB-1") matching user legend or PDF legend
  const symbols: DetectedSymbolInstance[] = [];
  const legendCodeSet = new Set(extraction.legendEntries.map((l) => l.code.toUpperCase()));
  for (const item of extraction.textItems) {
    if (item.kind === 'legend-text' || item.kind === 'title-block' || item.kind === 'dimension') {
      continue;
    }
    const token = item.text.trim().toUpperCase();
    if (!/^[A-Z]{1,4}[-/]?\d{1,3}[A-Z]?$/.test(token)) continue;

    const matched = resolveUserSymbolMapping(
      { symbolCode: token, symbolName: token },
      symbolLibrary
    );
    const inPdfLegend = legendCodeSet.has(token);
    if (!matched && !inPdfLegend) continue;

    const legendMeta = extraction.legendEntries.find((l) => l.code.toUpperCase() === token);
    symbols.push({
      id: `vec-sym-${symbols.length + 1}`,
      symbolMappingId: matched?.id ?? null,
      symbolName: matched?.name ?? legendMeta?.label ?? token,
      symbolCode: matched?.code ?? token,
      domain: matched?.domain ?? 'lighting',
      electricalItemType: matched?.electricalItemType,
      electricalCategory: matched?.electricalCategory,
      x: item.x,
      y: item.y,
      rotationDeg: 0,
      confidence: matched ? 0.9 : 0.62,
      status: matched ? 'approved' : 'uncertain',
      source: 'ai',
      origin: 'pdf-vector',
      matchedByUserLegend: Boolean(matched),
      note: matched
        ? `Matched PDF symbol tag "${token}" directly from vector text layer`
        : `PDF legend tag "${token}" detected — assign a user symbol mapping to auto-place in 2D CAD`,
    });
  }

  const confirmedWallsCount = walls.filter((w) => w.status === 'approved').length;
  const uncertainWallsCount = walls.filter((w) => w.status === 'uncertain').length;
  const rejectedWallsCount = walls.filter((w) => w.status === 'rejected').length;

  return {
    version: 1,
    analyzedAt,
    providerModel: isRasterCv ? 'raster-cv-extractor' : 'pdf-vector-extractor',
    sourcePage: extraction.pageNumber,
    sourceKind: extraction.sourceKind,
    walls,
    rooms: [],
    openings: [],
    columns,
    staircases: [],
    furniture: [],
    symbols,
    wiringPaths: [],
    dimensions: [],
    textLabels,
    legendEntries,
    titleBlock: extraction.titleBlock,
    warnings: [...extraction.warnings],
    summary: isRasterCv
      ? `Computer-vision pass classified ${walls.length} wall candidate(s) (${confirmedWallsCount} confirmed structural, ${uncertainWallsCount} uncertain, ${rejectedWallsCount} filtered noise/duplicates; ${extraction.angledSegmentCount} angled). Review uncertain segments or run Vision AI for rooms, openings, and symbols.`
      : `Extracted ${walls.length} direct PDF vector wall segment(s) (${extraction.angledSegmentCount} angled, ${extraction.curvedSegmentCount} curved chords), ${columns.length} structural column(s), ${textLabels.filter((t) => t.status === 'approved').length} clean plan label(s), ${extraction.dimensions.length} exact dimension value(s), and ${symbols.length} tagged symbol(s).`,
  };
}

/**
 * Deduplicates overlapping/collinear wall candidates and flags remaining thin isolated
 * candidates so users reviewing dense 100+ segment extractions can clean up geometry in one click.
 */
export function deduplicateAndClassifyWallCandidates(walls: DetectedWall[]): {
  walls: DetectedWall[];
  removedDuplicatesCount: number;
} {
  // Prioritize manually drawn > approved > higher confidence > longer length
  const ranked = [...walls].sort((a, b) => {
    const manualDiff = (b.source === 'manual' ? 1 : 0) - (a.source === 'manual' ? 1 : 0);
    if (manualDiff !== 0) return manualDiff;
    const statusScore = (s: DetectedWall['status']) => (s === 'approved' ? 2 : s === 'uncertain' ? 1 : 0);
    const statDiff = statusScore(b.status) - statusScore(a.status);
    if (statDiff !== 0) return statDiff;
    if (Math.abs(b.confidence - a.confidence) > 0.01) return b.confidence - a.confidence;
    return Math.hypot(b.x2 - b.x1, b.y2 - b.y1) - Math.hypot(a.x2 - a.x1, a.y2 - a.y1);
  });

  const kept: DetectedWall[] = [];
  let removedDuplicatesCount = 0;

  const segAngle = (w: DetectedWall) => {
    const a = Math.atan2(w.y2 - w.y1, w.x2 - w.x1);
    return ((a % Math.PI) + Math.PI) % Math.PI;
  };

  const pointToSegDist = (px: number, py: number, w: DetectedWall) => {
    const vx = w.x2 - w.x1;
    const vy = w.y2 - w.y1;
    const l2 = vx * vx + vy * vy;
    if (l2 < 1e-8) return Math.hypot(px - w.x1, py - w.y1);
    const t = Math.max(0, Math.min(1, ((px - w.x1) * vx + (py - w.y1) * vy) / l2));
    return Math.hypot(px - (w.x1 + t * vx), py - (w.y1 + t * vy));
  };

  for (const w of ranked) {
    const len = Math.hypot(w.x2 - w.x1, w.y2 - w.y1);
    if (len < 0.012) {
      removedDuplicatesCount += 1;
      continue;
    }

    const wAngle = segAngle(w);
    const isDup = kept.some((existing) => {
      if (existing.status === 'rejected') return false;
      const eAngle = segAngle(existing);
      const diffAngle = Math.min(Math.abs(wAngle - eAngle), Math.PI - Math.abs(wAngle - eAngle));
      if (diffAngle > 0.14) return false; // > ~8 degrees apart
      const d1 = pointToSegDist(w.x1, w.y1, existing);
      const d2 = pointToSegDist(w.x2, w.y2, existing);
      const midD = pointToSegDist((w.x1 + w.x2) / 2, (w.y1 + w.y2) / 2, existing);
      return d1 < 0.016 && d2 < 0.016 && midD < 0.014;
    });

    if (isDup && w.source !== 'manual') {
      removedDuplicatesCount += 1;
      continue;
    }

    kept.push({
      ...w,
      isDuplicateCandidate: false,
    });
  }

  return { walls: kept, removedDuplicatesCount };
}

/**
 * Automatically recalculates enclosed room zones from the currently approved wall segments.
 * Uses a fast normalized 2D occupancy grid flood-fill so edits, deletions, or newly drawn walls
 * immediately produce clean updated room bounding boxes & polygons while preserving matching room names.
 */
export function recalculateRoomBoundariesFromWalls(
  walls: DetectedWall[],
  existingRooms: DetectedRoom[],
  textLabels: DetectedTextLabel[] = []
): DetectedRoom[] {
  const approvedWalls = walls.filter((w) => w.status === 'approved');
  if (approvedWalls.length < 4) {
    return existingRooms;
  }

  const G = 160;
  const grid = new Uint8Array(G * G); // 1 = wall barrier

  const drawWallLine = (x1: number, y1: number, x2: number, y2: number, radius: number) => {
    const gx1 = Math.round(clamp01(x1) * (G - 1));
    const gy1 = Math.round(clamp01(y1) * (G - 1));
    const gx2 = Math.round(clamp01(x2) * (G - 1));
    const gy2 = Math.round(clamp01(y2) * (G - 1));
    const steps = Math.max(Math.abs(gx2 - gx1), Math.abs(gy2 - gy1), 1);
    for (let s = 0; s <= steps; s += 1) {
      const t = s / steps;
      const cx = Math.round(gx1 + (gx2 - gx1) * t);
      const cy = Math.round(gy1 + (gy2 - gy1) * t);
      for (let dy = -radius; dy <= radius; dy += 1) {
        for (let dx = -radius; dx <= radius; dx += 1) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx >= 0 && nx < G && ny >= 0 && ny < G) {
            grid[ny * G + nx] = 1;
          }
        }
      }
    }
  };

  for (const w of approvedWalls) {
    drawWallLine(w.x1, w.y1, w.x2, w.y2, 1);
  }

  // Flood-fill outside space from all 4 borders
  const visited = new Uint8Array(G * G);
  const queue = new Int32Array(G * G);
  let head = 0;
  let tail = 0;
  const pushOutside = (x: number, y: number) => {
    const idx = y * G + x;
    if (grid[idx] === 0 && visited[idx] === 0) {
      visited[idx] = 1;
      queue[tail++] = idx;
    }
  };

  for (let x = 0; x < G; x += 1) {
    pushOutside(x, 0);
    pushOutside(x, G - 1);
  }
  for (let y = 0; y < G; y += 1) {
    pushOutside(0, y);
    pushOutside(G - 1, y);
  }

  while (head < tail) {
    const idx = queue[head++];
    const x = idx % G;
    const y = (idx - x) / G;
    if (x > 0) pushOutside(x - 1, y);
    if (x < G - 1) pushOutside(x + 1, y);
    if (y > 0) pushOutside(x, y - 1);
    if (y < G - 1) pushOutside(x, y + 1);
  }

  // Connected components of remaining unvisited interior cells = enclosed rooms
  const minRoomCells = Math.max(18, Math.round(G * G * 0.004));
  const usedExistingIds = new Set<string>();
  const computedRooms: DetectedRoom[] = [];

  for (let y = 1; y < G - 1; y += 1) {
    for (let x = 1; x < G - 1; x += 1) {
      const startIdx = y * G + x;
      if (grid[startIdx] !== 0 || visited[startIdx] !== 0) continue;

      let cHead = 0;
      let cTail = 0;
      visited[startIdx] = 2;
      queue[cTail++] = startIdx;

      let minGX = x;
      let maxGX = x;
      let minGY = y;
      let maxGY = y;
      let sumX = 0;
      let sumY = 0;

      while (cHead < cTail) {
        const idx = queue[cHead++];
        const cx = idx % G;
        const cy = (idx - cx) / G;
        sumX += cx;
        sumY += cy;
        if (cx < minGX) minGX = cx;
        if (cx > maxGX) maxGX = cx;
        if (cy < minGY) minGY = cy;
        if (cy > maxGY) maxGY = cy;

        const neighbors = [
          [cx - 1, cy],
          [cx + 1, cy],
          [cx, cy - 1],
          [cx, cy + 1],
        ];
        for (const [nx, ny] of neighbors) {
          if (nx <= 0 || nx >= G - 1 || ny <= 0 || ny >= G - 1) continue;
          const nIdx = ny * G + nx;
          if (grid[nIdx] === 0 && visited[nIdx] === 0) {
            visited[nIdx] = 2;
            queue[cTail++] = nIdx;
          }
        }
      }

      if (cTail < minRoomCells) continue;

      const round4 = (n: number) => Math.round(n * 10000) / 10000;
      const rx = round4(minGX / (G - 1));
      const ry = round4(minGY / (G - 1));
      const rw = round4(Math.max(0.02, (maxGX - minGX + 2) / (G - 1)));
      const rh = round4(Math.max(0.02, (maxGY - minGY + 2) / (G - 1)));
      const centX = sumX / cTail / (G - 1);
      const centY = sumY / cTail / (G - 1);

      // Preserve existing room name & type if centroid falls inside an existing room
      const matchedExisting = existingRooms.find(
        (er) =>
          !usedExistingIds.has(er.id) &&
          centX >= er.x &&
          centX <= er.x + er.width &&
          centY >= er.y &&
          centY <= er.y + er.height
      );
      if (matchedExisting) usedExistingIds.add(matchedExisting.id);

      // Or match a room-label annotation inside the region
      const matchedLabel =
        !matchedExisting
          ? textLabels.find(
              (tl) =>
                tl.status !== 'rejected' &&
                tl.kind === 'room-label' &&
                tl.x >= rx &&
                tl.x <= rx + rw &&
                tl.y >= ry &&
                tl.y <= ry + rh
            )
          : undefined;

      const roomName =
        matchedExisting?.name ||
        matchedLabel?.text ||
        `Room ${computedRooms.length + 1}`;
      const roomType = matchedExisting?.roomType || normalizeRoomType(roomName);

      computedRooms.push({
        id: matchedExisting?.id || `recalc-room-${computedRooms.length + 1}`,
        name: roomName,
        roomType,
        x: rx,
        y: ry,
        width: Math.min(1 - rx, rw),
        height: Math.min(1 - ry, rh),
        polygon: [
          { x: rx, y: ry },
          { x: Math.min(1, rx + rw), y: ry },
          { x: Math.min(1, rx + rw), y: Math.min(1, ry + rh) },
          { x: rx, y: Math.min(1, ry + rh) },
        ],
        confidence: matchedExisting ? Math.max(0.84, matchedExisting.confidence) : 0.85,
        status: 'approved',
        source: matchedExisting?.source || 'ai',
        origin: 'manual',
        note: 'Recalculated automatically from approved wall boundaries',
      });
    }
  }

  return computedRooms.length > 0 ? computedRooms : existingRooms;
}

/**
 * Hybrid Vector + Vision AI Fusion:
 * Keeps exact native PDF vector wall geometry (including angled & curved walls) as primary geometry,
 * appends non-overlapping AI-discovered walls, keeps all Vision AI semantic detections (rooms with polygons,
 * openings, columns, staircases, furniture, electrical symbols, wiring paths), and fuses exact PDF text/legend/titleBlock.
 */
export function mergeVectorAndAiModels(
  extraction: PdfVectorExtractionResult | null,
  aiModel: IntermediateDrawingModel,
  symbolLibrary: SymbolMappingDefinition[]
): IntermediateDrawingModel {
  if (!extraction || extraction.wallSegments.length < 4) {
    return {
      ...aiModel,
      sourceKind: extraction?.sourceKind ?? 'raster-image',
      furniture: aiModel.furniture ?? [],
    };
  }

  // For scanned PDFs & raster images: keep Vision AI semantic walls/rooms/symbols,
  // and cross-validate AI walls against high-confidence raster CV wall lines without flooding duplicates.
  if (extraction.sourceKind !== 'vector-pdf') {
    const cvStrongWalls = extraction.wallSegments.filter(
      (s) => !s.isDuplicateCandidate && (s.confidence ?? 0.65) >= 0.72
    );
    const crossCheckedWalls: DetectedWall[] = aiModel.walls.map((aw) => {
      const midX = (aw.x1 + aw.x2) / 2;
      const midY = (aw.y1 + aw.y2) / 2;
      const corroborated = cvStrongWalls.some((cv) => {
        const cMidX = (cv.x1 + cv.x2) / 2;
        const cMidY = (cv.y1 + cv.y2) / 2;
        return Math.hypot(midX - cMidX, midY - cMidY) < 0.04;
      });
      return {
        ...aw,
        confidence: corroborated ? Math.min(0.96, round2(aw.confidence + 0.06)) : aw.confidence,
        origin: 'vision-ai',
      };
    });

    // If Vision AI returned very few walls (< 4) on a raster drawing, supplement with strong CV walls as uncertain
    if (crossCheckedWalls.length < 4 && cvStrongWalls.length >= 4) {
      const cvSeed = buildVectorSeedModel(extraction, symbolLibrary, aiModel.analyzedAt);
      for (const cvw of cvSeed.walls) {
        if (cvw.isDuplicateCandidate) continue;
        const dup = crossCheckedWalls.some(
          (aw) =>
            Math.hypot((aw.x1 + aw.x2) / 2 - (cvw.x1 + cvw.x2) / 2, (aw.y1 + aw.y2) / 2 - (cvw.y1 + cvw.y2) / 2) <
            0.03
        );
        if (!dup) crossCheckedWalls.push(cvw);
      }
    }

    const { walls: cleanedWalls } = deduplicateAndClassifyWallCandidates(crossCheckedWalls);
    return {
      ...aiModel,
      sourceKind: extraction.sourceKind,
      providerModel: `hybrid-raster-cv+${aiModel.providerModel}`,
      walls: cleanedWalls,
      furniture: aiModel.furniture ?? [],
    };
  }

  const vectorSeed = buildVectorSeedModel(extraction, symbolLibrary, aiModel.analyzedAt);

  // Start with exact PDF vector walls, then add any Vision AI walls that don't overlap a vector wall
  const fusedWalls: DetectedWall[] = [...vectorSeed.walls];
  for (const aiWall of aiModel.walls) {
    const overlapsVector = vectorSeed.walls.some((vw) => {
      const midX = (aiWall.x1 + aiWall.x2) / 2;
      const midY = (aiWall.y1 + aiWall.y2) / 2;
      const vMidX = (vw.x1 + vw.x2) / 2;
      const vMidY = (vw.y1 + vw.y2) / 2;
      if (Math.hypot(midX - vMidX, midY - vMidY) < 0.025) return true;
      const same =
        Math.hypot(vw.x1 - aiWall.x1, vw.y1 - aiWall.y1) < 0.022 &&
        Math.hypot(vw.x2 - aiWall.x2, vw.y2 - aiWall.y2) < 0.022;
      const rev =
        Math.hypot(vw.x1 - aiWall.x2, vw.y1 - aiWall.y2) < 0.022 &&
        Math.hypot(vw.x2 - aiWall.x1, vw.y2 - aiWall.y1) < 0.022;
      return same || rev;
    });
    if (!overlapsVector) {
      fusedWalls.push({
        ...aiWall,
        origin: 'vision-ai',
      });
    }
  }

  // Merge symbols: keep all Vision AI symbols + any PDF vector-tagged symbols not already near an AI symbol
  const fusedSymbols: DetectedSymbolInstance[] = [...aiModel.symbols];
  for (const vs of vectorSeed.symbols) {
    const alreadyDetected = fusedSymbols.some(
      (as) => Math.hypot(as.x - vs.x, as.y - vs.y) < 0.025
    );
    if (!alreadyDetected) {
      fusedSymbols.push(vs);
    }
  }

  // Merge text labels: prefer exact PDF text coordinates, append unique Vision AI labels
  const fusedTextLabels: DetectedTextLabel[] = [...vectorSeed.textLabels];
  for (const at of aiModel.textLabels) {
    const dup = fusedTextLabels.some(
      (vt) =>
        vt.text.toLowerCase() === at.text.toLowerCase() &&
        Math.hypot(vt.x - at.x, vt.y - at.y) < 0.06
    );
    if (!dup) fusedTextLabels.push(at);
  }

  // Merge structural columns (vector columns + non-overlapping AI columns)
  const fusedColumns: DetectedColumn[] = [...vectorSeed.columns];
  for (const ac of aiModel.columns) {
    const dup = fusedColumns.some((vc) => Math.hypot(vc.x - ac.x, vc.y - ac.y) < 0.03);
    if (!dup) fusedColumns.push(ac);
  }

  // Tag AI dimensions as 'exact' when backed by an exact extracted PDF dimension string
  const fusedDimensions: DetectedDimension[] = aiModel.dimensions.map((d) => {
    const midX = (d.x1 + d.x2) / 2;
    const midY = (d.y1 + d.y2) / 2;
    const matchedPdfDim = extraction.dimensions.find(
      (pd) =>
        Math.hypot(pd.x - midX, pd.y - midY) < 0.1 ||
        pd.labelText.replace(/\s+/g, '').toLowerCase() ===
          d.labelText.replace(/\s+/g, '').toLowerCase()
    );
    return matchedPdfDim
      ? {
          ...d,
          measurementKind: 'exact' as const,
          parsedMeters: matchedPdfDim.parsedMeters,
          origin: 'pdf-vector' as const,
        }
      : {
          ...d,
          measurementKind: d.measurementKind ?? 'estimated',
        };
  });

  // Merge legend entries
  const fusedLegend: DetectedLegendEntry[] = [...vectorSeed.legendEntries];
  for (const al of aiModel.legendEntries) {
    if (!fusedLegend.some((vl) => vl.code.toLowerCase() === al.code.toLowerCase())) {
      fusedLegend.push(al);
    }
  }

  const mergedWarnings = Array.from(new Set([...extraction.warnings, ...aiModel.warnings]));

  return {
    ...aiModel,
    sourceKind: 'vector-pdf',
    providerModel: `hybrid-pdf-vector+${aiModel.providerModel}`,
    walls: fusedWalls,
    columns: fusedColumns,
    furniture: aiModel.furniture ?? [],
    symbols: fusedSymbols,
    dimensions: fusedDimensions,
    textLabels: fusedTextLabels,
    legendEntries: fusedLegend,
    titleBlock: {
      ...aiModel.titleBlock,
      ...extraction.titleBlock,
    },
    warnings: mergedWarnings,
    summary: `Hybrid PDF Vector + Vision AI reconstruction: ${fusedWalls.length} wall segments (${vectorSeed.walls.length} exact PDF vector, ${extraction.angledSegmentCount} angled, ${extraction.curvedSegmentCount} curved chords), ${aiModel.rooms.length} room zones, ${aiModel.openings.length} openings, ${fusedColumns.length} columns, ${(aiModel.furniture ?? []).length} furniture items, and ${fusedSymbols.length} symbols.`,
  };
}

function isSegmentAngledOrCurved(w: DetectedWall): boolean {
  if (w.isCurvedSegment) return true;
  const dx = Math.abs(w.x2 - w.x1);
  const dy = Math.abs(w.y2 - w.y1);
  if (Math.hypot(dx, dy) < 1e-5) return false;
  const angleDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
  return angleDeg > 3 && angleDeg < 87;
}

/**
 * Parses room dimension pairs like "12'-0\" x 10'-6\"", "10' x 12'", "3.6m x 4.2m", "3600 x 3000" into meters.
 */
export function parseRoomDimensionPairFromText(
  text: string,
  defaultUnit: DrawingMeasurementUnit = 'ft'
): { widthMeters: number; heightMeters: number } | null {
  if (!text || typeof text !== 'string') return null;
  const norm = text
    .replace(/[’‘′]/g, "'")
    .replace(/[”“″]/g, '"')
    .replace(/[×X*]/g, 'x');
  const pairMatch = norm.match(
    /(\d+(?:\.\d+)?\s*(?:'\s*[-]?\s*\d+(?:\.\d+)?\s*"?|'|ft\.?|m|cm|mm)?)\s*x\s*(\d+(?:\.\d+)?\s*(?:'\s*[-]?\s*\d+(?:\.\d+)?\s*"?|'|ft\.?|m|cm|mm)?)/i
  );
  if (!pairMatch) return null;

  const parseSingle = (rawPart: string): number | null => {
    const part = rawPart.trim();
    const ftIn = part.match(/^(\d+(?:\.\d+)?)\s*'\s*[-]?\s*(\d+(?:\.\d+)?)\s*"?$/);
    if (ftIn) {
      const ft = Number(ftIn[1]);
      const inch = Number(ftIn[2]);
      if (Number.isFinite(ft) && Number.isFinite(inch) && inch < 12) {
        return ft * FT_TO_M + inch * 0.0254;
      }
    }
    const parsed = parseDimensionTextToMeters(part);
    if (parsed && parsed.meters > 0) return parsed.meters;
    const bare = part.match(/^(\d+(?:\.\d+)?)$/);
    if (bare) {
      const v = Number(bare[1]);
      if (Number.isFinite(v) && v > 0) {
        if (defaultUnit === 'ft' && v >= 2 && v <= 120) return v * FT_TO_M;
        if (defaultUnit === 'mm' && v >= 500 && v <= 100000) return v / 1000;
        if (defaultUnit === 'cm' && v >= 50 && v <= 10000) return v / 100;
        if (v >= 0.8 && v <= 60) return v;
      }
    }
    return null;
  };

  const d1 = parseSingle(pairMatch[1]);
  const d2 = parseSingle(pairMatch[2]);
  if (d1 && d2 && d1 >= 0.4 && d2 >= 0.4 && d1 <= 150 && d2 <= 150) {
    return { widthMeters: round2(d1), heightMeters: round2(d2) };
  }
  return null;
}

/**
 * Geometric wall regularization in normalized coordinates:
 * - Straightens near-H/V walls (within 3.5°).
 * - Snaps endpoints to corners & T-junctions within snapTol so corners close without gaps.
 * - Eliminates duplicate/overlapping segments and prunes tiny isolated fragments.
 * - Flags disconnected floating segments as 'uncertain' instead of falsely marking them 'approved'.
 */
export function regularizeWallGeometry(
  walls: DetectedWall[],
  options?: { snapTol?: number; orthoDeg?: number }
): { walls: DetectedWall[]; floatingWallsCount: number } {
  if (walls.length === 0) return { walls: [], floatingWallsCount: 0 };
  const snapTol = options?.snapTol ?? 0.014;
  const orthoTan = Math.tan(((options?.orthoDeg ?? 3.5) * Math.PI) / 180);

  // 1. Straighten near-orthogonal segments (skipping curved wall chords)
  const working: DetectedWall[] = walls
    .map((w) => {
      if (w.status === 'rejected' || w.isCurvedSegment) return { ...w };
      let { x1, y1, x2, y2 } = w;
      const dx = x2 - x1;
      const dy = y2 - y1;
      if (Math.abs(dy) <= Math.abs(dx) * orthoTan) {
        const ym = Number(((y1 + y2) * 0.5).toFixed(4));
        y1 = ym;
        y2 = ym;
      } else if (Math.abs(dx) <= Math.abs(dy) * orthoTan) {
        const xm = Number(((x1 + x2) * 0.5).toFixed(4));
        x1 = xm;
        x2 = xm;
      }
      return { ...w, x1, y1, x2, y2 };
    })
    .filter((w) => w.status === 'rejected' || Math.hypot(w.x2 - w.x1, w.y2 - w.y1) >= (w.isCurvedSegment ? 0.004 : 0.01));

  // 2. Cluster endpoints to snap corners cleanly (approved + uncertain walls)
  const activeIndices = working
    .map((w, idx) => (w.status !== 'rejected' && !w.isCurvedSegment ? idx : -1))
    .filter((idx) => idx >= 0);

  const clusters: Array<Array<{ x: number; y: number }>> = [];
  const addPointToCluster = (x: number, y: number) => {
    for (const c of clusters) {
      const cx = c.reduce((acc, p) => acc + p.x, 0) / c.length;
      const cy = c.reduce((acc, p) => acc + p.y, 0) / c.length;
      if (Math.hypot(x - cx, y - cy) <= snapTol) {
        c.push({ x, y });
        return;
      }
    }
    clusters.push([{ x, y }]);
  };

  for (const idx of activeIndices) {
    addPointToCluster(working[idx].x1, working[idx].y1);
    addPointToCluster(working[idx].x2, working[idx].y2);
  }

  const centroids = clusters.map((c) => ({
    x: Number((c.reduce((acc, p) => acc + p.x, 0) / c.length).toFixed(4)),
    y: Number((c.reduce((acc, p) => acc + p.y, 0) / c.length).toFixed(4)),
  }));

  const snapPt = (x: number, y: number) => {
    let bestX = x;
    let bestY = y;
    let bestD = snapTol;
    for (const c of centroids) {
      const d = Math.hypot(x - c.x, y - c.y);
      if (d < bestD) {
        bestD = d;
        bestX = c.x;
        bestY = c.y;
      }
    }
    return { x: bestX, y: bestY };
  };

  for (const idx of activeIndices) {
    const p1 = snapPt(working[idx].x1, working[idx].y1);
    const p2 = snapPt(working[idx].x2, working[idx].y2);
    working[idx].x1 = p1.x;
    working[idx].y1 = p1.y;
    working[idx].x2 = p2.x;
    working[idx].y2 = p2.y;
  }

  // 3. Snap dangling endpoints onto perpendicular T-junction walls
  for (const i of activeIndices) {
    const w = working[i];
    for (const end of [1, 2] as const) {
      const px = end === 1 ? w.x1 : w.x2;
      const py = end === 1 ? w.y1 : w.y2;
      let bestProj: { x: number; y: number } | null = null;
      let bestD = snapTol;
      for (const j of activeIndices) {
        if (i === j) continue;
        const other = working[j];
        const vx = other.x2 - other.x1;
        const vy = other.y2 - other.y1;
        const l2 = vx * vx + vy * vy;
        if (l2 < 1e-8) continue;
        const t = Math.max(0, Math.min(1, ((px - other.x1) * vx + (py - other.y1) * vy) / l2));
        const qx = other.x1 + t * vx;
        const qy = other.y1 + t * vy;
        const d = Math.hypot(px - qx, py - qy);
        if (d > 1e-5 && d < bestD) {
          bestD = d;
          bestProj = { x: Number(qx.toFixed(4)), y: Number(qy.toFixed(4)) };
        }
      }
      if (bestProj) {
        if (end === 1) {
          w.x1 = bestProj.x;
          w.y1 = bestProj.y;
        } else {
          w.x2 = bestProj.x;
          w.y2 = bestProj.y;
        }
      }
    }
  }

  // 4. Count disconnected/floating approved walls (both endpoints unconnected)
  const approvedList = working.filter((w) => w.status === 'approved');
  let floatingWallsCount = 0;
  if (approvedList.length >= 2) {
    const isConnected = (selfId: string, px: number, py: number): boolean =>
      approvedList.some((other) => {
        if (other.id === selfId) return false;
        const vx = other.x2 - other.x1;
        const vy = other.y2 - other.y1;
        const l2 = vx * vx + vy * vy;
        if (l2 < 1e-8) return false;
        const t = Math.max(0, Math.min(1, ((px - other.x1) * vx + (py - other.y1) * vy) / l2));
        return Math.hypot(px - (other.x1 + t * vx), py - (other.y1 + t * vy)) <= 0.018;
      });

    for (const w of approvedList) {
      if (w.isCurvedSegment) continue;
      if (!isConnected(w.id, w.x1, w.y1) && !isConnected(w.id, w.x2, w.y2)) {
        floatingWallsCount += 1;
      }
    }
  }

  return { walls: working, floatingWallsCount };
}

/**
 * Evaluates whether the reconstructed model faithfully reproduces the drawing:
 * - Blocks incomplete bounding-box oversimplifications
 * - Rejects overall site dimensions that deviate >5% from target calibrated reference dimensions
 * - Cross-validates labelled room dimensions against reconstructed geometry
 * - Flags floating/disconnected walls, overlapping rooms, and uncertain geometry honestly
 * - Never falsely claims 100% accuracy without passing explicit scale + room + topology validation
 */
export function evaluateReconstructionCompleteness(
  model: IntermediateDrawingModel | null,
  calibration: CalibrationConfig | null,
  drawingType: AiDrawingType
): ReconstructionQualityReport {
  if (!model) {
    return {
      status: 'empty',
      score: 0,
      blockers: ['No drawing geometry has been extracted or traced yet.'],
      warnings: [],
      roomValidations: [],
      metrics: {
        approvedWalls: 0,
        externalWalls: 0,
        internalWalls: 0,
        angledOrCurvedWalls: 0,
        approvedRooms: 0,
        polygonRooms: 0,
        approvedOpenings: 0,
        approvedColumns: 0,
        approvedFurniture: 0,
        approvedSymbols: 0,
        mappedSymbols: 0,
        unmappedSymbols: 0,
        approvedDimensions: 0,
        approvedLabels: 0,
        uncertainCount: 0,
        wallEnvelopeCoverage: 0,
        overallDimensionStatus: 'uncalibrated',
        validatedRoomsCount: 0,
        mismatchedRoomsCount: 0,
        floatingWallsCount: 0,
        overlappingRoomsCount: 0,
      },
    };
  }

  const approvedWalls = model.walls.filter((w) => w.status === 'approved');
  const externalWalls = approvedWalls.filter((w) => w.wallKind === 'external').length;
  const internalWalls = approvedWalls.filter((w) => w.wallKind === 'internal').length;
  const angledOrCurvedWalls = approvedWalls.filter(isSegmentAngledOrCurved).length;
  const approvedRooms = model.rooms.filter((r) => r.status === 'approved');
  const polygonRooms = approvedRooms.filter((r) => Array.isArray(r.polygon) && r.polygon.length >= 3).length;
  const approvedOpenings = model.openings.filter((o) => o.status === 'approved').length;
  const approvedColumns = model.columns.filter((c) => c.status === 'approved').length;
  const approvedFurniture = (model.furniture ?? []).filter((f) => f.status === 'approved').length;
  const approvedSymbols = model.symbols.filter((s) => s.status === 'approved');
  const mappedSymbols = approvedSymbols.filter((s) => s.matchedByUserLegend || Boolean(s.electricalItemType)).length;
  const unmappedSymbols = model.symbols.filter((s) => s.status !== 'rejected' && !s.matchedByUserLegend).length;
  const approvedDimensions = model.dimensions.filter((d) => d.status === 'approved').length;
  const approvedLabels = model.textLabels.filter((t) => t.status === 'approved').length;

  const allItems = [
    ...model.walls,
    ...model.rooms,
    ...model.openings,
    ...model.columns,
    ...model.staircases,
    ...(model.furniture ?? []),
    ...model.symbols,
    ...model.wiringPaths,
    ...model.dimensions,
    ...model.textLabels,
  ];
  const uncertainCount = allItems.filter((i) => i.status === 'uncertain').length;

  const footprintBounds = computeBuildingFootprintBounds(model.walls, model.rooms);
  let wallEnvelopeCoverage = 0;
  if (approvedWalls.length > 0 && footprintBounds) {
    wallEnvelopeCoverage = round2(
      Math.max(0, (footprintBounds.maxX - footprintBounds.minX) * (footprintBounds.maxY - footprintBounds.minY))
    );
  }

  // Topology checks: floating walls (respecting wall junctions, door/window jambs & columns) & polygon-aware overlapping rooms
  const approvedOpeningsList = model.openings.filter((o) => o.status === 'approved');
  const approvedColumnsList = model.columns.filter((c) => c.status === 'approved');
  let floatingWallsCount = 0;
  if (approvedWalls.length >= 2) {
    const isEndpointAnchored = (selfId: string, px: number, py: number): boolean => {
      const touchesWall = approvedWalls.some((other) => {
        if (other.id === selfId) return false;
        const vx = other.x2 - other.x1;
        const vy = other.y2 - other.y1;
        const l2 = vx * vx + vy * vy;
        if (l2 < 1e-8) return false;
        const t = Math.max(0, Math.min(1, ((px - other.x1) * vx + (py - other.y1) * vy) / l2));
        return Math.hypot(px - (other.x1 + t * vx), py - (other.y1 + t * vy)) <= 0.025;
      });
      if (touchesWall) return true;
      const touchesOpeningJamb = approvedOpeningsList.some(
        (op) => Math.hypot(px - op.x, py - op.y) <= Math.max(0.04, op.widthNorm * 0.75)
      );
      if (touchesOpeningJamb) return true;
      const touchesColumn = approvedColumnsList.some(
        (col) => Math.hypot(px - col.x, py - col.y) <= Math.max(0.03, Math.hypot(col.widthNorm, col.heightNorm))
      );
      if (touchesColumn) return true;
      return approvedRooms.some((room) => {
        const poly =
          Array.isArray(room.polygon) && room.polygon.length >= 3
            ? room.polygon
            : [
                { x: room.x, y: room.y },
                { x: room.x + room.width, y: room.y },
                { x: room.x + room.width, y: room.y + room.height },
                { x: room.x, y: room.y + room.height },
              ];
        for (let k = 0; k < poly.length; k += 1) {
          const a = poly[k];
          const b = poly[(k + 1) % poly.length];
          const vx = b.x - a.x;
          const vy = b.y - a.y;
          const l2 = vx * vx + vy * vy;
          if (l2 < 1e-8) continue;
          const t = Math.max(0, Math.min(1, ((px - a.x) * vx + (py - a.y) * vy) / l2));
          if (Math.hypot(px - (a.x + t * vx), py - (a.y + t * vy)) <= 0.02) {
            return true;
          }
        }
        return false;
      });
    };

    for (const w of approvedWalls) {
      if (w.isCurvedSegment) continue;
      if (!isEndpointAnchored(w.id, w.x1, w.y1) && !isEndpointAnchored(w.id, w.x2, w.y2)) {
        floatingWallsCount += 1;
      }
    }
  }

  let overlappingRoomsCount = 0;
  for (let i = 0; i < approvedRooms.length; i += 1) {
    for (let j = i + 1; j < approvedRooms.length; j += 1) {
      const a = approvedRooms[i];
      const b = approvedRooms[j];
      const ix0 = Math.max(a.x, b.x);
      const iy0 = Math.max(a.y, b.y);
      const ix1 = Math.min(a.x + a.width, b.x + b.width);
      const iy1 = Math.min(a.y + a.height, b.y + b.height);
      const ix = Math.max(0, ix1 - ix0);
      const iy = Math.max(0, iy1 - iy0);
      const interArea = ix * iy;
      const minArea = Math.min(a.width * a.height, b.width * b.height);
      if (minArea > 1e-5 && interArea / minArea > 0.22) {
        const aPoly = Array.isArray(a.polygon) && a.polygon.length >= 3 ? a.polygon : null;
        const bPoly = Array.isArray(b.polygon) && b.polygon.length >= 3 ? b.polygon : null;
        if (!aPoly && !bPoly) {
          overlappingRoomsCount += 1;
        } else {
          // Sample 4x4 grid across bounding intersection to avoid false positives on chamfered/L-shaped rooms
          let bothInside = 0;
          const gridN = 4;
          for (let gx = 0; gx < gridN; gx += 1) {
            for (let gy = 0; gy < gridN; gy += 1) {
              const sx = ix0 + ((gx + 0.5) / gridN) * ix;
              const sy = iy0 + ((gy + 0.5) / gridN) * iy;
              const inA = aPoly ? pointInPolygon(sx, sy, aPoly) : true;
              const inB = bPoly ? pointInPolygon(sx, sy, bPoly) : true;
              if (inA && inB) bothInside += 1;
            }
          }
          const estOverlapArea = (bothInside / (gridN * gridN)) * interArea;
          if (estOverlapArea / minArea > 0.22) {
            overlappingRoomsCount += 1;
          }
        }
      }
    }
  }

  const blockers: string[] = [];
  const warnings: string[] = [];

  const totalApprovedCore =
    approvedWalls.length + approvedRooms.length + approvedSymbols.length + approvedOpenings;

  if (totalApprovedCore === 0) {
    blockers.push('No approved walls, rooms, or symbols exist yet. Run Vector/AI extraction or trace geometry first.');
  } else {
    // Reject bounding-box-only oversimplifications (e.g. only 1-2 rectangles and no actual wall network)
    if (approvedWalls.length === 0 && approvedRooms.length > 0 && approvedRooms.length <= 2) {
      blockers.push(
        `Incomplete detection: only ${approvedRooms.length} rectangular room box(es) detected with 0 actual wall segments. Extract vector walls or trace the real building outline and partitions before generating.`
      );
    } else if (approvedWalls.length > 0 && approvedWalls.length < 4 && approvedRooms.length <= 2) {
      blockers.push(
        `Incomplete building outline: only ${approvedWalls.length} wall segment(s) detected (minimum 4 segments required to form an enclosed layout). Complete missing exterior and internal walls before generating.`
      );
    }

    const isElectricalLayout =
      drawingType === 'Electrical Layout' ||
      drawingType === 'Lighting Layout' ||
      drawingType === 'Combined Architectural & Electrical';
    if (isElectricalLayout && approvedSymbols.length === 0 && model.symbols.length === 0) {
      warnings.push(
        `No electrical/lighting symbols detected yet for this ${drawingType}. Map legend symbols or place fixtures before finalizing.`
      );
    }
    if (approvedWalls.length >= 4 && internalWalls === 0 && approvedRooms.length <= 1) {
      warnings.push(
        'Only exterior outline walls detected with no internal partitions. Verify whether interior walls are missing.'
      );
    }
    if (approvedWalls.length >= 4 && wallEnvelopeCoverage < 0.04) {
      warnings.push(
        'Detected wall geometry covers less than 4% of the sheet area. Check crop region or missing wings.'
      );
    }
  }

  // Overall building dimension calibration & accuracy validation
  let calibratedSiteWidthMeters: number | undefined;
  let calibratedSiteHeightMeters: number | undefined;
  let overallDimensionStatus: 'validated' | 'mismatch' | 'uncalibrated' = 'uncalibrated';

  // Compute physical meters-per-norm-unit for X and Y
  const scaleXPerNorm =
    calibration && calibration.calibrated
      ? calibration.buildingBoundsNorm &&
        calibration.calibratedSiteWidthMeters &&
        calibration.buildingBoundsNorm.maxX - calibration.buildingBoundsNorm.minX > 0.02
        ? calibration.calibratedSiteWidthMeters /
          (calibration.buildingBoundsNorm.maxX - calibration.buildingBoundsNorm.minX)
        : calibration.drawingWidthMeters
      : 0;
  const scaleYPerNorm =
    calibration && calibration.calibrated
      ? calibration.buildingBoundsNorm &&
        calibration.calibratedSiteHeightMeters &&
        calibration.buildingBoundsNorm.maxY - calibration.buildingBoundsNorm.minY > 0.02
        ? calibration.calibratedSiteHeightMeters /
          (calibration.buildingBoundsNorm.maxY - calibration.buildingBoundsNorm.minY)
        : calibration.drawingHeightMeters
      : 0;

  if (calibration && calibration.calibrated) {
    if (footprintBounds) {
      calibratedSiteWidthMeters = round2((footprintBounds.maxX - footprintBounds.minX) * scaleXPerNorm);
      calibratedSiteHeightMeters = round2((footprintBounds.maxY - footprintBounds.minY) * scaleYPerNorm);
    } else {
      calibratedSiteWidthMeters = round2(calibration.calibratedSiteWidthMeters ?? calibration.drawingWidthMeters);
      calibratedSiteHeightMeters = round2(calibration.calibratedSiteHeightMeters ?? calibration.drawingHeightMeters);
    }

    overallDimensionStatus = 'validated';

    // Strict check: if target overall dimensions are specified (e.g. 30 ft × 60 ft), reject > 5% deviation!
    if (
      calibration.targetSiteWidthMeters &&
      calibration.targetSiteHeightMeters &&
      calibratedSiteWidthMeters &&
      calibratedSiteHeightMeters
    ) {
      const errW = Math.abs(calibratedSiteWidthMeters - calibration.targetSiteWidthMeters) / calibration.targetSiteWidthMeters;
      const errH = Math.abs(calibratedSiteHeightMeters - calibration.targetSiteHeightMeters) / calibration.targetSiteHeightMeters;
      if (errW > 0.05 || errH > 0.05) {
        overallDimensionStatus = 'mismatch';
        const isFt = calibration.unit === 'ft' || calibration.unit === 'in';
        const fmt = (m: number) => (isFt ? `${round2(m * M_TO_FT)} ft` : `${round2(m)} m`);
        blockers.push(
          `Incorrect overall site dimensions: reconstructed footprint is ${fmt(calibratedSiteWidthMeters)} × ${fmt(calibratedSiteHeightMeters)}, which deviates from target ${fmt(calibration.targetSiteWidthMeters)} × ${fmt(calibration.targetSiteHeightMeters)} by ${Math.round(Math.max(errW, errH) * 100)}%. Recalibrate scale or fix exterior wall bounds before accepting.`
        );
      }
    }
  } else if (calibration && !calibration.calibrated) {
    warnings.push('Scale is not yet calibrated. Use Dual-Axis Overall Site (e.g. 30 ft × 60 ft) or 2-point calibration for exact accuracy.');
  }

  // Per-room dimension validation against source OCR/vector dimension labels
  const roomValidations: NonNullable<ReconstructionQualityReport['roomValidations']> = [];
  let validatedRoomsCount = 0;
  let mismatchedRoomsCount = 0;

  if (calibration && calibration.calibrated && scaleXPerNorm > 0 && scaleYPerNorm > 0) {
    const unitForLabels = calibration.unit;
    for (const room of approvedRooms) {
      const actualW = round2(room.width * scaleXPerNorm);
      const actualH = round2(room.height * scaleYPerNorm);

      let expectedW = room.labelledWidthMeters;
      let expectedH = room.labelledHeightMeters;

      if (!expectedW || !expectedH) {
        const fromNameOrNote =
          parseRoomDimensionPairFromText(room.labelledDimensionText ?? '', unitForLabels) ??
          parseRoomDimensionPairFromText(room.name, unitForLabels) ??
          parseRoomDimensionPairFromText(room.note ?? '', unitForLabels);
        if (fromNameOrNote) {
          expectedW = fromNameOrNote.widthMeters;
          expectedH = fromNameOrNote.heightMeters;
        } else {
          // Search text labels inside this room's bounds for a dimension pair
          const innerDimText = model.textLabels.find(
            (tl) =>
              tl.status !== 'rejected' &&
              tl.x >= room.x - 0.01 &&
              tl.x <= room.x + room.width + 0.01 &&
              tl.y >= room.y - 0.01 &&
              tl.y <= room.y + room.height + 0.01 &&
              parseRoomDimensionPairFromText(tl.text, unitForLabels) !== null
          );
          if (innerDimText) {
            const parsed = parseRoomDimensionPairFromText(innerDimText.text, unitForLabels);
            if (parsed) {
              expectedW = parsed.widthMeters;
              expectedH = parsed.heightMeters;
            }
          }
        }
      }

      if (expectedW && expectedH) {
        // Match either direct (W, H) or swapped (H, W) orientation because drawings sometimes label L×W vs W×L
        const errDirectW = Math.abs(actualW - expectedW) / expectedW;
        const errDirectH = Math.abs(actualH - expectedH) / expectedH;
        const errSwapW = Math.abs(actualW - expectedH) / expectedH;
        const errSwapH = Math.abs(actualH - expectedW) / expectedW;
        const useSwap = Math.max(errSwapW, errSwapH) < Math.max(errDirectW, errDirectH);
        const wErr = useSwap ? errSwapW : errDirectW;
        const hErr = useSwap ? errSwapH : errDirectH;
        const matched = wErr <= 0.12 && hErr <= 0.12;
        const validation: RoomDimensionValidation = {
          status: matched ? 'matched' : 'mismatch',
          actualWidthMeters: actualW,
          actualHeightMeters: actualH,
          expectedWidthMeters: useSwap ? expectedH : expectedW,
          expectedHeightMeters: useSwap ? expectedW : expectedH,
          widthErrorPct: Math.round(wErr * 100),
          heightErrorPct: Math.round(hErr * 100),
          note: matched
            ? `Validated against source label (${round2(actualW * M_TO_FT)}' × ${round2(actualH * M_TO_FT)}')`
            : `Dimension mismatch: reconstructed ${round2(actualW * M_TO_FT)}' × ${round2(actualH * M_TO_FT)}' vs labelled ${round2((useSwap ? expectedH : expectedW) * M_TO_FT)}' × ${round2((useSwap ? expectedW : expectedH) * M_TO_FT)}'`,
        };
        roomValidations.push({ roomId: room.id, roomName: room.name, validation });
        if (matched) {
          validatedRoomsCount += 1;
        } else {
          mismatchedRoomsCount += 1;
          warnings.push(`${room.name}: ${validation.note}`);
        }
      } else {
        roomValidations.push({
          roomId: room.id,
          roomName: room.name,
          validation: {
            status: 'unverified',
            actualWidthMeters: actualW,
            actualHeightMeters: actualH,
            note: 'No labelled dimension pair attached to verify against source drawing',
          },
        });
      }
    }
  }

  if (floatingWallsCount > 0) {
    warnings.push(
      `${floatingWallsCount} disconnected/floating wall segment(s) detected. Snap corners or reject stray lines before accepting.`
    );
  }
  if (overlappingRoomsCount > 0) {
    warnings.push(
      `${overlappingRoomsCount} overlapping room boundary pair(s) detected. Review and adjust room boundaries.`
    );
  }
  if (uncertainCount > 0) {
    warnings.push(`${uncertainCount} uncertain detection(s) require manual verification before export.`);
  }
  if (unmappedSymbols > 0) {
    warnings.push(`${unmappedSymbols} detected symbol(s) are not mapped to your symbol library.`);
  }

  // Honest, validation-backed accuracy score — NEVER claims 100% without passing scale + geometry validation
  let score = 0;
  if (approvedWalls.length >= 4) score += 30;
  else score += approvedWalls.length * 5;
  if (internalWalls > 0) score += 15;
  if (approvedRooms.length > 0) score += 15;
  if (approvedOpenings > 0 || approvedColumns > 0 || model.staircases.some((s) => s.status === 'approved')) score += 10;
  if (calibration?.calibrated && overallDimensionStatus === 'validated') score += 15;
  if (validatedRoomsCount > 0 && mismatchedRoomsCount === 0) score += 10;
  else if (approvedSymbols.length > 0) score += 10;
  if (floatingWallsCount === 0 && overlappingRoomsCount === 0 && uncertainCount === 0) score += 5;

  // Deductions & honest ceilings
  if (mismatchedRoomsCount > 0) score -= Math.min(25, mismatchedRoomsCount * 8);
  if (floatingWallsCount > 0) {
    score -= Math.min(15, Math.max(2, Math.round((floatingWallsCount / Math.max(4, approvedWalls.length)) * 40)));
  }
  if (overlappingRoomsCount > 0) score -= Math.min(15, overlappingRoomsCount * 6);
  if (floatingWallsCount > 0 || overlappingRoomsCount > 0) score = Math.min(score, 94);
  if (uncertainCount > 0) score = Math.min(score, 92);
  if (!calibration?.calibrated || overallDimensionStatus !== 'validated') {
    score = Math.min(score, 85);
  } else if (approvedRooms.length > 0 && validatedRoomsCount === 0) {
    // Cannot claim 100% accuracy when no room dimensions have been validated against source labels
    score = Math.min(score, 94);
  }
  if (blockers.length > 0) {
    score = Math.min(score, 55);
  }
  score = Math.max(0, Math.min(100, Math.round(score)));

  const status: ReconstructionQualityReport['status'] =
    totalApprovedCore === 0 ? 'empty' : blockers.length > 0 ? 'incomplete' : 'ready';

  return {
    status,
    score,
    blockers,
    warnings,
    roomValidations,
    metrics: {
      approvedWalls: approvedWalls.length,
      externalWalls,
      internalWalls,
      angledOrCurvedWalls,
      approvedRooms: approvedRooms.length,
      polygonRooms,
      approvedOpenings,
      approvedColumns,
      approvedFurniture,
      approvedSymbols: approvedSymbols.length,
      mappedSymbols,
      unmappedSymbols,
      approvedDimensions,
      approvedLabels,
      uncertainCount,
      wallEnvelopeCoverage,
      calibratedSiteWidthMeters,
      calibratedSiteHeightMeters,
      overallDimensionStatus,
      validatedRoomsCount,
      mismatchedRoomsCount,
      floatingWallsCount,
      overlappingRoomsCount,
    },
  };
}

export interface ConvertTo2DParams {
  model: IntermediateDrawingModel;
  calibration: CalibrationConfig;
  metadata: DrawingProjectMetadata;
  source: Pick<
    UploadedDrawingSource,
    'originalFileName' | 'mimeType' | 'selectedPage'
  >;
  symbolMappings: SymbolMappingDefinition[];
  layers?: DrawingLayerState[];
  existingProject?: ProjectData;
  /** Optional aligned reference image underlay preserved for comparison inside Blue Space 2D editor */
  referenceOverlay?: ReferenceOverlayConfig;
}

export interface ConvertTo2DResult {
  project: ProjectData;
  isNewProject: boolean;
  summary: AiDrawingImportMeta['countsSummary'];
}

function pointInPolygon(x: number, y: number, poly: Array<{ x: number; y: number }>): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect =
      yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function findContainingRoomId(x: number, y: number, rooms: RoomZone[]): string {
  const polyMatch = rooms.find(
    (r) => Array.isArray(r.polygon) && r.polygon.length >= 3 && pointInPolygon(x, y, r.polygon)
  );
  if (polyMatch) return polyMatch.id;
  const match = rooms.find(
    (r) => x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height
  );
  return match?.id ?? rooms[0]?.id ?? 'room-unassigned';
}

function findNearestPointId(
  x: number,
  y: number,
  points: ElectricalPoint[],
  maxDistMeters = 1.5
): ElectricalPoint | undefined {
  let best: ElectricalPoint | undefined;
  let bestDist = maxDistMeters;
  for (const pt of points) {
    const d = Math.hypot(pt.x - x, pt.y - y);
    if (d < bestDist) {
      bestDist = d;
      best = pt;
    }
  }
  return best;
}

/**
 * Converts ONLY status === 'approved' detections in the IntermediateDrawingModel into genuine
 * native editable Blue Space 2D CAD objects (CustomWall, RoomZone, ArchitecturalOpening,
 * StaircaseItem, ElectricalPoint, ElectricalWire, DimensionAnnotation) plus optional
 * columns/text annotations in project.aiDrawingImport.
 *
 * Strict integrity guarantees:
 * - Never includes 'uncertain' or 'rejected' objects in CAD geometry or electrical quantities.
 * - Never invents product prices (unitCost = 0 until user links catalogue / sets price).
 * - Preserves full compatibility with existing .bluespace and JSON project formats.
 */
export function generateEditable2DProjectFromModel(params: ConvertTo2DParams): ConvertTo2DResult {
  const { model, calibration, metadata, source, symbolMappings, existingProject } = params;
  const isMerge = metadata.importTarget === 'merge-active-floor' && Boolean(existingProject);
  const targetFloor = isMerge ? Math.floor(metadata.targetFloor || 1) : 1;

  const spanW = Math.max(2, calibration.drawingWidthMeters);
  const spanH = Math.max(2, calibration.drawingHeightMeters);

  // Count how many items were excluded because they remained uncertain or rejected
  const allDetections = [
    ...model.walls,
    ...model.rooms,
    ...model.openings,
    ...model.columns,
    ...model.staircases,
    ...(model.furniture ?? []),
    ...model.symbols,
    ...model.wiringPaths,
    ...model.dimensions,
    ...model.textLabels,
  ];
  const excludedUncertainOrRejected = allDetections.filter((d) => d.status !== 'approved').length;

  const idPrefix = `aid-${Date.now().toString(36)}`;
  const defaultWallThickM = Math.max(0.1, Math.min(0.5, metadata.defaultWallThicknessM || 0.15));
  const defaultCeilingM = Math.max(2.4, Math.min(6, metadata.defaultCeilingHeightM || 3.0));

  // If merging into an existing project, apply UNIFORM isotropic scaling so aspect ratio & angles are NEVER distorted.
  // For new projects with calibrated buildingBoundsNorm (e.g. Dual-Axis 30 ft × 60 ft), normalize building origin
  // cleanly to (0, 0) so site.length × site.width equals exact calibrated building dimensions without blank margins!
  const targetDims = isMerge && existingProject ? siteToMeters(existingProject.site) : null;
  const bounds = !isMerge ? calibration.buildingBoundsNorm : undefined;
  const hasFootprintBounds =
    Boolean(bounds) &&
    bounds!.maxX - bounds!.minX > 0.04 &&
    bounds!.maxY - bounds!.minY > 0.04;

  const originX = hasFootprintBounds ? bounds!.minX : 0;
  const originY = hasFootprintBounds ? bounds!.minY : 0;

  const siteWExact = hasFootprintBounds
    ? Math.max(
        1,
        calibration.calibratedSiteWidthMeters ??
          (bounds!.maxX - bounds!.minX) * spanW
      )
    : spanW;
  const siteHExact = hasFootprintBounds
    ? Math.max(
        1,
        calibration.calibratedSiteHeightMeters ??
          (bounds!.maxY - bounds!.minY) * spanH
      )
    : spanH;

  const uniformFit = targetDims
    ? Math.min(1, targetDims.lengthM / spanW, targetDims.widthM / spanH)
    : 1;

  // Physical meters per normalized [0..1] sheet coordinate unit
  const scaleXPerNorm = hasFootprintBounds
    ? siteWExact / (bounds!.maxX - bounds!.minX)
    : spanW * uniformFit;
  const scaleYPerNorm = hasFootprintBounds
    ? siteHExact / (bounds!.maxY - bounds!.minY)
    : spanH * uniformFit;

  const mapW = round2(hasFootprintBounds ? siteWExact : spanW * uniformFit);
  const mapH = round2(hasFootprintBounds ? siteHExact : spanH * uniformFit);

  const toXM = (nx: number) => round2((clamp01(nx) - originX) * scaleXPerNorm);
  const toYM = (ny: number) => round2((clamp01(ny) - originY) * scaleYPerNorm);

  // 1. Walls (approved only — regularize corners/straightness & deduplicate before emitting CAD walls)
  const { walls: regularizedWalls } = regularizeWallGeometry(
    model.walls.filter((w) => w.status === 'approved')
  );
  const rawMetricWalls: CustomWall[] = regularizedWalls
    .map((w, idx): CustomWall => ({
      id: `${idPrefix}-wall-${idx + 1}`,
      floor: targetFloor,
      x1: toXM(w.x1),
      y1: toYM(w.y1),
      x2: toXM(w.x2),
      y2: toYM(w.y2),
      thickness: w.thicknessMeters ?? (w.wallKind === 'external' ? Math.max(defaultWallThickM, 0.23) : defaultWallThickM),
      wallKind: w.wallKind,
      isCurvedSegment: w.isCurvedSegment || undefined,
      curveGroupId: w.curveGroupId,
    }))
    .filter((w) => Math.hypot(w.x2 - w.x1, w.y2 - w.y1) >= (w.isCurvedSegment ? 0.05 : 0.12));

  // Deduplicate any coincident metric walls after rounding
  const newWalls: CustomWall[] = [];
  for (const w of rawMetricWalls) {
    const dup = newWalls.some(
      (ex) =>
        (Math.hypot(ex.x1 - w.x1, ex.y1 - w.y1) < 0.06 &&
          Math.hypot(ex.x2 - w.x2, ex.y2 - w.y2) < 0.06) ||
        (Math.hypot(ex.x1 - w.x2, ex.y1 - w.y2) < 0.06 &&
          Math.hypot(ex.x2 - w.x1, ex.y2 - w.y1) < 0.06)
    );
    if (!dup) newWalls.push(w);
  }

  const hasExplicitWallNetwork = newWalls.length >= 4;

  // 2. Rooms (approved only — preserve exact polygons and disable synthetic rectangular walls when explicit walls exist)
  const newRooms: RoomZone[] = model.rooms
    .filter((r) => r.status === 'approved')
    .map((r, idx): RoomZone => {
      const metricPoly =
        Array.isArray(r.polygon) && r.polygon.length >= 3
          ? r.polygon.map((p) => ({ x: toXM(p.x), y: toYM(p.y) }))
          : undefined;
      return {
        id: `${idPrefix}-room-${idx + 1}`,
        name: r.name || `Room ${idx + 1}`,
        type: r.roomType,
        floor: targetFloor,
        x: toXM(r.x),
        y: toYM(r.y),
        width: Math.max(0.5, round2(r.width * scaleXPerNorm)),
        height: Math.max(0.5, round2(r.height * scaleYPerNorm)),
        wallThickness: defaultWallThickM,
        floorFinish: r.roomType.includes('bath') || r.roomType === 'kitchen' ? 'tile' : 'wood',
        noAutoWalls: hasExplicitWallNetwork || Boolean(metricPoly),
        polygon: metricPoly,
      };
    });

  // 3. Openings (approved only — preserve door swing direction)
  const newOpenings: ArchitecturalOpening[] = model.openings
    .filter((o) => o.status === 'approved')
    .map((o, idx): ArchitecturalOpening => ({
      id: `${idPrefix}-open-${idx + 1}`,
      floor: targetFloor,
      kind: o.kind,
      x: toXM(o.x),
      y: toYM(o.y),
      width: Math.max(0.5, Math.min(4.0, round2(o.widthNorm * scaleXPerNorm))),
      rotation: o.rotationDeg,
      swingDirection: o.kind === 'door' ? o.swingDirection : undefined,
    }));

  // 4. Staircases (approved only)
  const newStaircases: StaircaseItem[] = model.staircases
    .filter((s) => s.status === 'approved')
    .map((s, idx): StaircaseItem => ({
      id: `${idPrefix}-stair-${idx + 1}`,
      name: s.label || `Staircase ${idx + 1}`,
      type: 'straight',
      fromFloor: targetFloor,
      toFloor: targetFloor + 1,
      x: toXM(s.x),
      y: toYM(s.y),
      rotation: s.rotationDeg,
      width: Math.max(0.9, Math.min(3.5, round2(s.widthNorm * scaleXPerNorm))),
      riserHeight: 0.17,
      treadDepth: 0.25,
      steps: s.steps ?? 14,
      landingWidth: 1.0,
      landingDepth: 1.0,
    }));

  // 5. Dimensions (approved only)
  const newDimensions: DimensionAnnotation[] = model.dimensions
    .filter((d) => d.status === 'approved')
    .map((d, idx): DimensionAnnotation => ({
      id: `${idPrefix}-dim-${idx + 1}`,
      floor: targetFloor,
      x1: toXM(d.x1),
      y1: toYM(d.y1),
      x2: toXM(d.x2),
      y2: toYM(d.y2),
    }))
    .filter((d) => Math.hypot(d.x2 - d.x1, d.y2 - d.y1) >= 0.1);

  // 6. Furniture (approved only)
  const combinedRooms = isMerge && existingProject
    ? [...existingProject.rooms.filter((r) => (r.floor ?? 1) === targetFloor), ...newRooms]
    : newRooms;

  const newFurniture: FurnitureItem[] = (model.furniture ?? [])
    .filter((f) => f.status === 'approved')
    .map((f, idx): FurnitureItem => {
      const fx = toXM(f.x);
      const fy = toYM(f.y);
      return {
        id: `${idPrefix}-furn-${idx + 1}`,
        floor: targetFloor,
        kind: f.kind,
        roomId: findContainingRoomId(fx, fy, combinedRooms),
        x: fx,
        y: fy,
        width: Math.max(0.4, Math.min(6, round2(f.widthNorm * scaleXPerNorm))),
        depth: Math.max(0.4, Math.min(4, round2(f.heightNorm * scaleYPerNorm))),
        rotation: f.rotationDeg,
      };
    });

  // 7. Electrical Points from approved symbols that map to an electrical item type
  const codeCounters = new Map<string, number>();
  const newPoints: ElectricalPoint[] = [];
  const extraSymbolTextLabels: ImportedTextAnnotation2D[] = [];

  for (const sym of model.symbols) {
    if (sym.status !== 'approved') continue;
    const x = toXM(sym.x);
    const y = toYM(sym.y);

    if (sym.electricalItemType) {
      const catalog = ELECTRICAL_CATALOG.find((c) => c.itemType === sym.electricalItemType);
      const baseCode = sym.symbolCode || catalog?.shortCode || 'PT';
      const nextNum = (codeCounters.get(baseCode) ?? 0) + 1;
      codeCounters.set(baseCode, nextNum);

      newPoints.push({
        id: `${idPrefix}-pt-${newPoints.length + 1}`,
        floor: targetFloor,
        code: `${baseCode}-${nextNum}`,
        name: sym.symbolName || catalog?.label || 'Imported Symbol',
        itemType: sym.electricalItemType,
        category: sym.electricalCategory ?? catalog?.category ?? 'Lighting',
        roomId: findContainingRoomId(x, y, combinedRooms),
        x,
        y,
        z: catalog?.defaultMountHeight ?? 2.4,
        rotation: sym.rotationDeg,
        wattage: catalog?.defaultWattage ?? 0,
        voltage: 230,
        circuit: catalog?.defaultCircuit ?? '',
        // Never invent missing prices — leave unitCost = 0 until linked to Product Catalogue or priced by user
        unitCost: 0,
        specification: `Imported from ${source.originalFileName} (Page ${source.selectedPage})`,
      });
    } else {
      // Architectural or non-electrical custom symbol preserved as editable text annotation
      extraSymbolTextLabels.push({
        id: `${idPrefix}-symtxt-${extraSymbolTextLabels.length + 1}`,
        floor: targetFloor,
        text: `[${sym.symbolCode}] ${sym.symbolName}`,
        x,
        y,
        kind: 'annotation',
      });
    }
  }

  // 8. Electrical Wires from approved wiring paths (only when endpoints connect to valid points)
  const availablePoints =
    isMerge && existingProject
      ? [...existingProject.points.filter((p) => (p.floor ?? 1) === targetFloor), ...newPoints]
      : newPoints;

  const newWires: ElectricalWire[] = [];
  for (const wp of model.wiringPaths) {
    if (wp.status !== 'approved' || wp.points.length < 2) continue;
    const first = wp.points[0];
    const last = wp.points[wp.points.length - 1];
    const fromPt = findNearestPointId(toXM(first.x), toYM(first.y), availablePoints);
    const toPt = findNearestPointId(toXM(last.x), toYM(last.y), availablePoints);
    if (!fromPt || !toPt || fromPt.id === toPt.id) continue;

    const middleWaypoints = wp.points.slice(1, -1).map((p) => ({
      x: toXM(p.x),
      y: toYM(p.y),
    }));

    newWires.push({
      id: `${idPrefix}-wire-${newWires.length + 1}`,
      code: `W-AI-${newWires.length + 1}`,
      floor: targetFloor,
      fromPointId: fromPt.id,
      toPointId: toPt.id,
      fromFloor: targetFloor,
      toFloor: targetFloor,
      waypoints: middleWaypoints,
      circuit: fromPt.circuit || toPt.circuit || '',
      category: 'phase',
      wireType: 'Imported 2D Circuit Run',
      cableMaterial: 'Unspecified',
      cableSizeSqMm: null, // Never silently invent cable size
      cores: 3,
      phaseDesignation: 'L1 (R)',
      color: '#ef4444',
      lineThickness: 2,
      lineStyle: 'solid',
      status: 'draft',
      assumptionNote: `Imported from ${source.originalFileName}; verify circuit & cable sizing.`,
    });
  }

  // 9. Columns & Text annotations (approved only)
  const newColumns: ImportedColumn2D[] = model.columns
    .filter((c) => c.status === 'approved')
    .map((c, idx) => ({
      id: `${idPrefix}-col-${idx + 1}`,
      floor: targetFloor,
      label: c.label,
      x: toXM(c.x),
      y: toYM(c.y),
      width: Math.max(0.2, round2(c.widthNorm * scaleXPerNorm)),
      height: Math.max(0.2, round2(c.heightNorm * scaleYPerNorm)),
    }));

  // Exclude legend-text, title-block, and duplicate room labels already rendered by RoomZone so text never overlaps
  const newTextAnnotations: ImportedTextAnnotation2D[] = [
    ...model.textLabels
      .filter((t) => {
        if (t.status !== 'approved') return false;
        if (t.kind === 'legend-text' || t.kind === 'title-block') return false;
        const tx = toXM(t.x);
        const ty = toYM(t.y);
        if (t.kind === 'room-label') {
          const dupRoom = combinedRooms.some((r) => {
            const nameMatch =
              r.name.trim().toLowerCase() === t.text.trim().toLowerCase() ||
              r.name.trim().toLowerCase().includes(t.text.trim().toLowerCase());
            const nearCenter =
              Math.hypot(tx - (r.x + r.width / 2), ty - (r.y + r.height / 2)) <
              Math.max(1.5, Math.min(r.width, r.height) * 0.6);
            return nameMatch && nearCenter;
          });
          if (dupRoom) return false;
        }
        return true;
      })
      .map((t, idx) => ({
        id: `${idPrefix}-txt-${idx + 1}`,
        floor: targetFloor,
        text: t.text,
        x: toXM(t.x),
        y: toYM(t.y),
        kind: t.kind,
      })),
    ...extraSymbolTextLabels,
  ];

  const countsSummary: AiDrawingImportMeta['countsSummary'] = {
    walls: newWalls.length,
    rooms: newRooms.length,
    openings: newOpenings.length,
    columns: newColumns.length,
    staircases: newStaircases.length,
    furniture: newFurniture.length,
    electricalPoints: newPoints.length,
    wires: newWires.length,
    dimensions: newDimensions.length,
    textAnnotations: newTextAnnotations.length,
    excludedUncertainOrRejected,
  };

  // Preserve locked reference overlay with exact metric alignment to the building footprint origin (0,0)
  const alignedReferenceOverlay: ReferenceOverlayConfig | undefined = params.referenceOverlay
    ? hasFootprintBounds
      ? {
          ...params.referenceOverlay,
          offsetXMeters: round2(-originX * scaleXPerNorm),
          offsetYMeters: round2(-originY * scaleYPerNorm),
          widthMeters: round2(scaleXPerNorm),
          heightMeters: round2(scaleYPerNorm),
        }
      : {
          ...params.referenceOverlay,
          offsetXMeters: 0,
          offsetYMeters: 0,
          widthMeters: mapW,
          heightMeters: mapH,
        }
    : undefined;

  const importMeta: AiDrawingImportMeta = {
    importedAt: new Date().toISOString(),
    sourceFileName: source.originalFileName,
    sourceMimeType: source.mimeType,
    sourcePage: source.selectedPage,
    sourceKind: model.sourceKind,
    drawingType: metadata.drawingType,
    measurementUnit: metadata.measurementUnit,
    scaleLabel:
      metadata.scaleLabel ||
      (calibration.calibrated
        ? calibration.method === 'dual-axis'
          ? `Calibrated (${calibration.knownWidthValue} ${calibration.unit} × ${calibration.knownHeightValue} ${calibration.unit})`
          : 'Calibrated (2-Point)'
        : 'Uncalibrated'),
    calibrated: calibration.calibrated,
    calibrationNote: calibration.note,
    drawingWidthMeters: mapW,
    drawingHeightMeters: mapH,
    providerModel: model.providerModel,
    suppressAutoSitePerimeter: hasExplicitWallNetwork,
    approvedFor3D: false,
    referenceOverlay: alignedReferenceOverlay,
    symbolMappingsUsed: symbolMappings
      .filter((s) => s.enabled)
      .map((s) => ({
        id: s.id,
        name: s.name,
        code: s.code,
        domain: s.domain,
        electricalItemType: s.electricalItemType,
      })),
    columns: newColumns,
    textAnnotations: newTextAnnotations,
    layers: params.layers ?? createDefaultDrawingLayers(),
    warnings: [
      ...model.warnings,
      ...(calibration.calibrated ? [] : [calibration.note]),
    ],
    countsSummary,
  };

  if (isMerge && existingProject) {
    const existingFloorWalls = existingProject.customWalls.filter((w) => (w.floor ?? 1) === targetFloor);
    const dedupedWalls = newWalls.filter(
      (nw) =>
        !existingFloorWalls.some(
          (ew) =>
            (Math.hypot(ew.x1 - nw.x1, ew.y1 - nw.y1) < 0.08 &&
              Math.hypot(ew.x2 - nw.x2, ew.y2 - nw.y2) < 0.08) ||
            (Math.hypot(ew.x1 - nw.x2, ew.y1 - nw.y2) < 0.08 &&
              Math.hypot(ew.x2 - nw.x1, ew.y2 - nw.y1) < 0.08)
        )
    );

    const existingFloorPoints = existingProject.points.filter((p) => (p.floor ?? 1) === targetFloor);
    const dedupedPoints = newPoints.filter(
      (np) =>
        !existingFloorPoints.some(
          (ep) => ep.itemType === np.itemType && Math.hypot(ep.x - np.x, ep.y - np.y) < 0.12
        )
    );

    const prevCols = existingProject.aiDrawingImport?.columns ?? [];
    const prevTexts = existingProject.aiDrawingImport?.textAnnotations ?? [];

    const mergedProject: ProjectData = {
      ...existingProject,
      siteConfigured: true,
      rooms: [...existingProject.rooms, ...newRooms],
      customWalls: [...existingProject.customWalls, ...dedupedWalls],
      openings: [...existingProject.openings, ...newOpenings],
      dimensions: [...(existingProject.dimensions ?? []), ...newDimensions],
      furniture: [...(existingProject.furniture ?? []), ...newFurniture],
      staircases: [...(existingProject.staircases ?? []), ...newStaircases],
      points: [...existingProject.points, ...dedupedPoints],
      wires: [...(existingProject.wires ?? []), ...newWires],
      aiDrawingImport: {
        ...importMeta,
        suppressAutoSitePerimeter:
          existingProject.aiDrawingImport?.suppressAutoSitePerimeter ?? false,
        columns: [...prevCols, ...newColumns],
        textAnnotations: [...prevTexts, ...newTextAnnotations],
        countsSummary: {
          ...countsSummary,
          walls: dedupedWalls.length,
          electricalPoints: dedupedPoints.length,
        },
      },
      updatedAt: new Date().toISOString(),
    };

    return {
      project: mergedProject,
      isNewProject: false,
      summary: mergedProject.aiDrawingImport!.countsSummary,
    };
  }

  // Create a clean new Blue Space project in native units ('ft' if user chose ft/in or calibrated in ft/in, else 'm')
  const siteUnits: 'm' | 'ft' =
    metadata.measurementUnit === 'ft' ||
    metadata.measurementUnit === 'in' ||
    calibration.unit === 'ft' ||
    calibration.unit === 'in'
      ? 'ft'
      : 'm';
  const lengthInSiteUnits =
    siteUnits === 'ft'
      ? round2((hasFootprintBounds ? siteWExact : mapW) * M_TO_FT)
      : round2(hasFootprintBounds ? siteWExact : mapW);
  const widthInSiteUnits =
    siteUnits === 'ft'
      ? round2((hasFootprintBounds ? siteHExact : mapH) * M_TO_FT)
      : round2(hasFootprintBounds ? siteHExact : mapH);
  const ceilingInSiteUnits =
    siteUnits === 'ft' ? round2(defaultCeilingM * M_TO_FT) : round2(defaultCeilingM);
  const wallThickInSiteUnits =
    siteUnits === 'ft' ? round2(defaultWallThickM * M_TO_FT) : round2(defaultWallThickM);

  const site = {
    length: Math.max(siteUnits === 'ft' ? 10 : 3, lengthInSiteUnits),
    width: Math.max(siteUnits === 'ft' ? 10 : 3, widthInSiteUnits),
    ceilingHeight: ceilingInSiteUnits,
    wallThickness: wallThickInSiteUnits,
    units: siteUnits,
    floors: 1,
  };

  const newProject: ProjectData = {
    id: `proj-aid-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    refCode: `BS-AI-${String(Date.now()).slice(-4)}`,
    name: metadata.projectName.trim() || `Imported Drawing (${source.originalFileName})`,
    projectType: 'Custom',
    buildingType: 'single',
    status: 'Active',
    description:
      metadata.notes.trim() ||
      `2D editable model imported from ${source.originalFileName} (Page ${source.selectedPage}, ${metadata.drawingType}).`,
    siteConfigured: true,
    site,
    floorConfigs: buildDefaultFloorConfigs({
      buildingType: 'single',
      ceilingHeightM: defaultCeilingM,
      slabThicknessM: DEFAULT_SLAB_THICKNESS_M,
    }),
    rooms: newRooms,
    customWalls: newWalls,
    openings: newOpenings,
    dimensions: newDimensions,
    furniture: newFurniture,
    staircases: newStaircases,
    points: newPoints,
    wires: newWires,
    aiDrawingImport: importMeta,
    updatedAt: new Date().toISOString(),
  };

  return {
    project: newProject,
    isNewProject: true,
    summary: countsSummary,
  };
}
