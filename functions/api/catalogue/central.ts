import { createClient } from '@supabase/supabase-js';
import { verifyWorkerAccess, type WorkerAuthEnv } from '../../../src/worker/auth';

interface PagesContext {
  request: Request;
  env: WorkerAuthEnv;
}

type Row = Record<string, unknown>;

function json(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: {
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function nullableNumber(value: unknown): number | null {
  return value === null || value === undefined || value === '' ? null : Number(value);
}

function mapProduct(row: Row) {
  return {
    id: String(row.id),
    sourceKey: typeof row.source_key === 'string' ? row.source_key : undefined,
    sourceUrl: typeof row.source_url === 'string' ? row.source_url : null,
    sourceCategory: typeof row.source_category === 'string' ? row.source_category : null,
    category: String(row.category || 'Conduits & Accessories'),
    subcategory: typeof row.subcategory === 'string' ? row.subcategory : null,
    manufacturerId: typeof row.manufacturer_id === 'string' ? row.manufacturer_id : null,
    manufacturer: String(row.manufacturer || 'Unspecified'),
    brand: String(row.brand || row.manufacturer || 'Unspecified'),
    productName: String(row.product_name || ''),
    modelNumber: String(row.model_number || 'Not specified'),
    sku: typeof row.sku === 'string' ? row.sku : null,
    specification: String(row.specification || ''),
    technicalSpecs: row.technical_specs && typeof row.technical_specs === 'object' ? row.technical_specs : undefined,
    variants: Array.isArray(row.variants) ? row.variants : undefined,
    rating: String(row.rating || ''),
    wattageW: nullableNumber(row.wattage_w),
    cableSizeSqMm: nullableNumber(row.cable_size_sq_mm),
    dimensions: String(row.dimensions || ''),
    unit: String(row.unit || 'Nos'),
    mrp: nullableNumber(row.mrp),
    unitPrice: nullableNumber(row.unit_price),
    discountPercent: nullableNumber(row.discount_percent),
    gstPercent: nullableNumber(row.gst_percent),
    gstDetails: row.gst_details && typeof row.gst_details === 'object' ? row.gst_details : null,
    imageStoragePath: typeof row.image_storage_path === 'string' ? row.image_storage_path : null,
    imageUrl: typeof row.image_url === 'string' ? row.image_url : null,
    galleryImages: Array.isArray(row.gallery_images) ? row.gallery_images : undefined,
    datasheetUrl: typeof row.datasheet_url === 'string' ? row.datasheet_url : null,
    manufacturerUrl: typeof row.manufacturer_url === 'string' ? row.manufacturer_url : null,
    mappedItemType: typeof row.mapped_item_type === 'string' ? row.mapped_item_type : undefined,
    source: String(row.source || 'admin-entry'),
    isActive: row.is_active !== false,
    updatedAt: String(row.updated_at || new Date(0).toISOString()),
  };
}

/** GET /api/catalogue/central — authenticated read-only catalogue endpoint. */
export async function onRequestGet(context: PagesContext): Promise<Response> {
  const auth = await verifyWorkerAccess(context.request, context.env, 'approved_user');
  if (!auth.ok) {
    return json({ ok: false, error: auth.error, code: auth.code }, auth.status);
  }

  const url = (context.env.SUPABASE_URL || '').trim();
  const key = (context.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!url || !key) {
    return json({ ok: false, error: 'Catalogue database is not configured.' }, 503);
  }

  const sb = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  try {
    const products: ReturnType<typeof mapProduct>[] = [];
    const pageSize = 1000;
    let offset = 0;
    while (true) {
      const { data, error } = await sb
        .from('catalogue_products')
        .select('*')
        .eq('is_active', true)
        .order('updated_at', { ascending: false })
        .range(offset, offset + pageSize - 1);
      if (error) throw error;
      const rows = (data || []) as Row[];
      products.push(...rows.map(mapProduct));
      if (rows.length < pageSize) break;
      offset += pageSize;
    }

    const { data: manufacturerRows, error: manufacturerError } = await sb
      .from('catalogue_manufacturers')
      .select('*')
      .eq('is_active', true);
    if (manufacturerError) throw manufacturerError;

    const counts = new Map<string, number>();
    const categories = new Map<string, Set<string>>();
    for (const product of products) {
      const slug = product.manufacturer.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
      counts.set(slug, (counts.get(slug) || 0) + 1);
      const set = categories.get(slug) || new Set<string>();
      set.add(product.category);
      categories.set(slug, set);
    }

    const manufacturers = ((manufacturerRows || []) as Row[]).map((row) => {
      const slug = String(row.slug || '');
      return {
        id: String(row.id),
        slug,
        name: String(row.name || ''),
        websiteUrl: String(row.website_url || ''),
        logoStoragePath: typeof row.logo_storage_path === 'string' ? row.logo_storage_path : null,
        logoUrl: typeof row.logo_url === 'string' ? row.logo_url : null,
        primaryCategories: Array.from(new Set([
          ...(Array.isArray(row.primary_categories) ? row.primary_categories as string[] : []),
          ...(categories.get(slug) ? Array.from(categories.get(slug)!) : []),
        ])),
        notes: String(row.notes || ''),
        productCount: counts.get(slug) || 0,
        source: String(row.source || 'admin-entry'),
        isActive: row.is_active !== false,
      };
    });

    return json({
      ok: true,
      products,
      manufacturers,
      storageBackend: 'supabase',
      updatedAt: new Date().toISOString(),
    });
  } catch {
    return json({ ok: false, error: 'Failed to load central product catalogue from Supabase.' }, 500);
  }
}
