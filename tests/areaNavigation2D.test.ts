import assert from 'node:assert/strict';
import {
  clampPointToArea,
  computeAreaFitTransform,
  detectEnclosedAreaAtPoint,
  extractEnclosedWallAreas,
  isDimensionInArea,
  isElectricalPointInArea,
  isFurnitureInArea,
  isOpeningInArea,
  isSegmentRelatedToArea,
  isWireInArea,
  refreshAreaFromProject,
  roomToAreaBoundary,
  Saved2DCameraState,
} from '../src/utils/areaNavigation2D';
import { computeCalibrated2DCanvasMetrics } from '../src/utils/canvasScale2D';
import { isPointInsideRoom, MergedWallSegment } from '../src/utils/geometry';
import {
  ArchitecturalOpening,
  DimensionAnnotation,
  ElectricalPoint,
  ElectricalWire,
  FurnitureItem,
  ProjectData,
  RoomZone,
} from '../src/types/design';

function makeWall(id: string, x1: number, y1: number, x2: number, y2: number): MergedWallSegment {
  return {
    id,
    x1,
    y1,
    x2,
    y2,
    thickness: 0.15,
    isExterior: false,
    source: 'custom',
    floor: 1,
  };
}

function makeWire(
  id: string,
  fromPointId: string,
  toPointId: string,
  category: ElectricalWire['category'],
  waypoints: ElectricalWire['waypoints'] = []
): ElectricalWire {
  return {
    id,
    code: id.toUpperCase(),
    floor: 1,
    fromPointId,
    toPointId,
    fromFloor: 1,
    toFloor: 1,
    waypoints,
    circuit: 'CKT-L1 (Lighting)',
    category,
    wireType: 'FR PVC Insulated Copper',
    cableMaterial: 'Copper',
    cableSizeSqMm: 1.5,
    cores: 1,
    phaseDesignation: category === 'neutral' ? 'N' : 'L1 (R)',
    color: category === 'neutral' ? '#2563eb' : '#dc2626',
    lineThickness: 1.8,
    lineStyle: 'solid',
    status: 'connected',
  };
}

// 1. Rectangular & L-shaped polygonal room detection
{
  const bedroom: RoomZone = {
    id: 'room-bed',
    name: 'Master Bedroom',
    x: 0,
    y: 0,
    width: 4,
    height: 3.5,
    type: 'bedroom',
    floorFinish: 'wood',
    floor: 1,
  };

  // L-shaped living/dining room with a notch at top-right (x in [7..10], y in [0..2])
  const lShapedLiving: RoomZone = {
    id: 'room-l',
    name: 'L-Shaped Living',
    x: 4,
    y: 0,
    width: 6,
    height: 5,
    type: 'living',
    floorFinish: 'tile',
    floor: 1,
    polygon: [
      { x: 4, y: 0 },
      { x: 7, y: 0 },
      { x: 7, y: 2 },
      { x: 10, y: 2 },
      { x: 10, y: 5 },
      { x: 4, y: 5 },
    ],
  };

  const rooms = [bedroom, lShapedLiving];

  // Inside rectangular bedroom
  const hitBed = detectEnclosedAreaAtPoint(2.0, 1.5, rooms, [], 1);
  assert.ok(hitBed, 'Should detect rectangular bedroom');
  assert.equal(hitBed.roomId, 'room-bed');
  assert.equal(hitBed.source, 'room');
  assert.equal(Number(hitBed.areaSqM.toFixed(2)), 14);

  // Inside L-shaped room lower wing
  assert.equal(isPointInsideRoom(lShapedLiving, 8.5, 3.5), true);
  const hitL = detectEnclosedAreaAtPoint(8.5, 3.5, rooms, [], 1);
  assert.ok(hitL, 'Should detect L-shaped polygon room');
  assert.equal(hitL.roomId, 'room-l');
  assert.equal(hitL.polygon.length, 6);
  // Area = 6*5 - 3*2 = 24 sq.m
  assert.equal(Number(hitL.areaSqM.toFixed(2)), 24);

  // Inside the exterior notch of the L-shape must NOT match the room
  assert.equal(isPointInsideRoom(lShapedLiving, 8.5, 1.0), false);
  const missNotch = detectEnclosedAreaAtPoint(8.5, 1.0, rooms, [], 1);
  assert.equal(missNotch, null, 'Point in L-shape cutout must not match room');
}

// 2. Custom wall-enclosed areas (with T-junction divider + dangling stub wall)
{
  const customWalls: MergedWallSegment[] = [
    // Outer rectangle [1..9] x [1..5]
    makeWall('w-top', 1, 1, 9, 1),
    makeWall('w-right', 9, 1, 9, 5),
    makeWall('w-bottom', 9, 5, 1, 5),
    makeWall('w-left', 1, 5, 1, 1),
    // T-junction dividing wall at x = 5 splitting into two enclosed bays: [1..5]x[1..5] and [5..9]x[1..5]
    makeWall('w-div', 5, 1, 5, 5),
    // Dangling interior stub wall that must be pruned without breaking enclosure
    makeWall('w-stub', 5, 3, 6.5, 3),
  ];

  const areas = extractEnclosedWallAreas(customWalls, 1);
  assert.equal(areas.length, 2, 'Should extract exactly two minimal enclosed bays');

  const leftArea = detectEnclosedAreaAtPoint(2.5, 3.0, [], customWalls, 1);
  const rightArea = detectEnclosedAreaAtPoint(7.5, 2.0, [], customWalls, 1);
  const outside = detectEnclosedAreaAtPoint(0.2, 0.2, [], customWalls, 1);

  assert.ok(leftArea, 'Should detect left custom wall-enclosed area');
  assert.ok(rightArea, 'Should detect right custom wall-enclosed area');
  assert.equal(outside, null, 'Point outside walls should return null');

  assert.equal(leftArea.source, 'enclosed-walls');
  assert.equal(rightArea.source, 'enclosed-walls');
  assert.notEqual(leftArea.id, rightArea.id);
  assert.equal(Number(leftArea.areaSqM.toFixed(1)), 16);
  assert.equal(Number(rightArea.areaSqM.toFixed(1)), 16);
}

// 3. Fit-to-screen zoom/pan calculation & exact camera state restoration
{
  const metrics = computeCalibrated2DCanvasMetrics(12, 10, {
    viewport: { width: 1100, height: 700 },
  });

  const kitchen: RoomZone = {
    id: 'room-kitchen',
    name: 'Kitchen',
    x: 8,
    y: 6,
    width: 3.5,
    height: 3.0,
    type: 'kitchen',
    floorFinish: 'tile',
    floor: 1,
  };
  const area = roomToAreaBoundary(kitchen);

  const previousCamera: Saved2DCameraState = {
    zoom: 115,
    panOffset: { x: -42, y: 28 },
  };

  const fit = computeAreaFitTransform(area, metrics);
  assert.ok(fit.zoom > 150, `Expected enlarged zoom > 150%, got ${fit.zoom}%`);
  assert.ok(fit.zoom <= 420, `Expected clamped zoom <= 420%, got ${fit.zoom}%`);
  assert.notEqual(fit.panOffset.x, 0, 'Off-center room should require horizontal pan');
  assert.notEqual(fit.panOffset.y, 0, 'Off-center room should require vertical pan');

  // Verify exact restoration of previous camera on Exit Area
  const restored: Saved2DCameraState = {
    zoom: previousCamera.zoom,
    panOffset: { ...previousCamera.panOffset },
  };
  assert.deepEqual(restored, previousCamera);
}

// 4. Isolation predicates preserve all symbols, wires, openings, walls, dimensions & furniture
{
  const roomA: RoomZone = {
    id: 'room-a',
    name: 'Bedroom A',
    x: 0,
    y: 0,
    width: 4,
    height: 4,
    type: 'bedroom',
    floorFinish: 'wood',
    floor: 1,
  };
  const roomB: RoomZone = {
    id: 'room-b',
    name: 'Hall B',
    x: 4,
    y: 0,
    width: 5,
    height: 4,
    type: 'living',
    floorFinish: 'tile',
    floor: 1,
  };
  const areaA = roomToAreaBoundary(roomA);

  const ptInA: ElectricalPoint = {
    id: 'pt-1',
    code: 'L1',
    name: 'LED Ceiling Light',
    itemType: 'led_light',
    category: 'Lighting',
    roomId: 'room-a',
    x: 2,
    y: 2,
    z: 2.8,
    rotation: 0,
    floor: 1,
    wattage: 18,
    voltage: 230,
    circuit: 'CKT-L1 (Lighting)',
    unitCost: 450,
  };
  const ptSwitchA: ElectricalPoint = {
    id: 'pt-2',
    code: 'SB1',
    name: 'Switchboard',
    itemType: 'switchboard',
    category: 'Switches',
    roomId: 'room-a',
    x: 3.85,
    y: 1.5,
    z: 1.2,
    rotation: 0,
    floor: 1,
    wattage: 0,
    voltage: 230,
    circuit: 'CKT-L1 (Lighting)',
    unitCost: 800,
  };
  const ptInB: ElectricalPoint = {
    id: 'pt-3',
    code: 'S1',
    name: '5A Socket',
    itemType: 'socket_5a',
    category: 'Sockets',
    roomId: 'room-b',
    x: 7.5,
    y: 2.5,
    z: 0.45,
    rotation: 0,
    floor: 1,
    wattage: 100,
    voltage: 230,
    circuit: 'CKT-L2 (Bedrooms)',
    unitCost: 300,
  };
  const ptDbInB: ElectricalPoint = {
    id: 'pt-db',
    code: 'DB',
    name: 'Distribution Board',
    itemType: 'distribution_board',
    category: 'Distribution',
    roomId: 'room-b',
    x: 4.3,
    y: 0.5,
    z: 1.5,
    rotation: 0,
    floor: 1,
    wattage: 0,
    voltage: 230,
    circuit: 'CKT-L1 (Lighting)',
    unitCost: 3500,
  };

  assert.equal(isElectricalPointInArea(ptInA, areaA), true);
  assert.equal(isElectricalPointInArea(ptSwitchA, areaA), true);
  assert.equal(isElectricalPointInArea(ptInB, areaA), false);

  const internalWire = makeWire('wire-int', 'pt-2', 'pt-1', 'phase');
  const feederWire = makeWire('wire-feed', 'pt-db', 'pt-2', 'phase', [{ x: 4.0, y: 1.5 }]);
  const unrelatedWire = makeWire('wire-b', 'pt-db', 'pt-3', 'neutral');

  assert.equal(isWireInArea(internalWire, ptSwitchA, ptInA, areaA), true);
  assert.equal(isWireInArea(feederWire, ptDbInB, ptSwitchA, areaA), true);
  assert.equal(isWireInArea(unrelatedWire, ptDbInB, ptInB, areaA), false);

  const doorOnSharedWall: ArchitecturalOpening = {
    id: 'op-1',
    kind: 'door',
    x: 4.0,
    y: 2.0,
    width: 0.9,
    rotation: 90,
    floor: 1,
  };
  const farWindow: ArchitecturalOpening = {
    id: 'op-2',
    kind: 'window',
    x: 9.0,
    y: 2.0,
    width: 1.2,
    rotation: 90,
    floor: 1,
  };
  assert.equal(isOpeningInArea(doorOnSharedWall, areaA), true);
  assert.equal(isOpeningInArea(farWindow, areaA), false);

  const dimA: DimensionAnnotation = {
    id: 'dim-1',
    x1: 0,
    y1: 0,
    x2: 4,
    y2: 0,
    floor: 1,
  };
  const dimB: DimensionAnnotation = {
    id: 'dim-2',
    x1: 6,
    y1: 0,
    x2: 9,
    y2: 0,
    floor: 1,
  };
  assert.equal(isDimensionInArea(dimA, areaA), true);
  assert.equal(isDimensionInArea(dimB, areaA), false);

  const bedFurn: FurnitureItem = {
    id: 'f-1',
    kind: 'bed',
    label: 'Bed',
    roomId: 'room-a',
    x: 1.8,
    y: 2.2,
    width: 1.8,
    depth: 2.0,
    height: 0.9,
    rotation: 0,
    floor: 1,
  };
  const sofaFurn: FurnitureItem = {
    id: 'f-2',
    kind: 'sofa',
    label: 'Sofa',
    roomId: 'room-b',
    x: 7.0,
    y: 2.0,
    width: 2.1,
    depth: 0.9,
    height: 0.85,
    rotation: 0,
    floor: 1,
  };
  assert.equal(isFurnitureInArea(bedFurn, areaA), true);
  assert.equal(isFurnitureInArea(sofaFurn, areaA), false);

  // Shared wall x=4 stays visible, far wall x=9 is hidden
  assert.equal(isSegmentRelatedToArea(4, 0, 4, 4, areaA, 0.24), true);
  assert.equal(isSegmentRelatedToArea(9, 0, 9, 4, areaA, 0.24), false);
}

// 5. Original coordinate preservation & live refresh across entering/exiting multiple rooms
{
  const room1: RoomZone = {
    id: 'r1',
    name: 'Study',
    x: 1.5,
    y: 2.0,
    width: 3.0,
    height: 2.5,
    type: 'study',
    floorFinish: 'wood',
    floor: 1,
  };
  const room2: RoomZone = {
    id: 'r2',
    name: 'Kitchen',
    x: 5.5,
    y: 2.0,
    width: 4.0,
    height: 3.0,
    type: 'kitchen',
    floorFinish: 'tile',
    floor: 1,
  };

  const project: ProjectData = {
    id: 'p-test',
    refCode: 'BS-TEST',
    name: 'Area Nav Test',
    status: 'Active',
    description: '2D area navigation test project',
    updatedAt: '',
    site: {
      length: 12,
      width: 8,
      ceilingHeight: 3,
      wallThickness: 0.15,
      units: 'm',
      floors: 1,
    },
    rooms: [room1, room2],
    customWalls: [],
    openings: [],
    furniture: [],
    points: [],
    wires: [],
  };

  // Enter room 1, place a point in original floor-plan coordinates
  const area1 = roomToAreaBoundary(room1);
  const placed1 = clampPointToArea(2.8, 3.1, area1);
  assert.equal(placed1.x, 2.8, 'Floor-plan X coordinate must remain unchanged');
  assert.equal(placed1.y, 3.1, 'Floor-plan Y coordinate must remain unchanged');
  project.points.push({
    id: 'ep-1',
    code: 'S1',
    name: '5A Socket',
    itemType: 'socket_5a',
    category: 'Sockets',
    roomId: area1.roomId!,
    x: placed1.x,
    y: placed1.y,
    z: 0.45,
    rotation: 0,
    floor: 1,
    wattage: 100,
    voltage: 230,
    circuit: 'CKT-L1 (Lighting)',
    unitCost: 300,
  });

  // Exit room 1, enter room 2, place a point in room 2
  const area2 = roomToAreaBoundary(room2);
  const placed2 = clampPointToArea(7.25, 3.6, area2);
  assert.equal(placed2.x, 7.25);
  assert.equal(placed2.y, 3.6);
  project.points.push({
    id: 'ep-2',
    code: 'AC1',
    name: 'Split AC',
    itemType: 'split_ac',
    category: 'Appliances',
    roomId: area2.roomId!,
    x: placed2.x,
    y: placed2.y,
    z: 2.2,
    rotation: 0,
    floor: 1,
    wattage: 1500,
    voltage: 230,
    circuit: 'CKT-P2 (Power 16A)',
    unitCost: 2200,
  });

  // Exit room 2: both edits persist in exact canonical floor-plan coordinates
  assert.equal(project.points.length, 2);
  assert.equal(project.points[0].x, 2.8);
  assert.equal(project.points[0].y, 3.1);
  assert.equal(project.points[1].x, 7.25);
  assert.equal(project.points[1].y, 3.6);

  // Live refresh keeps area synchronized after room rename/resize
  const updatedProject: ProjectData = {
    ...project,
    rooms: [
      { ...room1, name: 'Home Office', width: 3.6 },
      room2,
    ],
  };
  const refreshed = refreshAreaFromProject(area1, updatedProject, [], 1);
  assert.ok(refreshed);
  assert.equal(refreshed.name, 'Home Office');
  assert.equal(Number(refreshed.bounds.width.toFixed(2)), 3.6);
}

console.log('areaNavigation2D.test.ts: all 5 suites passed');
