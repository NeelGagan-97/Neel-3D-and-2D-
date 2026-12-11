import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  assertAllowedSourceUrl,
  getCauveryImportStatus,
  getCentralCatalogueData,
} from '../src/server/cauveryCatalogueImporter';
import {
  getCloudProjectEnvDiagnostics,
  readCatalogueMigrationSql,
} from '../src/server/supabaseProjectProvisioner';
import { sanitizeSafeCatalogueImageUrl } from '../src/utils/urlSecurity';
import {
  CATALOGUE_CATEGORIES,
  hydrateCentralCatalogue,
  loadCatalogueManufacturers,
  loadCatalogueProducts,
  removeCentralCatalogueProduct,
  removeCentralManufacturer,
  resetCentralCatalogueStateForTests,
  resolveProductWithVariant,
  saveCatalogueProducts,
  saveCentralCatalogueProduct,
  saveCentralCatalogueProductsBatch,
  saveCentralManufacturer,
  setCatalogueSupabaseClientForTests,
  subscribeCentralCatalogue,
  updateCatalogueProduct,
} from '../src/services/productCatalogueStorage';
import { computeProjectMetrics, INITIAL_PROJECTS } from '../src/data/presets';
import { computeReconciledBoq, createElectricalWire } from '../src/utils/buildingWiring';
import { assignCatalogueCableToCircuit } from '../src/utils/studioEditor';
import { buildExcelBoqSheets } from '../src/utils/excelBoqExporter';
import type { ElectricalPoint, ProjectData } from '../src/types/design';
import type { ProductCatalogueItem } from '../src/types/catalogue';

test('Outbound source allowlist strictly restricts Cauvery API and image hosts', () => {
  // Allowed authorised endpoints
  assert.doesNotThrow(() =>
    assertAllowedSourceUrl(
      'https://api.shoopy.in/api/v1/web/store/267900/super-products?page=1&size=50',
      'catalog-api'
    )
  );
  assert.doesNotThrow(() =>
    assertAllowedSourceUrl(
      'https://storage.googleapis.com/shy-pub/262162/example.jpg',
      'image'
    )
  );

  // Blocked SSRF / untrusted targets
  const blockedUrls = [
    'http://api.shoopy.in/api/v1/web/store/267900/super-products',
    'https://api.shoopy.in/api/v1/web/store/999999/super-products',
    'https://127.0.0.1/admin',
    'https://localhost:3000/api/catalogue/central',
    'https://169.254.169.254/latest/meta-data/',
    'https://evil.example.com/malicious.png',
    'https://user:pass@api.shoopy.in/api/v1/web/store/267900/super-products',
  ];
  for (const url of blockedUrls) {
    assert.throws(
      () => assertAllowedSourceUrl(url, 'catalog-api'),
      `Expected blocked catalog URL: ${url}`
    );
    assert.throws(
      () => assertAllowedSourceUrl(url, 'image'),
      `Expected blocked image URL: ${url}`
    );
  }
});

test('sanitizeSafeCatalogueImageUrl allows verified Blue Space hosted paths and blocks unsafe schemes', () => {
  const validLocal =
    '/api/catalogue/images/0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.jpg';
  assert.equal(sanitizeSafeCatalogueImageUrl(validLocal), validLocal);
  assert.equal(
    sanitizeSafeCatalogueImageUrl('https://xyz.supabase.co/storage/v1/object/public/catalogue-images/a.png'),
    'https://xyz.supabase.co/storage/v1/object/public/catalogue-images/a.png'
  );
  assert.equal(sanitizeSafeCatalogueImageUrl('/api/catalogue/images/../../etc/passwd'), undefined);
  assert.equal(sanitizeSafeCatalogueImageUrl('javascript:alert(1)'), undefined);
  assert.equal(sanitizeSafeCatalogueImageUrl('data:image/svg+xml,<svg/>'), undefined);
});

test('Completed Cauvery Powers import has real products, manufacturers, permanently hosted images, and zero external image links', async () => {
  const snapshot = await getCentralCatalogueData();
  const state = await getCauveryImportStatus();

  assert.equal(state.status, 'completed', 'Import state must be completed');
  assert.equal(state.failedCount, 0, 'Product failures should be 0');
  assert.equal(state.imagesFailedCount, 0, 'Image failures should be 0');
  assert.ok(snapshot.products.length >= 1500, `Expected >=1500 products, got ${snapshot.products.length}`);
  assert.ok(
    snapshot.manufacturers.length >= 35,
    `Expected >=35 manufacturers, got ${snapshot.manufacturers.length}`
  );

  const validCategorySet = new Set<string>(CATALOGUE_CATEGORIES);
  const imageDir = path.resolve(process.cwd(), 'data', 'catalogue-images');
  let productsWithHostedImage = 0;
  let totalVariants = 0;

  for (const prod of snapshot.products) {
    assert.ok(validCategorySet.has(prod.category), `Unknown category "${prod.category}" on ${prod.id}`);
    assert.ok(prod.productName.trim().length > 0, `Empty product name on ${prod.id}`);
    assert.ok(prod.manufacturer.trim().length > 0, `Empty manufacturer on ${prod.id}`);

    if (prod.unitPrice !== null) {
      assert.ok(prod.unitPrice >= 0, `Negative unitPrice on ${prod.id}`);
    }
    if (prod.gstPercent !== null) {
      assert.ok(prod.gstPercent >= 0 && prod.gstPercent <= 100, `Invalid GST on ${prod.id}`);
    }
    if (prod.discountPercent !== undefined && prod.discountPercent !== null) {
      assert.ok(
        prod.discountPercent >= 0 && prod.discountPercent <= 100,
        `Invalid discountPercent on ${prod.id}`
      );
    }

    if (prod.variants) {
      totalVariants += prod.variants.length;
    }

    // Zero external image links anywhere in product or variants:
    // Every image must be hosted in Blue Space Supabase Storage or local hosted cache.
    const allImageUrls: string[] = [];
    if (prod.imageUrl) allImageUrls.push(prod.imageUrl);
    if (prod.galleryImages) allImageUrls.push(...prod.galleryImages);
    if (prod.variants) {
      for (const v of prod.variants) {
        if (v.imageUrl) allImageUrls.push(v.imageUrl);
      }
    }
    for (const imgUrl of allImageUrls) {
      const isSupabaseStorage =
        /^https:\/\/[a-z0-9-]+\.supabase\.co\/storage\/v1\/object\/public\/catalogue-images\//i.test(
          imgUrl
        );
      const isLocalHosted = imgUrl.startsWith('/api/catalogue/images/');
      assert.ok(
        isSupabaseStorage || isLocalHosted,
        `Found non-hosted external image URL "${imgUrl}" on product ${prod.id}`
      );
      if (isLocalHosted) {
        const filename = imgUrl.replace('/api/catalogue/images/', '');
        const fullPath = path.join(imageDir, filename);
        assert.ok(fs.existsSync(fullPath), `Hosted image file missing on disk: ${filename}`);
      }
    }
    if (prod.imageUrl) productsWithHostedImage += 1;
  }

  assert.ok(totalVariants >= 2500, `Expected >=2500 variants, got ${totalVariants}`);
  assert.ok(
    productsWithHostedImage >= 1500,
    `Expected >=1500 products with hosted images, got ${productsWithHostedImage}`
  );
});

test('Variant selection, BOQ auto-population (spec, unit, price, discount, GST), and historical BOQ price preservation', () => {
  const sampleProduct: ProductCatalogueItem = {
    id: 'cat-test-switch-1',
    category: 'Switches',
    subcategory: 'Modular Switches',
    manufacturer: 'Legrand',
    brand: 'Legrand Mylinc',
    productName: 'Legrand Mylinc 10A 1-Way Modular Switch',
    modelNumber: 'LG-675501',
    sku: 'LG-675501',
    specification: '10A 240V AC 1-Module White Polycarbonate',
    rating: '10A 240V',
    wattageW: 0,
    cableSizeSqMm: null,
    dimensions: '1M',
    unit: 'Nos',
    mrp: 120,
    unitPrice: 90,
    discountPercent: 25,
    gstPercent: 18,
    mappedItemType: 'switch',
    variants: [
      {
        id: 'var-1',
        sku: 'LG-675501',
        label: '10A 1-Way White',
        displayName: '10A 1-Way White',
        mrp: 120,
        unitPrice: 90,
        discountPercent: 25,
      },
      {
        id: 'var-2',
        sku: 'LG-675502',
        label: '16A 1-Way White',
        displayName: '16A 1-Way White',
        mrp: 200,
        unitPrice: 150,
        discountPercent: 25,
      },
    ],
    source: 'cauvery-import',
    updatedAt: new Date().toISOString(),
  };

  const sampleCable: ProductCatalogueItem = {
    id: 'cat-test-cable-1',
    category: 'Cables & Wires',
    subcategory: 'House Wires',
    manufacturer: 'Polycab',
    brand: 'Polycab FR',
    productName: 'Polycab 2.5 sq.mm FR Copper Wire',
    modelNumber: 'PC-25FR',
    sku: 'PC-25FR',
    specification: 'IS 694 1100V Flame Retardant Copper',
    rating: '1100V',
    wattageW: null,
    cableSizeSqMm: 2.5,
    dimensions: '',
    unit: 'm',
    mrp: 40,
    unitPrice: 32,
    discountPercent: 20,
    gstPercent: 18,
    mappedItemType: 'switchboard',
    source: 'cauvery-import',
    updatedAt: new Date().toISOString(),
  };

  saveCatalogueProducts([sampleProduct, sampleCable]);

  // Select second variant (16A, MRP 200, Selling 150, 25% discount, 18% GST)
  const resolvedVariant = resolveProductWithVariant(sampleProduct, 'LG-675502');
  assert.equal(resolvedVariant.unitPrice, 150);
  assert.equal(resolvedVariant.mrp, 200);
  assert.equal(resolvedVariant.discountPercent, 25);
  assert.equal(resolvedVariant.modelNumber, 'LG-675502');

  // Build project with 2 placed points using snapshotted historical price (₹150) + 1 cable route
  const base: ProjectData = structuredClone(INITIAL_PROJECTS[0]);
  const snapshotTime = '2026-01-15T10:00:00.000Z';
  const pt1: ElectricalPoint = {
    id: 'pt-hist-1',
    floor: 1,
    code: 'SW-91',
    name: `${resolvedVariant.brand} ${resolvedVariant.productName}`,
    itemType: 'switch',
    category: 'Switches',
    roomId: base.rooms[0].id,
    x: 1,
    y: 1,
    z: 1.2,
    rotation: 0,
    wattage: 0,
    voltage: 230,
    circuit: 'CKT-L1 (Lighting)',
    unit: resolvedVariant.unit,
    unitCost: resolvedVariant.unitPrice!,
    mrp: resolvedVariant.mrp,
    discountPercent: resolvedVariant.discountPercent,
    productId: resolvedVariant.id,
    manufacturer: resolvedVariant.manufacturer,
    brand: resolvedVariant.brand,
    modelNumber: resolvedVariant.modelNumber,
    specification: resolvedVariant.specification,
    gstPercent: resolvedVariant.gstPercent ?? undefined,
    variantSku: resolvedVariant.sku ?? undefined,
    priceCapturedAt: snapshotTime,
  };
  const pt2: ElectricalPoint = { ...pt1, id: 'pt-hist-2', code: 'SW-92', x: 4, y: 1 };

  let project: ProjectData = {
    ...base,
    points: [pt1, pt2],
    wires: [],
  };

  const wire = createElectricalWire({
    project,
    fromPoint: pt1,
    toPoint: pt2,
    circuit: 'CKT-L1 (Lighting)',
    category: 'phase',
    cableSizeSqMm: 2.5,
  });
  project = { ...project, wires: [wire] };
  project = assignCatalogueCableToCircuit(project, sampleCable, 'CKT-L1 (Lighting)');

  // Now simulate admin updating the catalogue prices later (₹150 -> ₹299, cable ₹32 -> ₹75)
  updateCatalogueProduct(sampleProduct.id, { unitPrice: 299, mrp: 350, discountPercent: 14.57 });
  updateCatalogueProduct(sampleCable.id, { unitPrice: 75, mrp: 90 });

  // Verify saved project BOQ preserves exact historical prices (₹150 and ₹32) and auto-populated discount & GST
  const metrics = computeProjectMetrics(project);
  const swMetricRow = metrics.boqRows.find((r) => r.productId === sampleProduct.id);
  assert.ok(swMetricRow, 'Expected catalogue switch row in computeProjectMetrics');
  assert.equal(swMetricRow.quantity, 2);
  assert.equal(swMetricRow.unit, 'Nos');
  assert.equal(swMetricRow.unitPrice, 150, 'Historical BOQ unit price must not change after catalogue edit');
  assert.equal(swMetricRow.estimatedCost, 300);
  assert.equal(swMetricRow.discountPercent, 25);
  assert.equal(swMetricRow.gstPercent, 18);
  assert.equal(swMetricRow.priceCapturedAt, snapshotTime);

  const reconciled = computeReconciledBoq(project);
  const swBoqRow = reconciled.rows.find((r) => r.model === 'LG-675502');
  assert.ok(swBoqRow, 'Expected switch row in computeReconciledBoq');
  assert.equal(swBoqRow.unitPrice, 150);
  assert.equal(swBoqRow.mrp, 200);
  assert.equal(swBoqRow.discountPercent, 25);
  assert.equal(swBoqRow.gstPercent, 18);
  assert.equal(swBoqRow.subtotal, 300);
  assert.equal(swBoqRow.gstAmount, 54);
  assert.equal(swBoqRow.total, 354);

  const cableBoqRow = reconciled.rows.find((r) => r.kind === 'cable');
  assert.ok(cableBoqRow, 'Expected cable row in computeReconciledBoq');
  assert.equal(cableBoqRow.unitPrice, 32, 'Historical cable price must be preserved');
  assert.equal(cableBoqRow.mrp, 40);
  assert.equal(cableBoqRow.discountPercent, 20);
  assert.equal(cableBoqRow.gstPercent, 18);

  // Verify Excel BOQ export includes MRP and Discount (%) columns with accurate values
  const sheets = buildExcelBoqSheets(project);
  const sheet1 = sheets[0];
  const headerRow = sheet1.rows[3];
  assert.ok(headerRow.includes('MRP (₹)'), 'Excel BOQ must include MRP column');
  assert.ok(headerRow.includes('Discount (%)'), 'Excel BOQ must include Discount % column');
  const swExcelRow = sheet1.rows.find((r) => r.includes('LG-675502'));
  assert.ok(swExcelRow, 'Expected switch row in Excel BOQ');
  assert.equal(swExcelRow[headerRow.indexOf('MRP (₹)')], 200);
  assert.equal(swExcelRow[headerRow.indexOf('Discount (%)')], 25);
  assert.equal(swExcelRow[headerRow.indexOf('Price/Unit (₹)')], 150);
});

test('hydrateCentralCatalogue gracefully ignores HTML SPA fallback from static hosts and allows subsequent hydration', async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;

  try {
    // 1. Simulate Cloudflare Worker returning index.html for /api/catalogue/central
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      if (fetchCalls === 1) {
        return new Response('<!doctype html><html><body>SPA</body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      }
      return new Response(
        JSON.stringify({
          ok: true,
          storageBackend: 'supabase',
          products: [
            {
              id: 'prod-sync-1',
              category: 'Switches',
              manufacturer: 'Legrand',
              brand: 'Legrand',
              productName: 'Legrand 10A Switch',
              modelNumber: 'LG-10A',
              specification: '10A 240V',
              rating: '10A',
              wattageW: 0,
              cableSizeSqMm: null,
              dimensions: '1M',
              unit: 'Nos',
              unitPrice: 95,
              gstPercent: 18,
              updatedAt: new Date().toISOString(),
            },
          ],
          manufacturers: [],
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }
      );
    }) as typeof fetch;

    const first = await hydrateCentralCatalogue(true);
    assert.equal(first.storageBackend, 'local-store');

    // Because first call did not lock an empty local-store state, a non-forced call still retries
    const second = await hydrateCentralCatalogue(false);
    assert.equal(second.storageBackend, 'supabase');
    assert.ok(second.products.some((p) => p.id === 'prod-sync-1'));
    assert.equal(fetchCalls, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Supabase provisioner reads additive 004 catalogue migration SQL and detects DDL automation methods', async () => {
  const sql = await readCatalogueMigrationSql();
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.catalogue_manufacturers/i);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.catalogue_products/i);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.catalogue_import_jobs/i);
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/i);
  assert.match(sql, /public\.is_approved_admin\(\)/i);

  const saved = {
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_DB_URL: process.env.SUPABASE_DB_URL,
    SUPABASE_DB_PASSWORD: process.env.SUPABASE_DB_PASSWORD,
    SUPABASE_ACCESS_TOKEN: process.env.SUPABASE_ACCESS_TOKEN,
    SUPABASE_TOKEN: process.env.SUPABASE_TOKEN,
    SUPABASE_MANAGEMENT_TOKEN: process.env.SUPABASE_MANAGEMENT_TOKEN,
    SUPABASE_MANAGEMENT_API_TOKEN: process.env.SUPABASE_MANAGEMENT_API_TOKEN,
    SUPABASE_PERSONAL_ACCESS_TOKEN: process.env.SUPABASE_PERSONAL_ACCESS_TOKEN,
    SUPABASE_PAT: process.env.SUPABASE_PAT,
    SUPABASE_API_TOKEN: process.env.SUPABASE_API_TOKEN,
    ENABLE_SUPABASE_MANAGEMENT_API_DDL: process.env.ENABLE_SUPABASE_MANAGEMENT_API_DDL,
    DATABASE_URL: process.env.DATABASE_URL,
    POSTGRES_URL: process.env.POSTGRES_URL,
    POSTGRES_URL_NON_POOLING: process.env.POSTGRES_URL_NON_POOLING,
    SUPABASE_DATABASE_URL: process.env.SUPABASE_DATABASE_URL,
    SUPABASE_POSTGRES_URL: process.env.SUPABASE_POSTGRES_URL,
    POSTGRES_PASSWORD: process.env.POSTGRES_PASSWORD,
  };

  try {
    for (const k of Object.keys(saved)) delete process.env[k];
    process.env.SUPABASE_URL = 'https://exampleproj.supabase.co';
    assert.equal(getCloudProjectEnvDiagnostics().ddlAutomationMethod, 'none');

    // Management API DDL automation must stay disabled by default even when tokens exist
    process.env.SUPABASE_ACCESS_TOKEN = 'sbp_test_token';
    process.env.SUPABASE_TOKEN = 'sbp_test_token';
    const disabledDiag = getCloudProjectEnvDiagnostics();
    assert.equal(disabledDiag.ddlAutomationMethod, 'none');
    assert.equal(disabledDiag.accessToken, '');

    // Explicit opt-in enables Management API DDL automation
    process.env.ENABLE_SUPABASE_MANAGEMENT_API_DDL = 'true';
    assert.equal(getCloudProjectEnvDiagnostics().ddlAutomationMethod, 'supabase-management-api');
    delete process.env.ENABLE_SUPABASE_MANAGEMENT_API_DDL;
    delete process.env.SUPABASE_ACCESS_TOKEN;
    delete process.env.SUPABASE_TOKEN;

    process.env.SUPABASE_DB_PASSWORD = 'test-password';
    const pwDiag = getCloudProjectEnvDiagnostics();
    assert.equal(pwDiag.ddlAutomationMethod, 'postgres-direct');
    assert.ok(pwDiag.dbUrl.includes('db.exampleproj.supabase.co:5432/postgres'));
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

// ----------------------------------------------------------------------------
// Central Supabase Catalogue Persistence, Live Realtime Sync & Employee RLS
// ----------------------------------------------------------------------------
interface MockCatalogueDbState {
  products: Array<Record<string, unknown>>;
  manufacturers: Array<Record<string, unknown>>;
  realtimeHandlers: Array<{
    channelName: string;
    table: string;
    callback: (payload: unknown) => void;
  }>;
  statusCallbacks: Array<{
    channelName: string;
    callback: (status: string) => void;
  }>;
  setAuthTokens: string[];
  channelCreateCount: number;
  productReadDelayMs: number;
}

const VALID_MANUFACTURER_SOURCES = new Set(['official-directory', 'cauvery-import', 'admin-entry']);

function createMockCatalogueSupabaseClient(
  db: MockCatalogueDbState,
  sessionRole: 'SUPER_ADMIN' | 'ADMIN' | 'EMPLOYEE',
  accessToken: string
) {
  const isApprovedAdminRole = sessionRole === 'SUPER_ADMIN' || sessionRole === 'ADMIN';
  let uuidCounter = 1000;
  const nextUuid = () => {
    uuidCounter += 1;
    return `11111111-1111-4111-8111-${String(uuidCounter).padStart(12, '0')}`;
  };

  const from = (table: string) => {
    const filters: Array<(r: Record<string, unknown>) => boolean> = [];
    let op: 'select' | 'upsert' | 'update' | 'delete' = 'select';
    let payload: unknown = null;
    let conflictCol = 'id';
    let rangeBounds: [number, number] | null = null;

    const getStore = () =>
      table === 'catalogue_products' ? db.products : db.manufacturers;

    const execute = async (mode: 'list' | 'maybeSingle' | 'single' = 'list') => {
      if (op === 'select') {
        if (table === 'catalogue_products' && db.productReadDelayMs > 0) {
          await new Promise((r) => setTimeout(r, db.productReadDelayMs));
        }
        const matched = getStore().filter((r) => filters.every((f) => f(r)));
        const sliced = rangeBounds
          ? matched.slice(rangeBounds[0], rangeBounds[1] + 1)
          : matched;
        if (mode === 'maybeSingle') return { data: sliced[0] ?? null, error: null };
        if (mode === 'single') return { data: sliced[0] ?? null, error: sliced[0] ? null : { code: 'PGRST116', message: 'No rows' } };
        return { data: sliced.map((r) => ({ ...r })), error: null };
      }

      if (op === 'upsert') {
        if (!isApprovedAdminRole) {
          return {
            data: null,
            error: {
              code: '42501',
              message: `new row violates row-level security policy for table "${table}"`,
            },
          };
        }
        const rows = Array.isArray(payload) ? payload : [payload];
        const store = getStore();
        const saved: Array<Record<string, unknown>> = [];
        for (const raw of rows as Array<Record<string, unknown>>) {
          if (table === 'catalogue_manufacturers') {
            const src = String(raw.source || '');
            if (!VALID_MANUFACTURER_SOURCES.has(src)) {
              return {
                data: null,
                error: {
                  code: '23514',
                  message: `new row for relation "catalogue_manufacturers" violates check constraint "catalogue_manufacturers_source_check" (got "${src}")`,
                },
              };
            }
          }
          const idx = store.findIndex((r) => r[conflictCol] === raw[conflictCol]);
          const nowIso = new Date().toISOString();
          if (idx >= 0) {
            const merged = { ...store[idx], ...raw, updated_at: nowIso };
            store[idx] = merged;
            saved.push({ ...merged });
          } else {
            const inserted = {
              id: raw.id || nextUuid(),
              ...raw,
              updated_at: nowIso,
            };
            store.push(inserted);
            saved.push({ ...inserted });
          }
        }
        if (mode === 'maybeSingle' || mode === 'single') {
          return { data: saved[0] ?? null, error: null };
        }
        return { data: saved, error: null };
      }

      if (op === 'update') {
        // Mirror Supabase PostgreSQL RLS: UPDATE USING (is_approved_admin()) affects 0 rows for non-admins
        if (!isApprovedAdminRole) {
          return { data: mode === 'list' ? [] : null, error: null };
        }
        const store = getStore();
        const patch = payload as Record<string, unknown>;
        const updated: Array<Record<string, unknown>> = [];
        for (let i = 0; i < store.length; i += 1) {
          if (filters.every((f) => f(store[i]))) {
            store[i] = { ...store[i], ...patch, updated_at: new Date().toISOString() };
            updated.push({ ...store[i] });
          }
        }
        if (mode === 'maybeSingle') return { data: updated[0] ?? null, error: null };
        return { data: updated, error: null };
      }

      if (op === 'delete') {
        // Mirror Supabase PostgreSQL RLS: DELETE USING (is_approved_admin()) affects 0 rows for non-admins
        if (!isApprovedAdminRole) {
          return { data: [], error: null };
        }
        const store = getStore();
        const deleted: Array<Record<string, unknown>> = [];
        const remaining: Array<Record<string, unknown>> = [];
        for (const row of store) {
          if (filters.every((f) => f(row))) {
            deleted.push({ id: row.id });
          } else {
            remaining.push(row);
          }
        }
        if (table === 'catalogue_products') db.products = remaining;
        else db.manufacturers = remaining;
        return { data: deleted, error: null };
      }

      return { data: null, error: null };
    };

    const builder: any = {
      select() {
        return builder;
      },
      upsert(rows: unknown, opts?: { onConflict?: string }) {
        op = 'upsert';
        payload = rows;
        conflictCol = opts?.onConflict || 'id';
        return builder;
      },
      update(patch: Record<string, unknown>) {
        op = 'update';
        payload = patch;
        return builder;
      },
      delete() {
        op = 'delete';
        return builder;
      },
      eq(col: string, val: unknown) {
        filters.push((r) => r[col] === val);
        return builder;
      },
      order() {
        return builder;
      },
      range(fromIdx: number, toIdx: number) {
        rangeBounds = [fromIdx, toIdx];
        return execute('list');
      },
      maybeSingle() {
        return execute('maybeSingle');
      },
      single() {
        return execute('single');
      },
      then(resolve: any, reject: any) {
        return execute('list').then(resolve, reject);
      },
    };
    return builder;
  };

  return {
    from,
    auth: {
      async getSession() {
        return { data: { session: { access_token: accessToken } }, error: null };
      },
      onAuthStateChange() {
        return { data: { subscription: { unsubscribe() {} } } };
      },
    },
    realtime: {
      setAuth(token: string) {
        db.setAuthTokens.push(token);
      },
    },
    channel(name: string) {
      db.channelCreateCount += 1;
      const ch: any = {
        name,
        on(_event: string, filter: { table: string }, callback: (payload: unknown) => void) {
          db.realtimeHandlers.push({ channelName: name, table: filter.table, callback });
          return ch;
        },
        subscribe(statusCb?: (status: string) => void) {
          if (statusCb) {
            db.statusCallbacks.push({ channelName: name, callback: statusCb });
            statusCb('SUBSCRIBED');
          }
          return ch;
        },
      };
      return ch;
    },
    removeChannel(ch: { name?: string }) {
      if (!ch?.name) return;
      db.realtimeHandlers = db.realtimeHandlers.filter((h) => h.channelName !== ch.name);
      db.statusCallbacks = db.statusCallbacks.filter((s) => s.channelName !== ch.name);
    },
  } as any;
}

test('Central Supabase catalogue pagination loads all 1,606 products, persists admin edits/CSV imports/deletes, and preserves manufacturer metadata', async () => {
  const db: MockCatalogueDbState = {
    products: [],
    manufacturers: [
      {
        id: '22222222-2222-4222-8222-000000000001',
        slug: 'legrand',
        name: 'Legrand',
        website_url: 'https://www.legrand.co.in/',
        primary_categories: ['Switches', 'MCBs'],
        notes: 'Official Legrand directory metadata',
        source: 'official-directory',
        is_active: true,
      },
    ],
    realtimeHandlers: [],
    statusCallbacks: [],
    setAuthTokens: [],
    channelCreateCount: 0,
    productReadDelayMs: 0,
  };

  // Seed 1,606 active central products to verify multi-page (>1,000) pagination
  for (let i = 1; i <= 1606; i += 1) {
    db.products.push({
      id: `33333333-3333-4333-8333-${String(i).padStart(12, '0')}`,
      source_key: `cauvery:sku-${i}`,
      source: 'cauvery-import',
      category: 'Switches',
      manufacturer_id: '22222222-2222-4222-8222-000000000001',
      manufacturer: 'Legrand',
      brand: 'Legrand',
      product_name: `Legrand Switch SKU-${i}`,
      model_number: `LG-${i}`,
      specification: '10A 240V AC',
      rating: '10A',
      wattage_w: 0,
      cable_size_sq_mm: null,
      dimensions: '1M',
      unit: 'Nos',
      mrp: 120,
      unit_price: 95,
      discount_percent: 20.83,
      gst_percent: 18,
      is_active: true,
      updated_at: '2026-01-10T00:00:00.000Z',
    });
  }

  try {
    resetCentralCatalogueStateForTests();
    const adminClient = createMockCatalogueSupabaseClient(db, 'SUPER_ADMIN', 'super-admin-jwt');
    setCatalogueSupabaseClientForTests(adminClient, true, { debounceMs: 0, reconnectBaseMs: 10 });

    const hydrated = await hydrateCentralCatalogue(true);
    assert.equal(hydrated.storageBackend, 'supabase');
    assert.equal(hydrated.products.length, 1606, 'Must paginate and load all 1,606 central products');
    // Authoritative Supabase manufacturers must NOT resurrect 13 hardcoded defaults
    assert.equal(hydrated.manufacturers.length, 1);
    assert.equal(hydrated.manufacturers[0].slug, 'legrand');
    assert.equal(hydrated.manufacturers[0].productCount, 1606);

    // 1. Admin edits an existing UUID product in-place without clobbering Legrand's manufacturer metadata/categories
    const targetId = '33333333-3333-4333-8333-000000000001';
    const editRes = await saveCentralCatalogueProduct({
      id: targetId,
      sourceKey: 'cauvery:sku-1',
      category: 'Sockets',
      manufacturer: 'Legrand',
      brand: 'Legrand',
      productName: 'Legrand Updated 16A Socket',
      modelNumber: 'LG-1-UPD',
      specification: '16A 240V AC',
      rating: '16A',
      wattageW: 0,
      cableSizeSqMm: null,
      dimensions: '2M',
      unit: 'Nos',
      mrp: 220,
      unitPrice: 180,
      discountPercent: 18.18,
      gstPercent: 18,
      source: 'cauvery-import',
    });
    assert.equal(editRes.ok, true, `Edit failed: ${editRes.error}`);
    assert.equal(db.products.length, 1606, 'In-place UUID edit must not create duplicate rows');
    assert.equal(db.products[0].product_name, 'Legrand Updated 16A Socket');
    assert.equal(db.products[0].unit_price, 180);
    // Verify Legrand manufacturer metadata was preserved and merged (not wiped)
    assert.equal(db.manufacturers[0].website_url, 'https://www.legrand.co.in/');
    assert.equal(db.manufacturers[0].notes, 'Official Legrand directory metadata');
    assert.equal(db.manufacturers[0].source, 'official-directory');
    assert.deepEqual(
      new Set(db.manufacturers[0].primary_categories as string[]),
      new Set(['Switches', 'MCBs', 'Sockets'])
    );

    // 2. Admin CSV batch import writes valid manufacturer source ('admin-entry', passing DB CHECK constraint)
    const batchRes = await saveCentralCatalogueProductsBatch([
      {
        id: 'tmp-csv-1',
        category: 'Cables & Wires',
        manufacturer: 'Polycab',
        brand: 'Polycab',
        productName: 'Polycab 4 sq.mm FRLS Wire',
        modelNumber: 'PC-4FRLS',
        specification: 'IS 694 1100V',
        rating: '1100V',
        wattageW: null,
        cableSizeSqMm: 4,
        dimensions: '90m',
        unit: 'm',
        mrp: 60,
        unitPrice: 48,
        discountPercent: 20,
        gstPercent: 18,
        source: 'csv-import',
        updatedAt: new Date().toISOString(),
      },
    ]);
    assert.equal(batchRes.ok, true, `Batch CSV import failed: ${batchRes.error}`);
    assert.equal(batchRes.savedCount, 1);
    assert.equal(db.products.length, 1607);
    const polycabMfr = db.manufacturers.find((m) => m.slug === 'polycab');
    assert.ok(polycabMfr, 'Imported manufacturer must be persisted in catalogue_manufacturers');
    assert.equal(polycabMfr?.source, 'admin-entry');

    // 3. Admin deletes product centrally and removes manufacturer centrally
    const delRes = await removeCentralCatalogueProduct(targetId);
    assert.equal(delRes.ok, true);
    assert.equal(db.products.length, 1606);
    assert.equal(loadCatalogueProducts().some((p) => p.id === targetId), false);

    const newMfrRes = await saveCentralManufacturer({
      name: 'Temporary Brand',
      websiteUrl: 'https://example.com/',
      primaryCategories: ['Fans'],
      notes: 'Temp',
      source: 'admin-entry',
    });
    assert.equal(newMfrRes.ok, true);
    assert.ok(db.manufacturers.some((m) => m.slug === 'temporary-brand'));

    const delMfrRes = await removeCentralManufacturer('temporary-brand');
    assert.equal(delMfrRes.ok, true);
    assert.equal(db.manufacturers.some((m) => m.slug === 'temporary-brand'), false);
    assert.equal(loadCatalogueManufacturers().some((m) => m.slug === 'temporary-brand'), false);
  } finally {
    setCatalogueSupabaseClientForTests(undefined, undefined);
    resetCentralCatalogueStateForTests();
  }
});

test('Catalogue Realtime sync updates subscribed studio sessions without manual reload and recovers after CHANNEL_ERROR', async () => {
  const db: MockCatalogueDbState = {
    products: [
      {
        id: '44444444-4444-4444-8444-000000000001',
        source_key: 'admin:prod-initial',
        source: 'admin-entry',
        category: 'LED Panels',
        manufacturer_id: '22222222-2222-4222-8222-000000000009',
        manufacturer: 'Philips / Signify',
        brand: 'Philips',
        product_name: 'Philips 18W LED Panel',
        model_number: 'PH-18W',
        specification: '18W 6500K',
        rating: '18W',
        wattage_w: 18,
        cable_size_sq_mm: null,
        dimensions: '225mm',
        unit: 'Nos',
        mrp: 650,
        unit_price: 520,
        discount_percent: 20,
        gst_percent: 18,
        is_active: true,
        updated_at: '2026-01-10T00:00:00.000Z',
      },
    ],
    manufacturers: [
      {
        id: '22222222-2222-4222-8222-000000000009',
        slug: 'philips-signify',
        name: 'Philips / Signify',
        website_url: 'https://www.lighting.philips.co.in/',
        primary_categories: ['LED Panels'],
        notes: 'Lighting',
        source: 'official-directory',
        is_active: true,
      },
    ],
    realtimeHandlers: [],
    statusCallbacks: [],
    setAuthTokens: [],
    channelCreateCount: 0,
    productReadDelayMs: 0,
  };

  try {
    resetCentralCatalogueStateForTests();
    const employeeClient = createMockCatalogueSupabaseClient(db, 'EMPLOYEE', 'employee-jwt-session');
    setCatalogueSupabaseClientForTests(employeeClient, true, { debounceMs: 0, reconnectBaseMs: 15 });

    let studioNotificationCount = 0;
    const unsubscribe = subscribeCentralCatalogue(() => {
      studioNotificationCount += 1;
    });

    await hydrateCentralCatalogue(true);
    assert.ok(db.setAuthTokens.includes('employee-jwt-session'), 'Realtime auth JWT must be set before subscribing');
    assert.equal(loadCatalogueProducts()[0].unitPrice, 520);
    const notifBeforeRealtime = studioNotificationCount;

    // Simulate another admin session updating the product in central PostgreSQL and Realtime firing postgres_changes
    db.products[0] = {
      ...db.products[0],
      product_name: 'Philips 18W Pro LED Panel',
      unit_price: 590,
      updated_at: '2026-01-11T00:00:00.000Z',
    };
    const prodHandler = db.realtimeHandlers.find((h) => h.table === 'catalogue_products');
    assert.ok(prodHandler, 'Expected active postgres_changes subscription on catalogue_products');
    prodHandler.callback({ eventType: 'UPDATE', table: 'catalogue_products' });

    // Wait a tick for async rehydration
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(studioNotificationCount > notifBeforeRealtime, 'Subscribed UI listeners must be notified automatically');
    assert.equal(loadCatalogueProducts()[0].productName, 'Philips 18W Pro LED Panel');
    assert.equal(loadCatalogueProducts()[0].unitPrice, 590);

    // Simulate Realtime disconnect (CHANNEL_ERROR) while another admin adds a new product
    const channelsBeforeDrop = db.channelCreateCount;
    db.products.push({
      id: '44444444-4444-4444-8444-000000000002',
      source_key: 'admin:prod-after-drop',
      source: 'admin-entry',
      category: 'Fans',
      manufacturer_id: null,
      manufacturer: 'Crompton',
      brand: 'Crompton',
      product_name: 'Crompton BLDC Ceiling Fan',
      model_number: 'CR-BLDC',
      specification: '28W BLDC',
      rating: '28W',
      wattage_w: 28,
      cable_size_sq_mm: null,
      dimensions: '1200mm',
      unit: 'Nos',
      mrp: 3500,
      unit_price: 2990,
      discount_percent: 14.57,
      gst_percent: 18,
      is_active: true,
      updated_at: '2026-01-12T00:00:00.000Z',
    });

    const activeStatusCb = db.statusCallbacks[db.statusCallbacks.length - 1];
    assert.ok(activeStatusCb, 'Expected status callback on Realtime channel');
    activeStatusCb.callback('CHANNEL_ERROR');

    // Wait for backoff reconnect + automatic post-reconnect rehydration
    await new Promise((r) => setTimeout(r, 60));
    assert.ok(
      db.channelCreateCount > channelsBeforeDrop,
      'Realtime must automatically re-subscribe after CHANNEL_ERROR'
    );
    assert.equal(
      loadCatalogueProducts().length,
      2,
      'Reconnected Realtime session must automatically rehydrate missed changes'
    );
    assert.ok(loadCatalogueProducts().some((p) => p.modelNumber === 'CR-BLDC'));
    unsubscribe();
  } finally {
    setCatalogueSupabaseClientForTests(undefined, undefined);
    resetCentralCatalogueStateForTests();
  }
});

test('Employee accounts can read the central catalogue but fail closed on every write/import/delete attempt under RLS', async () => {
  const existingId = '55555555-5555-4555-8555-000000000001';
  const db: MockCatalogueDbState = {
    products: [
      {
        id: existingId,
        source_key: 'cauvery:emp-readonly-test',
        source: 'cauvery-import',
        category: 'MCBs',
        manufacturer_id: '22222222-2222-4222-8222-000000000010',
        manufacturer: 'Schneider Electric',
        brand: 'Schneider Electric',
        product_name: 'Schneider Acti9 16A MCB',
        model_number: 'A9N16A',
        specification: '16A C-Curve 10kA',
        rating: '16A',
        wattage_w: 0,
        cable_size_sq_mm: null,
        dimensions: '1M',
        unit: 'Nos',
        mrp: 340,
        unit_price: 270,
        discount_percent: 20.59,
        gst_percent: 18,
        is_active: true,
        updated_at: '2026-01-10T00:00:00.000Z',
      },
    ],
    manufacturers: [
      {
        id: '22222222-2222-4222-8222-000000000010',
        slug: 'schneider-electric',
        name: 'Schneider Electric',
        website_url: 'https://www.se.com/in/en/',
        primary_categories: ['MCBs'],
        notes: 'Acti9',
        source: 'official-directory',
        is_active: true,
      },
    ],
    realtimeHandlers: [],
    statusCallbacks: [],
    setAuthTokens: [],
    channelCreateCount: 0,
    productReadDelayMs: 0,
  };

  try {
    resetCentralCatalogueStateForTests();
    const employeeClient = createMockCatalogueSupabaseClient(db, 'EMPLOYEE', 'employee-jwt');
    setCatalogueSupabaseClientForTests(employeeClient, true, { debounceMs: 0, reconnectBaseMs: 10 });

    // Employee CAN read central catalogue
    const hydrated = await hydrateCentralCatalogue(true);
    assert.equal(hydrated.storageBackend, 'supabase');
    assert.equal(hydrated.products.length, 1);

    // 1. Employee CANNOT add a product
    const addAttempt = await saveCentralCatalogueProduct({
      category: 'MCBs',
      manufacturer: 'Schneider Electric',
      brand: 'Schneider Electric',
      productName: 'Unauthorized Employee Product',
      modelNumber: 'UNAUTH-1',
      specification: 'N/A',
      rating: '10A',
      wattageW: 0,
      cableSizeSqMm: null,
      dimensions: '1M',
      unit: 'Nos',
      mrp: 100,
      unitPrice: 80,
      discountPercent: 20,
      gstPercent: 18,
      source: 'admin-entry',
    });
    assert.equal(addAttempt.ok, false);
    assert.match(addAttempt.error ?? '', /forbidden/i);

    // 2. Employee CANNOT edit an existing UUID product
    const editAttempt = await saveCentralCatalogueProduct({
      id: existingId,
      sourceKey: 'cauvery:emp-readonly-test',
      category: 'MCBs',
      manufacturer: 'Schneider Electric',
      brand: 'Schneider Electric',
      productName: 'Tampered MCB',
      modelNumber: 'A9N16A',
      specification: 'Tampered',
      rating: '16A',
      wattageW: 0,
      cableSizeSqMm: null,
      dimensions: '1M',
      unit: 'Nos',
      mrp: 1,
      unitPrice: 1,
      discountPercent: 0,
      gstPercent: 18,
      source: 'cauvery-import',
    });
    assert.equal(editAttempt.ok, false);
    assert.match(editAttempt.error ?? '', /forbidden/i);

    // 3. Employee CANNOT batch CSV import
    const batchAttempt = await saveCentralCatalogueProductsBatch([
      {
        id: 'tmp-emp-csv',
        category: 'MCBs',
        manufacturer: 'Schneider Electric',
        brand: 'Schneider Electric',
        productName: 'Unauthorized CSV Row',
        modelNumber: 'CSV-1',
        specification: '',
        rating: '10A',
        wattageW: 0,
        cableSizeSqMm: null,
        dimensions: '',
        unit: 'Nos',
        mrp: 100,
        unitPrice: 90,
        gstPercent: 18,
        source: 'csv-import',
        updatedAt: new Date().toISOString(),
      },
    ]);
    assert.equal(batchAttempt.ok, false);
    assert.equal(batchAttempt.savedCount, 0);
    assert.match(batchAttempt.error ?? '', /forbidden/i);

    // 4. Employee CANNOT delete a product
    const deleteAttempt = await removeCentralCatalogueProduct(existingId);
    assert.equal(deleteAttempt.ok, false);
    assert.match(deleteAttempt.error ?? '', /forbidden/i);

    // 5. Employee CANNOT save or delete a manufacturer
    const saveMfrAttempt = await saveCentralManufacturer({
      name: 'Unauthorized Brand',
      websiteUrl: 'https://example.com',
      primaryCategories: ['MCBs'],
      notes: '',
      source: 'admin-entry',
    });
    assert.equal(saveMfrAttempt.ok, false);
    assert.match(saveMfrAttempt.error ?? '', /forbidden/i);

    const delMfrAttempt = await removeCentralManufacturer('schneider-electric');
    assert.equal(delMfrAttempt.ok, false);
    assert.match(delMfrAttempt.error ?? '', /forbidden/i);

    // Central DB and cached catalogue remain completely unchanged
    assert.equal(db.products.length, 1);
    assert.equal(db.products[0].product_name, 'Schneider Acti9 16A MCB');
    assert.equal(db.products[0].unit_price, 270);
    assert.equal(db.manufacturers.length, 1);
    assert.equal(loadCatalogueProducts().length, 1);
  } finally {
    setCatalogueSupabaseClientForTests(undefined, undefined);
    resetCentralCatalogueStateForTests();
  }
});
