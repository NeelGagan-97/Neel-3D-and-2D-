import type { SupabaseClient } from '@supabase/supabase-js';
import { computeProjectMetrics, INITIAL_PROJECTS } from '../data/presets';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import {
  LocalMigrationReport,
  ProjectAttachmentKind,
  ProjectAttachmentRecord,
  ProjectConflictInfo,
  ProjectData,
  ProjectVersionRecord,
} from '../types/design';
import { projectStorage, STORAGE_KEY } from './projectStorage';

export const PROJECT_ASSETS_BUCKET = 'project-assets';
export const MAX_ATTACHMENT_SIZE_BYTES = 50 * 1024 * 1024; // 50 MB

const CACHE_KEY_PREFIX = 'bluespace_projects_cache_v3:';
const DELETED_CACHE_KEY_PREFIX = 'bluespace_projects_deleted_cache_v3:';
const QUEUE_KEY_PREFIX = 'bluespace_projects_sync_queue_v3:';
const MIGRATION_KEY_PREFIX = 'bluespace_projects_migrated_v3:';

const ALLOWED_ATTACHMENT_MIME_TYPES = new Set([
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
]);

const ALLOWED_ATTACHMENT_EXTENSIONS = new Set([
  '.pdf',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.json',
  '.bluespace',
  '.txt',
  '.csv',
  '.xlsx',
  '.dxf',
]);

export interface ProjectOwnerSummary {
  authUserId: string;
  fullName: string;
  email: string;
  employeeId: string;
  role: string;
}

export interface CloudStorageDriverOptions {
  /** Optional custom Supabase client (used in unit/integration tests and server utilities) */
  client?: SupabaseClient;
  /** Optional storage override (defaults to window.localStorage when available) */
  storage?: Storage;
  /** Optional connectivity override for deterministic testing */
  isOnline?: () => boolean;
  /** Optional retry base delay in ms (defaults to 250ms) */
  retryBaseDelayMs?: number;
  /** Optional max retry attempts for transient failures (defaults to 3) */
  maxRetries?: number;
  /** Only enabled for verified approved SUPER_ADMIN to receive cross-user Realtime updates */
  allOwnersForSuperAdmin?: boolean;
}

export type PendingSyncOpKind = 'upsert' | 'rename' | 'soft-delete' | 'restore';

export interface PendingSyncOperation {
  id: string;
  kind: PendingSyncOpKind;
  clientProjectId: string;
  cloudId?: string;
  expectedVersion?: number;
  projectSnapshot?: ProjectData;
  newName?: string;
  changeSummary?: string;
  createVersionSnapshot?: boolean;
  queuedAt: string;
  attempts: number;
  lastError?: string | null;
}

export interface UpsertCloudProjectResult {
  ok: boolean;
  project?: ProjectData;
  conflict?: ProjectConflictInfo;
  queuedOffline?: boolean;
  error?: string;
}

export interface FlushSyncQueueResult {
  processed: number;
  succeeded: number;
  conflicts: ProjectConflictInfo[];
  remaining: number;
  errors: string[];
  updatedProjects: ProjectData[];
}

interface DbProjectRow {
  id: string;
  client_project_id: string;
  owner_user_id: string;
  name: string;
  ref_code: string;
  project_type: string;
  building_type: string | null;
  status: 'Active' | 'Saved' | 'BOQ Ready';
  description: string;
  metadata: Record<string, unknown> | null;
  project_data: ProjectData;
  version: number;
  content_hash: string;
  last_modified_by: string | null;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
}

interface DbVersionRow {
  id: string;
  project_id: string;
  owner_user_id: string;
  version_number: number;
  change_summary: string;
  project_data: ProjectData;
  metadata: Record<string, unknown> | null;
  created_by: string | null;
  created_at: string;
}

interface DbAttachmentRow {
  id: string;
  project_id: string;
  owner_user_id: string;
  kind: ProjectAttachmentKind;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  storage_bucket: string;
  storage_path: string;
  sha256: string | null;
  deleted_at: string | null;
  created_at: string;
}

const memoryStorageFallback = new Map<string, string>();

function getStorage(options?: CloudStorageDriverOptions): Storage | null {
  if (options?.storage) return options.storage;
  if (typeof window !== 'undefined' && window.localStorage) {
    return window.localStorage;
  }
  return null;
}

function readStorageItem(key: string, options?: CloudStorageDriverOptions): string | null {
  try {
    const store = getStorage(options);
    if (store) return store.getItem(key);
  } catch {
    // Fall back to memory map when sandbox blocks storage
  }
  return memoryStorageFallback.get(key) ?? null;
}

function writeStorageItem(key: string, value: string, options?: CloudStorageDriverOptions): void {
  try {
    const store = getStorage(options);
    if (store) {
      store.setItem(key, value);
      return;
    }
  } catch {
    // Fall back to memory map on quota or sandbox errors
  }
  memoryStorageFallback.set(key, value);
}

function removeStorageItem(key: string, options?: CloudStorageDriverOptions): void {
  try {
    const store = getStorage(options);
    if (store) {
      store.removeItem(key);
    }
  } catch {
    // ignore
  }
  memoryStorageFallback.delete(key);
}

function getClient(options?: CloudStorageDriverOptions): SupabaseClient | null {
  if (options?.client) return options.client;
  if (!isSupabaseConfigured || !supabase) return null;
  return supabase;
}

/**
 * Resolves the authoritative authenticated Supabase user ID from the active session.
 * Never trusts a client-supplied userId when the Supabase client exposes auth APIs.
 * Falls back to `fallbackUserId` only for legacy minimal unit-test doubles that omit `auth`.
 */
async function resolveVerifiedActorUserId(
  sb: SupabaseClient,
  fallbackUserId?: string
): Promise<{ ok: true; userId: string } | { ok: false; error: string }> {
  const authApi = (sb as unknown as {
    auth?: {
      getUser?: () => Promise<{ data?: { user?: { id?: string } | null }; error?: { message?: string } | null }>;
      getSession?: () => Promise<{
        data?: { session?: { user?: { id?: string } | null } | null };
        error?: { message?: string } | null;
      }>;
    };
  }).auth;

  if (authApi && (typeof authApi.getUser === 'function' || typeof authApi.getSession === 'function')) {
    try {
      if (typeof authApi.getUser === 'function') {
        const { data, error } = await authApi.getUser();
        if (!error && data?.user?.id) {
          return { ok: true, userId: data.user.id };
        }
      }
      if (typeof authApi.getSession === 'function') {
        const { data, error } = await authApi.getSession();
        if (!error && data?.session?.user?.id) {
          return { ok: true, userId: data.session.user.id };
        }
      }
    } catch {
      return {
        ok: false,
        error: 'Unable to verify your authentication session. Please sign in again.',
      };
    }
    return {
      ok: false,
      error: 'Authentication required. Please sign in with an approved Blue Space account.',
    };
  }

  const trimmed = typeof fallbackUserId === 'string' ? fallbackUserId.trim() : '';
  if (!trimmed) {
    return { ok: false, error: 'Authentication required.' };
  }
  return { ok: true, userId: trimmed };
}

function isPermissionOrAuthError(err: unknown): boolean {
  const code =
    err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code ?? '') : '';
  if (code === '42501' || code === 'PGRST301') return true;
  const msg = String(
    err && typeof err === 'object' && 'message' in err ? (err as { message?: unknown }).message : err ?? ''
  ).toLowerCase();
  return (
    msg.includes('42501') ||
    msg.includes('permission denied') ||
    msg.includes('row-level security') ||
    msg.includes('rls') ||
    msg.includes('forbidden') ||
    msg.includes('unauthorized') ||
    msg.includes('authentication required') ||
    msg.includes('access denied') ||
    msg.includes('do not have permission') ||
    msg.includes('not found or you do not have permission') ||
    msg.includes('jwt')
  );
}

export function isDeviceOnline(options?: CloudStorageDriverOptions): boolean {
  if (options?.isOnline) return options.isOnline();
  if (typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean') {
    return navigator.onLine;
  }
  return true;
}

function generateId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function computeProjectContentHash(project: ProjectData): string {
  // Deterministic lightweight FNV-1a hash over semantic project fields (excluding transient sync flags)
  const payload = JSON.stringify({
    name: project.name,
    refCode: project.refCode,
    projectType: project.projectType ?? 'Residential',
    buildingType: project.buildingType ?? null,
    status: project.status,
    description: project.description,
    siteConfigured: project.siteConfigured ?? true,
    site: project.site,
    floorConfigs: project.floorConfigs ?? [],
    rooms: project.rooms,
    customWalls: project.customWalls,
    hiddenWallIds: project.hiddenWallIds ?? [],
    openings: project.openings,
    dimensions: project.dimensions ?? [],
    furniture: project.furniture,
    staircases: project.staircases ?? [],
    points: project.points,
    wires: project.wires ?? [],
    wiringConfig: project.wiringConfig ?? null,
    circuitCableConfigs: project.circuitCableConfigs ?? null,
    savedCameraViews: project.savedCameraViews ?? [],
    summaryOverrides: project.summaryOverrides ?? null,
    aiDrawingImport: project.aiDrawingImport
      ? {
          ...project.aiDrawingImport,
          referenceOverlay: project.aiDrawingImport.referenceOverlay
            ? {
                ...project.aiDrawingImport.referenceOverlay,
                dataUrl: project.aiDrawingImport.referenceOverlay.storagePath
                  ? ''
                  : project.aiDrawingImport.referenceOverlay.dataUrl,
              }
            : undefined,
        }
      : null,
  });

  let hash = 2166136261;
  for (let i = 0; i < payload.length; i++) {
    hash ^= payload.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `fnv1a-${(hash >>> 0).toString(16).padStart(8, '0')}-${payload.length}`;
}

export function extractProjectMetadata(project: ProjectData): Record<string, unknown> {
  const metrics = computeProjectMetrics(project);
  return {
    roomsCount: project.rooms.length,
    pointsCount: project.points.length,
    wiresCount: (project.wires ?? []).length,
    floorsCount: project.site?.floors ?? 1,
    totalWatts: metrics.totalWatts,
    totalKw: Number(metrics.totalKw.toFixed(2)),
    estimatedCost: Math.round(metrics.totalCost),
    areaDisplay: metrics.areaDisplay,
    dimensionsDisplay: metrics.dimensionsDisplay,
    units: project.site?.units ?? 'm',
    hasAiDrawingImport: Boolean(project.aiDrawingImport),
    hasSummaryOverrides: Boolean(project.summaryOverrides),
  };
}

export function stripTransientCloudFields(project: ProjectData): ProjectData {
  const {
    cloudId: _cId,
    ownerUserId: _owner,
    cloudVersion: _ver,
    deletedAt: _del,
    lastSyncedAt: _synced,
    syncStatus: _status,
    attachments: _att,
    ...rest
  } = project;
  return rest;
}

export function mapDbRowToProject(row: DbProjectRow): ProjectData {
  const baseData = (row.project_data && typeof row.project_data === 'object'
    ? row.project_data
    : {}) as ProjectData;

  return {
    ...baseData,
    id: row.client_project_id || baseData.id || row.id,
    name: row.name || baseData.name || 'Untitled Project',
    refCode: row.ref_code || baseData.refCode || '',
    projectType: (row.project_type as ProjectData['projectType']) || baseData.projectType || 'Residential',
    buildingType: (row.building_type as ProjectData['buildingType']) || baseData.buildingType,
    status: row.status || baseData.status || 'Active',
    description: row.description ?? baseData.description ?? '',
    updatedAt: row.updated_at || baseData.updatedAt || new Date().toISOString(),
    cloudId: row.id,
    ownerUserId: row.owner_user_id,
    cloudVersion: row.version,
    deletedAt: row.deleted_at,
    lastSyncedAt: row.updated_at || new Date().toISOString(),
    syncStatus: 'synced',
  };
}

function mapDbAttachmentRow(row: DbAttachmentRow): ProjectAttachmentRecord {
  return {
    id: row.id,
    projectId: row.project_id,
    ownerUserId: row.owner_user_id,
    kind: row.kind,
    fileName: row.file_name,
    mimeType: row.mime_type,
    sizeBytes: Number(row.size_bytes || 0),
    storageBucket: row.storage_bucket || PROJECT_ASSETS_BUCKET,
    storagePath: row.storage_path,
    sha256: row.sha256,
    deletedAt: row.deleted_at,
    createdAt: row.created_at,
  };
}

function mapDbVersionRow(row: DbVersionRow): ProjectVersionRecord {
  return {
    id: row.id,
    projectId: row.project_id,
    ownerUserId: row.owner_user_id,
    versionNumber: row.version_number,
    changeSummary: row.change_summary,
    metadata: row.metadata ?? {},
    createdBy: row.created_by,
    createdAt: row.created_at,
    projectData: row.project_data,
  };
}

function isTransientError(err: unknown): boolean {
  const msg = String(
    err && typeof err === 'object' && 'message' in err ? (err as { message?: unknown }).message : err ?? ''
  ).toLowerCase();
  return (
    msg.includes('network') ||
    msg.includes('failed to fetch') ||
    msg.includes('fetch') ||
    msg.includes('timeout') ||
    msg.includes('abort') ||
    msg.includes('503') ||
    msg.includes('502') ||
    msg.includes('504') ||
    msg.includes('429') ||
    msg.includes('temporarily') ||
    msg.includes('econnreset')
  );
}

async function withExponentialBackoff<T>(
  fn: () => Promise<T>,
  options?: CloudStorageDriverOptions
): Promise<T> {
  const maxRetries = Math.max(1, options?.maxRetries ?? 3);
  const baseDelay = Math.max(0, options?.retryBaseDelayMs ?? 250);
  let lastError: unknown;

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (!isTransientError(err) || attempt === maxRetries - 1) {
        throw err;
      }
      const jitter = Math.floor(Math.random() * 60);
      const delayMs = baseDelay * Math.pow(2, attempt) + jitter;
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }
  throw lastError;
}

// ============================================================================
// PER-USER OFFLINE CACHE & DURABLE PENDING SYNC QUEUE
// ============================================================================
export function loadUserCachedProjects(
  userId: string,
  options?: CloudStorageDriverOptions
): ProjectData[] {
  const raw = readStorageItem(`${CACHE_KEY_PREFIX}${userId}`, options);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ProjectData[]) : [];
  } catch {
    return [];
  }
}

export function saveUserCachedProjects(
  userId: string,
  projects: ProjectData[],
  options?: CloudStorageDriverOptions
): void {
  writeStorageItem(`${CACHE_KEY_PREFIX}${userId}`, JSON.stringify(projects), options);
}

export function loadUserDeletedCachedProjects(
  userId: string,
  options?: CloudStorageDriverOptions
): ProjectData[] {
  const raw = readStorageItem(`${DELETED_CACHE_KEY_PREFIX}${userId}`, options);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ProjectData[]) : [];
  } catch {
    return [];
  }
}

export function saveUserDeletedCachedProjects(
  userId: string,
  projects: ProjectData[],
  options?: CloudStorageDriverOptions
): void {
  writeStorageItem(`${DELETED_CACHE_KEY_PREFIX}${userId}`, JSON.stringify(projects), options);
}

export function loadPendingSyncQueue(
  userId: string,
  options?: CloudStorageDriverOptions
): PendingSyncOperation[] {
  const raw = readStorageItem(`${QUEUE_KEY_PREFIX}${userId}`, options);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as PendingSyncOperation[]) : [];
  } catch {
    return [];
  }
}

export function savePendingSyncQueue(
  userId: string,
  queue: PendingSyncOperation[],
  options?: CloudStorageDriverOptions
): void {
  writeStorageItem(`${QUEUE_KEY_PREFIX}${userId}`, JSON.stringify(queue), options);
}

export function enqueuePendingSyncOp(
  userId: string,
  op: Omit<PendingSyncOperation, 'id' | 'queuedAt' | 'attempts'> & {
    id?: string;
    queuedAt?: string;
    attempts?: number;
  },
  options?: CloudStorageDriverOptions
): PendingSyncOperation[] {
  const existing = loadPendingSyncQueue(userId, options);
  const nextOp: PendingSyncOperation = {
    ...op,
    id: op.id ?? generateId('syncop'),
    queuedAt: op.queuedAt ?? new Date().toISOString(),
    attempts: op.attempts ?? 0,
  };

  // Coalesce consecutive operations for the same project so offline edits stay compact
  const filtered = existing.filter((item) => {
    if (item.clientProjectId !== nextOp.clientProjectId) return true;
    if (nextOp.kind === 'soft-delete' || nextOp.kind === 'restore') return false;
    if (nextOp.kind === 'upsert' && (item.kind === 'upsert' || item.kind === 'rename')) return false;
    if (nextOp.kind === 'rename' && item.kind === 'rename') return false;
    return true;
  });

  // Preserve the earliest expectedVersion when coalescing offline edits so conflict protection holds!
  const prior = existing.find((item) => item.clientProjectId === nextOp.clientProjectId);
  if (prior?.expectedVersion !== undefined && nextOp.expectedVersion === undefined) {
    nextOp.expectedVersion = prior.expectedVersion;
  }
  if (prior?.cloudId && !nextOp.cloudId) {
    nextOp.cloudId = prior.cloudId;
  }

  const nextQueue = [...filtered, nextOp];
  savePendingSyncQueue(userId, nextQueue, options);
  return nextQueue;
}

export function clearPendingSyncOpsForProject(
  userId: string,
  clientProjectId: string,
  options?: CloudStorageDriverOptions
): void {
  const existing = loadPendingSyncQueue(userId, options);
  const next = existing.filter((op) => op.clientProjectId !== clientProjectId);
  if (next.length !== existing.length) {
    savePendingSyncQueue(userId, next, options);
  }
}

// ============================================================================
// SAFE FILENAME & ATTACHMENT VALIDATION + SUPABASE STORAGE (`project-assets`)
// ============================================================================
export function sanitizeAttachmentFilename(rawName: string): string {
  const base = rawName
    .replace(/\\/g, '/')
    .split('/')
    .pop()
    ?.replace(/\0/g, '')
    .trim() || 'attachment.bin';
  const cleaned = base
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 120);
  return cleaned || 'attachment.bin';
}

export function validateProjectStoragePath(storagePath: string, expectedOwnerId?: string): boolean {
  if (!storagePath || storagePath.length > 512) return false;
  if (storagePath.includes('..') || storagePath.includes('\\') || storagePath.includes('\0')) {
    return false;
  }
  if (storagePath.startsWith('/') || storagePath.endsWith('/')) return false;
  const parts = storagePath.split('/');
  if (parts.length < 3) return false;
  if (expectedOwnerId && parts[0] !== expectedOwnerId) return false;
  return true;
}

export function validateAttachmentInput(
  fileName: string,
  mimeType: string,
  sizeBytes: number
): { valid: boolean; error?: string; safeFileName: string; normalizedMime: string } {
  const safeFileName = sanitizeAttachmentFilename(fileName);
  const extMatch = safeFileName.toLowerCase().match(/(\.[a-z0-9]+)$/);
  const ext = extMatch ? extMatch[1] : '';

  if (!Number.isFinite(sizeBytes) || sizeBytes < 0) {
    return { valid: false, error: 'Invalid file size.', safeFileName, normalizedMime: mimeType };
  }
  if (sizeBytes > MAX_ATTACHMENT_SIZE_BYTES) {
    return {
      valid: false,
      error: `File exceeds the 50 MB cloud attachment limit (${(sizeBytes / (1024 * 1024)).toFixed(1)} MB).`,
      safeFileName,
      normalizedMime: mimeType,
    };
  }

  const normalizedMime = (mimeType || 'application/octet-stream').toLowerCase().trim();
  const mimeAllowed = ALLOWED_ATTACHMENT_MIME_TYPES.has(normalizedMime);
  const extAllowed = ext !== '' && ALLOWED_ATTACHMENT_EXTENSIONS.has(ext);
  if (!mimeAllowed && !extAllowed) {
    return {
      valid: false,
      error: `Unsupported file type (${ext || normalizedMime}). Allowed: PDF, PNG, JPG, WebP, GIF, DXF, JSON, XLSX, CSV, .bluespace.`,
      safeFileName,
      normalizedMime,
    };
  }

  return {
    valid: true,
    safeFileName,
    normalizedMime: mimeAllowed ? normalizedMime : 'application/octet-stream',
  };
}

export function inferAttachmentKind(fileName: string, mimeType: string): ProjectAttachmentKind {
  const lowerName = fileName.toLowerCase();
  const lowerMime = mimeType.toLowerCase();
  if (lowerName.endsWith('.bluespace')) return 'backup';
  if (lowerName.endsWith('.dxf')) return 'dxf';
  if (lowerName.endsWith('.xlsx') || lowerName.endsWith('.csv')) return 'boq';
  if (lowerMime === 'application/pdf' || lowerName.endsWith('.pdf')) return 'pdf';
  if (lowerMime.startsWith('image/')) return 'image';
  return 'attachment';
}

function dataUrlToBlob(dataUrl: string): { blob: Blob; mimeType: string; ext: string } | null {
  const match = dataUrl.match(/^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!match) return null;
  const mimeType = match[1].toLowerCase();
  const b64 = match[2].replace(/\s+/g, '');
  const binary =
    typeof atob === 'function'
      ? atob(b64)
      : Buffer.from(b64, 'base64').toString('binary');
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const ext =
    mimeType === 'image/png'
      ? 'png'
      : mimeType === 'image/webp'
        ? 'webp'
        : mimeType === 'image/gif'
          ? 'gif'
          : 'jpg';
  return { blob: new Blob([bytes], { type: mimeType }), mimeType, ext };
}

export async function uploadProjectAttachment(
  userId: string,
  cloudProjectId: string,
  file: Blob | File,
  input: {
    fileName?: string;
    mimeType?: string;
    kind?: ProjectAttachmentKind;
  } = {},
  options?: CloudStorageDriverOptions
): Promise<{ ok: boolean; attachment?: ProjectAttachmentRecord; error?: string }> {
  const sb = getClient(options);
  if (!sb) {
    return { ok: false, error: 'Supabase cloud storage is not configured.' };
  }
  if (!isDeviceOnline(options)) {
    return { ok: false, error: 'You are currently offline. Reconnect to upload cloud attachments.' };
  }

  const actor = await resolveVerifiedActorUserId(sb, userId);
  if (!actor.ok) {
    return { ok: false, error: actor.error };
  }

  const rawName = input.fileName || ('name' in file && typeof file.name === 'string' ? file.name : 'attachment.bin');
  const rawMime = input.mimeType || file.type || 'application/octet-stream';
  const validation = validateAttachmentInput(rawName, rawMime, file.size);
  if (!validation.valid) {
    return { ok: false, error: validation.error };
  }

  // Always resolve authoritative project ownership from Supabase RLS before uploading to Storage
  // so attachments remain owned by the parent project's owner (including when SUPER_ADMIN uploads)
  // and unauthorized cross-user uploads fail closed before creating any Storage object.
  let authoritativeOwnerId: string;
  try {
    const { data: parentRow, error: parentErr } = await sb
      .from('user_projects')
      .select('id, owner_user_id')
      .eq('id', cloudProjectId)
      .maybeSingle();
    if (parentErr) {
      return { ok: false, error: parentErr.message };
    }
    const resolvedParent = parentRow as { id?: string; owner_user_id?: string } | null;
    if (!resolvedParent?.id || !resolvedParent.owner_user_id) {
      return {
        ok: false,
        error: 'Project not found or you do not have permission to attach files to it.',
      };
    }
    authoritativeOwnerId = resolvedParent.owner_user_id;
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to verify project ownership for upload.',
    };
  }

  const attachmentId = generateId('att');
  const storagePath = `${authoritativeOwnerId}/${cloudProjectId}/${attachmentId}-${validation.safeFileName}`;
  if (!validateProjectStoragePath(storagePath, authoritativeOwnerId)) {
    return { ok: false, error: 'Invalid storage object path.' };
  }

  const kind = input.kind ?? inferAttachmentKind(validation.safeFileName, validation.normalizedMime);

  try {
    const uploadResult = await withExponentialBackoff(async () => {
      const { error } = await sb.storage
        .from(PROJECT_ASSETS_BUCKET)
        .upload(storagePath, file, {
          contentType: validation.normalizedMime,
          upsert: false,
        });
      if (error) throw new Error(error.message);
      return true;
    }, options);

    if (!uploadResult) {
      return { ok: false, error: 'Failed to upload file to Supabase Storage.' };
    }

    const { data, error: insertErr } = await sb
      .from('project_attachments')
      .insert({
        project_id: cloudProjectId,
        owner_user_id: authoritativeOwnerId,
        kind,
        file_name: validation.safeFileName,
        mime_type: validation.normalizedMime,
        size_bytes: file.size,
        storage_bucket: PROJECT_ASSETS_BUCKET,
        storage_path: storagePath,
      })
      .select('*')
      .single();

    if (insertErr || !data) {
      // Clean up orphaned storage object if metadata insert fails
      await sb.storage.from(PROJECT_ASSETS_BUCKET).remove([storagePath]).catch(() => {});
      return {
        ok: false,
        error: insertErr?.message || 'Could not record attachment metadata in database.',
      };
    }

    return { ok: true, attachment: mapDbAttachmentRow(data as DbAttachmentRow) };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Attachment upload failed.',
    };
  }
}

export async function listProjectAttachments(
  cloudProjectId: string,
  options?: CloudStorageDriverOptions
): Promise<{ ok: boolean; attachments: ProjectAttachmentRecord[]; error?: string }> {
  const sb = getClient(options);
  if (!sb) return { ok: false, attachments: [], error: 'Supabase not configured.' };
  const actor = await resolveVerifiedActorUserId(sb, 'verified-by-rls');
  if (!actor.ok) return { ok: false, attachments: [], error: actor.error };
  try {
    const { data, error } = await sb
      .from('project_attachments')
      .select('*')
      .eq('project_id', cloudProjectId)
      .is('deleted_at', null)
      .order('created_at', { ascending: false });

    if (error) return { ok: false, attachments: [], error: error.message };
    return {
      ok: true,
      attachments: (Array.isArray(data) ? data : []).map((row) =>
        mapDbAttachmentRow(row as DbAttachmentRow)
      ),
    };
  } catch (err) {
    return {
      ok: false,
      attachments: [],
      error: err instanceof Error ? err.message : 'Failed to list attachments.',
    };
  }
}

export async function getAttachmentSignedUrl(
  storagePath: string,
  expiresInSeconds = 3600,
  options?: CloudStorageDriverOptions
): Promise<{ ok: boolean; signedUrl?: string; error?: string }> {
  const sb = getClient(options);
  if (!sb) return { ok: false, error: 'Supabase not configured.' };
  const actor = await resolveVerifiedActorUserId(sb, 'verified-by-rls');
  if (!actor.ok) return { ok: false, error: actor.error };
  if (!validateProjectStoragePath(storagePath)) {
    return { ok: false, error: 'Invalid storage path.' };
  }
  try {
    const { data, error } = await sb.storage
      .from(PROJECT_ASSETS_BUCKET)
      .createSignedUrl(storagePath, expiresInSeconds);
    if (error || !data?.signedUrl) {
      return { ok: false, error: error?.message || 'Unable to generate download URL.' };
    }
    return { ok: true, signedUrl: data.signedUrl };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to generate signed URL.',
    };
  }
}

export async function deleteProjectAttachment(
  attachment: Pick<ProjectAttachmentRecord, 'id' | 'storagePath'>,
  options?: CloudStorageDriverOptions
): Promise<{ ok: boolean; error?: string }> {
  const sb = getClient(options);
  if (!sb) return { ok: false, error: 'Supabase not configured.' };
  const actor = await resolveVerifiedActorUserId(sb, 'verified-by-rls');
  if (!actor.ok) return { ok: false, error: actor.error };
  if (!validateProjectStoragePath(attachment.storagePath)) {
    return { ok: false, error: 'Invalid attachment storage path.' };
  }
  try {
    const { data: deletedRows, error: dbErr } = await sb
      .from('project_attachments')
      .delete()
      .eq('id', attachment.id)
      .select('id, storage_path');
    if (dbErr) return { ok: false, error: dbErr.message };
    if (!Array.isArray(deletedRows) || deletedRows.length === 0) {
      return {
        ok: false,
        error: 'Attachment not found or you do not have permission to delete it.',
      };
    }

    const removedPath =
      typeof (deletedRows[0] as { storage_path?: unknown })?.storage_path === 'string'
        ? (deletedRows[0] as { storage_path: string }).storage_path
        : attachment.storagePath;
    await sb.storage.from(PROJECT_ASSETS_BUCKET).remove([removedPath]).catch(() => {});
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to delete attachment.',
    };
  }
}

async function offloadHeavyOverlayToStorage(
  projectOwnerUserId: string,
  cloudProjectId: string,
  project: ProjectData,
  options?: CloudStorageDriverOptions
): Promise<ProjectData> {
  const overlay = project.aiDrawingImport?.referenceOverlay;
  if (!overlay || overlay.storagePath || !overlay.dataUrl?.startsWith('data:image/')) {
    return project;
  }
  // Offload overlays larger than 64 KB to Supabase Storage so PostgreSQL rows stay fast
  if (overlay.dataUrl.length < 64 * 1024) {
    return project;
  }
  const decoded = dataUrlToBlob(overlay.dataUrl);
  if (!decoded) return project;

  const uploaded = await uploadProjectAttachment(
    projectOwnerUserId,
    cloudProjectId,
    decoded.blob,
    {
      fileName: `drawing-overlay-${project.id}.${decoded.ext}`,
      mimeType: decoded.mimeType,
      kind: 'drawing',
    },
    options
  );

  if (!uploaded.ok || !uploaded.attachment) {
    return project;
  }

  return {
    ...project,
    aiDrawingImport: {
      ...project.aiDrawingImport!,
      referenceOverlay: {
        ...overlay,
        storageBucket: uploaded.attachment.storageBucket,
        storagePath: uploaded.attachment.storagePath,
        dataUrl: '', // stored in Supabase Storage instead of bloating JSONB
      },
    },
  };
}

export async function hydrateProjectOverlayFromStorage(
  project: ProjectData,
  options?: CloudStorageDriverOptions
): Promise<ProjectData> {
  const overlay = project.aiDrawingImport?.referenceOverlay;
  if (!overlay?.storagePath || overlay.dataUrl) {
    return project;
  }
  const signed = await getAttachmentSignedUrl(overlay.storagePath, 3600, options);
  if (!signed.ok || !signed.signedUrl) return project;
  return {
    ...project,
    aiDrawingImport: {
      ...project.aiDrawingImport!,
      referenceOverlay: {
        ...overlay,
        dataUrl: signed.signedUrl,
      },
    },
  };
}

// ============================================================================
// CLOUD PROJECT CRUD, VERSIONING & OPTIMISTIC CONCURRENCY CONFLICT PROTECTION
// ============================================================================
export async function listProjectOwnerDirectory(
  options?: CloudStorageDriverOptions
): Promise<Record<string, ProjectOwnerSummary>> {
  const sb = getClient(options);
  if (!sb || typeof sb.rpc !== 'function') return {};
  const actor = await resolveVerifiedActorUserId(sb, 'verified-by-rls');
  if (!actor.ok) return {};
  try {
    const { data, error } = await sb.rpc('admin_list_employee_profiles');
    if (error || !Array.isArray(data)) return {};
    const directory: Record<string, ProjectOwnerSummary> = {};
    for (const raw of data) {
      if (!raw || typeof raw !== 'object') continue;
      const row = raw as Record<string, unknown>;
      const authUserId = typeof row.auth_user_id === 'string' ? row.auth_user_id : '';
      if (!authUserId) continue;
      directory[authUserId] = {
        authUserId,
        fullName: typeof row.full_name === 'string' && row.full_name.trim() ? row.full_name.trim() : 'Blue Space User',
        email: typeof row.email === 'string' ? row.email.trim() : '',
        employeeId: typeof row.employee_id === 'string' ? row.employee_id.trim() : '',
        role: typeof row.role === 'string' ? row.role.trim() : 'EMPLOYEE',
      };
    }
    return directory;
  } catch {
    return {};
  }
}

export async function listCloudProjects(
  userId: string,
  params: {
    includeDeleted?: boolean;
    /** Requests cross-user project scope; enforced in PostgreSQL RLS strictly for approved SUPER_ADMIN */
    allOwnersForSuperAdmin?: boolean;
    /** Backward-compatible alias for allOwnersForSuperAdmin */
    allOwnersForAdmin?: boolean;
  } = {},
  options?: CloudStorageDriverOptions
): Promise<{
  ok: boolean;
  activeProjects: ProjectData[];
  deletedProjects: ProjectData[];
  error?: string;
}> {
  const sb = getClient(options);
  const includeAllOwners = Boolean(params.allOwnersForSuperAdmin || params.allOwnersForAdmin);

  if (!sb) {
    return {
      ok: false,
      activeProjects: loadUserCachedProjects(userId, options),
      deletedProjects: loadUserDeletedCachedProjects(userId, options),
      error: 'Supabase cloud storage is not configured.',
    };
  }

  const actor = await resolveVerifiedActorUserId(sb, userId);
  if (!actor.ok) {
    return {
      ok: false,
      activeProjects: [],
      deletedProjects: [],
      error: actor.error,
    };
  }
  const actorUserId = actor.userId;

  if (!isDeviceOnline(options)) {
    return {
      ok: false,
      activeProjects: includeAllOwners ? [] : loadUserCachedProjects(actorUserId, options),
      deletedProjects: includeAllOwners ? [] : loadUserDeletedCachedProjects(actorUserId, options),
      error: 'Offline — showing cached projects.',
    };
  }

  try {
    const rows = await withExponentialBackoff(async () => {
      let query = sb
        .from('user_projects')
        .select('*')
        .order('updated_at', { ascending: false });

      if (!includeAllOwners) {
        query = query.eq('owner_user_id', actorUserId);
      }
      if (!params.includeDeleted) {
        query = query.is('deleted_at', null);
      }

      const { data, error } = await query;
      if (error) throw new Error(error.message);
      return (Array.isArray(data) ? data : []) as DbProjectRow[];
    }, options);

    const scopedRows = includeAllOwners
      ? rows
      : rows.filter((row) => row.owner_user_id === actorUserId);

    // Prevent client_project_id collisions when SUPER_ADMIN views projects from multiple owners
    const actorOwnedClientIds = new Set<string>();
    if (includeAllOwners) {
      for (const row of scopedRows) {
        if (row.owner_user_id === actorUserId && row.client_project_id) {
          actorOwnedClientIds.add(row.client_project_id);
        }
      }
    }
    const usedWorkspaceIds = new Set<string>();

    const activeProjects: ProjectData[] = [];
    const deletedProjects: ProjectData[] = [];

    for (const row of scopedRows) {
      const mapped = mapDbRowToProject(row);
      const isForeign = row.owner_user_id !== actorUserId;
      if (
        includeAllOwners &&
        (usedWorkspaceIds.has(mapped.id) || (isForeign && actorOwnedClientIds.has(mapped.id)))
      ) {
        mapped.id = `${mapped.id}::${row.id}`;
      }
      usedWorkspaceIds.add(mapped.id);

      if (row.deleted_at) {
        deletedProjects.push(mapped);
      } else {
        activeProjects.push(mapped);
      }
    }

    if (!includeAllOwners) {
      saveUserCachedProjects(actorUserId, activeProjects, options);
      if (params.includeDeleted) {
        saveUserDeletedCachedProjects(actorUserId, deletedProjects, options);
      }
    }

    return { ok: true, activeProjects, deletedProjects };
  } catch (err) {
    const authOrPermErr = isPermissionOrAuthError(err);
    return {
      ok: false,
      activeProjects:
        authOrPermErr || includeAllOwners ? [] : loadUserCachedProjects(actorUserId, options),
      deletedProjects:
        authOrPermErr || includeAllOwners
          ? []
          : loadUserDeletedCachedProjects(actorUserId, options),
      error: err instanceof Error ? err.message : 'Failed to load cloud projects.',
    };
  }
}

/**
 * Inserts an immutable version snapshot row into `public.project_versions`.
 * Strictly uses INSERT (never UPDATE or UPSERT) to comply with Migration 007's
 * `REVOKE UPDATE ON TABLE public.project_versions FROM authenticated` policy.
 */
async function createVersionSnapshotRow(
  sb: SupabaseClient,
  row: DbProjectRow,
  actorUserId: string,
  changeSummary: string
): Promise<void> {
  const { error } = await sb.from('project_versions').insert({
    project_id: row.id,
    owner_user_id: row.owner_user_id,
    version_number: row.version,
    change_summary: changeSummary,
    project_data: row.project_data,
    metadata: row.metadata ?? {},
    created_by: actorUserId,
  });
  if (error) {
    const errCode = 'code' in error ? String((error as { code?: unknown }).code ?? '') : '';
    const errMsg = String(error.message ?? '').toLowerCase();
    // Ignore idempotent duplicate snapshot for the exact (project_id, version_number)
    if (errCode === '23505' || errMsg.includes('duplicate key')) {
      return;
    }
    throw new Error(error.message || 'Failed to record project version snapshot.');
  }
}

export async function upsertCloudProject(
  userId: string,
  project: ProjectData,
  params: {
    expectedVersion?: number;
    changeSummary?: string;
    createVersionSnapshot?: boolean;
    forceOverwrite?: boolean;
    queueOnOffline?: boolean;
  } = {},
  options?: CloudStorageDriverOptions
): Promise<UpsertCloudProjectResult> {
  const sb = getClient(options);
  const queueOnOffline = params.queueOnOffline !== false;

  if (!sb) {
    const offlineProject: ProjectData = {
      ...project,
      ownerUserId: project.ownerUserId ?? userId,
      syncStatus: 'local-only',
    };
    return {
      ok: false,
      project: offlineProject,
      queuedOffline: false,
      error: 'Supabase is not configured; saved to local cache.',
    };
  }

  const actor = await resolveVerifiedActorUserId(sb, userId);
  if (!actor.ok) {
    return {
      ok: false,
      queuedOffline: false,
      error: actor.error,
    };
  }
  const actorUserId = actor.userId;

  if (!isDeviceOnline(options)) {
    const offlineProject: ProjectData = {
      ...project,
      ownerUserId: project.ownerUserId ?? actorUserId,
      syncStatus: 'offline',
    };
    if (queueOnOffline) {
      enqueuePendingSyncOp(
        actorUserId,
        {
          kind: 'upsert',
          clientProjectId: project.id,
          cloudId: project.cloudId,
          expectedVersion: params.expectedVersion ?? project.cloudVersion,
          projectSnapshot: offlineProject,
          changeSummary: params.changeSummary ?? 'Offline auto-save',
          createVersionSnapshot: params.createVersionSnapshot,
        },
        options
      );
    }
    return {
      ok: false,
      project: offlineProject,
      queuedOffline: queueOnOffline,
      error: 'Device is offline; queued for automatic cloud sync when online.',
    };
  }

  try {
    const result = await withExponentialBackoff(async (): Promise<UpsertCloudProjectResult> => {
      // Check if project already exists in Supabase.
      // When cloudId is present, fail closed if RLS denies access or row no longer exists —
      // never silently fall through to INSERT a duplicate owned by the caller!
      let existingRow: DbProjectRow | null = null;
      if (project.cloudId) {
        const { data, error } = await sb
          .from('user_projects')
          .select('*')
          .eq('id', project.cloudId)
          .maybeSingle();
        if (error) throw new Error(error.message);
        existingRow = (data as DbProjectRow | null) ?? null;
        if (!existingRow) {
          return {
            ok: false,
            error: 'Project not found or you do not have permission to modify it.',
          };
        }
      } else {
        const { data, error } = await sb
          .from('user_projects')
          .select('*')
          .eq('owner_user_id', actorUserId)
          .eq('client_project_id', project.id)
          .maybeSingle();
        if (error) throw new Error(error.message);
        existingRow = (data as DbProjectRow | null) ?? null;
      }

      const expectedVersion = params.expectedVersion ?? project.cloudVersion;

      // Optimistic Concurrency Conflict Detection
      if (
        existingRow &&
        !params.forceOverwrite &&
        expectedVersion !== undefined &&
        existingRow.version > expectedVersion
      ) {
        const remoteProject = mapDbRowToProject(existingRow);
        return {
          ok: false,
          conflict: {
            clientProjectId: project.id,
            cloudId: existingRow.id,
            projectName: project.name,
            localVersion: expectedVersion,
            remoteVersion: existingRow.version,
            localUpdatedAt: project.updatedAt,
            remoteUpdatedAt: existingRow.updated_at,
            localProject: {
              ...project,
              cloudId: existingRow.id,
              ownerUserId: existingRow.owner_user_id,
              syncStatus: 'conflict',
            },
            remoteProject,
          },
          error: `Sync conflict detected: "${project.name}" was updated on another device (cloud v${existingRow.version} vs local v${expectedVersion}).`,
        };
      }

      const contentHash = computeProjectContentHash(project);

      // Skip redundant write if content is identical and not deleted/restored
      if (
        existingRow &&
        !existingRow.deleted_at &&
        existingRow.content_hash === contentHash &&
        existingRow.name === project.name &&
        !params.createVersionSnapshot
      ) {
        const synced = mapDbRowToProject(existingRow);
        clearPendingSyncOpsForProject(actorUserId, project.id, options);
        return { ok: true, project: synced };
      }

      const metadata = extractProjectMetadata(project);

      if (!existingRow) {
        // Insert new cloud project owned strictly by the verified authenticated user
        const cleanData = stripTransientCloudFields(project);
        const { data: inserted, error: insertErr } = await sb
          .from('user_projects')
          .insert({
            client_project_id: project.id,
            owner_user_id: actorUserId,
            name: project.name.trim() || 'Untitled Project',
            ref_code: project.refCode || '',
            project_type: project.projectType || 'Residential',
            building_type: project.buildingType || null,
            status: project.status || 'Active',
            description: project.description || '',
            metadata,
            project_data: cleanData,
            version: 1,
            content_hash: contentHash,
            last_modified_by: actorUserId,
            deleted_at: null,
          })
          .select('*')
          .single();

        if (insertErr || !inserted) {
          throw new Error(insertErr?.message || 'Failed to create project in Supabase.');
        }

        let insertedRow = inserted as DbProjectRow;

        // Offload large base64 drawing underlay to Supabase Storage under project owner's folder
        const offloaded = await offloadHeavyOverlayToStorage(
          insertedRow.owner_user_id,
          insertedRow.id,
          project,
          options
        );
        if (
          offloaded.aiDrawingImport?.referenceOverlay?.storagePath &&
          !project.aiDrawingImport?.referenceOverlay?.storagePath
        ) {
          const cleanOffloaded = stripTransientCloudFields(offloaded);
          const { data: updatedAfterOffload } = await sb
            .from('user_projects')
            .update({
              project_data: cleanOffloaded,
              content_hash: computeProjectContentHash(offloaded),
            })
            .eq('id', insertedRow.id)
            .select('*')
            .single();
          if (updatedAfterOffload) {
            insertedRow = updatedAfterOffload as DbProjectRow;
          }
        }

        // Always create append-only version 1 snapshot on initial creation
        await createVersionSnapshotRow(
          sb,
          insertedRow,
          actorUserId,
          params.changeSummary || 'Initial project creation'
        );

        clearPendingSyncOpsForProject(actorUserId, project.id, options);
        return { ok: true, project: mapDbRowToProject(insertedRow) };
      }

      // Update existing cloud project while strictly preserving existingRow.owner_user_id
      const offloadedProject = await offloadHeavyOverlayToStorage(
        existingRow.owner_user_id,
        existingRow.id,
        project,
        options
      );
      const cleanData = stripTransientCloudFields(offloadedProject);
      const nextVersion = existingRow.version + 1;
      const updateQuery = sb
        .from('user_projects')
        .update({
          name: offloadedProject.name.trim() || existingRow.name,
          ref_code: offloadedProject.refCode || existingRow.ref_code,
          project_type: offloadedProject.projectType || existingRow.project_type,
          building_type: offloadedProject.buildingType || null,
          status: offloadedProject.status || existingRow.status,
          description: offloadedProject.description ?? existingRow.description,
          metadata,
          project_data: cleanData,
          version: nextVersion,
          content_hash: computeProjectContentHash(offloadedProject),
          last_modified_by: actorUserId,
          deleted_at: null,
        })
        .eq('id', existingRow.id);

      const scopedUpdate = params.forceOverwrite
        ? updateQuery
        : updateQuery.eq('version', existingRow.version);

      const { data: updatedRows, error: updateErr } = await scopedUpdate.select('*');
      if (updateErr) throw new Error(updateErr.message);

      const updatedRow = Array.isArray(updatedRows) ? (updatedRows[0] as DbProjectRow | undefined) : undefined;
      if (!updatedRow) {
        // Race condition: another device incremented version mid-flight, or RLS blocked UPDATE
        const { data: latest } = await sb
          .from('user_projects')
          .select('*')
          .eq('id', existingRow.id)
          .maybeSingle();
        if (latest) {
          const latestRow = latest as DbProjectRow;
          if (latestRow.version > existingRow.version) {
            return {
              ok: false,
              conflict: {
                clientProjectId: project.id,
                cloudId: latestRow.id,
                projectName: project.name,
                localVersion: expectedVersion ?? existingRow.version,
                remoteVersion: latestRow.version,
                localUpdatedAt: project.updatedAt,
                remoteUpdatedAt: latestRow.updated_at,
                localProject: {
                  ...project,
                  cloudId: latestRow.id,
                  ownerUserId: latestRow.owner_user_id,
                  syncStatus: 'conflict',
                },
                remoteProject: mapDbRowToProject(latestRow),
              },
              error: `Sync conflict detected while saving "${project.name}".`,
            };
          }
          throw new Error('Permission denied: could not update project row.');
        }
        throw new Error('Could not confirm updated project row.');
      }

      if (params.createVersionSnapshot || nextVersion % 5 === 0) {
        await createVersionSnapshotRow(
          sb,
          updatedRow,
          actorUserId,
          params.changeSummary || `Saved revision v${nextVersion}`
        );
      }

      clearPendingSyncOpsForProject(actorUserId, project.id, options);
      const mappedUpdated = mapDbRowToProject(updatedRow);
      // Preserve workspace disambiguated ID if caller edited a colliding foreign project
      if (project.id.includes(`::${updatedRow.id}`)) {
        mappedUpdated.id = project.id;
      }
      return { ok: true, project: mappedUpdated };
    }, options);

    return result;
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Cloud save failed.';
    const shouldQueue = queueOnOffline && !isPermissionOrAuthError(err);
    if (shouldQueue) {
      enqueuePendingSyncOp(
        actorUserId,
        {
          kind: 'upsert',
          clientProjectId: project.id,
          cloudId: project.cloudId,
          expectedVersion: params.expectedVersion ?? project.cloudVersion,
          projectSnapshot: { ...project, syncStatus: 'pending' },
          changeSummary: params.changeSummary ?? 'Queued retry save',
          createVersionSnapshot: params.createVersionSnapshot,
          lastError: errMsg,
        },
        options
      );
    }
    return {
      ok: false,
      project: shouldQueue ? { ...project, syncStatus: 'pending' } : undefined,
      queuedOffline: shouldQueue,
      error: errMsg,
    };
  }
}

export async function renameCloudProject(
  userId: string,
  project: ProjectData,
  newName: string,
  options?: CloudStorageDriverOptions
): Promise<UpsertCloudProjectResult> {
  const trimmed = newName.trim();
  if (!trimmed) {
    return { ok: false, error: 'Project name cannot be empty.' };
  }
  const renamed: ProjectData = {
    ...project,
    name: trimmed,
    updatedAt: new Date().toISOString(),
  };
  return upsertCloudProject(
    userId,
    renamed,
    {
      expectedVersion: project.cloudVersion,
      changeSummary: `Renamed project to "${trimmed}"`,
      createVersionSnapshot: true,
    },
    options
  );
}

export async function duplicateCloudProject(
  userId: string,
  sourceProject: ProjectData,
  newName?: string,
  options?: CloudStorageDriverOptions
): Promise<UpsertCloudProjectResult> {
  const copyName = (newName || `${sourceProject.name} (Copy)`).trim();
  const baseClean = stripTransientCloudFields(sourceProject);
  const duplicated: ProjectData = {
    ...JSON.parse(JSON.stringify(baseClean)),
    id: generateId('proj'),
    refCode: `BS-${String(Math.floor(1000 + Math.random() * 9000))}`,
    name: copyName,
    status: 'Saved',
    updatedAt: new Date().toISOString(),
  };

  return upsertCloudProject(
    userId,
    duplicated,
    {
      changeSummary: `Duplicated from "${sourceProject.name}"`,
      createVersionSnapshot: true,
    },
    options
  );
}

export async function softDeleteCloudProject(
  userId: string,
  project: ProjectData,
  options?: CloudStorageDriverOptions
): Promise<{ ok: boolean; deletedAt?: string; queuedOffline?: boolean; error?: string }> {
  const deletedAt = new Date().toISOString();
  const sb = getClient(options);

  if (!sb) {
    return { ok: true, deletedAt, queuedOffline: false };
  }

  const actor = await resolveVerifiedActorUserId(sb, userId);
  if (!actor.ok) {
    return { ok: false, queuedOffline: false, error: actor.error };
  }
  const actorUserId = actor.userId;

  if (!isDeviceOnline(options)) {
    enqueuePendingSyncOp(
      actorUserId,
      {
        kind: 'soft-delete',
        clientProjectId: project.id,
        cloudId: project.cloudId,
        projectSnapshot: { ...project, deletedAt },
      },
      options
    );
    return { ok: true, deletedAt, queuedOffline: true };
  }

  try {
    await withExponentialBackoff(async () => {
      let query = sb
        .from('user_projects')
        .update({ deleted_at: deletedAt, last_modified_by: actorUserId });
      query = project.cloudId
        ? query.eq('id', project.cloudId)
        : query.eq('owner_user_id', actorUserId).eq('client_project_id', project.id);
      const { data: updatedRows, error } = await query.select('id');
      if (error) throw new Error(error.message);
      if (!Array.isArray(updatedRows) || updatedRows.length === 0) {
        throw new Error('Project not found or you do not have permission to delete it.');
      }
    }, options);

    clearPendingSyncOpsForProject(actorUserId, project.id, options);
    return { ok: true, deletedAt };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Failed to delete project in cloud.';
    const shouldQueue = !isPermissionOrAuthError(err);
    if (shouldQueue) {
      enqueuePendingSyncOp(
        actorUserId,
        {
          kind: 'soft-delete',
          clientProjectId: project.id,
          cloudId: project.cloudId,
          projectSnapshot: { ...project, deletedAt },
          lastError: errMsg,
        },
        options
      );
    }
    return { ok: false, deletedAt: shouldQueue ? deletedAt : undefined, queuedOffline: shouldQueue, error: errMsg };
  }
}

export async function restoreCloudProject(
  userId: string,
  project: ProjectData,
  options?: CloudStorageDriverOptions
): Promise<{ ok: boolean; project?: ProjectData; queuedOffline?: boolean; error?: string }> {
  const sb = getClient(options);

  if (!sb) {
    const restoredLocal: ProjectData = {
      ...project,
      deletedAt: null,
      updatedAt: new Date().toISOString(),
      syncStatus: 'local-only',
    };
    return { ok: true, project: restoredLocal, queuedOffline: false };
  }

  const actor = await resolveVerifiedActorUserId(sb, userId);
  if (!actor.ok) {
    return { ok: false, queuedOffline: false, error: actor.error };
  }
  const actorUserId = actor.userId;

  if (!isDeviceOnline(options)) {
    const restoredLocal: ProjectData = {
      ...project,
      deletedAt: null,
      updatedAt: new Date().toISOString(),
      syncStatus: 'offline',
    };
    enqueuePendingSyncOp(
      actorUserId,
      {
        kind: 'restore',
        clientProjectId: project.id,
        cloudId: project.cloudId,
        projectSnapshot: restoredLocal,
      },
      options
    );
    return { ok: true, project: restoredLocal, queuedOffline: true };
  }

  try {
    const restoredRow = await withExponentialBackoff(async () => {
      let query = sb
        .from('user_projects')
        .update({ deleted_at: null, last_modified_by: actorUserId });
      query = project.cloudId
        ? query.eq('id', project.cloudId)
        : query.eq('owner_user_id', actorUserId).eq('client_project_id', project.id);
      const { data, error } = await query.select('*').single();
      if (error || !data) {
        throw new Error(
          error?.message || 'Project could not be restored or you do not have permission.'
        );
      }
      return data as DbProjectRow;
    }, options);

    clearPendingSyncOpsForProject(actorUserId, project.id, options);
    const mapped = mapDbRowToProject(restoredRow);
    if (project.id.includes(`::${restoredRow.id}`)) {
      mapped.id = project.id;
    }
    return { ok: true, project: mapped };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to restore project from cloud.',
    };
  }
}

export async function permanentlyDeleteCloudProject(
  userId: string,
  project: ProjectData,
  options?: CloudStorageDriverOptions
): Promise<{ ok: boolean; error?: string }> {
  const sb = getClient(options);
  if (!sb) return { ok: true };
  const actor = await resolveVerifiedActorUserId(sb, userId);
  if (!actor.ok) return { ok: false, error: actor.error };
  const actorUserId = actor.userId;

  if (!isDeviceOnline(options)) {
    return { ok: false, error: 'Permanent deletion requires an active internet connection.' };
  }

  try {
    // Verify project accessibility first and collect attachment storage paths before CASCADE delete
    let storagePathsToRemove: string[] = [];
    if (project.cloudId) {
      const { data: targetRow, error: checkErr } = await sb
        .from('user_projects')
        .select('id')
        .eq('id', project.cloudId)
        .maybeSingle();
      if (checkErr) return { ok: false, error: checkErr.message };
      if (!targetRow) {
        return {
          ok: false,
          error: 'Project not found or you do not have permission to delete it.',
        };
      }
      const { attachments } = await listProjectAttachments(project.cloudId, options);
      storagePathsToRemove = attachments
        .map((a) => a.storagePath)
        .filter((p) => validateProjectStoragePath(p));
    }

    let query = sb.from('user_projects').delete();
    query = project.cloudId
      ? query.eq('id', project.cloudId)
      : query.eq('owner_user_id', actorUserId).eq('client_project_id', project.id);
    const { data: deletedRows, error } = await query.select('id');
    if (error) return { ok: false, error: error.message };
    if (!Array.isArray(deletedRows) || deletedRows.length === 0) {
      return {
        ok: false,
        error: 'Project not found or you do not have permission to delete it.',
      };
    }

    if (storagePathsToRemove.length > 0) {
      await sb.storage.from(PROJECT_ASSETS_BUCKET).remove(storagePathsToRemove).catch(() => {});
    }

    clearPendingSyncOpsForProject(actorUserId, project.id, options);
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Permanent deletion failed.',
    };
  }
}

export async function listProjectVersions(
  cloudProjectId: string,
  options?: CloudStorageDriverOptions
): Promise<{ ok: boolean; versions: ProjectVersionRecord[]; error?: string }> {
  const sb = getClient(options);
  if (!sb) return { ok: false, versions: [], error: 'Supabase not configured.' };
  const actor = await resolveVerifiedActorUserId(sb, 'verified-by-rls');
  if (!actor.ok) return { ok: false, versions: [], error: actor.error };
  try {
    const { data, error } = await sb
      .from('project_versions')
      .select('*')
      .eq('project_id', cloudProjectId)
      .order('version_number', { ascending: false })
      .limit(50);

    if (error) return { ok: false, versions: [], error: error.message };
    return {
      ok: true,
      versions: (Array.isArray(data) ? data : []).map((row) =>
        mapDbVersionRow(row as DbVersionRow)
      ),
    };
  } catch (err) {
    return {
      ok: false,
      versions: [],
      error: err instanceof Error ? err.message : 'Failed to load version history.',
    };
  }
}

export async function deleteProjectVersion(
  versionId: string,
  options?: CloudStorageDriverOptions
): Promise<{ ok: boolean; error?: string }> {
  const sb = getClient(options);
  if (!sb) return { ok: false, error: 'Supabase not configured.' };
  const actor = await resolveVerifiedActorUserId(sb, 'verified-by-rls');
  if (!actor.ok) return { ok: false, error: actor.error };
  if (!isDeviceOnline(options)) {
    return { ok: false, error: 'Deleting a version snapshot requires an active internet connection.' };
  }
  try {
    const { data: deletedRows, error } = await sb
      .from('project_versions')
      .delete()
      .eq('id', versionId)
      .select('id');
    if (error) return { ok: false, error: error.message };
    if (!Array.isArray(deletedRows) || deletedRows.length === 0) {
      return {
        ok: false,
        error: 'Version snapshot not found or you do not have permission to delete it.',
      };
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to delete project version.',
    };
  }
}

export async function restoreProjectVersion(
  userId: string,
  currentProject: ProjectData,
  versionId: string,
  options?: CloudStorageDriverOptions
): Promise<UpsertCloudProjectResult> {
  const sb = getClient(options);
  if (!sb) return { ok: false, error: 'Supabase not configured.' };
  const actor = await resolveVerifiedActorUserId(sb, userId);
  if (!actor.ok) return { ok: false, error: actor.error };
  const actorUserId = actor.userId;

  try {
    const { data, error } = await sb
      .from('project_versions')
      .select('*')
      .eq('id', versionId)
      .single();
    if (error || !data) {
      return {
        ok: false,
        error: error?.message || 'Version snapshot not found or access denied.',
      };
    }
    const ver = mapDbVersionRow(data as DbVersionRow);
    if (currentProject.cloudId && ver.projectId !== currentProject.cloudId) {
      return {
        ok: false,
        error: 'Selected version snapshot does not belong to this project.',
      };
    }
    if (!ver.projectData) {
      return { ok: false, error: 'Version snapshot contains no project data.' };
    }
    // Strictly preserve original project ownership when restoring a version (including by SUPER_ADMIN)
    const preservedOwnerId = ver.ownerUserId || currentProject.ownerUserId || actorUserId;
    const restored: ProjectData = {
      ...ver.projectData,
      id: currentProject.id,
      cloudId: currentProject.cloudId ?? ver.projectId,
      ownerUserId: preservedOwnerId,
      cloudVersion: currentProject.cloudVersion,
      updatedAt: new Date().toISOString(),
    };
    return upsertCloudProject(
      actorUserId,
      restored,
      {
        expectedVersion: currentProject.cloudVersion,
        changeSummary: `Restored from version v${ver.versionNumber}`,
        createVersionSnapshot: true,
        queueOnOffline: false,
      },
      options
    );
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to restore project version.',
    };
  }
}

// ============================================================================
// SAFE, VERIFIED localStorage -> SUPABASE MIGRATION
// Never overwrites newer cloud projects; verifies read-back before removing local copies!
// ============================================================================
const INITIAL_PRESET_HASHES = new Map(
  INITIAL_PROJECTS.map((p) => [p.id, computeProjectContentHash(p)])
);

function isUnmodifiedSamplePreset(project: ProjectData): boolean {
  const presetHash = INITIAL_PRESET_HASHES.get(project.id);
  if (!presetHash) return false;
  return computeProjectContentHash(project) === presetHash;
}

export async function migrateLocalProjectsToSupabase(
  userId: string,
  options?: CloudStorageDriverOptions
): Promise<LocalMigrationReport> {
  const sb = getClient(options);
  if (!sb || !isDeviceOnline(options)) {
    return {
      attempted: false,
      migratedCount: 0,
      skippedCount: 0,
      failedCount: 0,
      cleanedLegacyLocalStorage: false,
      errors: [],
    };
  }

  const migrationMarkerKey = `${MIGRATION_KEY_PREFIX}${userId}`;
  const rawLegacyV2 = readStorageItem(STORAGE_KEY, options);
  const rawLegacyV1 = readStorageItem('ananya_space_designer_projects_v1', options);

  if (!rawLegacyV2 && !rawLegacyV1) {
    return {
      attempted: false,
      migratedCount: 0,
      skippedCount: 0,
      failedCount: 0,
      cleanedLegacyLocalStorage: false,
      errors: [],
    };
  }

  // Parse legacy projects safely
  let legacyProjects: ProjectData[] = [];
  try {
    const parsed = JSON.parse(rawLegacyV2 || rawLegacyV1 || '[]');
    if (Array.isArray(parsed)) {
      legacyProjects = parsed.filter(
        (p): p is ProjectData => Boolean(p && typeof p === 'object' && typeof p.id === 'string')
      );
    }
  } catch (err) {
    return {
      attempted: true,
      migratedCount: 0,
      skippedCount: 0,
      failedCount: 1,
      cleanedLegacyLocalStorage: false,
      errors: [err instanceof Error ? err.message : 'Legacy localStorage data could not be parsed.'],
    };
  }

  if (legacyProjects.length === 0) {
    return {
      attempted: false,
      migratedCount: 0,
      skippedCount: 0,
      failedCount: 0,
      cleanedLegacyLocalStorage: false,
      errors: [],
    };
  }

  // Load existing cloud projects for this user to avoid overwriting newer cloud records
  const existingCloud = await listCloudProjects(userId, { includeDeleted: true }, options);
  if (!existingCloud.ok) {
    return {
      attempted: true,
      migratedCount: 0,
      skippedCount: 0,
      failedCount: legacyProjects.length,
      cleanedLegacyLocalStorage: false,
      errors: [existingCloud.error || 'Could not verify existing cloud projects prior to migration.'],
    };
  }

  const allCloudByClientId = new Map<string, ProjectData>();
  for (const p of [...existingCloud.activeProjects, ...existingCloud.deletedProjects]) {
    allCloudByClientId.set(p.id, p);
  }
  const userAlreadyHasCloudProjects = allCloudByClientId.size > 0;

  let migratedCount = 0;
  let skippedCount = 0;
  let failedCount = 0;
  const errors: string[] = [];

  for (const localProj of legacyProjects) {
    const cloudMatch = allCloudByClientId.get(localProj.id);

    // If user already has cloud projects, skip unmodified built-in sample templates
    if (userAlreadyHasCloudProjects && !cloudMatch && isUnmodifiedSamplePreset(localProj)) {
      skippedCount += 1;
      continue;
    }

    if (cloudMatch) {
      // Never overwrite a matching cloud project! Only migrate as a safe copy if local has newer unsaved edits.
      const localHash = computeProjectContentHash(localProj);
      const cloudHash = computeProjectContentHash(cloudMatch);
      const localTs = Date.parse(localProj.updatedAt || '') || 0;
      const cloudTs = Date.parse(cloudMatch.updatedAt || '') || 0;

      if (localHash === cloudHash || localTs <= cloudTs) {
        skippedCount += 1;
        continue;
      }

      // Preserve both: create a safely named migrated copy so cloud data is NEVER overwritten
      const safeCopy: ProjectData = {
        ...stripTransientCloudFields(localProj),
        id: `${localProj.id}-local-${Date.now().toString(36)}`,
        name: `${localProj.name} (Migrated Local Copy)`,
      };
      const copyRes = await upsertCloudProject(
        userId,
        safeCopy,
        {
          changeSummary: 'Migrated newer localStorage copy without overwriting cloud version',
          createVersionSnapshot: true,
          queueOnOffline: false,
        },
        options
      );
      if (copyRes.ok && copyRes.project?.cloudId) {
        // Explicit read-back verification before counting as migrated
        const { data: verified } = await sb
          .from('user_projects')
          .select('id')
          .eq('id', copyRes.project.cloudId)
          .maybeSingle();
        if (verified?.id) {
          migratedCount += 1;
        } else {
          failedCount += 1;
          errors.push(`Read-back verification failed for "${safeCopy.name}".`);
        }
      } else {
        failedCount += 1;
        errors.push(copyRes.error || `Failed to migrate "${localProj.name}".`);
      }
      continue;
    }

    // Upload brand-new project from localStorage to Supabase
    const res = await upsertCloudProject(
      userId,
      stripTransientCloudFields(localProj),
      {
        changeSummary: 'Migrated from browser localStorage to Supabase cloud',
        createVersionSnapshot: true,
        queueOnOffline: false,
      },
      options
    );

    if (res.ok && res.project?.cloudId) {
      // Explicit read-back verification before removing legacy localStorage copy!
      const { data: verified, error: verifyErr } = await sb
        .from('user_projects')
        .select('id, version')
        .eq('id', res.project.cloudId)
        .maybeSingle();

      if (!verifyErr && verified?.id) {
        migratedCount += 1;
      } else {
        failedCount += 1;
        errors.push(`Cloud verification failed for "${localProj.name}".`);
      }
    } else {
      failedCount += 1;
      errors.push(res.error || `Failed to migrate "${localProj.name}".`);
    }
  }

  // ONLY remove legacy localStorage copies once 100% of candidate projects are verified in Supabase!
  let cleanedLegacyLocalStorage = false;
  if (failedCount === 0) {
    removeStorageItem(STORAGE_KEY, options);
    removeStorageItem('ananya_space_designer_projects_v1', options);
    writeStorageItem(
      migrationMarkerKey,
      JSON.stringify({
        completedAt: new Date().toISOString(),
        migratedCount,
        skippedCount,
      }),
      options
    );
    cleanedLegacyLocalStorage = true;
  }

  return {
    attempted: true,
    migratedCount,
    skippedCount,
    failedCount,
    cleanedLegacyLocalStorage,
    errors,
  };
}

// ============================================================================
// OFFLINE QUEUE FLUSHING & CONFLICT RESOLUTION
// ============================================================================
export async function flushPendingSyncQueue(
  userId: string,
  options?: CloudStorageDriverOptions
): Promise<FlushSyncQueueResult> {
  const queue = loadPendingSyncQueue(userId, options);
  if (queue.length === 0) {
    return {
      processed: 0,
      succeeded: 0,
      conflicts: [],
      remaining: 0,
      errors: [],
      updatedProjects: [],
    };
  }

  const sb = getClient(options);
  if (!sb || !isDeviceOnline(options)) {
    return {
      processed: 0,
      succeeded: 0,
      conflicts: [],
      remaining: queue.length,
      errors: [],
      updatedProjects: [],
    };
  }

  const remaining: PendingSyncOperation[] = [];
  const conflicts: ProjectConflictInfo[] = [];
  const errors: string[] = [];
  const updatedProjects: ProjectData[] = [];
  let succeeded = 0;

  for (const op of queue) {
    if (op.kind === 'upsert' && op.projectSnapshot) {
      const res = await upsertCloudProject(
        userId,
        op.projectSnapshot,
        {
          expectedVersion: op.expectedVersion,
          changeSummary: op.changeSummary || 'Synced offline changes',
          createVersionSnapshot: op.createVersionSnapshot,
          queueOnOffline: false,
        },
        options
      );
      if (res.ok && res.project) {
        succeeded += 1;
        updatedProjects.push(res.project);
      } else if (res.conflict) {
        conflicts.push(res.conflict);
      } else {
        remaining.push({ ...op, attempts: op.attempts + 1, lastError: res.error ?? null });
        if (res.error) errors.push(res.error);
      }
    } else if (op.kind === 'rename' && op.projectSnapshot && op.newName) {
      const res = await renameCloudProject(userId, op.projectSnapshot, op.newName, options);
      if (res.ok && res.project) {
        succeeded += 1;
        updatedProjects.push(res.project);
      } else if (res.conflict) {
        conflicts.push(res.conflict);
      } else {
        remaining.push({ ...op, attempts: op.attempts + 1, lastError: res.error ?? null });
        if (res.error) errors.push(res.error);
      }
    } else if (op.kind === 'soft-delete' && op.projectSnapshot) {
      const res = await softDeleteCloudProject(userId, op.projectSnapshot, options);
      if (res.ok && !res.queuedOffline) {
        succeeded += 1;
      } else {
        remaining.push({ ...op, attempts: op.attempts + 1, lastError: res.error ?? null });
        if (res.error) errors.push(res.error);
      }
    } else if (op.kind === 'restore' && op.projectSnapshot) {
      const res = await restoreCloudProject(userId, op.projectSnapshot, options);
      if (res.ok && res.project && !res.queuedOffline) {
        succeeded += 1;
        updatedProjects.push(res.project);
      } else {
        remaining.push({ ...op, attempts: op.attempts + 1, lastError: res.error ?? null });
        if (res.error) errors.push(res.error);
      }
    }
  }

  savePendingSyncQueue(userId, remaining, options);
  return {
    processed: queue.length,
    succeeded,
    conflicts,
    remaining: remaining.length,
    errors,
    updatedProjects,
  };
}

export async function resolveProjectConflict(
  userId: string,
  conflict: ProjectConflictInfo,
  strategy: 'use-cloud' | 'keep-local' | 'keep-both',
  options?: CloudStorageDriverOptions
): Promise<{ ok: boolean; resolvedProjects: ProjectData[]; error?: string }> {
  clearPendingSyncOpsForProject(userId, conflict.clientProjectId, options);

  if (strategy === 'use-cloud') {
    return { ok: true, resolvedProjects: [conflict.remoteProject] };
  }

  if (strategy === 'keep-local') {
    const res = await upsertCloudProject(
      userId,
      {
        ...conflict.localProject,
        cloudId: conflict.cloudId,
        ownerUserId: conflict.remoteProject.ownerUserId ?? conflict.localProject.ownerUserId,
        cloudVersion: conflict.remoteVersion,
      },
      {
        forceOverwrite: true,
        changeSummary: `Conflict resolved: kept local version over cloud v${conflict.remoteVersion}`,
        createVersionSnapshot: true,
        queueOnOffline: false,
      },
      options
    );
    if (!res.ok || !res.project) {
      return { ok: false, resolvedProjects: [], error: res.error || 'Could not overwrite cloud copy.' };
    }
    return { ok: true, resolvedProjects: [res.project] };
  }

  // keep-both: preserve remote project untouched AND save local edits as a new duplicate project
  const dupRes = await duplicateCloudProject(
    userId,
    conflict.localProject,
    `${conflict.projectName} (Conflict Copy)`,
    options
  );
  if (!dupRes.ok || !dupRes.project) {
    return {
      ok: false,
      resolvedProjects: [conflict.remoteProject],
      error: dupRes.error || 'Could not save local copy.',
    };
  }
  return { ok: true, resolvedProjects: [conflict.remoteProject, dupRes.project] };
}

// ============================================================================
// CROSS-DEVICE REALTIME SUBSCRIPTION
// ============================================================================
export interface RealtimeProjectCallbacks {
  onUpsert: (project: ProjectData) => void;
  onSoftDelete: (project: ProjectData) => void;
  onHardDelete: (cloudId: string, clientProjectId?: string) => void;
}

export function subscribeToUserProjectsRealtime(
  userId: string,
  callbacks: RealtimeProjectCallbacks,
  options?: CloudStorageDriverOptions
): () => void {
  const sb = getClient(options);
  if (!sb || typeof sb.channel !== 'function') {
    return () => {};
  }

  const subscribeAllOwners = Boolean(options?.allOwnersForSuperAdmin);
  const channelName = subscribeAllOwners
    ? `bluespace-projects-superadmin-${userId}`
    : `bluespace-projects-${userId}`;

  const changeFilter: {
    event: '*';
    schema: 'public';
    table: 'user_projects';
    filter?: string;
  } = {
    event: '*',
    schema: 'public',
    table: 'user_projects',
  };
  if (!subscribeAllOwners) {
    changeFilter.filter = `owner_user_id=eq.${userId}`;
  }

  const channel = sb
    .channel(channelName)
    .on(
      'postgres_changes',
      changeFilter,
      (payload: {
        eventType: string;
        new?: Record<string, unknown>;
        old?: Record<string, unknown>;
      }) => {
        if (payload.eventType === 'DELETE') {
          const oldRow = payload.old as Partial<DbProjectRow> | undefined;
          if (!subscribeAllOwners && oldRow?.owner_user_id && oldRow.owner_user_id !== userId) {
            return;
          }
          if (oldRow?.id) {
            callbacks.onHardDelete(oldRow.id, oldRow.client_project_id);
          }
          return;
        }
        const newRow = payload.new as DbProjectRow | undefined;
        if (!newRow || !newRow.id) return;
        if (!subscribeAllOwners && newRow.owner_user_id !== userId) {
          return;
        }
        const mapped = mapDbRowToProject(newRow);
        if (newRow.deleted_at) {
          callbacks.onSoftDelete(mapped);
        } else {
          callbacks.onUpsert(mapped);
        }
      }
    )
    .subscribe();

  return () => {
    try {
      if (typeof sb.removeChannel === 'function') {
        void sb.removeChannel(channel);
      } else if (typeof channel?.unsubscribe === 'function') {
        void channel.unsubscribe();
      }
    } catch {
      // ignore teardown errors
    }
  };
}

/**
 * Helper used in offline / unauthenticated fallback mode so existing localStorage
 * projectStorage continues to behave identically.
 */
export function loadGuestLocalProjects(): ProjectData[] {
  return projectStorage.loadAll();
}
