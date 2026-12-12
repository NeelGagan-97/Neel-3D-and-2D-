import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
import { INITIAL_PROJECTS } from '../src/data/presets';
import {
  deleteProjectAttachment,
  deleteProjectVersion,
  duplicateCloudProject,
  getAttachmentSignedUrl,
  listCloudProjects,
  listProjectAttachments,
  listProjectOwnerDirectory,
  listProjectVersions,
  loadUserCachedProjects,
  permanentlyDeleteCloudProject,
  renameCloudProject,
  restoreCloudProject,
  restoreProjectVersion,
  softDeleteCloudProject,
  subscribeToUserProjectsRealtime,
  uploadProjectAttachment,
  upsertCloudProject,
  type CloudStorageDriverOptions,
} from '../src/services/cloudProjectStorage';
import type { AccountStatus, EmployeeRole } from '../src/types/auth';
import type { ProjectData } from '../src/types/design';

const SUPER_ADMIN_UID = '94fd4f13-09e4-4fa4-a83f-4900649b1ffc';
const SUPER_ADMIN_EMAIL = 'neelgaganat97@gmail.com';
const ADMIN_A_UID = '10000000-0000-4000-8000-000000000010';
const ADMIN_B_UID = '10000000-0000-4000-8000-000000000011';
const EMPLOYEE_A_UID = '10000000-0000-4000-8000-000000000020';
const EMPLOYEE_B_UID = '10000000-0000-4000-8000-000000000021';
const PENDING_UID = '10000000-0000-4000-8000-000000000030';
const REJECTED_UID = '10000000-0000-4000-8000-000000000031';
const SUSPENDED_UID = '10000000-0000-4000-8000-000000000032';

interface ProfileRecord {
  id: string;
  auth_user_id: string;
  full_name: string;
  email: string;
  employee_id: string;
  role: EmployeeRole;
  account_status: AccountStatus;
}

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

interface RealtimeListener {
  actorUid: string | null;
  filter?: string;
  callback: (payload: {
    eventType: 'INSERT' | 'UPDATE' | 'DELETE';
    new?: Record<string, unknown>;
    old?: Record<string, unknown>;
  }) => void;
}

/**
 * Faithful in-memory simulation of BlueSpace Migration 007 PostgreSQL RLS, triggers,
 * REVOKE UPDATE ON project_versions, Storage bucket `project-assets` folder RLS,
 * `admin_list_employee_profiles` RPC, and Realtime RLS fan-out.
 */
class Migration007MockDatabase {
  profiles = new Map<string, ProfileRecord>();
  tables: Record<string, Record<string, unknown>[]> = {
    user_projects: [],
    project_versions: [],
    project_attachments: [],
  };
  storageObjects = new Map<string, { bucket: string; path: string; size: number; contentType: string }>();
  realtimeListeners: RealtimeListener[] = [];
  private seq = 1;

  constructor() {
    const seedProfiles: ProfileRecord[] = [
      {
        id: 'prof-sa',
        auth_user_id: SUPER_ADMIN_UID,
        full_name: 'Neel Gagan',
        email: SUPER_ADMIN_EMAIL,
        employee_id: 'BS-001',
        role: 'SUPER_ADMIN',
        account_status: 'APPROVED',
      },
      {
        id: 'prof-admin-a',
        auth_user_id: ADMIN_A_UID,
        full_name: 'Admin Alpha',
        email: 'admin.alpha@bluespace.example',
        employee_id: 'BS-010',
        role: 'ADMIN',
        account_status: 'APPROVED',
      },
      {
        id: 'prof-admin-b',
        auth_user_id: ADMIN_B_UID,
        full_name: 'Admin Beta',
        email: 'admin.beta@bluespace.example',
        employee_id: 'BS-011',
        role: 'ADMIN',
        account_status: 'APPROVED',
      },
      {
        id: 'prof-emp-a',
        auth_user_id: EMPLOYEE_A_UID,
        full_name: 'Priya Designer',
        email: 'priya@bluespace.example',
        employee_id: 'BS-020',
        role: 'EMPLOYEE',
        account_status: 'APPROVED',
      },
      {
        id: 'prof-emp-b',
        auth_user_id: EMPLOYEE_B_UID,
        full_name: 'Rohan Architect',
        email: 'rohan@bluespace.example',
        employee_id: 'BS-021',
        role: 'EMPLOYEE',
        account_status: 'APPROVED',
      },
      {
        id: 'prof-pending',
        auth_user_id: PENDING_UID,
        full_name: 'Pending User',
        email: 'pending@bluespace.example',
        employee_id: 'BS-030',
        role: 'EMPLOYEE',
        account_status: 'PENDING',
      },
      {
        id: 'prof-rejected',
        auth_user_id: REJECTED_UID,
        full_name: 'Rejected User',
        email: 'rejected@bluespace.example',
        employee_id: 'BS-031',
        role: 'EMPLOYEE',
        account_status: 'REJECTED',
      },
      {
        id: 'prof-suspended',
        auth_user_id: SUSPENDED_UID,
        full_name: 'Suspended User',
        email: 'suspended@bluespace.example',
        employee_id: 'BS-032',
        role: 'ADMIN',
        account_status: 'SUSPENDED',
      },
    ];
    for (const p of seedProfiles) {
      this.profiles.set(p.auth_user_id, p);
    }
  }

  private nextUuid(prefix: string): string {
    const n = this.seq++;
    return `${prefix}-${String(n).padStart(8, '0')}`;
  }

  isApprovedSuperAdmin(uid: string | null): boolean {
    if (!uid) return false;
    const p = this.profiles.get(uid);
    return Boolean(
      p &&
        p.auth_user_id === SUPER_ADMIN_UID &&
        p.email.toLowerCase() === SUPER_ADMIN_EMAIL &&
        p.role === 'SUPER_ADMIN' &&
        p.account_status === 'APPROVED'
    );
  }

  isApprovedAdmin(uid: string | null): boolean {
    if (!uid) return false;
    const p = this.profiles.get(uid);
    return Boolean(
      p &&
        p.account_status === 'APPROVED' &&
        (p.role === 'ADMIN' || this.isApprovedSuperAdmin(uid))
    );
  }

  isApprovedEmployee(uid: string | null): boolean {
    if (!uid) return false;
    const p = this.profiles.get(uid);
    return Boolean(
      p &&
        p.account_status === 'APPROVED' &&
        (p.role === 'EMPLOYEE' || p.role === 'ADMIN' || this.isApprovedSuperAdmin(uid))
    );
  }

  canAccessProjectRow(actorUid: string | null, row: Record<string, unknown>): boolean {
    if (!actorUid) return false;
    if (this.isApprovedSuperAdmin(actorUid)) return true;
    return this.isApprovedEmployee(actorUid) && row.owner_user_id === actorUid;
  }

  canAccessStoragePath(actorUid: string | null, objectPath: string): boolean {
    if (!actorUid) return false;
    if (this.isApprovedSuperAdmin(actorUid)) return true;
    const folder = objectPath.split('/')[0];
    return this.isApprovedEmployee(actorUid) && folder === actorUid;
  }

  private emitRealtime(
    eventType: 'INSERT' | 'UPDATE' | 'DELETE',
    newRow?: Record<string, unknown>,
    oldRow?: Record<string, unknown>
  ): void {
    const targetRow = newRow ?? oldRow;
    if (!targetRow) return;
    for (const listener of this.realtimeListeners) {
      // Migration 007 Realtime RLS enforcement
      if (!this.canAccessProjectRow(listener.actorUid, targetRow)) {
        continue;
      }
      if (listener.filter) {
        const match = /^owner_user_id=eq\.(.+)$/.exec(listener.filter);
        if (match && targetRow.owner_user_id !== match[1]) {
          continue;
        }
      }
      listener.callback({
        eventType,
        new: newRow ? structuredClone(newRow) : undefined,
        old: oldRow ? structuredClone(oldRow) : undefined,
      });
    }
  }

  createClientFor(actorUid: string | null): SupabaseClient {
    const db = this;

    const createBuilder = (tableName: string) => {
      let mode: 'select' | 'insert' | 'update' | 'delete' | 'upsert' = 'select';
      let payload: Record<string, unknown> | null = null;
      const eqFilters: Array<{ col: string; val: unknown }> = [];
      const isFilters: Array<{ col: string; val: unknown }> = [];
      let orderSpec: { col: string; ascending: boolean } | null = null;
      let limitCount: number | null = null;
      let wantSingle = false;
      let wantMaybeSingle = false;
      let returnRows = false;

      const matchesFilters = (row: Record<string, unknown>) => {
        for (const f of eqFilters) {
          if (row[f.col] !== f.val) return false;
        }
        for (const f of isFilters) {
          if (f.val === null) {
            if (row[f.col] !== null && row[f.col] !== undefined) return false;
          } else if (row[f.col] !== f.val) {
            return false;
          }
        }
        return true;
      };

      const execute = async (): Promise<{ data: unknown; error: { message: string; code?: string } | null }> => {
        const table = db.tables[tableName];
        if (!table) {
          return { data: null, error: { message: `Table ${tableName} does not exist`, code: '42P01' } };
        }

        // Migration 007: REVOKE UPDATE ON TABLE public.project_versions FROM authenticated
        if (tableName === 'project_versions' && (mode === 'update' || mode === 'upsert')) {
          return {
            data: null,
            error: {
              message: 'permission denied for table project_versions',
              code: '42501',
            },
          };
        }

        if (mode === 'select') {
          let rows = table
            .filter((r) => db.canAccessProjectRow(actorUid, r))
            .filter(matchesFilters)
            .map((r) => structuredClone(r));

          if (orderSpec) {
            const { col, ascending } = orderSpec;
            rows.sort((a, b) => {
              const av = a[col];
              const bv = b[col];
              if (av === bv) return 0;
              if (typeof av === 'number' && typeof bv === 'number') {
                return ascending ? av - bv : bv - av;
              }
              return ascending
                ? String(av ?? '').localeCompare(String(bv ?? ''))
                : String(bv ?? '').localeCompare(String(av ?? ''));
            });
          }
          if (limitCount !== null) {
            rows = rows.slice(0, limitCount);
          }

          if (wantSingle) {
            if (rows.length !== 1) {
              return { data: null, error: { message: 'Row not found', code: 'PGRST116' } };
            }
            return { data: rows[0], error: null };
          }
          if (wantMaybeSingle) {
            return { data: rows[0] ?? null, error: null };
          }
          return { data: rows, error: null };
        }

        if (mode === 'insert') {
          if (!actorUid || !db.isApprovedEmployee(actorUid)) {
            return {
              data: null,
              error: { message: 'new row violates row-level security policy', code: '42501' },
            };
          }
          const rec: Record<string, unknown> = structuredClone(payload ?? {});
          const now = new Date().toISOString();

          if (tableName === 'user_projects') {
            if (!db.canAccessProjectRow(actorUid, rec)) {
              return {
                data: null,
                error: {
                  message: 'new row violates row-level security policy for table "user_projects"',
                  code: '42501',
                },
              };
            }
            const dup = table.find(
              (r) => r.owner_user_id === rec.owner_user_id && r.client_project_id === rec.client_project_id
            );
            if (dup) {
              return {
                data: null,
                error: { message: 'duplicate key value violates unique constraint', code: '23505' },
              };
            }
            rec.id = rec.id ?? db.nextUuid('proj-cloud');
            rec.created_at = rec.created_at ?? now;
            rec.updated_at = rec.updated_at ?? now;
            rec.deleted_at = rec.deleted_at ?? null;
            table.push(rec);
            db.emitRealtime('INSERT', rec);
            return { data: wantSingle || wantMaybeSingle ? structuredClone(rec) : [structuredClone(rec)], error: null };
          }

          if (tableName === 'project_versions') {
            const parent = db.tables.user_projects.find((p) => p.id === rec.project_id);
            const allowed =
              parent &&
              parent.owner_user_id === rec.owner_user_id &&
              db.canAccessProjectRow(actorUid, parent);
            if (!allowed) {
              return {
                data: null,
                error: {
                  message: 'new row violates row-level security policy for table "project_versions"',
                  code: '42501',
                },
              };
            }
            const dupVer = table.find(
              (v) => v.project_id === rec.project_id && v.version_number === rec.version_number
            );
            if (dupVer) {
              return {
                data: null,
                error: { message: 'duplicate key value violates unique constraint', code: '23505' },
              };
            }
            rec.id = rec.id ?? db.nextUuid('ver');
            rec.created_at = rec.created_at ?? now;
            table.push(rec);
            return { data: wantSingle || wantMaybeSingle ? structuredClone(rec) : [structuredClone(rec)], error: null };
          }

          if (tableName === 'project_attachments') {
            const parent = db.tables.user_projects.find((p) => p.id === rec.project_id);
            const allowed =
              parent &&
              parent.owner_user_id === rec.owner_user_id &&
              db.canAccessProjectRow(actorUid, parent);
            if (!allowed) {
              return {
                data: null,
                error: {
                  message: 'new row violates row-level security policy for table "project_attachments"',
                  code: '42501',
                },
              };
            }
            rec.id = rec.id ?? db.nextUuid('att');
            rec.deleted_at = rec.deleted_at ?? null;
            rec.created_at = rec.created_at ?? now;
            table.push(rec);
            return { data: wantSingle || wantMaybeSingle ? structuredClone(rec) : [structuredClone(rec)], error: null };
          }
        }

        if (mode === 'update') {
          const updated: Record<string, unknown>[] = [];
          for (const row of table) {
            // RLS USING filters visible rows — non-permitted rows produce 0 matches (PostgREST behavior)
            if (!db.canAccessProjectRow(actorUid, row)) continue;
            if (!matchesFilters(row)) continue;

            // Migration 007 trigger: trg_user_projects_guard_owner
            if (
              tableName === 'user_projects' &&
              payload &&
              'owner_user_id' in payload &&
              payload.owner_user_id !== row.owner_user_id &&
              !db.isApprovedSuperAdmin(actorUid)
            ) {
              return {
                data: null,
                error: {
                  message: 'Only the approved Super Admin may reassign project ownership.',
                  code: '42501',
                },
              };
            }

            if (
              tableName === 'project_attachments' &&
              payload &&
              'owner_user_id' in payload &&
              payload.owner_user_id !== row.owner_user_id
            ) {
              return {
                data: null,
                error: {
                  message: 'new row violates row-level security policy for table "project_attachments"',
                  code: '42501',
                },
              };
            }

            Object.assign(row, structuredClone(payload ?? {}));
            if (tableName === 'user_projects') {
              row.updated_at = new Date().toISOString();
              db.emitRealtime('UPDATE', row);
            }
            updated.push(structuredClone(row));
          }

          if (wantSingle) {
            if (updated.length !== 1) {
              return { data: null, error: { message: 'JSON object requested, multiple (or no) rows returned', code: 'PGRST116' } };
            }
            return { data: updated[0], error: null };
          }
          if (wantMaybeSingle) {
            return { data: updated[0] ?? null, error: null };
          }
          return { data: returnRows ? updated : null, error: null };
        }

        if (mode === 'delete') {
          const removed: Record<string, unknown>[] = [];
          for (let i = table.length - 1; i >= 0; i--) {
            const row = table[i];
            if (!db.canAccessProjectRow(actorUid, row)) continue;
            if (!matchesFilters(row)) continue;
            const [deletedRow] = table.splice(i, 1);
            removed.push(structuredClone(deletedRow));
            if (tableName === 'user_projects') {
              // Cascade delete versions & attachments like PostgreSQL FK ON DELETE CASCADE
              db.tables.project_versions = db.tables.project_versions.filter(
                (v) => v.project_id !== deletedRow.id
              );
              db.tables.project_attachments = db.tables.project_attachments.filter(
                (a) => a.project_id !== deletedRow.id
              );
              db.emitRealtime('DELETE', undefined, deletedRow);
            }
          }
          if (wantSingle) {
            if (removed.length !== 1) {
              return { data: null, error: { message: 'Row not found', code: 'PGRST116' } };
            }
            return { data: removed[0], error: null };
          }
          if (wantMaybeSingle) {
            return { data: removed[0] ?? null, error: null };
          }
          return { data: returnRows ? removed : null, error: null };
        }

        return { data: null, error: null };
      };

      const builder: Record<string, unknown> = {
        select() {
          returnRows = true;
          return builder;
        },
        insert(rec: Record<string, unknown>) {
          mode = 'insert';
          payload = rec;
          return builder;
        },
        update(rec: Record<string, unknown>) {
          mode = 'update';
          payload = rec;
          return builder;
        },
        upsert(rec: Record<string, unknown>) {
          mode = 'upsert';
          payload = rec;
          return builder;
        },
        delete() {
          mode = 'delete';
          return builder;
        },
        eq(col: string, val: unknown) {
          eqFilters.push({ col, val });
          return builder;
        },
        is(col: string, val: unknown) {
          isFilters.push({ col, val });
          return builder;
        },
        order(col: string, opts?: { ascending?: boolean }) {
          orderSpec = { col, ascending: opts?.ascending ?? true };
          return builder;
        },
        limit(n: number) {
          limitCount = n;
          return builder;
        },
        single() {
          wantSingle = true;
          return execute();
        },
        maybeSingle() {
          wantMaybeSingle = true;
          return execute();
        },
        then(resolve: (value: unknown) => unknown, reject?: (err: unknown) => unknown) {
          return execute().then(resolve, reject);
        },
      };

      return builder;
    };

    const client = {
      auth: {
        async getUser() {
          if (!actorUid) {
            return { data: { user: null }, error: { message: 'Auth session missing' } };
          }
          const prof = db.profiles.get(actorUid);
          return {
            data: { user: { id: actorUid, email: prof?.email ?? null } },
            error: null,
          };
        },
        async getSession() {
          if (!actorUid) {
            return { data: { session: null }, error: null };
          }
          return {
            data: { session: { user: { id: actorUid } } },
            error: null,
          };
        },
      },
      from(tableName: string) {
        return createBuilder(tableName);
      },
      async rpc(fnName: string) {
        if (fnName === 'admin_list_employee_profiles') {
          if (!db.isApprovedAdmin(actorUid)) {
            return {
              data: null,
              error: { message: 'Access denied: approved administrator privileges are required.', code: '42501' },
            };
          }
          const isSa = db.isApprovedSuperAdmin(actorUid);
          const rows = Array.from(db.profiles.values()).filter((p) => {
            if (isSa) return true;
            return p.role === 'EMPLOYEE' || p.auth_user_id === actorUid;
          });
          return { data: structuredClone(rows), error: null };
        }
        return { data: null, error: { message: `Unknown RPC ${fnName}` } };
      },
      storage: {
        from(bucket: string) {
          return {
            async upload(storagePath: string, file: Blob, opts?: { contentType?: string }) {
              if (!db.canAccessStoragePath(actorUid, storagePath)) {
                return {
                  data: null,
                  error: { message: 'new row violates row-level security policy for storage.objects', statusCode: '403' },
                };
              }
              db.storageObjects.set(`${bucket}:${storagePath}`, {
                bucket,
                path: storagePath,
                size: file.size,
                contentType: opts?.contentType ?? 'application/octet-stream',
              });
              return { data: { path: storagePath }, error: null };
            },
            async createSignedUrl(storagePath: string, expiresIn: number) {
              if (!db.canAccessStoragePath(actorUid, storagePath)) {
                return {
                  data: null,
                  error: { message: 'Object access denied by storage RLS policy', statusCode: '403' },
                };
              }
              if (!db.storageObjects.has(`${bucket}:${storagePath}`)) {
                return { data: null, error: { message: 'Object not found', statusCode: '404' } };
              }
              return {
                data: { signedUrl: `https://storage.local/${bucket}/${storagePath}?exp=${expiresIn}` },
                error: null,
              };
            },
            async remove(paths: string[]) {
              for (const p of paths) {
                if (!db.canAccessStoragePath(actorUid, p)) {
                  return {
                    data: null,
                    error: { message: 'Storage delete denied by RLS policy', statusCode: '403' },
                  };
                }
              }
              for (const p of paths) {
                db.storageObjects.delete(`${bucket}:${p}`);
              }
              return { data: paths.map((p) => ({ name: p })), error: null };
            },
          };
        },
      },
      channel(_name: string) {
        let listener: RealtimeListener | null = null;
        const ch = {
          on(
            _type: string,
            filter: { filter?: string },
            callback: RealtimeListener['callback']
          ) {
            listener = {
              actorUid,
              filter: filter.filter,
              callback,
            };
            return ch;
          },
          subscribe() {
            if (listener) {
              db.realtimeListeners.push(listener);
            }
            return ch;
          },
          unsubscribe() {
            if (listener) {
              db.realtimeListeners = db.realtimeListeners.filter((l) => l !== listener);
            }
          },
        };
        return ch;
      },
      removeChannel(ch: { unsubscribe?: () => void }) {
        ch.unsubscribe?.();
      },
    };

    return client as unknown as SupabaseClient;
  }
}

function makeProject(overrides: Partial<ProjectData> = {}): ProjectData {
  const base = structuredClone(INITIAL_PROJECTS[0]);
  return {
    ...base,
    id: overrides.id ?? `proj-${Math.random().toString(36).slice(2, 8)}`,
    name: overrides.name ?? 'Test Floor Plan',
    refCode: overrides.refCode ?? 'BS-TEST-01',
    updatedAt: new Date().toISOString(),
    cloudId: undefined,
    cloudVersion: undefined,
    ownerUserId: undefined,
    deletedAt: null,
    ...overrides,
  };
}

function optsFor(
  db: Migration007MockDatabase,
  actorUid: string | null,
  storage = new MemoryStorage(),
  extra: Partial<CloudStorageDriverOptions> = {}
): CloudStorageDriverOptions {
  return {
    client: db.createClientFor(actorUid),
    storage,
    isOnline: () => true,
    retryBaseDelayMs: 1,
    maxRetries: 1,
    ...extra,
  };
}

// ============================================================================
// 1. SUPER_ADMIN multi-user visibility, search metadata, editing, soft-delete,
//    restore, permanent delete, and colliding client_project_id handling
// ============================================================================
test('SUPER_ADMIN can view, edit, soft-delete, restore, and delete projects across all users while preserving ownership', async () => {
  const db = new Migration007MockDatabase();
  const empAOpts = optsFor(db, EMPLOYEE_A_UID);
  const adminAOpts = optsFor(db, ADMIN_A_UID);
  const saOpts = optsFor(db, SUPER_ADMIN_UID);

  // Two different users create projects with the SAME client_project_id (e.g. default preset id)
  const empCreated = await upsertCloudProject(
    EMPLOYEE_A_UID,
    makeProject({ id: 'shared-preset-id', name: 'Priya Residence' }),
    { createVersionSnapshot: true },
    empAOpts
  );
  assert.equal(empCreated.ok, true);
  assert.equal(empCreated.project?.ownerUserId, EMPLOYEE_A_UID);

  const adminCreated = await upsertCloudProject(
    ADMIN_A_UID,
    makeProject({ id: 'shared-preset-id', name: 'Admin Alpha Office' }),
    { createVersionSnapshot: true },
    adminAOpts
  );
  assert.equal(adminCreated.ok, true);
  assert.equal(adminCreated.project?.ownerUserId, ADMIN_A_UID);

  const saCreated = await upsertCloudProject(
    SUPER_ADMIN_UID,
    makeProject({ id: 'sa-own-1', name: 'Super Admin HQ' }),
    { createVersionSnapshot: true },
    saOpts
  );
  assert.equal(saCreated.ok, true);
  assert.equal(saCreated.project?.ownerUserId, SUPER_ADMIN_UID);

  // SUPER_ADMIN lists all users' projects — colliding client IDs are disambiguated, never dropped
  const listed = await listCloudProjects(
    SUPER_ADMIN_UID,
    { includeDeleted: true, allOwnersForSuperAdmin: true },
    saOpts
  );
  assert.equal(listed.ok, true);
  assert.equal(listed.activeProjects.length, 3);
  const uniqueIds = new Set(listed.activeProjects.map((p) => p.id));
  assert.equal(uniqueIds.size, 3, 'Colliding client_project_ids across owners must be disambiguated');

  // SUPER_ADMIN resolves owner directory for search/filtering
  const owners = await listProjectOwnerDirectory(saOpts);
  assert.equal(owners[EMPLOYEE_A_UID]?.fullName, 'Priya Designer');
  assert.equal(owners[ADMIN_A_UID]?.fullName, 'Admin Alpha');

  // SUPER_ADMIN edits Priya's project — ownership stays with EMPLOYEE_A_UID, last_modified_by becomes SUPER_ADMIN_UID
  const targetPriya = listed.activeProjects.find((p) => p.cloudId === empCreated.project!.cloudId)!;
  const saEdit = await upsertCloudProject(
    SUPER_ADMIN_UID,
    { ...targetPriya, name: 'Priya Residence (Reviewed by Super Admin)' },
    { createVersionSnapshot: true, changeSummary: 'Super Admin review edit' },
    saOpts
  );
  assert.equal(saEdit.ok, true);
  assert.equal(saEdit.project?.ownerUserId, EMPLOYEE_A_UID, 'Original project owner must be preserved');
  assert.equal(saEdit.project?.cloudVersion, 2);

  const rawDbRow = db.tables.user_projects.find((r) => r.id === targetPriya.cloudId)!;
  assert.equal(rawDbRow.owner_user_id, EMPLOYEE_A_UID);
  assert.equal(rawDbRow.last_modified_by, SUPER_ADMIN_UID);

  // Priya can still see the Super Admin's update on her own project
  const empView = await listCloudProjects(EMPLOYEE_A_UID, { includeDeleted: true }, empAOpts);
  assert.equal(empView.ok, true);
  assert.equal(empView.activeProjects.length, 1);
  assert.equal(empView.activeProjects[0].name, 'Priya Residence (Reviewed by Super Admin)');

  // SUPER_ADMIN soft-deletes, restores, then permanently deletes Admin Alpha's project
  const targetAdmin = listed.activeProjects.find((p) => p.cloudId === adminCreated.project!.cloudId)!;
  const softDel = await softDeleteCloudProject(SUPER_ADMIN_UID, targetAdmin, saOpts);
  assert.equal(softDel.ok, true);

  const afterSoftDel = await listCloudProjects(
    SUPER_ADMIN_UID,
    { includeDeleted: true, allOwnersForSuperAdmin: true },
    saOpts
  );
  assert.equal(afterSoftDel.deletedProjects.length, 1);
  assert.equal(afterSoftDel.deletedProjects[0].cloudId, targetAdmin.cloudId);
  assert.equal(afterSoftDel.deletedProjects[0].ownerUserId, ADMIN_A_UID);

  const restored = await restoreCloudProject(SUPER_ADMIN_UID, afterSoftDel.deletedProjects[0], saOpts);
  assert.equal(restored.ok, true);
  assert.equal(restored.project?.ownerUserId, ADMIN_A_UID);

  const permDel = await permanentlyDeleteCloudProject(SUPER_ADMIN_UID, restored.project!, saOpts);
  assert.equal(permDel.ok, true);
  assert.equal(
    db.tables.user_projects.some((r) => r.id === targetAdmin.cloudId),
    false
  );
});

// ============================================================================
// 2. ADMIN strict own-project isolation (even if allOwnersForSuperAdmin is requested)
// ============================================================================
test('ADMIN can only view and manage own projects; cross-user access and mutations are denied', async () => {
  const db = new Migration007MockDatabase();
  const adminAOpts = optsFor(db, ADMIN_A_UID);
  const adminBOpts = optsFor(db, ADMIN_B_UID);
  const empAOpts = optsFor(db, EMPLOYEE_A_UID);

  const adminAProj = (
    await upsertCloudProject(ADMIN_A_UID, makeProject({ name: 'Admin A Plan' }), { createVersionSnapshot: true }, adminAOpts)
  ).project!;
  const adminBProj = (
    await upsertCloudProject(ADMIN_B_UID, makeProject({ name: 'Admin B Plan' }), { createVersionSnapshot: true }, adminBOpts)
  ).project!;
  const empAProj = (
    await upsertCloudProject(EMPLOYEE_A_UID, makeProject({ name: 'Employee A Plan' }), { createVersionSnapshot: true }, empAOpts)
  ).project!;

  // Even if someone forces allOwnersForSuperAdmin: true on an ADMIN session, RLS returns ONLY Admin A's row
  const adminAList = await listCloudProjects(
    ADMIN_A_UID,
    { includeDeleted: true, allOwnersForSuperAdmin: true },
    adminAOpts
  );
  assert.equal(adminAList.ok, true);
  assert.deepEqual(
    adminAList.activeProjects.map((p) => p.cloudId),
    [adminAProj.cloudId]
  );

  // Admin A cannot edit Employee A's or Admin B's project (must fail closed, NOT insert a phantom copy!)
  const crossEdit = await upsertCloudProject(
    ADMIN_A_UID,
    { ...empAProj, name: 'Hijacked by Admin A' },
    { createVersionSnapshot: true },
    adminAOpts
  );
  assert.equal(crossEdit.ok, false);
  assert.equal(db.tables.user_projects.length, 3, 'Must never insert a phantom project on RLS denial');
  assert.equal(
    db.tables.user_projects.find((r) => r.id === empAProj.cloudId)?.name,
    'Employee A Plan'
  );

  // Admin A cannot rename, soft-delete, restore, or permanently delete Admin B's project
  const crossRename = await renameCloudProject(ADMIN_A_UID, adminBProj, 'Renamed by Admin A', adminAOpts);
  assert.equal(crossRename.ok, false);

  const crossSoftDel = await softDeleteCloudProject(ADMIN_A_UID, adminBProj, adminAOpts);
  assert.equal(crossSoftDel.ok, false);
  assert.equal(db.tables.user_projects.find((r) => r.id === adminBProj.cloudId)?.deleted_at, null);

  const crossPermDel = await permanentlyDeleteCloudProject(ADMIN_A_UID, adminBProj, adminAOpts);
  assert.equal(crossPermDel.ok, false);
  assert.equal(db.tables.user_projects.some((r) => r.id === adminBProj.cloudId), true);

  // Admin A CAN rename, soft-delete, restore, and delete OWN project
  const ownRename = await renameCloudProject(ADMIN_A_UID, adminAProj, 'Admin A Renamed', adminAOpts);
  assert.equal(ownRename.ok, true);
  assert.equal(ownRename.project?.name, 'Admin A Renamed');
});

// ============================================================================
// 3. EMPLOYEE strict own-project isolation & spoofed userId rejection
// ============================================================================
test('EMPLOYEE accesses only own projects; spoofed userId parameter is ignored in favor of authenticated session', async () => {
  const db = new Migration007MockDatabase();
  const empAOpts = optsFor(db, EMPLOYEE_A_UID);
  const empBOpts = optsFor(db, EMPLOYEE_B_UID);

  const empAProj = (
    await upsertCloudProject(EMPLOYEE_A_UID, makeProject({ name: 'Emp A Plan' }), { createVersionSnapshot: true }, empAOpts)
  ).project!;
  const empBProj = (
    await upsertCloudProject(EMPLOYEE_B_UID, makeProject({ name: 'Emp B Plan' }), { createVersionSnapshot: true }, empBOpts)
  ).project!;

  // Employee A tries passing SUPER_ADMIN_UID or EMPLOYEE_B_UID as the client userId argument
  const spoofedList = await listCloudProjects(SUPER_ADMIN_UID, { includeDeleted: true }, empAOpts);
  assert.equal(spoofedList.ok, true);
  assert.deepEqual(
    spoofedList.activeProjects.map((p) => p.cloudId),
    [empAProj.cloudId],
    'Authenticated session UID must override client-supplied userId'
  );

  // Employee A creates a project while passing EMPLOYEE_B_UID as userId — must be owned by EMPLOYEE_A_UID
  const spoofedCreate = await upsertCloudProject(
    EMPLOYEE_B_UID,
    makeProject({ name: 'Created with Spoofed Arg' }),
    {},
    empAOpts
  );
  assert.equal(spoofedCreate.ok, true);
  assert.equal(spoofedCreate.project?.ownerUserId, EMPLOYEE_A_UID);

  // Employee A cannot call admin_list_employee_profiles (returns empty map)
  const dirAttempt = await listProjectOwnerDirectory(empAOpts);
  assert.equal(Object.keys(dirAttempt).length, 0);

  // Employee A cannot mutate Employee B's project
  const crossDel = await softDeleteCloudProject(EMPLOYEE_A_UID, empBProj, empAOpts);
  assert.equal(crossDel.ok, false);
});

// ============================================================================
// 4. Unauthenticated, PENDING, REJECTED, and SUSPENDED users are denied
// ============================================================================
test('Unauthenticated, PENDING, REJECTED, and SUSPENDED accounts cannot read or write projects', async () => {
  const db = new Migration007MockDatabase();
  const empAOpts = optsFor(db, EMPLOYEE_A_UID);
  const empProj = (
    await upsertCloudProject(EMPLOYEE_A_UID, makeProject({ name: 'Protected Plan' }), {}, empAOpts)
  ).project!;

  for (const [label, uid] of [
    ['unauthenticated', null],
    ['pending', PENDING_UID],
    ['rejected', REJECTED_UID],
    ['suspended', SUSPENDED_UID],
  ] as const) {
    const opts = optsFor(db, uid);
    const listed = await listCloudProjects(uid ?? EMPLOYEE_A_UID, { includeDeleted: true }, opts);
    assert.equal(listed.activeProjects.length, 0, `${label} must see 0 active projects`);
    assert.equal(listed.deletedProjects.length, 0, `${label} must see 0 deleted projects`);

    const created = await upsertCloudProject(
      uid ?? EMPLOYEE_A_UID,
      makeProject({ name: `Blocked ${label}` }),
      {},
      opts
    );
    assert.equal(created.ok, false, `${label} must not be able to create projects`);

    const crossEdit = await upsertCloudProject(
      uid ?? EMPLOYEE_A_UID,
      { ...empProj, name: `Tampered by ${label}` },
      {},
      opts
    );
    assert.equal(crossEdit.ok, false, `${label} must not be able to edit projects`);
  }
});

// ============================================================================
// 5. Attachments & Heavy Drawing Overlays preserve authoritative owner path
// ============================================================================
test('Attachment uploads and drawing overlay offloading preserve original project owner and block cross-user access', async () => {
  const db = new Migration007MockDatabase();
  const empAOpts = optsFor(db, EMPLOYEE_A_UID);
  const adminAOpts = optsFor(db, ADMIN_A_UID);
  const saOpts = optsFor(db, SUPER_ADMIN_UID);

  // Employee A creates project
  const empProj = (
    await upsertCloudProject(EMPLOYEE_A_UID, makeProject({ name: 'Overlay Project' }), {}, empAOpts)
  ).project!;

  // SUPER_ADMIN uploads an attachment onto Employee A's project
  const pdfFile = new File([new Uint8Array([1, 2, 3, 4])], 'floorplan.pdf', { type: 'application/pdf' });
  const saUpload = await uploadProjectAttachment(
    SUPER_ADMIN_UID,
    empProj.cloudId!,
    pdfFile,
    { kind: 'drawing', fileName: 'floorplan.pdf', mimeType: 'application/pdf' },
    saOpts
  );
  assert.equal(saUpload.ok, true);
  assert.equal(saUpload.attachment?.ownerUserId, EMPLOYEE_A_UID);
  assert.equal(
    saUpload.attachment?.storagePath.startsWith(`${EMPLOYEE_A_UID}/${empProj.cloudId}/`),
    true,
    'Storage object path must remain under authoritative project owner folder'
  );

  // Both Employee A (owner) and SUPER_ADMIN can list and generate signed URLs for the attachment
  const empList = await listProjectAttachments(empProj.cloudId!, empAOpts);
  assert.equal(empList.ok, true);
  assert.equal(empList.attachments.length, 1);

  const empSigned = await getAttachmentSignedUrl(saUpload.attachment!.storagePath, 300, empAOpts);
  assert.equal(empSigned.ok, true);

  const saSigned = await getAttachmentSignedUrl(saUpload.attachment!.storagePath, 300, saOpts);
  assert.equal(saSigned.ok, true);

  // Admin A (non-owner) is DENIED uploading, listing, signing, or deleting Employee A's attachment
  const adminUpload = await uploadProjectAttachment(
    ADMIN_A_UID,
    empProj.cloudId!,
    pdfFile,
    { kind: 'drawing', fileName: 'floorplan.pdf', mimeType: 'application/pdf' },
    adminAOpts
  );
  assert.equal(adminUpload.ok, false);

  const adminList = await listProjectAttachments(empProj.cloudId!, adminAOpts);
  assert.equal(adminList.attachments.length, 0);

  const adminSigned = await getAttachmentSignedUrl(saUpload.attachment!.storagePath, 300, adminAOpts);
  assert.equal(adminSigned.ok, false);

  const adminDel = await deleteProjectAttachment(saUpload.attachment!, adminAOpts);
  assert.equal(adminDel.ok, false);
  assert.equal(db.storageObjects.size, 1, 'Storage object must not be removed on denied delete');

  // SUPER_ADMIN saves a heavy drawing overlay (> 64 KB data URL) onto Employee A's project
  const heavyBase64 = 'A'.repeat(100_000);
  const withOverlay: ProjectData = {
    ...empProj,
    aiDrawingImport: {
      importedAt: new Date().toISOString(),
      sourceFileName: 'ground-floor.png',
      sourceMimeType: 'image/png',
      sourcePage: 1,
      sourceKind: 'raster-image',
      drawingType: 'Architectural Floor Plan',
      measurementUnit: 'm',
      scaleLabel: '1:100',
      calibrated: true,
      calibrationNote: 'Verified',
      drawingWidthMeters: 12,
      drawingHeightMeters: 10,
      providerModel: 'test',
      symbolMappingsUsed: [],
      countsSummary: {
        walls: 8,
        rooms: 3,
        openings: 4,
        columns: 0,
        staircases: 0,
        electricalPoints: 0,
        wires: 0,
        dimensions: 0,
        textAnnotations: 0,
        excludedUncertainOrRejected: 0,
      },
      referenceOverlay: {
        dataUrl: `data:image/png;base64,${heavyBase64}`,
        widthPx: 1200,
        heightPx: 1000,
        opacity: 0.7,
        visible: true,
        offsetXMeters: 0,
        offsetYMeters: 0,
        widthMeters: 12,
        heightMeters: 10,
      },
    },
  };
  const overlaySave = await upsertCloudProject(SUPER_ADMIN_UID, withOverlay, {}, saOpts);
  assert.equal(overlaySave.ok, true);
  const overlayAttachment = db.tables.project_attachments.find((a) =>
    String(a.file_name).startsWith('drawing-overlay-')
  );
  assert.ok(overlayAttachment, 'Heavy drawing overlay should be offloaded to Storage');
  assert.equal(overlayAttachment.owner_user_id, EMPLOYEE_A_UID);
  assert.equal(
    String(overlayAttachment.storage_path).startsWith(`${EMPLOYEE_A_UID}/${empProj.cloudId}/`),
    true
  );

  // Employee A (owner) can delete their own attachment
  const empDel = await deleteProjectAttachment(saUpload.attachment!, empAOpts);
  assert.equal(empDel.ok, true);
});

// ============================================================================
// 6. Version snapshots: strictly append-only INSERT, restore preserves owner,
//    and policy-compliant DELETE
// ============================================================================
test('Project versions remain append-only, restore preserves ownership, and delete respects RLS', async () => {
  const db = new Migration007MockDatabase();
  const empAOpts = optsFor(db, EMPLOYEE_A_UID);
  const adminAOpts = optsFor(db, ADMIN_A_UID);
  const saOpts = optsFor(db, SUPER_ADMIN_UID);

  // v1 created by Employee A
  const v1Res = await upsertCloudProject(
    EMPLOYEE_A_UID,
    makeProject({ name: 'Office v1' }),
    { createVersionSnapshot: true, changeSummary: 'Initial version' },
    empAOpts
  );
  assert.equal(v1Res.ok, true);
  const projV1 = v1Res.project!;

  // v2 edited by Employee A (must use INSERT, never UPDATE/UPSERT on project_versions)
  const v2Res = await upsertCloudProject(
    EMPLOYEE_A_UID,
    { ...projV1, name: 'Office v2' },
    { createVersionSnapshot: true, changeSummary: 'Second version' },
    empAOpts
  );
  assert.equal(v2Res.ok, true);
  const projV2 = v2Res.project!;

  const versions = await listProjectVersions(projV2.cloudId!, empAOpts);
  assert.equal(versions.ok, true);
  assert.equal(versions.versions.length, 2);
  const v1Record = versions.versions.find((v) => v.versionNumber === 1)!;

  // Direct UPDATE on project_versions is rejected by Migration 007 REVOKE UPDATE
  const directUpdate = await db
    .createClientFor(SUPER_ADMIN_UID)
    .from('project_versions')
    .update({ change_summary: 'Mutated' })
    .eq('id', v1Record.id);
  assert.ok(directUpdate.error, 'UPDATE on project_versions must be rejected');

  // Admin A (non-owner) cannot list, restore, or delete Employee A's versions
  const adminVersions = await listProjectVersions(projV2.cloudId!, adminAOpts);
  assert.equal(adminVersions.versions.length, 0);

  const adminDelVer = await deleteProjectVersion(v1Record.id, adminAOpts);
  assert.equal(adminDelVer.ok, false);
  assert.equal(db.tables.project_versions.length, 2);

  // SUPER_ADMIN restores Employee A's project back to v1 — creates v3, preserves EMPLOYEE_A_UID owner
  const saRestore = await restoreProjectVersion(SUPER_ADMIN_UID, projV2, v1Record.id, saOpts);
  assert.equal(saRestore.ok, true);
  assert.equal(saRestore.project?.name, 'Office v1');
  assert.equal(saRestore.project?.ownerUserId, EMPLOYEE_A_UID);
  assert.equal(saRestore.project?.cloudVersion, 3);

  // Cross-project version ID restore is rejected
  const otherProj = (
    await upsertCloudProject(SUPER_ADMIN_UID, makeProject({ name: 'Other Project' }), { createVersionSnapshot: true }, saOpts)
  ).project!;
  const crossProjectRestore = await restoreProjectVersion(SUPER_ADMIN_UID, otherProj, v1Record.id, saOpts);
  assert.equal(crossProjectRestore.ok, false);

  // SUPER_ADMIN can delete an obsolete version snapshot (allowed by Migration 007 DELETE policy)
  const saDelVer = await deleteProjectVersion(v1Record.id, saOpts);
  assert.equal(saDelVer.ok, true);
  assert.equal(db.tables.project_versions.some((v) => v.id === v1Record.id), false);
});

// ============================================================================
// 7. Cloud synchronization & Realtime scope across sessions
// ============================================================================
test('Realtime subscriptions deliver multi-user events to SUPER_ADMIN and own-only events to ADMIN/EMPLOYEE', async () => {
  const db = new Migration007MockDatabase();
  const saEvents: string[] = [];
  const adminEvents: string[] = [];
  const empAEvents: string[] = [];

  const unsubSa = subscribeToUserProjectsRealtime(
    SUPER_ADMIN_UID,
    {
      onUpsert: (p) => saEvents.push(`upsert:${p.ownerUserId}:${p.name}`),
      onSoftDelete: (p) => saEvents.push(`soft-delete:${p.ownerUserId}:${p.name}`),
      onHardDelete: (id) => saEvents.push(`hard-delete:${id}`),
    },
    optsFor(db, SUPER_ADMIN_UID, new MemoryStorage(), { allOwnersForSuperAdmin: true })
  );

  const unsubAdmin = subscribeToUserProjectsRealtime(
    ADMIN_A_UID,
    {
      onUpsert: (p) => adminEvents.push(`upsert:${p.ownerUserId}:${p.name}`),
      onSoftDelete: (p) => adminEvents.push(`soft-delete:${p.ownerUserId}:${p.name}`),
      onHardDelete: (id) => adminEvents.push(`hard-delete:${id}`),
    },
    optsFor(db, ADMIN_A_UID, new MemoryStorage(), { allOwnersForSuperAdmin: false })
  );

  const unsubEmp = subscribeToUserProjectsRealtime(
    EMPLOYEE_A_UID,
    {
      onUpsert: (p) => empAEvents.push(`upsert:${p.ownerUserId}:${p.name}`),
      onSoftDelete: (p) => empAEvents.push(`soft-delete:${p.ownerUserId}:${p.name}`),
      onHardDelete: (id) => empAEvents.push(`hard-delete:${id}`),
    },
    optsFor(db, EMPLOYEE_A_UID, new MemoryStorage(), { allOwnersForSuperAdmin: false })
  );

  // Employee A creates a project -> SUPER_ADMIN and Employee A receive it; Admin A does NOT
  const empRes = await upsertCloudProject(
    EMPLOYEE_A_UID,
    makeProject({ name: 'Realtime Emp Plan' }),
    {},
    optsFor(db, EMPLOYEE_A_UID)
  );
  assert.equal(empRes.ok, true);

  // Admin A creates a project -> SUPER_ADMIN and Admin A receive it; Employee A does NOT
  const adminRes = await upsertCloudProject(
    ADMIN_A_UID,
    makeProject({ name: 'Realtime Admin Plan' }),
    {},
    optsFor(db, ADMIN_A_UID)
  );
  assert.equal(adminRes.ok, true);

  // Employee B creates a project -> ONLY SUPER_ADMIN receives it
  const empBRes = await upsertCloudProject(
    EMPLOYEE_B_UID,
    makeProject({ name: 'Realtime Emp B Plan' }),
    {},
    optsFor(db, EMPLOYEE_B_UID)
  );
  assert.equal(empBRes.ok, true);

  assert.equal(saEvents.length, 3);
  assert.deepEqual(adminEvents, [`upsert:${ADMIN_A_UID}:Realtime Admin Plan`]);
  assert.deepEqual(empAEvents, [`upsert:${EMPLOYEE_A_UID}:Realtime Emp Plan`]);

  // Duplicate preserves clean separation and clearCloudCacheForUser leaves no residual user cache
  const dup = await duplicateCloudProject(
    EMPLOYEE_A_UID,
    empRes.project!,
    'Realtime Emp Plan Copy',
    optsFor(db, EMPLOYEE_A_UID)
  );
  assert.equal(dup.ok, true);
  assert.equal(dup.project?.ownerUserId, EMPLOYEE_A_UID);

  const sharedStore = new MemoryStorage();
  await listCloudProjects(EMPLOYEE_A_UID, { includeDeleted: true }, optsFor(db, EMPLOYEE_A_UID, sharedStore));
  assert.equal(loadUserCachedProjects(EMPLOYEE_A_UID, optsFor(db, EMPLOYEE_A_UID, sharedStore)).length, 2);
  assert.equal(
    loadUserCachedProjects(EMPLOYEE_B_UID, optsFor(db, EMPLOYEE_B_UID, sharedStore)).length,
    0,
    'User cache entries must remain strictly isolated per user ID'
  );

  unsubSa();
  unsubAdmin();
  unsubEmp();
});

// ============================================================================
// 8. Backend /api/projects/cloud-status & /api/projects/provision auth guards
// ============================================================================
test('server.ts protects /api/projects/cloud-status (verified admin) and /api/projects/provision (Super Admin only)', () => {
  const serverSource = fs.readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf8');

  const statusBlockMatch = serverSource.match(
    /app\.get\('\/api\/projects\/cloud-status'[\s\S]*?app\.post\('\/api\/projects\/provision'/
  );
  assert.ok(statusBlockMatch, 'cloud-status route must exist');
  assert.match(
    statusBlockMatch[0],
    /verifyStrictSupabaseAdminRequest\(req\)/,
    'GET /api/projects/cloud-status must require strict verified Supabase admin session'
  );

  const provisionBlockMatch = serverSource.match(
    /app\.post\('\/api\/projects\/provision'[\s\S]*?\n  \}\);/
  );
  assert.ok(provisionBlockMatch, 'provision route must exist');
  assert.match(
    provisionBlockMatch[0],
    /verifyStrictSupabaseAdminRequest\(req\)/,
    'POST /api/projects/provision must require strict verified Supabase admin session'
  );
  assert.match(
    provisionBlockMatch[0],
    /if\s*\(!auth\.isSuperAdmin\)/,
    'POST /api/projects/provision must enforce SUPER_ADMIN only'
  );
  assert.doesNotMatch(
    statusBlockMatch[0] + provisionBlockMatch[0],
    /x-user-role|x-bluespace-role/i,
    'Project endpoints must never trust client-supplied role headers'
  );
});
