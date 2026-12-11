import assert from 'node:assert/strict';
import test from 'node:test';
import readXlsxFile from 'read-excel-file/universal';
import { computeProjectMetrics, INITIAL_PROJECTS } from '../src/data/presets';
import { ElectricalPoint, ElectricalWire, ProjectData } from '../src/types/design';
import {
  autoRouteUnwiredCables,
  buildEffectiveBoqSnapshot,
  computeEffectiveSmartBoq,
  computeReconciledBoq,
  computeWireConsumptionSummary,
  computeWireLengthMeters,
  createElectricalWire,
  duplicateFloorInProject,
} from '../src/utils/buildingWiring';
import { buildExcelBoqBlob, buildExcelBoqSheets } from '../src/utils/excelBoqExporter';

function cloneSampleProject(): ProjectData {
  return JSON.parse(JSON.stringify(INITIAL_PROJECTS[0])) as ProjectData;
}

test('1. computeProjectMetrics populates unitPrice and Estimated Cost = Quantity × Price/Unit', () => {
  const project = cloneSampleProject();
  const metrics = computeProjectMetrics(project);

  assert.ok(metrics.boqRows.length > 0, 'Sample project must have BOQ rows');
  for (const row of metrics.boqRows) {
    assert.equal(typeof row.unitPrice, 'number', `Row "${row.productName}" must have numeric unitPrice`);
    assert.equal(
      row.estimatedCost,
      Number((row.quantity * (row.unitPrice ?? 0)).toFixed(2)),
      `Estimated Cost must equal Quantity × Price/Unit for "${row.productName}"`
    );
  }
});

test('2. BOQ Price/Unit override propagates to computeReconciledBoq while preserving GST & totals', () => {
  const project = cloneSampleProject();
  // Configure GST 18% on ceiling fans
  project.points = project.points.map((p) =>
    p.itemType === 'ceiling_fan' ? { ...p, gstPercent: 18 } : p
  );
  // Apply BOQ Price/Unit override of ₹4,000 for ceiling_fan
  project.summaryOverrides = {
    boqEdits: {
      ceiling_fan: { unitPrice: 4000 },
    },
  };

  const fanCount = project.points.filter((p) => p.itemType === 'ceiling_fan').length;
  assert.ok(fanCount > 0);

  const boq = computeReconciledBoq(project);
  const fanRow = boq.rows.find((r) => r.productCategory === 'Ceiling Fans');
  assert.ok(fanRow, 'Ceiling fan BOQ row must exist');
  assert.equal(fanRow.quantity, fanCount);
  assert.equal(fanRow.unitPrice, 4000);
  assert.equal(fanRow.subtotal, Number((fanCount * 4000).toFixed(2)));
  assert.equal(fanRow.gstPercent, 18);
  assert.equal(fanRow.gstAmount, Number((fanCount * 4000 * 0.18).toFixed(2)));
  assert.equal(fanRow.total, Number((fanCount * 4000 * 1.18).toFixed(2)));
});

test('3. Wire Consumption Summary returns null / "Not calculated" when no wiring routes exist (never invents values)', () => {
  const project = cloneSampleProject();
  project.wires = [];

  const summary = computeWireConsumptionSummary(project);
  assert.equal(summary.rows.length, 0);
  assert.equal(summary.uniqueRouteCount, 0);
  assert.equal(summary.overallInstalledLengthM, null);
  assert.equal(summary.overallProcurementAllowanceM, null);

  const sheets = buildExcelBoqSheets(project);
  const sheet1Text = sheets[0].rows.map((r) => r.join(' | ')).join('\n');
  assert.ok(sheet1Text.includes('WIRE CONSUMPTION SUMMARY'));
  assert.ok(sheet1Text.includes('Not calculated'));
});

test('4. Wire Consumption Summary includes all floors, deduplicates repeated routes, groups by wire type/size, and separates procurement allowance', () => {
  const base = cloneSampleProject();
  const routed = autoRouteUnwiredCables(base);
  const withWires: ProjectData = { ...base, wires: routed.nextWires };

  // Duplicate ground floor to create multi-floor project (Floor 1 + Floor 2)
  const dup = duplicateFloorInProject(withWires, 1);
  const multiFloor = dup.project;

  // Add an inter-floor riser wire between a Floor 1 point and a Floor 2 point
  const f1Db = multiFloor.points.find((p) => (p.floor ?? 1) === 1 && p.itemType === 'distribution_board')!;
  const f2Fan = multiFloor.points.find((p) => (p.floor ?? 1) === dup.newFloor && p.itemType === 'ceiling_fan')!;
  assert.ok(f1Db && f2Fan, 'Both Ground and Upper floor points must exist');

  const riserWire: ElectricalWire = {
    ...createElectricalWire({
      project: multiFloor,
      fromPoint: f1Db,
      toPoint: f2Fan,
      category: 'phase',
      circuit: 'CKT-L1 (Lighting)',
      cableSizeSqMm: 2.5,
    }),
    id: 'wire-riser-unique-1',
  };

  // Intentionally inject two duplicates:
  // (a) exact same wire ID repeated
  // (b) reversed endpoints (f2Fan -> f1Db) with same category ('phase') and a new ID
  const duplicateById: ElectricalWire = { ...riserWire };
  const duplicateReversed: ElectricalWire = {
    ...riserWire,
    id: 'wire-riser-duplicate-reversed',
    fromPointId: f2Fan.id,
    toPointId: f1Db.id,
  };

  // Add a wire with missing endpoint so its length is unavailable
  const brokenWire: ElectricalWire = {
    ...riserWire,
    id: 'wire-broken-endpoint',
    fromPointId: 'non-existent-pt-1',
    toPointId: 'non-existent-pt-2',
    category: 'control',
    cableSizeSqMm: 1.0,
    wireType: 'Control Cable Missing Geometry',
  };

  const projectWithMultiAndDups: ProjectData = {
    ...multiFloor,
    wires: [
      ...(multiFloor.wires ?? []),
      riserWire,
      duplicateById,
      duplicateReversed,
      brokenWire,
    ],
  };

  const summary = computeWireConsumptionSummary(projectWithMultiAndDups, {
    procurementAllowancePct: 10,
  });

  // Both floors must be included
  assert.ok(summary.floorsCovered.includes(1), 'Floor 1 must be included');
  assert.ok(summary.floorsCovered.includes(dup.newFloor), 'Upper floor must be included');

  // Both injected duplicates must be excluded
  assert.ok(summary.duplicateRoutesExcluded >= 2, 'Duplicate routes must be excluded');

  // Overall installed length must equal the sum of all valid grouped rows (NOT including 10% allowance)
  const expectedInstalledSum = Number(
    summary.rows.reduce((s, r) => s + (r.installedLengthM ?? 0), 0).toFixed(2)
  );
  assert.equal(summary.overallInstalledLengthM, expectedInstalledSum);
  assert.ok(summary.overallInstalledLengthM !== null && summary.overallInstalledLengthM > 0);

  // Procurement allowance must be strictly separate (10% of overall installed length)
  assert.equal(
    summary.overallProcurementAllowanceM,
    Number((expectedInstalledSum * 0.1).toFixed(2))
  );

  // Adding duplicate routes must NOT change overall installed length compared to clean project
  const cleanProject: ProjectData = {
    ...multiFloor,
    wires: [...(multiFloor.wires ?? []), riserWire],
  };
  const cleanSummary = computeWireConsumptionSummary(cleanProject, {
    procurementAllowancePct: 10,
  });
  assert.equal(summary.overallInstalledLengthM, cleanSummary.overallInstalledLengthM);

  // The broken-geometry wire group must report null (displayed as "Not calculated") instead of inventing a value
  const brokenRow = summary.rows.find((r) => r.wireType.includes('Control Cable Missing Geometry'));
  assert.ok(brokenRow, 'Broken wire group should be listed');
  assert.equal(brokenRow.installedLengthM, null);
  assert.equal(brokenRow.procurementAllowanceM, null);
  assert.equal(brokenRow.uncalculatedRouteCount, 1);

  // Verify exact geometry match for the riser wire itself
  const riserLen = computeWireLengthMeters(riserWire, projectWithMultiAndDups);
  assert.ok(riserLen > 3, 'Inter-floor riser length must include floor-to-floor vertical rise');
});

test('5. Excel BOQ workbook places Price/Unit (₹) immediately after Quantity and includes Wire Consumption Summary across all 6 sheets', async () => {
  const base = cloneSampleProject();
  const routed = autoRouteUnwiredCables(base);
  const project: ProjectData = { ...base, wires: routed.nextWires };

  const defs = buildExcelBoqSheets(project, { wireProcurementAllowancePct: 12 });
  assert.equal(defs.length, 6, 'Must preserve all 6 workbook sheets');

  // Sheet 1 header checks: Price/Unit (₹) immediately after Quantity, Estimated Cost (₹) present, GST preserved
  const sheet1Header = defs[0].rows[3].map(String);
  const qtyIdx = sheet1Header.indexOf('Quantity');
  assert.ok(qtyIdx >= 0, 'Quantity column must exist');
  assert.equal(sheet1Header[qtyIdx + 1], 'Price/Unit (₹)', 'Price/Unit (₹) must be immediately after Quantity');
  assert.equal(sheet1Header[qtyIdx + 2], 'Estimated Cost (₹)', 'Estimated Cost (₹) must follow Price/Unit (₹)');
  assert.ok(sheet1Header.includes('GST %'));
  assert.ok(sheet1Header.includes('GST Amount (INR)'));
  assert.ok(sheet1Header.includes('Total (INR)'));

  // Sheet 3 header checks: Price/Unit (₹) immediately after Quantity
  const sheet3Header = defs[2].rows[1].map(String);
  const s3QtyIdx = sheet3Header.indexOf('Quantity');
  assert.equal(sheet3Header[s3QtyIdx + 1], 'Price/Unit (₹)');
  assert.ok(sheet3Header.includes('Estimated Cost (₹)'));

  // Round-trip via write-excel-file + read-excel-file
  const blob = await buildExcelBoqBlob(project, { wireProcurementAllowancePct: 12 });
  const parsed = await readXlsxFile(new Uint8Array(await blob.arrayBuffer()));
  assert.equal(parsed.length, 6);

  const sheet1Flat = parsed[0].data.map((r) => r.map((c) => String(c ?? '')).join(' | ')).join('\n');
  assert.ok(sheet1Flat.includes('WIRE CONSUMPTION SUMMARY'));
  assert.ok(sheet1Flat.includes('OVERALL TOTAL WIRE LENGTH (INSTALLED)'));
  assert.ok(sheet1Flat.includes('PROCUREMENT ALLOWANCE (12% — SEPARATE)'));

  // Verify numeric Estimated Cost = Quantity × Price/Unit on a component row in Sheet 1
  const fanExcelRow = parsed[0].data.find(
    (r) => String(r[0] ?? '') === 'Ceiling Fans' && typeof r[qtyIdx] === 'number' && typeof r[qtyIdx + 1] === 'number'
  );
  assert.ok(fanExcelRow, 'Ceiling Fans BOQ row must exist in exported Excel Sheet 1');
  assert.equal(
    Number(fanExcelRow[qtyIdx + 2]),
    Number((Number(fanExcelRow[qtyIdx]) * Number(fanExcelRow[qtyIdx + 1])).toFixed(2))
  );
});

test('6. Distinct Phase (L), Neutral (N), and Earth (E) conductors between the same two points are NOT treated as duplicates', () => {
  const project = cloneSampleProject();
  const db: ElectricalPoint = project.points.find((p) => p.itemType === 'distribution_board')!;
  const fan: ElectricalPoint = project.points.find((p) => p.itemType === 'ceiling_fan')!;
  assert.ok(db && fan);

  const phaseW = createElectricalWire({ project, fromPoint: db, toPoint: fan, category: 'phase', cableSizeSqMm: 1.5 });
  const neutralW = createElectricalWire({ project, fromPoint: db, toPoint: fan, category: 'neutral', cableSizeSqMm: 1.5 });
  const earthW = createElectricalWire({ project, fromPoint: db, toPoint: fan, category: 'earth', cableSizeSqMm: 1.0 });

  const with3C: ProjectData = { ...project, wires: [phaseW, neutralW, earthW] };
  const summary = computeWireConsumptionSummary(with3C);

  assert.equal(summary.uniqueRouteCount, 3, 'All 3 distinct conductors (L, N, E) must be counted');
  assert.equal(summary.duplicateRoutesExcluded, 0);
  assert.equal(summary.rows.length, 3);
});

test('7. Positive and negative quantityDelta (including clamp-to-zero) match identically across computeReconciledBoq and computeEffectiveSmartBoq', () => {
  const project = cloneSampleProject();
  project.points = project.points.map((p) =>
    p.itemType === 'ceiling_fan'
      ? { ...p, gstPercent: 18 }
      : p.itemType === 'panel_light'
        ? { ...p, gstPercent: 12 }
        : p
  );

  const baseline = computeEffectiveSmartBoq(project);
  const baseFan = baseline.rows.find((r) => r.itemType === 'ceiling_fan')!;
  const baseLight = baseline.rows.find((r) => r.itemType === 'panel_light')!;
  const baseAc = baseline.rows.find((r) => r.itemType === 'split_ac')!;
  assert.ok(baseFan && baseLight && baseAc, 'Baseline sample rows must exist');
  assert.ok(baseLight.quantity >= 2, 'Sample project must have at least 2 panel lights');

  // Apply +3 on fans, -1 on lights, and -99 (clamp to 0) on split_ac
  project.summaryOverrides = {
    boqEdits: {
      [baseFan.key]: { quantityDelta: 3 },
      [baseLight.key]: { quantityDelta: -1 },
      [baseAc.key]: { quantityDelta: -99 },
    },
  };

  const smart = computeEffectiveSmartBoq(project);
  const reconciled = computeReconciledBoq(project);

  const fanSmart = smart.rows.find((r) => r.key === baseFan.key)!;
  const fanRec = reconciled.rows.find((r) => r.boqKey === baseFan.key)!;
  assert.equal(fanSmart.quantity, baseFan.quantity + 3);
  assert.equal(fanRec.quantity, baseFan.quantity + 3);
  assert.equal(fanRec.subtotal, Number((fanRec.quantity * (fanRec.unitPrice ?? 0)).toFixed(2)));
  assert.equal(fanRec.gstAmount, Number(((fanRec.subtotal ?? 0) * 0.18).toFixed(2)));
  assert.equal(fanSmart.estimatedCost, fanRec.subtotal);
  assert.equal(fanSmart.gstAmount, fanRec.gstAmount);

  const lightSmart = smart.rows.find((r) => r.key === baseLight.key)!;
  const lightRec = reconciled.rows.find((r) => r.boqKey === baseLight.key)!;
  assert.equal(lightSmart.quantity, baseLight.quantity - 1);
  assert.equal(lightRec.quantity, baseLight.quantity - 1);
  assert.equal(lightSmart.estimatedCost, lightRec.subtotal);
  assert.equal(lightSmart.gstAmount, lightRec.gstAmount);

  const acSmart = smart.rows.find((r) => r.key === baseAc.key)!;
  const acRec = reconciled.rows.find((r) => r.boqKey === baseAc.key)!;
  assert.equal(acSmart.quantity, 0, 'Negative quantityDelta must clamp at 0');
  assert.equal(acRec.quantity, 0, 'Negative quantityDelta must clamp at 0 in computeReconciledBoq');
  assert.equal(acSmart.estimatedCost, 0);
  assert.equal(acRec.subtotal, 0);

  // Totals must match identically
  assert.equal(smart.totals.totalPoints, reconciled.totalComponentQty);
  assert.equal(smart.totals.subtotalInr, reconciled.itemsSubtotalConfigured);
  assert.equal(smart.totals.configuredGstInr, reconciled.itemsGstConfigured);
  assert.equal(smart.totals.grandTotalInr, reconciled.itemsGrandTotalConfigured);
});

test('8. deletedBoqKeys removes rows from computeReconciledBoq, floorBoqs, computeEffectiveSmartBoq, GST, Excel sheets, and totals', () => {
  const project = cloneSampleProject();
  project.points = project.points.map((p) =>
    p.itemType === 'ceiling_fan' || p.itemType === 'panel_light'
      ? { ...p, gstPercent: 18 }
      : p
  );

  const before = computeEffectiveSmartBoq(project);
  const fanRow = before.rows.find((r) => r.itemType === 'ceiling_fan')!;
  const lightRow = before.rows.find((r) => r.itemType === 'panel_light')!;
  assert.ok(fanRow && lightRow);

  // Delete ceiling_fan by canonical key and panel_light by legacy plain itemType key
  project.summaryOverrides = {
    deletedBoqKeys: [fanRow.key, 'panel_light'],
  };

  const afterSmart = computeEffectiveSmartBoq(project);
  const afterRec = computeReconciledBoq(project);

  assert.equal(afterSmart.rows.some((r) => r.itemType === 'ceiling_fan'), false);
  assert.equal(afterSmart.rows.some((r) => r.itemType === 'panel_light'), false);
  assert.equal(afterRec.rows.some((r) => r.itemType === 'ceiling_fan'), false);
  assert.equal(afterRec.rows.some((r) => r.itemType === 'panel_light'), false);

  // Floor summaries must also exclude deleted rows
  for (const fl of afterRec.floorBoqs) {
    assert.equal(fl.rows.some((r) => r.itemType === 'ceiling_fan'), false);
    assert.equal(fl.rows.some((r) => r.itemType === 'panel_light'), false);
  }

  // Excel BOQ export must also exclude deleted rows
  const excelSheets = buildExcelBoqSheets(project);
  const sheet1Flat = excelSheets[0].rows.map((r) => r.join(' | ')).join('\n');
  assert.equal(sheet1Flat.includes('Ceiling Fans'), false);

  // Exact deltas on totals and GST
  assert.equal(
    afterSmart.totals.totalPoints,
    before.totals.totalPoints - fanRow.quantity - lightRow.quantity
  );
  assert.equal(afterRec.totalComponentQty, afterSmart.totals.totalPoints);
  assert.equal(
    afterSmart.totals.subtotalInr,
    Number((before.totals.subtotalInr - fanRow.estimatedCost - lightRow.estimatedCost).toFixed(2))
  );
  assert.equal(afterRec.itemsSubtotalConfigured, afterSmart.totals.subtotalInr);
  assert.equal(afterRec.itemsGstConfigured, 0, 'Deleting all GST-bearing rows must drop GST to 0');
  assert.equal(afterSmart.totals.configuredGstInr, 0);
  assert.equal(afterSmart.totals.grandTotalInr, afterSmart.totals.subtotalInr);
});

test('9. Rate, label, category, manufacturer, wattageDelta overrides and addedBoqRows reconcile identically', () => {
  const project = cloneSampleProject();
  const baseSmart = computeEffectiveSmartBoq(project);
  const fanRow = baseSmart.rows.find((r) => r.itemType === 'ceiling_fan')!;
  assert.ok(fanRow);

  project.summaryOverrides = {
    boqEdits: {
      [fanRow.key]: {
        productName: 'BLDC Premium Ceiling Fan 1200mm',
        category: 'Energy Efficient Fans',
        manufacturerId: 'mfr-havells',
        manufacturer: 'Havells',
        quantityDelta: 2,
        unitPrice: 3650.5,
        wattageDelta: -100,
      },
    },
    addedBoqRows: [
      {
        id: 'custom-cat-surge-1',
        itemType: 'custom',
        productId: 'prod-spd-001',
        manufacturerId: 'mfr-schneider',
        manufacturer: 'Schneider Electric',
        brand: 'Schneider Electric',
        productName: 'Type-2 Surge Protection Device',
        category: 'Protection & DB',
        unit: 'Nos',
        quantity: 2,
        unitPrice: 4200,
        gstPercent: 18,
        totalWattage: 0,
        estimatedCost: 8400,
      },
    ],
  };

  const smart = computeEffectiveSmartBoq(project);
  const reconciled = computeReconciledBoq(project);

  // Overridden component row
  const editedSmart = smart.rows.find((r) => r.key === fanRow.key)!;
  const editedRec = reconciled.rows.find((r) => r.boqKey === fanRow.key)!;
  assert.equal(editedSmart.productName, 'BLDC Premium Ceiling Fan 1200mm');
  assert.equal(editedRec.productName, 'BLDC Premium Ceiling Fan 1200mm');
  assert.equal(editedSmart.category, 'Energy Efficient Fans');
  assert.equal(editedRec.productCategory, 'Energy Efficient Fans');
  assert.equal(editedSmart.manufacturer, 'Havells');
  assert.equal(editedRec.manufacturer, 'Havells');
  assert.equal(editedSmart.manufacturerId, 'mfr-havells');
  assert.equal(editedRec.manufacturerId, 'mfr-havells');
  assert.equal(editedSmart.quantity, fanRow.quantity + 2);
  assert.equal(editedRec.quantity, fanRow.quantity + 2);
  assert.equal(editedSmart.unitPrice, 3650.5);
  assert.equal(editedRec.unitPrice, 3650.5);
  assert.equal(editedSmart.totalWattage, Math.max(0, fanRow.totalWattage - 100));
  assert.equal(editedRec.totalLoadW, Math.max(0, fanRow.totalWattage - 100));
  assert.equal(editedSmart.estimatedCost, Number(((fanRow.quantity + 2) * 3650.5).toFixed(2)));
  assert.equal(editedRec.subtotal, editedSmart.estimatedCost);

  // Added manual/catalogue row included in both smart & reconciled totals
  const manualSmart = smart.rows.find((r) => r.key === 'custom-cat-surge-1')!;
  const manualRec = reconciled.rows.find((r) => r.boqKey === 'custom-cat-surge-1')!;
  assert.ok(manualSmart && manualRec);
  assert.equal(manualSmart.isCustom, true);
  assert.equal(manualRec.kind, 'manual');
  assert.equal(manualSmart.quantity, 2);
  assert.equal(manualRec.quantity, 2);
  assert.equal(manualSmart.estimatedCost, 8400);
  assert.equal(manualRec.subtotal, 8400);
  assert.equal(manualSmart.gstAmount, 1512);
  assert.equal(manualRec.gstAmount, 1512);
  assert.equal(manualSmart.totalWithGst, 9912);
  assert.equal(manualRec.total, 9912);

  // Reconciled totalComponentQty includes manual row quantities
  assert.equal(
    reconciled.totalComponentQty,
    smart.rows.reduce((sum, r) => sum + r.quantity, 0)
  );
  assert.equal(smart.totals.totalPoints, reconciled.totalComponentQty);
  assert.equal(smart.totals.subtotalInr, reconciled.itemsSubtotalConfigured);
  assert.equal(smart.totals.configuredGstInr, reconciled.itemsGstConfigured);
  assert.equal(smart.totals.grandTotalInr, reconciled.itemsGrandTotalConfigured);
});

test('10. Electrical design changes update calculated quantities without destroying manual overrides', () => {
  const project = cloneSampleProject();
  const initial = computeEffectiveSmartBoq(project);
  const fanRow = initial.rows.find((r) => r.itemType === 'ceiling_fan')!;
  assert.ok(fanRow);
  const initialFanCount = fanRow.quantity;

  // User adds +2 spare fans and overrides unit price & name in BOQ
  project.summaryOverrides = {
    boqEdits: {
      [fanRow.key]: {
        productName: 'Designer Silent Fan',
        quantityDelta: 2,
        unitPrice: 4100,
      },
    },
  };

  const withOverrides = computeEffectiveSmartBoq(project);
  const beforeDesignChange = withOverrides.rows.find((r) => r.key === fanRow.key)!;
  assert.equal(beforeDesignChange.quantity, initialFanCount + 2);

  // Designer adds 1 new ceiling fan point on canvas (matching same grouping attributes)
  const templateFan = project.points.find((p) => p.itemType === 'ceiling_fan')!;
  const addedPoint: ElectricalPoint = {
    ...templateFan,
    id: 'pt-fan-new-design-change',
    x: templateFan.x + 1.2,
    y: templateFan.y + 0.5,
  };
  const updatedProject: ProjectData = {
    ...project,
    points: [...project.points, addedPoint],
  };

  const afterAddSmart = computeEffectiveSmartBoq(updatedProject);
  const afterAddRec = computeReconciledBoq(updatedProject);
  const fanAfterAddSmart = afterAddSmart.rows.find((r) => r.key === fanRow.key)!;
  const fanAfterAddRec = afterAddRec.rows.find((r) => r.boqKey === fanRow.key)!;

  // Quantity increases by 1 from design change while +2 delta, rate ₹4,100, and label remain intact
  assert.equal(fanAfterAddSmart.quantity, initialFanCount + 3);
  assert.equal(fanAfterAddRec.quantity, initialFanCount + 3);
  assert.equal(fanAfterAddSmart.live?.quantity, initialFanCount + 1);
  assert.equal(fanAfterAddSmart.unitPrice, 4100);
  assert.equal(fanAfterAddRec.unitPrice, 4100);
  assert.equal(fanAfterAddSmart.productName, 'Designer Silent Fan');
  assert.equal(fanAfterAddRec.productName, 'Designer Silent Fan');
  assert.equal(fanAfterAddSmart.estimatedCost, Number(((initialFanCount + 3) * 4100).toFixed(2)));
  assert.equal(fanAfterAddRec.subtotal, fanAfterAddSmart.estimatedCost);
});

test('11. Changing wireAllowancePct updates only procurement allowance and never alters installed wire length or component BOQ', () => {
  const base = cloneSampleProject();
  const routed = autoRouteUnwiredCables(base);
  const proj10: ProjectData = {
    ...base,
    wires: routed.nextWires,
    wireAllowancePct: 10,
    summaryOverrides: {
      boqEdits: {
        ceiling_fan: { quantityDelta: 1, unitPrice: 3500 },
      },
    },
  };
  const proj25: ProjectData = {
    ...proj10,
    wireAllowancePct: 25,
  };

  const smart10 = computeEffectiveSmartBoq(proj10);
  const smart25 = computeEffectiveSmartBoq(proj25);

  assert.equal(smart10.wireAllowancePct, 10);
  assert.equal(smart25.wireAllowancePct, 25);

  // Installed wire length must be identical
  assert.ok(smart10.wireConsumption.overallInstalledLengthM !== null && smart10.wireConsumption.overallInstalledLengthM > 0);
  assert.equal(
    smart25.wireConsumption.overallInstalledLengthM,
    smart10.wireConsumption.overallInstalledLengthM
  );
  // Procurement allowance changes proportionally from 10% to 25%
  assert.equal(
    smart10.wireConsumption.overallProcurementAllowanceM,
    Number((smart10.wireConsumption.overallInstalledLengthM! * 0.1).toFixed(2))
  );
  assert.equal(
    smart25.wireConsumption.overallProcurementAllowanceM,
    Number((smart25.wireConsumption.overallInstalledLengthM! * 0.25).toFixed(2))
  );
  // Cable length in reconciledBoq (allowancePercent defaults to 0) is also unaffected by project.wireAllowancePct
  assert.equal(smart25.reconciledBoq.totalCableLengthM, smart10.reconciledBoq.totalCableLengthM);

  // Component BOQ rows and totals must be 100% untouched
  assert.deepEqual(smart25.rows, smart10.rows);
  assert.deepEqual(smart25.totals, smart10.totals);
});

test('12. buildEffectiveBoqSnapshot() matches displayed Smart BOQ rows, totals, GST, and wire summary identically', () => {
  const base = cloneSampleProject();
  const routed = autoRouteUnwiredCables(base);
  const project: ProjectData = {
    ...base,
    wires: routed.nextWires,
    wireAllowancePct: 14,
    points: base.points.map((p) =>
      p.itemType === 'ceiling_fan' ? { ...p, gstPercent: 18 } : p
    ),
  };

  const baseline = computeEffectiveSmartBoq(project);
  const fanRow = baseline.rows.find((r) => r.itemType === 'ceiling_fan')!;
  const socketRow = baseline.rows.find((r) => r.itemType === 'socket_16a')!;
  assert.ok(fanRow && socketRow);

  project.summaryOverrides = {
    deletedBoqKeys: [socketRow.key],
    boqEdits: {
      [fanRow.key]: {
        productName: 'Smart BLDC Fan',
        manufacturer: 'Atomberg',
        quantityDelta: 2,
        unitPrice: 3900,
      },
    },
    addedBoqRows: [
      {
        id: 'manual-earthing-1',
        itemType: 'custom',
        productName: 'Copper Plate Earthing Kit',
        category: 'Earthing & Protection',
        manufacturer: 'Generic / Standard',
        unit: 'Set',
        quantity: 1,
        unitPrice: 6500,
        gstPercent: 18,
        totalWattage: 0,
        estimatedCost: 6500,
      },
    ],
  };

  const smart = computeEffectiveSmartBoq(project);
  const reconciled = computeReconciledBoq(project);
  const snapshot = buildEffectiveBoqSnapshot(project);

  // Snapshot is cleanly JSON-serializable without drift
  const roundTripped = JSON.parse(JSON.stringify(snapshot));

  assert.equal(roundTripped.wireAllowancePct, 14);
  assert.equal(roundTripped.rows.length, smart.rows.length);
  assert.deepEqual(roundTripped.totals, smart.totals);
  assert.deepEqual(roundTripped.wireConsumption, smart.wireConsumption);

  // Row-by-row parity across Smart BOQ, computeReconciledBoq, and Quotation Snapshot
  const reconciledItemRows = reconciled.rows.filter(
    (r) => r.kind === 'component' || r.kind === 'manual'
  );
  assert.equal(roundTripped.rows.length, reconciledItemRows.length);

  for (let i = 0; i < roundTripped.rows.length; i++) {
    const snapRow = roundTripped.rows[i];
    const smartRow = smart.rows[i];
    const recRow = reconciledItemRows[i];

    assert.equal(snapRow.key, smartRow.key);
    assert.equal(snapRow.key, recRow.boqKey);
    assert.equal(snapRow.productName, smartRow.productName);
    assert.equal(snapRow.productName, recRow.productName);
    assert.equal(snapRow.category, smartRow.category);
    assert.equal(snapRow.category, recRow.productCategory);
    assert.equal(snapRow.quantity, smartRow.quantity);
    assert.equal(snapRow.quantity, recRow.quantity);
    assert.equal(snapRow.unitPrice, smartRow.unitPrice);
    assert.equal(snapRow.unitPrice, recRow.unitPrice ?? 0);
    assert.equal(snapRow.totalWattage, smartRow.totalWattage);
    assert.equal(snapRow.totalWattage, recRow.totalLoadW);
    assert.equal(snapRow.estimatedCost, smartRow.estimatedCost);
    assert.equal(snapRow.estimatedCost, recRow.subtotal ?? 0);
    assert.equal(snapRow.gstAmount, smartRow.gstAmount);
    assert.equal(snapRow.gstAmount, recRow.gstAmount);
    assert.equal(snapRow.totalWithGst, smartRow.totalWithGst);
  }
});

