import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  FURNITURE_BY_CATEGORY,
  FURNITURE_CATALOG,
  FURNITURE_LIBRARY_CATEGORIES,
  FURNITURE_MAP,
  getFurnitureEffectiveElevationZ,
  getFurnitureEffectiveHeight,
  searchFurnitureApplianceLibrary,
} from '../src/data/furnitureApplianceLibrary';
import { buildParametricFurnitureOrAppliance } from '../src/three/furnitureApplianceBuilder';
import { FurnitureItem, FurnitureKind, ProjectData } from '../src/types/design';
import { searchStudioComponents } from '../src/utils/studioEditor';

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

console.log('Running Furniture & Appliances Library verification tests...');

test('catalog covers all 8 categories and 33 distinct models with valid real-world dimensions', () => {
  assert.equal(FURNITURE_LIBRARY_CATEGORIES.length, 8);
  assert.equal(FURNITURE_CATALOG.length, 33);

  const seenKinds = new Set<string>();
  for (const item of FURNITURE_CATALOG) {
    assert.ok(!seenKinds.has(item.kind), `Duplicate kind: ${item.kind}`);
    seenKinds.add(item.kind);
    assert.ok(item.defaultWidth > 0.1 && item.defaultWidth <= 5, `Width out of range: ${item.kind}`);
    assert.ok(item.defaultDepth > 0.05 && item.defaultDepth <= 4, `Depth out of range: ${item.kind}`);
    assert.ok(item.defaultHeight > 0.1 && item.defaultHeight <= 3.2, `Height out of range: ${item.kind}`);
    assert.ok(item.defaultElevationZ >= 0 && item.defaultElevationZ <= 2.6, `Elevation out of range: ${item.kind}`);
    assert.ok(FURNITURE_MAP[item.kind] === item, `FURNITURE_MAP mismatch: ${item.kind}`);
    assert.ok(
      FURNITURE_BY_CATEGORY[item.category].some((x) => x.kind === item.kind),
      `Category mapping missing: ${item.kind}`
    );
  }
});

test('search matches all requested furniture and household appliances', () => {
  const queries: Array<{ q: string; expectKind: FurnitureKind }> = [
    { q: 'bed', expectKind: 'bed' },
    { q: 'sofa', expectKind: 'sofa' },
    { q: 'dining table', expectKind: 'dining-table' },
    { q: 'chair', expectKind: 'dining-chair' },
    { q: 'wardrobe', expectKind: 'wardrobe' },
    { q: 'kitchen cabinet', expectKind: 'kitchen-cabinet' },
    { q: 'refrigerator', expectKind: 'refrigerator' },
    { q: 'fridge', expectKind: 'refrigerator' },
    { q: 'washing machine', expectKind: 'washing-machine' },
    { q: 'tv', expectKind: 'smart-tv' },
    { q: 'microwave', expectKind: 'microwave-oven' },
    { q: 'dishwasher', expectKind: 'dishwasher' },
    { q: 'ac', expectKind: 'split-ac' },
    { q: 'geyser', expectKind: 'geyser' },
  ];

  for (const { q, expectKind } of queries) {
    const matches = searchFurnitureApplianceLibrary(q, 'all');
    assert.ok(
      matches.some((m) => m.kind === expectKind),
      `Expected search "${q}" to match "${expectKind}", got: ${matches.map((m) => m.kind).join(', ')}`
    );
  }
});

test('all 33 parametric 3D models build multi-part geometry and track every GPU resource for disposal', () => {
  for (const meta of FURNITURE_CATALOG) {
    const trackedGeos = new Set<THREE.BufferGeometry>();
    const trackedMats = new Set<THREE.Material>();

    const item: FurnitureItem = {
      id: `test-${meta.kind}`,
      floor: 1,
      kind: meta.kind,
      category: meta.category,
      label: meta.label,
      roomId: 'room-1',
      x: 2.5,
      y: 2.5,
      elevationZ: meta.defaultElevationZ,
      width: meta.defaultWidth,
      depth: meta.defaultDepth,
      height: meta.defaultHeight,
      color: meta.defaultColor,
      rotation: 0,
    };

    const group = buildParametricFurnitureOrAppliance(item, {
      trackGeo: <T extends THREE.BufferGeometry>(g: T) => {
        trackedGeos.add(g);
        return g;
      },
      trackMat: <T extends THREE.Material>(m: T) => {
        trackedMats.add(m);
        return m;
      },
    });

    let meshCount = 0;
    group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        meshCount++;
        assert.ok(
          trackedGeos.has(obj.geometry),
          `Untracked geometry in model "${meta.kind}"`
        );
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const mat of mats) {
          assert.ok(trackedMats.has(mat), `Untracked material in model "${meta.kind}"`);
        }
      }
    });

    assert.ok(meshCount >= 3, `Expected composite multi-part geometry (>=3 meshes) for "${meta.kind}", got ${meshCount}`);

    // Verify bounding box is finite and seated near local y=0
    const box = new THREE.Box3().setFromObject(group);
    assert.ok(Number.isFinite(box.min.y) && Number.isFinite(box.max.y), `Invalid bounds for ${meta.kind}`);
    assert.ok(box.min.y >= -0.05 && box.min.y <= 0.12, `Pivot drift on ${meta.kind}: min.y=${box.min.y}`);
    assert.ok(box.max.y > 0.08, `Zero height on ${meta.kind}`);

    trackedGeos.forEach((g) => g.dispose());
    trackedMats.forEach((m) => m.dispose());
  }
});

test('custom dimensions, elevationZ, multi-floor placement, and serialization round-trip cleanly', () => {
  const acItem: FurnitureItem = {
    id: 'fn-ac-2f',
    floor: 2,
    kind: 'split-ac',
    category: 'climate-utilities',
    label: 'Master Bedroom Split AC',
    roomId: 'room-2f-bed',
    x: 4.25,
    y: 1.1,
    elevationZ: 2.35,
    width: 1.05,
    depth: 0.24,
    height: 0.32,
    color: '#F8FAFC',
    rotation: 90,
  };

  assert.equal(getFurnitureEffectiveHeight(acItem), 0.32);
  assert.equal(getFurnitureEffectiveElevationZ(acItem), 2.35);

  const legacyBed: FurnitureItem = {
    id: 'fn-legacy-bed',
    kind: 'bed',
    roomId: 'room-1',
    x: 2,
    y: 2,
    width: 2.0,
    depth: 1.8,
    rotation: 0,
  };
  assert.equal(getFurnitureEffectiveHeight(legacyBed), FURNITURE_MAP.bed.defaultHeight);
  assert.equal(getFurnitureEffectiveElevationZ(legacyBed), 0);

  const serialized = JSON.stringify(acItem);
  const restored = JSON.parse(serialized) as FurnitureItem;
  assert.deepEqual(restored, acItem);

  // Studio search finds placed labeled items and library models
  const mockProject: ProjectData = {
    id: 'p-test',
    name: 'Test Home',
    refCode: 'BS-TEST-01',
    status: 'Active',
    description: 'Unit test home layout',
    updatedAt: new Date().toISOString(),
    site: {
      length: 12,
      width: 10,
      ceilingHeight: 3,
      wallThickness: 0.2,
      units: 'm',
      floors: 2,
    },
    rooms: [
      {
        id: 'room-2f-bed',
        floor: 2,
        name: 'Master Bedroom',
        type: 'bedroom',
        x: 0,
        y: 0,
        width: 5,
        height: 4,
        floorFinish: 'wood',
      },
    ],
    customWalls: [],
    openings: [],
    furniture: [acItem, legacyBed],
    points: [],
  };

  const results = searchStudioComponents(mockProject, 'Master Bedroom Split AC', 'furniture');
  assert.ok(
    results.some((r) => r.source === 'placed' && r.entity?.id === 'fn-ac-2f'),
    'Expected searchStudioComponents to find placed AC by custom label'
  );
  const geyserLib = searchStudioComponents(mockProject, 'geyser', 'furniture');
  assert.ok(
    geyserLib.some((r) => r.source === 'library' && r.furnitureKind === 'geyser'),
    'Expected searchStudioComponents to surface library Geyser model'
  );
});

console.log(`All ${passed} Furniture & Appliances Library tests passed!`);
