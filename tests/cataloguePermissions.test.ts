import test from 'node:test';
import assert from 'node:assert/strict';
import {
  verifyCatalogueRequestWithClient,
  type CatalogueAuthClientLike,
} from '../src/server/cataloguePermissions';
import {
  clearCentralCatalogueCache,
  fetchCauveryImportStatus,
  hydrateCentralCatalogue,
  importCentralCatalogueProducts,
  loadCatalogueManufacturers,
  loadCatalogueProducts,
  pauseCauveryImport,
  removeCentralCatalogueProduct,
  removeCentralManufacturer,
  saveCentralCatalogueProduct,
  saveCentralManufacturer,
  triggerCauveryImport,
  uploadCatalogueProductImage,
  type CatalogueSupabaseClientLike,
} from '../src/services/productCatalogueStorage';
import type { EmployeeRole, AccountStatus } from '../src/types/auth';
import type { ProductCatalogueItem } from '../src/types/catalogue';

interface SimulatedPersona {
  token: string | null;
  userId: string | null;
  role: EmployeeRole | null;
  accountStatus: AccountStatus | null;
}

const PERSONAS: Record<string, SimulatedPersona> = {
  superAdmin: {
    token: 'tok-super-admin',
    userId: '94fd4f13-09e4-4fa4-a83f-4900649b1ffc',
    role: 'SUPER_ADMIN',
    accountStatus: 'APPROVED',
  },
  admin: {
    token: 'tok-admin',
    userId: '10000000-0000-4000-8000-000000000002',
    role: 'ADMIN',
    accountStatus: 'APPROVED',
  },
  employee: {
    token: 'tok-employee',
    userId: '10000000-0000-4000-8000-000000000003',
    role: 'EMPLOYEE',
    accountStatus: 'APPROVED',
  },
  pendingEmployee: {
    token: 'tok-pending',
    userId: '10000000-0000-4000-8000-000000000004',
    role: 'EMPLOYEE',
    accountStatus: 'PENDING',
  },
  rejectedEmployee: {
    token: 'tok-rejected',
    userId: '10000000-0000-4000-8000-000000000005',
    role: 'EMPLOYEE',
    accountStatus: 'REJECTED',
  },
  suspendedAdmin: {
    token: 'tok-suspended',
    userId: '10000000-0000-4000-8000-000000000006',
    role: 'ADMIN',
    accountStatus: 'SUSPENDED',
  },
  missingProfile: {
    token: 'tok-no-profile',
    userId: '10000000-0000-4000-8000-000000000007',
    role: null,
    accountStatus: null,
  },
  unauthenticated: {
    token: null,
    userId: null,
    role: null,
    accountStatus: null,
  },
};

function createMockAuthServerClient(
  profilesByUserId: Map<string, { auth_user_id: string; role: EmployeeRole; account_status: AccountStatus }>,
  tokensToUserId: Map<string, string>
): CatalogueAuthClientLike {
  return {
    auth: {
      async getUser(token: string) {
        const uid = tokensToUserId.get(token);
        if (!uid) {
          return { data: { user: null }, error: { message: 'Invalid JWT' } };
        }
        return { data: { user: { id: uid } }, error: null };
      },
    },
    from(table: string) {
      assert.equal(table, 'employee_profiles');
      return {
        select() {
          return {
            eq(_col: string, val: string) {
              return {
                async maybeSingle() {
                  const row = profilesByUserId.get(val) ?? null;
                  return { data: row, error: null };
                },
              };
            },
          };
        },
      };
    },
  };
}

/**
 * Simulates Supabase PostgreSQL + Storage RLS policies enforced by Migrations 004 & 007:
 * - SELECT catalogue_products / catalogue_manufacturers: approved EMPLOYEE, ADMIN, SUPER_ADMIN.
 * - INSERT / UPDATE / DELETE catalogue_products / catalogue_manufacturers & Storage upload:
 *   approved ADMIN and SUPER_ADMIN only.
 * - DELETE under RLS for non-admins optionally simulates PostgREST's silent 0-row return.
 */
function createRlsSimulatedSupabaseClient(
  persona: SimulatedPersona,
  state: {
    products: Array<Record<string, unknown>>;
    manufacturers: Array<Record<string, unknown>>;
  },
  options?: { silentZeroRowDeleteForNonAdmin?: boolean }
): CatalogueSupabaseClientLike {
  const isApprovedUser =
    Boolean(persona.token && persona.userId) &&
    persona.accountStatus === 'APPROVED' &&
    (persona.role === 'SUPER_ADMIN' || persona.role === 'ADMIN' || persona.role === 'EMPLOYEE');

  const isApprovedAdmin =
    Boolean(persona.token && persona.userId) &&
    persona.accountStatus === 'APPROVED' &&
    (persona.role === 'SUPER_ADMIN' || persona.role === 'ADMIN');

  const rlsError = {
    code: '42501',
    message: 'new row violates row-level security policy for table',
  };

  return {
    auth: {
      async getSession() {
        if (!persona.token || !persona.userId) {
          return { data: { session: null }, error: null };
        }
        return {
          data: {
            session: {
              access_token: persona.token,
              user: { id: persona.userId },
            },
          },
          error: null,
        };
      },
    },
    from(table: string) {
      return {
        select() {
          const query = {
            eq() {
              return query;
            },
            order() {
              return query;
            },
            async range(fromIdx: number, toIdx: number) {
              if (!isApprovedUser) {
                return { data: null, error: rlsError };
              }
              const list = table === 'catalogue_products' ? state.products : state.manufacturers;
              return { data: list.slice(fromIdx, toIdx + 1), error: null };
            },
          };
          return query;
        },
        upsert(payload: Record<string, unknown> | Array<Record<string, unknown>>) {
          const rows = Array.isArray(payload) ? payload : [payload];
          const applyUpsert = () => {
            if (!isApprovedAdmin) {
              return { saved: null, error: rlsError };
            }
            const list = table === 'catalogue_products' ? state.products : state.manufacturers;
            const keyField = table === 'catalogue_products' ? 'source_key' : 'slug';
            const savedRows: Array<Record<string, unknown>> = [];
            for (const row of rows) {
              const keyVal = String(row[keyField] ?? '');
              const idx = list.findIndex((r) => String(r[keyField] ?? '') === keyVal);
              const persisted: Record<string, unknown> = {
                id: idx >= 0 ? list[idx].id : `${table}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                updated_at: new Date().toISOString(),
                ...row,
              };
              if (idx >= 0) {
                list[idx] = persisted;
              } else {
                list.unshift(persisted);
              }
              savedRows.push(persisted);
            }
            return { saved: savedRows, error: null };
          };

          return {
            select() {
              const res = applyUpsert();
              const promise = Promise.resolve({ data: res.saved, error: res.error });
              return Object.assign(promise, {
                async single() {
                  if (res.error || !res.saved?.[0]) {
                    return { data: null, error: res.error ?? { message: 'Not found' } };
                  }
                  return { data: res.saved[0], error: null };
                },
                async maybeSingle() {
                  if (res.error) {
                    return { data: null, error: res.error };
                  }
                  return { data: res.saved?.[0] ?? null, error: null };
                },
              });
            },
          };
        },
        delete() {
          return {
            eq(col: string, val: string) {
              return {
                async select() {
                  if (!isApprovedAdmin) {
                    if (options?.silentZeroRowDeleteForNonAdmin) {
                      return { data: [], error: null };
                    }
                    return { data: null, error: rlsError };
                  }
                  const list = table === 'catalogue_products' ? state.products : state.manufacturers;
                  const idx = list.findIndex((r) => String(r[col] ?? '') === val);
                  if (idx < 0) {
                    return { data: [], error: null };
                  }
                  const [removed] = list.splice(idx, 1);
                  return { data: [removed], error: null };
                },
              };
            },
          };
        },
      };
    },
    storage: {
      from(bucket: string) {
        assert.equal(bucket, 'catalogue-images');
        return {
          async upload(objectPath: string) {
            if (!isApprovedAdmin) {
              return {
                data: null,
                error: { statusCode: 403, message: 'new row violates row-level security policy' },
              };
            }
            return { data: { path: objectPath }, error: null };
          },
          getPublicUrl(objectPath: string) {
            return {
              data: {
                publicUrl: `https://exampleproj.supabase.co/storage/v1/object/public/catalogue-images/${objectPath}`,
              },
            };
          },
        };
      },
    },
  };
}

function createSampleProduct(overrides?: Partial<ProductCatalogueItem>): ProductCatalogueItem {
  return {
    id: 'prod-perm-1',
    sourceKey: 'admin:prod-perm-1',
    category: 'Switches',
    subcategory: 'Modular Switches',
    manufacturer: 'Legrand',
    brand: 'Legrand Mylinc',
    productName: 'Legrand Mylinc 10A Switch',
    modelNumber: 'LG-10A',
    specification: '10A 240V AC 1-Module',
    rating: '10A 240V',
    wattageW: 0,
    cableSizeSqMm: null,
    dimensions: '1M',
    unit: 'Nos',
    mrp: 120,
    unitPrice: 95,
    discountPercent: 20.83,
    gstPercent: 18,
    source: 'admin-entry',
    isActive: true,
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

function createSeededDbState() {
  return {
    products: [
      {
        id: 'db-prod-1',
        source_key: 'admin:db-prod-1',
        source: 'admin-entry',
        category: 'Switches',
        subcategory: 'Modular Switches',
        manufacturer: 'Legrand',
        brand: 'Legrand Mylinc',
        product_name: 'Legrand Mylinc 10A Switch',
        model_number: 'LG-10A',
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
        updated_at: '2026-06-01T00:00:00.000Z',
      },
    ] as Array<Record<string, unknown>>,
    manufacturers: [
      {
        id: 'db-mfr-1',
        slug: 'legrand',
        name: 'Legrand',
        website_url: 'https://www.legrand.co.in/',
        primary_categories: ['Switches'],
        notes: 'Modular switches',
        source: 'official-directory',
        is_active: true,
      },
    ] as Array<Record<string, unknown>>,
  };
}

test('Server permission matrix: SUPER_ADMIN, ADMIN, EMPLOYEE, unauthenticated, unapproved, and spoofed role headers', async () => {
  const profilesByUserId = new Map<
    string,
    { auth_user_id: string; role: EmployeeRole; account_status: AccountStatus }
  >();
  const tokensToUserId = new Map<string, string>();

  for (const p of Object.values(PERSONAS)) {
    if (p.token && p.userId) {
      tokensToUserId.set(p.token, p.userId);
      if (p.role && p.accountStatus) {
        profilesByUserId.set(p.userId, {
          auth_user_id: p.userId,
          role: p.role,
          account_status: p.accountStatus,
        });
      }
    }
  }

  const sb = createMockAuthServerClient(profilesByUserId, tokensToUserId);

  // 1. SUPER_ADMIN -> full read & write
  const superRead = await verifyCatalogueRequestWithClient(
    { headers: { authorization: `Bearer ${PERSONAS.superAdmin.token}` } },
    sb,
    'approved_user'
  );
  assert.equal(superRead.ok, true);
  assert.equal(superRead.role, 'SUPER_ADMIN');
  assert.equal(superRead.isSuperAdmin, true);

  const superWrite = await verifyCatalogueRequestWithClient(
    { headers: { authorization: `Bearer ${PERSONAS.superAdmin.token}` } },
    sb,
    'approved_admin'
  );
  assert.equal(superWrite.ok, true);
  assert.equal(superWrite.role, 'SUPER_ADMIN');

  // 2. ADMIN -> full read & write
  const adminRead = await verifyCatalogueRequestWithClient(
    { headers: { authorization: `Bearer ${PERSONAS.admin.token}` } },
    sb,
    'approved_user'
  );
  assert.equal(adminRead.ok, true);
  assert.equal(adminRead.role, 'ADMIN');

  const adminWrite = await verifyCatalogueRequestWithClient(
    { headers: { authorization: `Bearer ${PERSONAS.admin.token}` } },
    sb,
    'approved_admin'
  );
  assert.equal(adminWrite.ok, true);
  assert.equal(adminWrite.role, 'ADMIN');

  // 3. EMPLOYEE -> read-only; write rejected EVEN WITH spoofed X-BlueSpace-Role header
  const empRead = await verifyCatalogueRequestWithClient(
    { headers: { authorization: `Bearer ${PERSONAS.employee.token}` } },
    sb,
    'approved_user'
  );
  assert.equal(empRead.ok, true);
  assert.equal(empRead.role, 'EMPLOYEE');
  assert.equal(empRead.isAdmin, false);

  const empWriteSpoofed = await verifyCatalogueRequestWithClient(
    {
      headers: {
        authorization: `Bearer ${PERSONAS.employee.token}`,
        'x-bluespace-role': 'SUPER_ADMIN',
      },
    },
    sb,
    'approved_admin'
  );
  assert.equal(empWriteSpoofed.ok, false);
  assert.equal(empWriteSpoofed.status, 403);

  // 4. Unauthenticated visitor -> blocked from BOTH read & write even with spoofed role header
  const anonRead = await verifyCatalogueRequestWithClient(
    { headers: { 'x-bluespace-role': 'ADMIN' } },
    sb,
    'approved_user'
  );
  assert.equal(anonRead.ok, false);
  assert.equal(anonRead.status, 401);

  const anonWrite = await verifyCatalogueRequestWithClient(
    { headers: { 'x-bluespace-role': 'SUPER_ADMIN' } },
    sb,
    'approved_admin'
  );
  assert.equal(anonWrite.ok, false);
  assert.equal(anonWrite.status, 401);

  // 5. Invalid/expired token -> 401
  const badTokenRead = await verifyCatalogueRequestWithClient(
    { headers: { authorization: 'Bearer expired-token' } },
    sb,
    'approved_user'
  );
  assert.equal(badTokenRead.ok, false);
  assert.equal(badTokenRead.status, 401);

  // 6. Unapproved (PENDING, REJECTED, SUSPENDED) & missing profile -> 403 on read & write
  for (const key of ['pendingEmployee', 'rejectedEmployee', 'suspendedAdmin', 'missingProfile'] as const) {
    const p = PERSONAS[key];
    const readRes = await verifyCatalogueRequestWithClient(
      { headers: { authorization: `Bearer ${p.token}` } },
      sb,
      'approved_user'
    );
    assert.equal(readRes.ok, false, `Expected ${key} to be denied read`);
    assert.equal(readRes.status, 403);

    const writeRes = await verifyCatalogueRequestWithClient(
      { headers: { authorization: `Bearer ${p.token}` } },
      sb,
      'approved_admin'
    );
    assert.equal(writeRes.ok, false, `Expected ${key} to be denied write`);
    assert.equal(writeRes.status, 403);
  }

  // 7. Live role change (EMPLOYEE -> ADMIN -> EMPLOYEE) takes effect immediately from employee_profiles
  profilesByUserId.set(PERSONAS.employee.userId!, {
    auth_user_id: PERSONAS.employee.userId!,
    role: 'ADMIN',
    account_status: 'APPROVED',
  });
  const promotedWrite = await verifyCatalogueRequestWithClient(
    { headers: { authorization: `Bearer ${PERSONAS.employee.token}` } },
    sb,
    'approved_admin'
  );
  assert.equal(promotedWrite.ok, true);
  assert.equal(promotedWrite.role, 'ADMIN');

  profilesByUserId.set(PERSONAS.employee.userId!, {
    auth_user_id: PERSONAS.employee.userId!,
    role: 'EMPLOYEE',
    account_status: 'APPROVED',
  });
  const demotedWrite = await verifyCatalogueRequestWithClient(
    { headers: { authorization: `Bearer ${PERSONAS.employee.token}` } },
    sb,
    'approved_admin'
  );
  assert.equal(demotedWrite.ok, false);
  assert.equal(demotedWrite.status, 403);
});

test('Client catalogue CRUD & import under Supabase RLS: SUPER_ADMIN and ADMIN have full read/write/delete', async () => {
  for (const personaKey of ['superAdmin', 'admin'] as const) {
    clearCentralCatalogueCache();
    const dbState = createSeededDbState();
    const client = createRlsSimulatedSupabaseClient(PERSONAS[personaKey], dbState);
    const opts = { client, supabaseConfigured: true };

    // Read
    const hydrated = await hydrateCentralCatalogue(true, opts);
    assert.equal(hydrated.error, undefined);
    assert.equal(hydrated.storageBackend, 'supabase');
    assert.equal(hydrated.products.length, 1);

    // Add product
    const added = await saveCentralCatalogueProduct(
      {
        category: 'MCBs',
        manufacturer: 'Schneider Electric',
        brand: 'Acti9',
        productName: 'Acti9 16A C-Curve SP MCB',
        modelNumber: 'A9N1P16C',
        specification: '16A 10kA SP',
        rating: '16A',
        wattageW: null,
        cableSizeSqMm: null,
        dimensions: '1M',
        unit: 'Nos',
        mrp: 320,
        unitPrice: 245,
        discountPercent: 23.44,
        gstPercent: 18,
        source: 'admin-entry',
      },
      opts
    );
    assert.equal(added.ok, true, `${personaKey} should be allowed to add product`);
    assert.ok(added.product?.id);
    assert.equal(dbState.products.length, 2);

    // Edit product
    const edited = await saveCentralCatalogueProduct(
      {
        ...added.product!,
        unitPrice: 260,
      },
      opts
    );
    assert.equal(edited.ok, true, `${personaKey} should be allowed to edit product`);
    assert.equal(edited.product?.unitPrice, 260);

    // Delete product
    const deleted = await removeCentralCatalogueProduct(added.product!.id, opts);
    assert.equal(deleted.ok, true, `${personaKey} should be allowed to delete product`);
    assert.equal(dbState.products.length, 1);

    // Manufacturer add & delete
    const savedMfr = await saveCentralManufacturer(
      {
        slug: 'havells-test',
        name: 'Havells Test',
        websiteUrl: 'https://havells.com/',
        notes: 'Test manufacturer',
        primaryCategories: ['Switches'],
        source: 'admin-entry',
      },
      opts
    );
    assert.equal(savedMfr.ok, true, `${personaKey} should be allowed to save manufacturer`);
    assert.ok(dbState.manufacturers.some((m) => m.slug === 'havells-test'));

    const deletedMfr = await removeCentralManufacturer('havells-test', opts);
    assert.equal(deletedMfr.ok, true, `${personaKey} should be allowed to delete manufacturer`);
    assert.ok(!dbState.manufacturers.some((m) => m.slug === 'havells-test'));

    // Spreadsheet batch import
    const imported = await importCentralCatalogueProducts(
      [createSampleProduct({ id: 'csv-1', sourceKey: 'csv:test-1', productName: 'Imported Switch' })],
      opts
    );
    assert.equal(imported.ok, true, `${personaKey} should be allowed to import products`);
    assert.equal(imported.importedCount, 1);

    // Image upload
    const fakeFile = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], 'switch.jpg', {
      type: 'image/jpeg',
    });
    const uploaded = await uploadCatalogueProductImage(fakeFile, opts);
    assert.equal(uploaded.ok, true, `${personaKey} should be allowed to upload product image`);
    assert.ok(uploaded.publicUrl?.includes('/catalogue-images/'));
  }
});

test('Client catalogue CRUD & import under Supabase RLS: EMPLOYEE is strictly read-only with zero fake localStorage writes', async () => {
  clearCentralCatalogueCache();
  const dbState = createSeededDbState();
  const client = createRlsSimulatedSupabaseClient(PERSONAS.employee, dbState, {
    silentZeroRowDeleteForNonAdmin: true,
  });
  const opts = { client, supabaseConfigured: true };

  // Read succeeds
  const hydrated = await hydrateCentralCatalogue(true, opts);
  assert.equal(hydrated.error, undefined);
  assert.equal(hydrated.products.length, 1);
  assert.ok(hydrated.manufacturers.some((m) => m.slug === 'legrand'));

  // Add blocked
  const addRes = await saveCentralCatalogueProduct(
    {
      category: 'Switches',
      manufacturer: 'Legrand',
      brand: 'Legrand',
      productName: 'Unauthorized Switch',
      modelNumber: 'UNAUTH-1',
      specification: '',
      rating: '',
      wattageW: null,
      cableSizeSqMm: null,
      dimensions: '',
      unit: 'Nos',
      unitPrice: 100,
      gstPercent: 18,
      source: 'admin-entry',
    },
    opts
  );
  assert.equal(addRes.ok, false);
  assert.match(addRes.error ?? '', /Permission denied/i);
  assert.equal(loadCatalogueProducts().length, 1, 'Failed write must not add item to client cache');
  assert.equal(dbState.products.length, 1);

  // Delete blocked even when PostgREST returns 0 rows without error under RLS
  const delRes = await removeCentralCatalogueProduct('db-prod-1', opts);
  assert.equal(delRes.ok, false);
  assert.match(delRes.error ?? '', /Permission denied/i);
  assert.equal(loadCatalogueProducts().length, 1, 'Failed delete must not remove item from client cache');
  assert.equal(dbState.products.length, 1);

  // Manufacturer save & delete blocked
  const mfrSave = await saveCentralManufacturer(
    {
      slug: 'unauth-mfr',
      name: 'Unauth Mfr',
      websiteUrl: 'https://example.com/',
      notes: '',
      primaryCategories: ['Switches'],
      source: 'admin-entry',
    },
    opts
  );
  assert.equal(mfrSave.ok, false);
  assert.match(mfrSave.error ?? '', /Permission denied/i);

  const mfrDel = await removeCentralManufacturer('legrand', opts);
  assert.equal(mfrDel.ok, false);
  assert.match(mfrDel.error ?? '', /Permission denied/i);
  assert.ok(loadCatalogueManufacturers().some((m) => m.slug === 'legrand'));

  // Batch spreadsheet import blocked
  const importRes = await importCentralCatalogueProducts(
    [createSampleProduct({ id: 'csv-unauth', productName: 'Blocked CSV Row' })],
    opts
  );
  assert.equal(importRes.ok, false);
  assert.equal(importRes.importedCount, 0);
  assert.match(importRes.error ?? '', /Permission denied/i);
  assert.equal(loadCatalogueProducts().length, 1);

  // Image upload blocked
  const fakeFile = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], 'switch.jpg', {
    type: 'image/jpeg',
  });
  const imgRes = await uploadCatalogueProductImage(fakeFile, opts);
  assert.equal(imgRes.ok, false);
  assert.match(imgRes.error ?? '', /Permission denied/i);
});

test('Unauthenticated user receives zero protected catalogue access on reads and writes', async () => {
  clearCentralCatalogueCache();
  const dbState = createSeededDbState();
  const client = createRlsSimulatedSupabaseClient(PERSONAS.unauthenticated, dbState);
  const opts = { client, supabaseConfigured: true };

  const hydrated = await hydrateCentralCatalogue(true, opts);
  assert.equal(hydrated.products.length, 0);
  assert.equal(hydrated.manufacturers.length, 0);
  assert.match(hydrated.error ?? '', /Sign in/i);

  const addRes = await saveCentralCatalogueProduct(
    {
      category: 'Switches',
      manufacturer: 'Legrand',
      brand: 'Legrand',
      productName: 'Anon Switch',
      modelNumber: 'ANON-1',
      specification: '',
      rating: '',
      wattageW: null,
      cableSizeSqMm: null,
      dimensions: '',
      unit: 'Nos',
      unitPrice: 50,
      gstPercent: 18,
      source: 'admin-entry',
    },
    opts
  );
  assert.equal(addRes.ok, false);
  assert.match(addRes.error ?? '', /Sign in/i);
  assert.equal(loadCatalogueProducts().length, 0);

  const delRes = await removeCentralCatalogueProduct('db-prod-1', opts);
  assert.equal(delRes.ok, false);
  assert.match(delRes.error ?? '', /Sign in/i);
});

test('Catalogue HTTP requests never send legacy X-BlueSpace-Role headers and never fake success on failed API writes', async () => {
  clearCentralCatalogueCache();
  const originalFetch = globalThis.fetch;
  const seenHeaders: Array<Record<string, string>> = [];

  try {
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const hdrs: Record<string, string> = {};
      if (init?.headers && typeof init.headers === 'object' && !(init.headers instanceof Headers)) {
        for (const [k, v] of Object.entries(init.headers as Record<string, string>)) {
          hdrs[k.toLowerCase()] = String(v);
        }
      }
      seenHeaders.push(hdrs);
      return new Response(
        JSON.stringify({ ok: false, error: 'Forbidden: Approved Administrator or Super Admin privileges are required.' }),
        {
          status: 403,
          headers: { 'content-type': 'application/json' },
        }
      );
    }) as typeof fetch;

    const apiOpts = { client: null, supabaseConfigured: false };

    const readRes = await hydrateCentralCatalogue(true, apiOpts);
    assert.equal(readRes.products.length, 0);
    assert.match(readRes.error ?? '', /Forbidden/i);

    const saveRes = await saveCentralCatalogueProduct(
      {
        category: 'Switches',
        manufacturer: 'Legrand',
        brand: 'Legrand',
        productName: 'Must Not Fake Save',
        modelNumber: 'NO-FAKE',
        specification: '',
        rating: '',
        wattageW: null,
        cableSizeSqMm: null,
        dimensions: '',
        unit: 'Nos',
        unitPrice: 120,
        gstPercent: 18,
        source: 'admin-entry',
      },
      apiOpts
    );
    assert.equal(saveRes.ok, false, '403 API save must return ok: false (never fake localStorage success)');
    assert.match(saveRes.error ?? '', /Forbidden/i);
    assert.equal(loadCatalogueProducts().length, 0);

    const delRes = await removeCentralCatalogueProduct('prod-1', apiOpts);
    assert.equal(delRes.ok, false, '403 API delete must return ok: false');

    const batchRes = await importCentralCatalogueProducts([createSampleProduct()], apiOpts);
    assert.equal(batchRes.ok, false, '403 API batch import must return ok: false');

    const mfrSave = await saveCentralManufacturer(
      {
        slug: 'test',
        name: 'Test',
        websiteUrl: '',
        notes: '',
        primaryCategories: ['Switches'],
        source: 'admin-entry',
      },
      apiOpts
    );
    assert.equal(mfrSave.ok, false);

    const mfrDel = await removeCentralManufacturer('test', apiOpts);
    assert.equal(mfrDel.ok, false);

    const statusRes = await fetchCauveryImportStatus(apiOpts);
    assert.equal(statusRes.ok, false);

    const startRes = await triggerCauveryImport(false, apiOpts);
    assert.equal(startRes.ok, false);

    const pauseRes = await pauseCauveryImport(apiOpts);
    assert.equal(pauseRes.ok, false);

    // Verify zero legacy client role headers across EVERY outgoing request
    assert.ok(seenHeaders.length >= 9);
    for (const hdrs of seenHeaders) {
      assert.equal(
        hdrs['x-bluespace-role'],
        undefined,
        'Legacy X-BlueSpace-Role header must never be sent'
      );
      assert.equal(
        hdrs['x-user-role'],
        undefined,
        'Client-provided X-User-Role header must never be sent'
      );
    }

    // Verify network errors also fail closed (never fake localStorage success)
    globalThis.fetch = (async () => {
      throw new Error('Network offline');
    }) as typeof fetch;

    const offlineSave = await saveCentralCatalogueProduct(
      {
        category: 'Switches',
        manufacturer: 'Legrand',
        brand: 'Legrand',
        productName: 'Offline Switch',
        modelNumber: 'OFF-1',
        specification: '',
        rating: '',
        wattageW: null,
        cableSizeSqMm: null,
        dimensions: '',
        unit: 'Nos',
        unitPrice: 120,
        gstPercent: 18,
        source: 'admin-entry',
      },
      apiOpts
    );
    assert.equal(offlineSave.ok, false);
    assert.match(offlineSave.error ?? '', /Network offline/i);

    const offlineDel = await removeCentralCatalogueProduct('prod-1', apiOpts);
    assert.equal(offlineDel.ok, false);
    assert.match(offlineDel.error ?? '', /Network offline/i);
  } finally {
    globalThis.fetch = originalFetch;
    clearCentralCatalogueCache();
  }
});
