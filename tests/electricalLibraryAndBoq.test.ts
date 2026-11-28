import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ELECTRICAL_LIBRARY_BY_CATEGORY,
  ELECTRICAL_LIBRARY_BY_ID,
  ELECTRICAL_LIBRARY_CATEGORIES,
  ELECTRICAL_LIBRARY_ITEMS,
  filterCatalogueProductsForSelection,
  GENERIC_COMPANY_LABEL,
  searchElectricalLibrary,
} from '../src/data/electricalLibrary';
import { computeSubmenuPlacement } from '../src/components/ElectricalLibraryMenu';
import { computeProjectMetrics, INITIAL_PROJECTS } from '../src/data/presets';
import { ManufacturerReference, ProductCatalogueItem } from '../src/types/catalogue';
import { ProjectData } from '../src/types/design';
import {
  syncBoqCatalogueProductToProject,
  syncBoqCompanyChangeToProject,
} from '../src/utils/boqSync';
import { computeReconciledBoq } from '../src/utils/buildingWiring';
import { buildExcelBoqSheets } from '../src/utils/excelBoqExporter';
import { placeElectricalPointInRoom } from '../src/utils/studioEditor';

function cloneBaseProject(): ProjectData {
  const cloned = JSON.parse(JSON.stringify(INITIAL_PROJECTS[0])) as ProjectData;
  cloned.points = [];
  cloned.wires = [];
  cloned.summaryOverrides = {};
  return cloned;
}

const SAMPLE_MANUFACTURERS: ManufacturerReference[] = [
  {
    id: 'mfr-uuid-atomberg',
    slug: 'atomberg',
    name: 'Atomberg',
    websiteUrl: 'https://atomberg.com',
    primaryCategories: ['Fans'],
    notes: 'BLDC fan manufacturer',
    productCount: 12,
    isActive: true,
  },
  {
    id: 'mfr-uuid-havells',
    slug: 'havells',
    name: 'Havells',
    websiteUrl: 'https://havells.com',
    primaryCategories: ['Fans', 'Switches', 'MCBs'],
    notes: 'Switchgear and fans manufacturer',
    productCount: 180,
    isActive: true,
  },
  {
    id: 'mfr-uuid-crompton',
    slug: 'crompton',
    name: 'Crompton',
    websiteUrl: 'https://crompton.co.in',
    primaryCategories: ['Fans', 'LED Bulbs'],
    notes: 'Fans and lighting manufacturer',
    productCount: 95,
    isActive: true,
  },
];

const SAMPLE_CATALOGUE_PRODUCTS: ProductCatalogueItem[] = [
  {
    id: 'prod-atomberg-renesa',
    category: 'Fans',
    subcategory: 'BLDC Ceiling Fan',
    manufacturerId: 'mfr-uuid-atomberg',
    manufacturer: 'Atomberg',
    brand: 'Atomberg',
    productName: 'Renesa 1200mm BLDC Ceiling Fan',
    modelNumber: 'RENESA-1200',
    sku: 'ATB-REN-1200-WHT',
    specification: '28W BLDC Motor, 1200mm Sweep, Remote Control, 5 Star BEE',
    rating: '28W / 230V',
    wattageW: 28,
    cableSizeSqMm: null,
    dimensions: '1200mm',
    unit: 'Nos',
    mrp: 4599,
    unitPrice: 3699,
    discountPercent: 19.57,
    gstPercent: 18,
    variants: [
      {
        id: 'var-atb-wht',
        sku: 'ATB-REN-1200-WHT',
        modelNumber: 'RENESA-1200-WHT',
        label: '1200mm Matte White',
        displayName: 'Renesa 1200mm Matte White',
        mrp: 4599,
        unitPrice: 3699,
        discountPercent: 19.57,
      },
      {
        id: 'var-atb-brn',
        sku: 'ATB-REN-1200-BRN',
        modelNumber: 'RENESA-1200-BRN',
        label: '1200mm Earth Brown',
        displayName: 'Renesa 1200mm Earth Brown',
        mrp: 4699,
        unitPrice: 3799,
        discountPercent: 19.15,
      },
    ],
    mappedItemType: 'ceiling_fan',
    source: 'cauvery-import',
    isActive: true,
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'prod-havells-stealth-bldc',
    category: 'Fans',
    subcategory: 'BLDC Ceiling Fan',
    manufacturerId: 'mfr-uuid-havells',
    manufacturer: 'Havells',
    brand: 'Havells',
    productName: 'Stealth Air BLDC 1200mm Ceiling Fan',
    modelNumber: 'FHCSABLB48',
    sku: 'HAV-STH-1200',
    specification: '35W BLDC Motor, 1200mm Sweep, Remote Control',
    rating: '35W / 230V',
    wattageW: 35,
    cableSizeSqMm: null,
    dimensions: '1200mm',
    unit: 'Nos',
    mrp: 5200,
    unitPrice: 4100,
    discountPercent: 21.15,
    gstPercent: 18,
    mappedItemType: 'ceiling_fan',
    source: 'cauvery-import',
    isActive: true,
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
];

test('1. Electrical Library defines exact 10 categories and all 113 requested subcategories with search', () => {
  assert.equal(ELECTRICAL_LIBRARY_CATEGORIES.length, 10);
  assert.deepEqual(
    ELECTRICAL_LIBRARY_CATEGORIES.map((c) => c.name),
    [
      'Switches and Accessories',
      'Lighting',
      'Fans and Ventilation',
      'Distribution and Protection',
      'Wires and Cables',
      'Earthing and Safety',
      'Conduits and Wiring Accessories',
      'Appliances and Equipment',
      'Low-Voltage and Smart Systems',
      'Electrical Panels and Equipment',
    ]
  );

  // Verify exact counts per category (19+15+7+12+10+7+11+12+10+10 = 113)
  const expectedCounts: Record<string, number> = {
    'Switches and Accessories': 19,
    Lighting: 15,
    'Fans and Ventilation': 7,
    'Distribution and Protection': 12,
    'Wires and Cables': 10,
    'Earthing and Safety': 7,
    'Conduits and Wiring Accessories': 11,
    'Appliances and Equipment': 12,
    'Low-Voltage and Smart Systems': 10,
    'Electrical Panels and Equipment': 10,
  };
  assert.equal(ELECTRICAL_LIBRARY_ITEMS.length, 113);
  for (const [catName, count] of Object.entries(expectedCounts)) {
    const items = ELECTRICAL_LIBRARY_ITEMS.filter((it) => it.category === catName);
    assert.equal(items.length, count, `Category "${catName}" must have exactly ${count} items`);
  }

  // Verify key items and search
  const bldcMatches = searchElectricalLibrary('BLDC');
  assert.ok(bldcMatches.some((it) => it.id === 'bldc-ceiling-fan' && it.name === 'BLDC ceiling fan'));
  assert.ok(ELECTRICAL_LIBRARY_BY_ID['sp-mcb']?.category === 'Distribution and Protection');
  assert.ok(ELECTRICAL_LIBRARY_BY_ID['pir-motion-sensor']?.category === 'Low-Voltage and Smart Systems');
  assert.ok(ELECTRICAL_LIBRARY_BY_ID['vfd']?.category === 'Electrical Panels and Equipment');
});

test('2. Canvas-to-BOQ BLDC Ceiling Fan workflow: place on canvas -> select company -> select variant -> populates BOQ, GST & Excel Company column', () => {
  let project = cloneBaseProject();
  const room = project.rooms[0];
  assert.ok(room, 'Base project must have at least one room');

  // Place 2 BLDC ceiling fans on 2D Canvas from the new Electrical Library
  const p1 = placeElectricalPointInRoom(project, 'ceiling_fan', room.id, room.x + 1, room.y + 1, {
    libraryItemId: 'bldc-ceiling-fan',
  });
  assert.ok(p1);
  project = p1.project;

  const p2 = placeElectricalPointInRoom(project, 'ceiling_fan', room.id, room.x + 2, room.y + 1, {
    libraryItemId: 'bldc-ceiling-fan',
  });
  assert.ok(p2);
  project = p2.project;

  // Before selecting a company, both aggregate into a single BOQ row with 0 invented price
  const initialMetrics = computeProjectMetrics(project);
  assert.equal(initialMetrics.boqRows.length, 1);
  assert.equal(initialMetrics.boqRows[0].productName, 'BLDC ceiling fan');
  assert.equal(initialMetrics.boqRows[0].category, 'Fans and Ventilation');
  assert.equal(initialMetrics.boqRows[0].quantity, 2);
  assert.equal(initialMetrics.boqRows[0].unitPrice, 0);
  assert.equal(initialMetrics.boqRows[0].linkedPointIds?.length, 2);

  // Filter live catalogue products by selected company Atomberg
  const atombergFilter = filterCatalogueProductsForSelection(SAMPLE_CATALOGUE_PRODUCTS, {
    manufacturerId: 'mfr-uuid-atomberg',
    manufacturerName: 'Atomberg',
    libraryItemId: 'bldc-ceiling-fan',
  });
  assert.equal(atombergFilter.matched.length, 1);
  assert.equal(atombergFilter.matched[0].id, 'prod-atomberg-renesa');

  // Select Atomberg Renesa 1200mm Earth Brown variant on the BOQ row
  const row0 = initialMetrics.boqRows[0];
  project = syncBoqCatalogueProductToProject(
    project,
    {
      key: row0.id!,
      linkedPointIds: row0.linkedPointIds,
      libraryItemId: row0.libraryItemId,
      itemType: row0.itemType,
      unitPrice: row0.unitPrice ?? 0,
      quantity: row0.quantity,
    },
    SAMPLE_CATALOGUE_PRODUCTS[0],
    'ATB-REN-1200-BRN',
    SAMPLE_MANUFACTURERS
  );

  // Verify Canvas points received canonical manufacturerId, productId, variantId, variantSku, price & GST
  assert.equal(project.points.length, 2);
  for (const pt of project.points) {
    assert.equal(pt.manufacturerId, 'mfr-uuid-atomberg');
    assert.equal(pt.manufacturer, 'Atomberg');
    assert.equal(pt.productId, 'prod-atomberg-renesa');
    assert.equal(pt.variantId, 'var-atb-brn');
    assert.equal(pt.variantSku, 'ATB-REN-1200-BRN');
    assert.equal(pt.unitCost, 3799);
    assert.equal(pt.gstPercent, 18);
    assert.ok(pt.priceCapturedAt);
  }

  // Verify BOQ aggregates both fans cleanly with exact price & GST
  const updatedMetrics = computeProjectMetrics(project);
  assert.equal(updatedMetrics.boqRows.length, 1);
  assert.equal(updatedMetrics.boqRows[0].quantity, 2);
  assert.equal(updatedMetrics.boqRows[0].manufacturerId, 'mfr-uuid-atomberg');
  assert.equal(updatedMetrics.boqRows[0].manufacturer, 'Atomberg');
  assert.equal(updatedMetrics.boqRows[0].unitPrice, 3799);
  assert.equal(updatedMetrics.boqRows[0].estimatedCost, 7598);

  const reconciled = computeReconciledBoq(project);
  assert.equal(reconciled.rows.length, 1);
  assert.equal(reconciled.rows[0].manufacturer, 'Atomberg');
  assert.equal(reconciled.subtotalConfigured, 7598);
  assert.equal(reconciled.totalGstConfigured, Number((7598 * 0.18).toFixed(2)));

  // Verify Excel BOQ export includes Company column with Atomberg & preserves Price/Unit after Quantity
  const sheets = buildExcelBoqSheets(project);
  const sheet1Headers = sheets[0].rows[3].map(String);
  assert.equal(sheet1Headers[1], 'Company');
  const firstDataRow = sheets[0].rows[4];
  assert.equal(firstDataRow[0], 'Fans and Ventilation');
  assert.equal(firstDataRow[1], 'Atomberg');
});

test('3. Bidirectional BOQ-to-Canvas sync: changing Company in BOQ updates Canvas points, saves manufacturerId, supports Generic/Unbranded, and prevents duplicates', () => {
  let project = cloneBaseProject();
  const room = project.rooms[0];

  const placed1 = placeElectricalPointInRoom(project, 'ceiling_fan', room.id, room.x + 1, room.y + 1, {
    libraryItemId: 'bldc-ceiling-fan',
  });
  assert.ok(placed1);
  project = placed1.project;

  const placed2 = placeElectricalPointInRoom(project, 'ceiling_fan', room.id, room.x + 2, room.y + 1, {
    libraryItemId: 'bldc-ceiling-fan',
  });
  assert.ok(placed2);
  project = placed2.project;

  // Set Company = Havells directly in BOQ
  const m1 = computeProjectMetrics(project);
  const r1 = m1.boqRows[0];
  project = syncBoqCompanyChangeToProject(
    project,
    {
      key: r1.id!,
      linkedPointIds: r1.linkedPointIds,
      libraryItemId: r1.libraryItemId,
      itemType: r1.itemType,
      unitPrice: r1.unitPrice ?? 0,
      quantity: r1.quantity,
    },
    { manufacturerId: 'mfr-uuid-havells', manufacturer: 'Havells' },
    SAMPLE_MANUFACTURERS
  );

  // Verify both Canvas points updated to Havells with canonical manufacturerId
  assert.equal(project.points[0].manufacturerId, 'mfr-uuid-havells');
  assert.equal(project.points[0].manufacturer, 'Havells');
  assert.equal(project.points[1].manufacturerId, 'mfr-uuid-havells');
  assert.equal(project.points[1].manufacturer, 'Havells');

  // Verify no duplicate BOQ rows created
  const m2 = computeProjectMetrics(project);
  assert.equal(m2.boqRows.length, 1);
  assert.equal(m2.boqRows[0].quantity, 2);
  assert.equal(m2.boqRows[0].manufacturerId, 'mfr-uuid-havells');
  assert.equal(m2.boqRows[0].manufacturer, 'Havells');

  // Switch back to Generic / Unbranded
  project = syncBoqCompanyChangeToProject(
    project,
    {
      key: m2.boqRows[0].id!,
      linkedPointIds: m2.boqRows[0].linkedPointIds,
      libraryItemId: m2.boqRows[0].libraryItemId,
      itemType: m2.boqRows[0].itemType,
      manufacturerId: m2.boqRows[0].manufacturerId,
      manufacturer: m2.boqRows[0].manufacturer,
      unitPrice: m2.boqRows[0].unitPrice ?? 0,
      quantity: m2.boqRows[0].quantity,
    },
    { manufacturerId: null, manufacturer: '' },
    SAMPLE_MANUFACTURERS
  );

  assert.equal(project.points[0].manufacturerId, null);
  assert.equal(project.points[0].manufacturer, undefined);
  const reconciled = computeReconciledBoq(project);
  assert.equal(reconciled.rows[0].manufacturer, GENERIC_COMPANY_LABEL);

  // Round-trip JSON save/reload preserves libraryItemId, manufacturerId, and BOQ structure
  const reloaded = JSON.parse(JSON.stringify(project)) as ProjectData;
  const reloadedMetrics = computeProjectMetrics(reloaded);
  assert.equal(reloadedMetrics.boqRows.length, 1);
  assert.equal(reloadedMetrics.boqRows[0].libraryItemId, 'bldc-ceiling-fan');
  assert.equal(reloadedMetrics.boqRows[0].quantity, 2);
});

test('4. VLC-style cascading menu: all 10 categories expose every exact product in ELECTRICAL_LIBRARY_BY_CATEGORY and submenu placement never clips viewport', () => {
  const expectedProductsByCategory: Record<string, string[]> = {
    'Switches and Accessories': [
      '1-module switch',
      '2-module switch',
      '3-module switch',
      '4-module switch',
      '6-module switch',
      'Bell push switch',
      'Fan regulator',
      'Dimmer switch',
      '1-way switch',
      '2-way switch',
      'Intermediate switch',
      'Indicator',
      '5A socket',
      '6A socket',
      '16A socket',
      'Universal socket',
      'USB socket',
      'Modular switch plates',
      'Modular boxes',
    ],
    Lighting: [
      'LED bulb',
      'LED panel light',
      'LED downlight',
      'LED spotlight',
      'LED strip light',
      'Tube light',
      'Batten light',
      'Ceiling light',
      'Cove light',
      'Pendant light',
      'Wall light',
      'Outdoor light',
      'Garden light',
      'Emergency light',
      'Motion sensor light',
    ],
    'Fans and Ventilation': [
      'Ceiling fan',
      'BLDC ceiling fan',
      'Exhaust fan',
      'Wall fan',
      'Ventilation fan',
      'Pedestal fan',
      'Decorative ceiling fan',
    ],
    'Distribution and Protection': [
      'SP MCB',
      'DP MCB',
      'TP MCB',
      'TPN MCB',
      'RCCB',
      'RCBO',
      'Isolator',
      'Main switch',
      'Distribution board (DB)',
      'Changeover switch',
      'SPD',
      'Fuse unit',
    ],
    'Wires and Cables': [
      'Single-core copper wire',
      'Multi-core copper cable',
      'Flexible wire',
      'Earth wire',
      'FR wire',
      'FRLS wire',
      'Armoured cable',
      'CAT6 cable',
      'Coaxial cable',
      'Telephone cable',
    ],
    'Earthing and Safety': [
      'Earth electrode',
      'Earth pit',
      'Earth busbar',
      'Earth wire',
      'Lightning arrester',
      'Surge protection device',
      'Earth clamp',
    ],
    'Conduits and Wiring Accessories': [
      'PVC conduit',
      'Flexible conduit',
      'Metal conduit',
      'PVC junction box',
      'Inspection box',
      'Modular concealed box',
      'Cable tray',
      'Cable trunking',
      'Cable gland',
      'Cable tie',
      'Saddles and clamps',
    ],
    'Appliances and Equipment': [
      'Geyser',
      'Air conditioner',
      'Refrigerator',
      'Washing machine',
      'Microwave',
      'Induction cooktop',
      'Water purifier',
      'Doorbell',
      'CCTV camera',
      'Wi-Fi access point',
      'Router',
      'Television point',
    ],
    'Low-Voltage and Smart Systems': [
      'PIR motion sensor',
      'Smart switch',
      'Smart relay',
      'Thermostat',
      'Smoke detector',
      'Heat detector',
      'Fire alarm panel',
      'Data outlet',
      'Telephone outlet',
      'Video door phone',
    ],
    'Electrical Panels and Equipment': [
      'Single-phase meter',
      'Three-phase meter',
      'Electrical panel',
      'Capacitor bank',
      'Contactor',
      'Relay',
      'Timer',
      'Busbar',
      'Motor starter',
      'VFD',
    ],
  };

  assert.equal(ELECTRICAL_LIBRARY_CATEGORIES.length, 10);
  let totalVerified = 0;
  for (const cat of ELECTRICAL_LIBRARY_CATEGORIES) {
    const items = ELECTRICAL_LIBRARY_BY_CATEGORY[cat.id] ?? [];
    const actualNames = items.map((it) => it.name);
    const expectedNames = expectedProductsByCategory[cat.name];
    assert.ok(expectedNames, `Missing expected list for category "${cat.name}"`);
    assert.deepEqual(
      actualNames,
      expectedNames,
      `Category "${cat.name}" submenu items must match exact specification`
    );
    for (const item of items) {
      assert.equal(item.categoryId, cat.id);
      assert.equal(item.category, cat.name);
    }
    totalVerified += actualNames.length;
  }
  assert.equal(totalVerified, 113);

  // Submenu opens to the right aligned with hovered category row on standard desktop viewport
  const rightPlacement = computeSubmenuPlacement({
    menuRect: { left: 260, right: 564, top: 88, bottom: 520 },
    rowRect: { top: 200, bottom: 232 },
    viewportWidth: 1440,
    viewportHeight: 900,
    itemCount: 19,
  });
  assert.equal(rightPlacement.side, 'right');
  assert.equal(rightPlacement.left, 566);
  assert.ok(rightPlacement.left + rightPlacement.width <= 1440 - 10);
  assert.ok(rightPlacement.top >= 10 && rightPlacement.top + rightPlacement.maxHeight <= 900);

  // Submenu flips to left if main menu is near right viewport edge
  const flippedPlacement = computeSubmenuPlacement({
    menuRect: { left: 1000, right: 1304, top: 88, bottom: 520 },
    rowRect: { top: 200, bottom: 232 },
    viewportWidth: 1366,
    viewportHeight: 768,
    itemCount: 15,
  });
  assert.equal(flippedPlacement.side, 'left');
  assert.ok(flippedPlacement.left >= 10);
  assert.ok(flippedPlacement.left + flippedPlacement.width <= 1000);

  // Bottom category clamps upwards inside viewport height so it never clips at bottom
  const bottomCategoryPlacement = computeSubmenuPlacement({
    menuRect: { left: 260, right: 564, top: 88, bottom: 680 },
    rowRect: { top: 640, bottom: 672 },
    viewportWidth: 1280,
    viewportHeight: 720,
    itemCount: 12,
  });
  assert.ok(bottomCategoryPlacement.top >= 10);
  assert.ok(bottomCategoryPlacement.top < 640);
  assert.ok(bottomCategoryPlacement.maxHeight <= 700);
});

