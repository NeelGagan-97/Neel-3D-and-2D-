import fs from 'node:fs/promises';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';
import { Client as PgClient } from 'pg';

export const PROJECT_ASSETS_BUCKET = 'project-assets';
export const CATALOGUE_IMAGES_BUCKET = 'catalogue-images';
export const REQUIRED_PROJECT_TABLES = [
  'user_projects',
  'project_versions',
  'project_attachments',
] as const;

export const REQUIRED_CATALOGUE_TABLES = [
  'catalogue_manufacturers',
  'catalogue_products',
  'catalogue_import_jobs',
] as const;

export interface CatalogueSchemaProvisioningStatus {
  configured: boolean;
  provisioned: boolean;
  ddlAutomationMethod: 'postgres-direct' | 'supabase-management-api' | 'none';
  tablesReady: Record<(typeof REQUIRED_CATALOGUE_TABLES)[number], boolean>;
  storageBucketReady: boolean;
  missingEnvVars: string[];
  migrationFile: string;
  appliedSql: boolean;
  lastCheckedAt: string;
  message: string;
  error?: string | null;
}

export const ALLOWED_PROJECT_ASSET_MIME_TYPES = [
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'application/json',
  'application/octet-stream',
  'text/plain',
  'text/csv',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/dxf',
  'image/vnd.dxf',
] as const;

export interface CloudProvisioningStatus {
  configured: boolean;
  provisioned: boolean;
  browserSupabaseConfigured: boolean;
  serverSupabaseConfigured: boolean;
  ddlAutomationMethod: 'postgres-direct' | 'supabase-management-api' | 'none';
  tablesReady: Record<(typeof REQUIRED_PROJECT_TABLES)[number], boolean>;
  storageBucketReady: boolean;
  missingEnvVars: string[];
  lastCheckedAt: string;
  lastAttemptedProvisionAt: string | null;
  message: string;
  error?: string | null;
}

const MIGRATION_PATH = path.resolve(
  process.cwd(),
  'supabase',
  'migrations',
  '005_cloud_project_storage.sql'
);

const CATALOGUE_MIGRATION_PATH = path.resolve(
  process.cwd(),
  'supabase',
  'migrations',
  '004_central_electrical_catalogue.sql'
);

let cachedStatus: CloudProvisioningStatus | null = null;
let inFlightProvision: Promise<CloudProvisioningStatus> | null = null;
let inFlightCatalogueSchemaProvision: Promise<CatalogueSchemaProvisioningStatus> | null = null;

function readEnv(key: string): string {
  const direct = process.env[key];
  if (typeof direct === 'string' && direct.trim()) return direct.trim();
  const target = key.trim().toUpperCase();
  for (const [k, v] of Object.entries(process.env)) {
    if (k.trim().toUpperCase() === target && typeof v === 'string' && v.trim()) {
      return v.trim();
    }
  }
  return '';
}

function listDetectedSupabaseEnvKeyNames(): string[] {
  return Object.keys(process.env)
    .filter((k) => {
      const upper = k.trim().toUpperCase();
      return (
        (upper.startsWith('SUPABASE_') || upper.startsWith('VITE_SUPABASE_')) &&
        Boolean(String(process.env[k] || '').trim())
      );
    })
    .map((k) => k.trim())
    .sort();
}

function buildDirectDbUrlFromPassword(supabaseUrl: string, dbPassword: string): string {
  const projectRef = extractSupabaseProjectRef(supabaseUrl);
  if (!projectRef || !dbPassword) return '';
  const url = new URL(`postgresql://postgres@db.${projectRef}.supabase.co:5432/postgres`);
  url.password = dbPassword;
  url.searchParams.set('sslmode', 'require');
  return url.toString();
}

export function extractSupabaseProjectRef(supabaseUrl: string): string | null {
  try {
    const parsed = new URL(supabaseUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const host = parsed.hostname.toLowerCase();
    const match = host.match(/^([a-z0-9-]{6,40})\.supabase\.(co|in|net)$/i);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

function isManagementApiAutomationEnabled(): boolean {
  return readEnv('ENABLE_SUPABASE_MANAGEMENT_API_DDL').toLowerCase() === 'true';
}

export function getCloudProjectEnvDiagnostics(): {
  supabaseUrl: string;
  serviceRoleKey: string;
  dbUrl: string;
  accessToken: string;
  browserSupabaseConfigured: boolean;
  serverSupabaseConfigured: boolean;
  ddlAutomationMethod: 'postgres-direct' | 'supabase-management-api' | 'none';
  missingEnvVars: string[];
  detectedSupabaseEnvKeys: string[];
} {
  const viteUrl = readEnv('VITE_SUPABASE_URL');
  const viteAnon = readEnv('VITE_SUPABASE_ANON_KEY') || readEnv('VITE_SUPABASE_PUBLISHABLE_KEY');
  const supabaseUrl = readEnv('SUPABASE_URL') || viteUrl;
  const serviceRoleKey = readEnv('SUPABASE_SERVICE_ROLE_KEY');
  const dbPassword = readEnv('SUPABASE_DB_PASSWORD') || readEnv('POSTGRES_PASSWORD');
  const dbUrl =
    readEnv('SUPABASE_DB_URL') ||
    readEnv('DATABASE_URL') ||
    readEnv('POSTGRES_URL_NON_POOLING') ||
    readEnv('POSTGRES_URL') ||
    readEnv('SUPABASE_DATABASE_URL') ||
    readEnv('SUPABASE_POSTGRES_URL') ||
    buildDirectDbUrlFromPassword(supabaseUrl, dbPassword);
  // Management API DDL automation is disabled by default so stale/expired platform
  // tokens cannot trigger automated Management API queries unless explicitly opted in.
  const accessToken = isManagementApiAutomationEnabled()
    ? readEnv('SUPABASE_TOKEN') ||
      readEnv('SUPABASE_MANAGEMENT_TOKEN') ||
      readEnv('SUPABASE_MANAGEMENT_API_TOKEN') ||
      readEnv('SUPABASE_PERSONAL_ACCESS_TOKEN') ||
      readEnv('SUPABASE_PAT') ||
      readEnv('SUPABASE_API_TOKEN') ||
      readEnv('SUPABASE_ACCESS_TOKEN')
    : '';

  const browserSupabaseConfigured = Boolean(viteUrl && viteAnon);
  const serverSupabaseConfigured = Boolean(supabaseUrl && serviceRoleKey);
  const ddlAutomationMethod: 'postgres-direct' | 'supabase-management-api' | 'none' = dbUrl
    ? 'postgres-direct'
    : accessToken && extractSupabaseProjectRef(supabaseUrl)
      ? 'supabase-management-api'
      : 'none';

  const missingEnvVars: string[] = [];
  if (!viteUrl) missingEnvVars.push('VITE_SUPABASE_URL');
  if (!viteAnon) missingEnvVars.push('VITE_SUPABASE_ANON_KEY');
  if (!supabaseUrl) missingEnvVars.push('SUPABASE_URL');
  if (!serviceRoleKey) missingEnvVars.push('SUPABASE_SERVICE_ROLE_KEY');
  if (ddlAutomationMethod === 'none') {
    missingEnvVars.push('SUPABASE_DB_URL (or SUPABASE_ACCESS_TOKEN)');
  }

  return {
    supabaseUrl,
    serviceRoleKey,
    dbUrl,
    accessToken,
    browserSupabaseConfigured,
    serverSupabaseConfigured,
    ddlAutomationMethod,
    missingEnvVars: Array.from(new Set(missingEnvVars)),
    detectedSupabaseEnvKeys: listDetectedSupabaseEnvKeyNames(),
  };
}

export async function readCloudProjectMigrationSql(): Promise<string> {
  return fs.readFile(MIGRATION_PATH, 'utf8');
}

export async function readCatalogueMigrationSql(): Promise<string> {
  return fs.readFile(CATALOGUE_MIGRATION_PATH, 'utf8');
}

async function executeSqlViaPostgres(dbUrl: string, sql: string): Promise<void> {
  const isLocalHost = /localhost|127\.0\.0\.1/i.test(dbUrl);
  const client = new PgClient({
    connectionString: dbUrl,
    ssl: isLocalHost ? false : { rejectUnauthorized: false },
    connectionTimeoutMillis: 15_000,
  });
  await client.connect();
  try {
    await client.query(sql);
    await client.query("NOTIFY pgrst, 'reload schema';");
  } finally {
    await client.end().catch(() => {});
  }
}

async function executeSqlViaManagementApi(
  supabaseUrl: string,
  accessToken: string,
  sql: string
): Promise<void> {
  if (!isManagementApiAutomationEnabled()) {
    throw new Error(
      'Supabase Management API DDL automation is disabled by default. Set ENABLE_SUPABASE_MANAGEMENT_API_DDL=true to explicitly opt in.'
    );
  }
  const projectRef = extractSupabaseProjectRef(supabaseUrl);
  if (!projectRef) {
    throw new Error('Could not extract Supabase project reference from SUPABASE_URL.');
  }
  const endpoint = `https://api.supabase.com/v1/projects/${encodeURIComponent(projectRef)}/database/query`;
  const resp = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query: `${sql}\nNOTIFY pgrst, 'reload schema';` }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!resp.ok) {
    const bodyText = await resp.text().catch(() => '');
    throw new Error(
      `Supabase Management API query failed (${resp.status}): ${bodyText.slice(0, 240) || resp.statusText}`
    );
  }
}

async function inspectLiveSupabaseObjects(
  supabaseUrl: string,
  serviceRoleKey: string
): Promise<{
  tablesReady: Record<(typeof REQUIRED_PROJECT_TABLES)[number], boolean>;
  storageBucketReady: boolean;
}> {
  const sb = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const tablesReady: Record<(typeof REQUIRED_PROJECT_TABLES)[number], boolean> = {
    user_projects: false,
    project_versions: false,
    project_attachments: false,
  };

  for (const table of REQUIRED_PROJECT_TABLES) {
    // Use GET (not HEAD) so PostgREST returns full PGRST205 JSON error when table does not exist
    const { error } = await sb.from(table).select('id').limit(1);
    tablesReady[table] = !error;
  }

  let storageBucketReady = false;
  const { data: buckets, error: bucketErr } = await sb.storage.listBuckets();
  if (!bucketErr && Array.isArray(buckets)) {
    storageBucketReady = buckets.some((b) => b.id === PROJECT_ASSETS_BUCKET || b.name === PROJECT_ASSETS_BUCKET);
  }

  return { tablesReady, storageBucketReady };
}

async function ensureProjectAssetsBucket(
  supabaseUrl: string,
  serviceRoleKey: string
): Promise<boolean> {
  const sb = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: buckets, error: listErr } = await sb.storage.listBuckets();
  if (listErr) {
    throw new Error(`Unable to list Supabase Storage buckets: ${listErr.message}`);
  }
  const exists = Array.isArray(buckets)
    ? buckets.some((b) => b.id === PROJECT_ASSETS_BUCKET || b.name === PROJECT_ASSETS_BUCKET)
    : false;

  const bucketOptions = {
    public: false,
    fileSizeLimit: 52428800,
    allowedMimeTypes: [...ALLOWED_PROJECT_ASSET_MIME_TYPES],
  };

  if (!exists) {
    const { error: createErr } = await sb.storage.createBucket(PROJECT_ASSETS_BUCKET, bucketOptions);
    if (createErr && !/already exists/i.test(createErr.message)) {
      throw new Error(`Unable to create storage bucket "${PROJECT_ASSETS_BUCKET}": ${createErr.message}`);
    }
  } else {
    await sb.storage.updateBucket(PROJECT_ASSETS_BUCKET, bucketOptions).catch(() => {});
  }

  return true;
}

export async function getCloudProjectStorageStatus(): Promise<CloudProvisioningStatus> {
  const diag = getCloudProjectEnvDiagnostics();
  const now = new Date().toISOString();

  if (!diag.serverSupabaseConfigured) {
    cachedStatus = {
      configured: false,
      provisioned: false,
      browserSupabaseConfigured: diag.browserSupabaseConfigured,
      serverSupabaseConfigured: false,
      ddlAutomationMethod: diag.ddlAutomationMethod,
      tablesReady: {
        user_projects: false,
        project_versions: false,
        project_attachments: false,
      },
      storageBucketReady: false,
      missingEnvVars: diag.missingEnvVars,
      lastCheckedAt: now,
      lastAttemptedProvisionAt: cachedStatus?.lastAttemptedProvisionAt ?? null,
      message:
        'Supabase cloud project storage credentials are not yet configured in the runtime environment. Running with offline localStorage cache until credentials are supplied.',
      error: null,
    };
    return cachedStatus;
  }

  try {
    const live = await inspectLiveSupabaseObjects(diag.supabaseUrl, diag.serviceRoleKey);
    const allTablesReady = REQUIRED_PROJECT_TABLES.every((t) => live.tablesReady[t]);
    const provisioned = allTablesReady && live.storageBucketReady;

    cachedStatus = {
      configured: true,
      provisioned,
      browserSupabaseConfigured: diag.browserSupabaseConfigured,
      serverSupabaseConfigured: true,
      ddlAutomationMethod: diag.ddlAutomationMethod,
      tablesReady: live.tablesReady,
      storageBucketReady: live.storageBucketReady,
      missingEnvVars: provisioned ? [] : diag.missingEnvVars,
      lastCheckedAt: now,
      lastAttemptedProvisionAt: cachedStatus?.lastAttemptedProvisionAt ?? null,
      message: provisioned
        ? 'Supabase cloud project storage (tables, RLS, and private Storage bucket) is active and verified.'
        : 'Supabase is connected, but cloud project storage tables or bucket have not been provisioned yet.',
      error: null,
    };
    return cachedStatus;
  } catch (err) {
    const safeError = err instanceof Error ? err.message : 'Unable to reach Supabase.';
    cachedStatus = {
      configured: true,
      provisioned: false,
      browserSupabaseConfigured: diag.browserSupabaseConfigured,
      serverSupabaseConfigured: true,
      ddlAutomationMethod: diag.ddlAutomationMethod,
      tablesReady: {
        user_projects: false,
        project_versions: false,
        project_attachments: false,
      },
      storageBucketReady: false,
      missingEnvVars: diag.missingEnvVars,
      lastCheckedAt: now,
      lastAttemptedProvisionAt: cachedStatus?.lastAttemptedProvisionAt ?? null,
      message: 'Failed to inspect live Supabase project storage status.',
      error: safeError,
    };
    return cachedStatus;
  }
}

export async function ensureCloudProjectStorageProvisioned(): Promise<CloudProvisioningStatus> {
  if (inFlightProvision) return inFlightProvision;

  inFlightProvision = (async () => {
    const diag = getCloudProjectEnvDiagnostics();
    const now = new Date().toISOString();

    if (!diag.serverSupabaseConfigured) {
      const status: CloudProvisioningStatus = {
        configured: false,
        provisioned: false,
        browserSupabaseConfigured: diag.browserSupabaseConfigured,
        serverSupabaseConfigured: false,
        ddlAutomationMethod: diag.ddlAutomationMethod,
        tablesReady: {
          user_projects: false,
          project_versions: false,
          project_attachments: false,
        },
        storageBucketReady: false,
        missingEnvVars: diag.missingEnvVars,
        lastCheckedAt: now,
        lastAttemptedProvisionAt: now,
        message:
          'Automatic provisioning cannot run yet because Supabase environment variables are missing.',
        error: null,
      };
      cachedStatus = status;
      return status;
    }

    try {
      // 1. Check if already fully provisioned (avoid redundant DDL)
      const precheck = await inspectLiveSupabaseObjects(diag.supabaseUrl, diag.serviceRoleKey);
      const allTablesAlreadyReady = REQUIRED_PROJECT_TABLES.every((t) => precheck.tablesReady[t]);

      // 2. Always ensure private storage bucket exists via Service Role API
      if (!precheck.storageBucketReady) {
        await ensureProjectAssetsBucket(diag.supabaseUrl, diag.serviceRoleKey);
      }

      // 3. Execute additive DDL migration automatically if any table is missing
      if (!allTablesAlreadyReady) {
        if (diag.ddlAutomationMethod === 'postgres-direct' && diag.dbUrl) {
          const sql = await readCloudProjectMigrationSql();
          await executeSqlViaPostgres(diag.dbUrl, sql);
        } else if (diag.ddlAutomationMethod === 'supabase-management-api' && diag.accessToken) {
          const sql = await readCloudProjectMigrationSql();
          await executeSqlViaManagementApi(diag.supabaseUrl, diag.accessToken, sql);
        } else {
          const postBucket = await inspectLiveSupabaseObjects(diag.supabaseUrl, diag.serviceRoleKey);
          const status: CloudProvisioningStatus = {
            configured: true,
            provisioned: false,
            browserSupabaseConfigured: diag.browserSupabaseConfigured,
            serverSupabaseConfigured: true,
            ddlAutomationMethod: 'none',
            tablesReady: postBucket.tablesReady,
            storageBucketReady: postBucket.storageBucketReady,
            missingEnvVars: ['SUPABASE_DB_URL (or SUPABASE_ACCESS_TOKEN)'],
            lastCheckedAt: new Date().toISOString(),
            lastAttemptedProvisionAt: now,
            message:
              'Storage bucket is ready, but automatic PostgreSQL table/RLS provisioning requires either SUPABASE_DB_URL or SUPABASE_ACCESS_TOKEN on the server.',
            error: null,
          };
          cachedStatus = status;
          return status;
        }
      }

      // 4. Verify final live state after provisioning
      const verified = await inspectLiveSupabaseObjects(diag.supabaseUrl, diag.serviceRoleKey);
      const provisioned =
        REQUIRED_PROJECT_TABLES.every((t) => verified.tablesReady[t]) && verified.storageBucketReady;

      const status: CloudProvisioningStatus = {
        configured: true,
        provisioned,
        browserSupabaseConfigured: diag.browserSupabaseConfigured,
        serverSupabaseConfigured: true,
        ddlAutomationMethod: diag.ddlAutomationMethod,
        tablesReady: verified.tablesReady,
        storageBucketReady: verified.storageBucketReady,
        missingEnvVars: provisioned ? [] : diag.missingEnvVars,
        lastCheckedAt: new Date().toISOString(),
        lastAttemptedProvisionAt: now,
        message: provisioned
          ? 'Automatic Supabase cloud project storage provisioning succeeded and was verified.'
          : 'Provisioning ran, but one or more tables or storage buckets could not be verified.',
        error: provisioned ? null : 'Verification check did not pass for all required resources.',
      };
      cachedStatus = status;
      return status;
    } catch (err) {
      const safeError = err instanceof Error ? err.message : 'Automatic provisioning failed.';
      const status: CloudProvisioningStatus = {
        configured: true,
        provisioned: false,
        browserSupabaseConfigured: diag.browserSupabaseConfigured,
        serverSupabaseConfigured: true,
        ddlAutomationMethod: diag.ddlAutomationMethod,
        tablesReady: {
          user_projects: false,
          project_versions: false,
          project_attachments: false,
        },
        storageBucketReady: false,
        missingEnvVars: diag.missingEnvVars,
        lastCheckedAt: new Date().toISOString(),
        lastAttemptedProvisionAt: now,
        message: 'Automatic Supabase cloud project storage provisioning encountered an error.',
        error: safeError,
      };
      cachedStatus = status;
      return status;
    }
  })().finally(() => {
    inFlightProvision = null;
  });

  return inFlightProvision;
}

async function inspectLiveCatalogueObjects(
  supabaseUrl: string,
  serviceRoleKey: string
): Promise<{
  tablesReady: Record<(typeof REQUIRED_CATALOGUE_TABLES)[number], boolean>;
  storageBucketReady: boolean;
}> {
  const sb = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const tablesReady: Record<(typeof REQUIRED_CATALOGUE_TABLES)[number], boolean> = {
    catalogue_manufacturers: false,
    catalogue_products: false,
    catalogue_import_jobs: false,
  };

  for (const table of REQUIRED_CATALOGUE_TABLES) {
    const { error } = await sb.from(table).select('id').limit(1);
    tablesReady[table] = !error;
  }

  let storageBucketReady = false;
  const { data: buckets, error: bucketErr } = await sb.storage.listBuckets();
  if (!bucketErr && Array.isArray(buckets)) {
    storageBucketReady = buckets.some(
      (b) => b.id === CATALOGUE_IMAGES_BUCKET || b.name === CATALOGUE_IMAGES_BUCKET
    );
  }

  return { tablesReady, storageBucketReady };
}

async function ensureCatalogueImagesBucket(
  supabaseUrl: string,
  serviceRoleKey: string
): Promise<boolean> {
  const sb = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: buckets, error: listErr } = await sb.storage.listBuckets();
  if (listErr) {
    throw new Error(`Unable to list Supabase Storage buckets: ${listErr.message}`);
  }
  const exists = Array.isArray(buckets)
    ? buckets.some((b) => b.id === CATALOGUE_IMAGES_BUCKET || b.name === CATALOGUE_IMAGES_BUCKET)
    : false;

  if (!exists) {
    const { error: createErr } = await sb.storage.createBucket(CATALOGUE_IMAGES_BUCKET, {
      public: true,
      fileSizeLimit: 5 * 1024 * 1024,
      allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'],
    });
    if (createErr && !/already exists/i.test(createErr.message)) {
      throw new Error(
        `Unable to create storage bucket "${CATALOGUE_IMAGES_BUCKET}": ${createErr.message}`
      );
    }
  }
  return true;
}

/**
 * Ensures the central electrical catalogue schema (supabase/migrations/004_central_electrical_catalogue.sql)
 * and public `catalogue-images` Storage bucket exist in Supabase.
 * Automatically executes the additive SQL migration when SUPABASE_DB_URL / DATABASE_URL /
 * SUPABASE_DB_PASSWORD or SUPABASE_ACCESS_TOKEN is present in server-side process.env.
 */
export async function ensureCatalogueSchemaProvisioned(): Promise<CatalogueSchemaProvisioningStatus> {
  if (inFlightCatalogueSchemaProvision) return inFlightCatalogueSchemaProvision;

  const task: Promise<CatalogueSchemaProvisioningStatus> = (async (): Promise<CatalogueSchemaProvisioningStatus> => {
    const diag = getCloudProjectEnvDiagnostics();
    const now = new Date().toISOString();
    const migrationFile = 'supabase/migrations/004_central_electrical_catalogue.sql';

    if (!diag.serverSupabaseConfigured) {
      return {
        configured: false,
        provisioned: false,
        ddlAutomationMethod: diag.ddlAutomationMethod,
        tablesReady: {
          catalogue_manufacturers: false,
          catalogue_products: false,
          catalogue_import_jobs: false,
        },
        storageBucketReady: false,
        missingEnvVars: diag.missingEnvVars,
        migrationFile,
        appliedSql: false,
        lastCheckedAt: now,
        message: 'Server Supabase credentials (SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY) are not configured.',
        error: null,
      };
    }

    try {
      const precheck = await inspectLiveCatalogueObjects(diag.supabaseUrl, diag.serviceRoleKey);
      if (!precheck.storageBucketReady) {
        await ensureCatalogueImagesBucket(diag.supabaseUrl, diag.serviceRoleKey);
      }

      const allTablesAlreadyReady = REQUIRED_CATALOGUE_TABLES.every((t) => precheck.tablesReady[t]);
      let appliedSql = false;

      if (!allTablesAlreadyReady) {
        if (diag.ddlAutomationMethod === 'postgres-direct' && diag.dbUrl) {
          const sql = await readCatalogueMigrationSql();
          await executeSqlViaPostgres(diag.dbUrl, sql);
          appliedSql = true;
        } else if (diag.ddlAutomationMethod === 'supabase-management-api' && diag.accessToken) {
          const sql = await readCatalogueMigrationSql();
          await executeSqlViaManagementApi(diag.supabaseUrl, diag.accessToken, sql);
          appliedSql = true;
        } else {
          const postBucket = await inspectLiveCatalogueObjects(diag.supabaseUrl, diag.serviceRoleKey);
          return {
            configured: true,
            provisioned: false,
            ddlAutomationMethod: 'none',
            tablesReady: postBucket.tablesReady,
            storageBucketReady: postBucket.storageBucketReady,
            missingEnvVars: ['SUPABASE_DB_URL (or SUPABASE_ACCESS_TOKEN)'],
            migrationFile,
            appliedSql: false,
            lastCheckedAt: new Date().toISOString(),
            message:
              'Supabase catalogue tables do not exist yet, and automatic SQL execution requires SUPABASE_DB_URL (or SUPABASE_DB_PASSWORD) or SUPABASE_ACCESS_TOKEN on the server.',
            error: null,
          };
        }
      }

      let verified = await inspectLiveCatalogueObjects(diag.supabaseUrl, diag.serviceRoleKey);
      if (appliedSql) {
        for (let attempt = 0; attempt < 5; attempt += 1) {
          const ready =
            REQUIRED_CATALOGUE_TABLES.every((t) => verified.tablesReady[t]) &&
            verified.storageBucketReady;
          if (ready) break;
          await new Promise((resolve) => setTimeout(resolve, 1000));
          verified = await inspectLiveCatalogueObjects(diag.supabaseUrl, diag.serviceRoleKey);
        }
      }
      const provisioned =
        REQUIRED_CATALOGUE_TABLES.every((t) => verified.tablesReady[t]) && verified.storageBucketReady;

      return {
        configured: true,
        provisioned,
        ddlAutomationMethod: diag.ddlAutomationMethod,
        tablesReady: verified.tablesReady,
        storageBucketReady: verified.storageBucketReady,
        missingEnvVars: provisioned ? [] : diag.missingEnvVars,
        migrationFile,
        appliedSql,
        lastCheckedAt: new Date().toISOString(),
        message: provisioned
          ? appliedSql
            ? 'Applied supabase/migrations/004_central_electrical_catalogue.sql and verified all catalogue tables and Storage bucket.'
            : 'Supabase catalogue tables and Storage bucket are active and verified.'
          : 'Migration executed, but PostgREST has not yet confirmed all required catalogue tables.',
        error: provisioned ? null : 'One or more catalogue tables could not be verified after DDL execution.',
      };
    } catch (err) {
      const safeError = err instanceof Error ? err.message : 'Catalogue schema provisioning failed.';
      return {
        configured: true,
        provisioned: false,
        ddlAutomationMethod: diag.ddlAutomationMethod,
        tablesReady: {
          catalogue_manufacturers: false,
          catalogue_products: false,
          catalogue_import_jobs: false,
        },
        storageBucketReady: false,
        missingEnvVars: diag.missingEnvVars,
        migrationFile,
        appliedSql: false,
        lastCheckedAt: new Date().toISOString(),
        message: 'Automatic Supabase catalogue schema provisioning encountered an error.',
        error: safeError,
      };
    }
  })().finally(() => {
    inFlightCatalogueSchemaProvision = null;
  });

  inFlightCatalogueSchemaProvision = task;
  return task;
}
