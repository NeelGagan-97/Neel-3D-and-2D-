import assert from 'node:assert/strict';
import type { Session, SupabaseClient, User } from '@supabase/supabase-js';
import {
  clearPendingDeletionReconciliationMemoryForTests,
  handleAdminDeleteEmployee,
  handleAdminUpdateEmployee,
  handleSuperAdminSetEmployeeRole,
  isValidReconciliationTransition,
  verifyStrictSupabaseAdminRequest,
  type DeletionReconciliationStatus,
} from '../src/server/adminEmployeeManagement';
import {
  adminDeleteEmployee,
  adminUpdateEmployeeProfile,
  fetchEmployeeProfile,
  superAdminSetEmployeeRole,
} from '../src/services/authService';
import type { EmployeeProfile } from '../src/types/auth';
import {
  canChangeEmployeeRole,
  canManageEmployeeTarget,
  formatRoleLabel,
  isApprovedAdmin,
  isApprovedSuperAdmin,
  isApprovedUser,
  resolvePostLoginRoute,
  validateAdminEmployeeEditInput,
} from '../src/utils/authValidation';

const ADMIN_AUTH_ID = '00000000-0000-4000-8000-000000000001';
const ADMIN_PROFILE_ID = '10000000-0000-4000-8000-000000000001';
const OTHER_ADMIN_AUTH_ID = '00000000-0000-4000-8000-000000000002';
const OTHER_ADMIN_PROFILE_ID = '10000000-0000-4000-8000-000000000002';
const EMP1_AUTH_ID = '00000000-0000-4000-8000-000000000011';
const EMP1_PROFILE_ID = '10000000-0000-4000-8000-000000000011';
const EMP2_AUTH_ID = '00000000-0000-4000-8000-000000000012';
const EMP2_PROFILE_ID = '10000000-0000-4000-8000-000000000012';

interface MockAuthRecord {
  id: string;
  email: string;
  password: string;
  email_confirmed_at: string | null;
  user_metadata: Record<string, unknown>;
}

class MockServiceRoleSupabase {
  public profiles: EmployeeProfile[] = [];
  public authUsers = new Map<string, MockAuthRecord>();
  public reconciliationRows = new Map<string, Record<string, unknown>>();
  public failNextProfileUpdate = false;
  public failNextProfileInsert = false;
  public failNextAuthDelete: string | null = null;
  public failNextAuthDeleteStatus = 500;
  public throwNextAuthDelete: { message: string; deleteBeforeThrow?: boolean } | null = null;
  public deleteUserNoOp = false;
  public failNextGetUserById: string | null = null;
  public failNextReconciliationRead: string | null = null;
  public failNextReconciliationInsert: string | null = null;
  public failNextReconciliationUpdate: string | null = null;
  public failReconciliationUpdateWhen:
    | ((row: Record<string, unknown>, patch: Record<string, unknown>) => string | null)
    | null = null;
  public nowMsProvider: () => number = () => Date.now();
  public deleteUserDelayMs = 0;
  public leaseRenewalCount = 0;
  public serviceRoleDeleteCalls = 0;
  public serviceRoleRoleUpdateCalls = 0;
  public authDeleteCalls = 0;
  public profileRpcCalls = 0;

  constructor() {
    this.profiles = [
      {
        id: ADMIN_PROFILE_ID,
        auth_user_id: ADMIN_AUTH_ID,
        full_name: 'Neelgagan B R',
        employee_id: 'ADM-001',
        username: 'neelgagan',
        email: 'admin@bluespace.in',
        mobile: '+91 98765 00001',
        role: 'ADMIN',
        account_status: 'APPROVED',
        approved_at: '2026-01-01T00:00:00.000Z',
        approved_by: ADMIN_AUTH_ID,
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:00:00.000Z',
      },
      {
        id: OTHER_ADMIN_PROFILE_ID,
        auth_user_id: OTHER_ADMIN_AUTH_ID,
        full_name: 'Secondary Admin',
        employee_id: 'ADM-002',
        username: 'admin2',
        email: 'admin2@bluespace.in',
        mobile: '+91 98765 00002',
        role: 'ADMIN',
        account_status: 'APPROVED',
        approved_at: '2026-01-01T00:00:00.000Z',
        approved_by: ADMIN_AUTH_ID,
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:00:00.000Z',
      },
      {
        id: EMP1_PROFILE_ID,
        auth_user_id: EMP1_AUTH_ID,
        full_name: 'Priya Sharma',
        employee_id: 'EMP-101',
        username: 'priya.sharma',
        email: 'priya@bluespace.in',
        mobile: '+91 98765 11111',
        role: 'EMPLOYEE',
        account_status: 'APPROVED',
        approved_at: '2026-01-02T00:00:00.000Z',
        approved_by: ADMIN_AUTH_ID,
        created_at: '2026-01-02T00:00:00.000Z',
        updated_at: '2026-01-02T00:00:00.000Z',
      },
      {
        id: EMP2_PROFILE_ID,
        auth_user_id: EMP2_AUTH_ID,
        full_name: 'Rohan Verma',
        employee_id: 'EMP-102',
        username: 'rohan.verma',
        email: 'rohan@bluespace.in',
        mobile: '+91 98765 22222',
        role: 'EMPLOYEE',
        account_status: 'PENDING',
        approved_at: null,
        approved_by: null,
        created_at: '2026-01-03T00:00:00.000Z',
        updated_at: '2026-01-03T00:00:00.000Z',
      },
    ];

    for (const p of this.profiles) {
      this.authUsers.set(p.auth_user_id, {
        id: p.auth_user_id,
        email: p.email,
        password: 'OldPassword1',
        email_confirmed_at: '2026-01-02T00:00:00.000Z',
        user_metadata: {
          full_name: p.full_name,
          employee_id: p.employee_id,
          username: p.username,
          mobile: p.mobile,
        },
      });
    }
  }

  asClient(): SupabaseClient {
    const self = this;

    const createBuilder = (table: string) => {
      if (table === 'employee_deletion_reconciliation') {
        const recFilters: Array<(row: Record<string, unknown>) => boolean> = [];
        let recOp: 'select' | 'insert' | 'upsert' | 'update' = 'select';
        let recPayload: Record<string, unknown> | null = null;

        const executeRec = async (singleMode: 'none' | 'maybeSingle' = 'none') => {
          if (recOp === 'insert' && recPayload) {
            if (self.failNextReconciliationInsert) {
              const msg = self.failNextReconciliationInsert;
              self.failNextReconciliationInsert = null;
              return { data: null, error: { code: '08006', message: msg } };
            }
            const pk = String(recPayload.profile_id || '');
            if (self.reconciliationRows.has(pk)) {
              return {
                data: null,
                error: { code: '23505', message: 'duplicate key value violates unique constraint' },
              };
            }
            const stored = { ...recPayload };
            self.reconciliationRows.set(pk, stored);
            return { data: singleMode === 'maybeSingle' ? { ...stored } : [{ ...stored }], error: null };
          }
          if (recOp === 'upsert' && recPayload) {
            const pk = String(recPayload.profile_id || '');
            const stored = { ...recPayload };
            self.reconciliationRows.set(pk, stored);
            return { data: singleMode === 'maybeSingle' ? { ...stored } : [{ ...stored }], error: null };
          }
          if (recOp === 'select' && self.failNextReconciliationRead) {
            const msg = self.failNextReconciliationRead;
            self.failNextReconciliationRead = null;
            return { data: null, error: { code: '08006', message: msg } };
          }
          const rows = Array.from(self.reconciliationRows.values());
          const matched = rows.filter((r) => recFilters.every((fn) => fn(r)));
          if (recOp === 'update' && recPayload) {
            if (self.failNextReconciliationUpdate) {
              const msg = self.failNextReconciliationUpdate;
              self.failNextReconciliationUpdate = null;
              return { data: null, error: { code: '08006', message: msg } };
            }
            if (matched.length === 0) {
              return { data: singleMode === 'maybeSingle' ? null : [], error: null };
            }
            const updatedRows: Record<string, unknown>[] = [];
            for (const row of matched) {
              if (self.failReconciliationUpdateWhen) {
                const injected = self.failReconciliationUpdateWhen(row, recPayload);
                if (injected) {
                  return { data: null, error: { code: '08006', message: injected } };
                }
              }
              const prevStatus = row.status as DeletionReconciliationStatus;
              const nextStatus = (recPayload.status ?? prevStatus) as DeletionReconciliationStatus;
              if (!isValidReconciliationTransition(prevStatus, nextStatus)) {
                return {
                  data: null,
                  error: {
                    code: '22023',
                    message: `Invalid reconciliation transition: ${prevStatus} -> ${nextStatus}`,
                  },
                };
              }
              const nextToken =
                'in_flight_token' in recPayload ? recPayload.in_flight_token : row.in_flight_token;
              const nextLeaseExpires =
                'lease_expires_at' in recPayload
                  ? recPayload.lease_expires_at
                  : row.lease_expires_at;
              if (nextToken !== null && nextToken !== undefined && !nextLeaseExpires) {
                return {
                  data: null,
                  error: {
                    code: '22023',
                    message: 'Active in_flight_token requires non-null lease_expires_at',
                  },
                };
              }
              // Mirror Migration 007 active-lease anti-steal trigger
              if (
                row.in_flight_token &&
                row.lease_expires_at &&
                nextToken &&
                nextToken !== row.in_flight_token &&
                Date.parse(String(row.lease_expires_at)) > self.nowMsProvider()
              ) {
                return {
                  data: null,
                  error: {
                    code: '40001',
                    message: 'Cannot replace active unexpired deletion lease',
                  },
                };
              }
              const nextVersion = Number(recPayload.version);
              if (nextVersion !== Number(row.version) + 1) {
                return {
                  data: null,
                  error: { code: '40001', message: 'Optimistic concurrency violation' },
                };
              }
              if (
                nextStatus === prevStatus &&
                !('status' in recPayload) &&
                row.in_flight_token &&
                nextToken === row.in_flight_token &&
                recPayload.lease_expires_at
              ) {
                self.leaseRenewalCount += 1;
              }
              const pk = String(row.profile_id || '');
              const merged = { ...row, ...recPayload };
              self.reconciliationRows.set(pk, merged);
              updatedRows.push({ ...merged });
            }
            return {
              data: singleMode === 'maybeSingle' ? updatedRows[0] ?? null : updatedRows,
              error: null,
            };
          }
          if (singleMode === 'maybeSingle') {
            return { data: matched[0] ? { ...matched[0] } : null, error: null };
          }
          return { data: matched.map((r) => ({ ...r })), error: null };
        };

        const recBuilder: any = {
          select() {
            return recBuilder;
          },
          insert(row: Record<string, unknown>) {
            recOp = 'insert';
            recPayload = row;
            return recBuilder;
          },
          upsert(row: Record<string, unknown>) {
            recOp = 'upsert';
            recPayload = row;
            return recBuilder;
          },
          update(patch: Record<string, unknown>) {
            recOp = 'update';
            recPayload = patch;
            return recBuilder;
          },
          eq(col: string, val: unknown) {
            recFilters.push((r) => r[col] === val);
            return recBuilder;
          },
          gt(col: string, val: unknown) {
            recFilters.push((r) => {
              const cur = r[col];
              if (cur === null || cur === undefined) return false;
              const curMs = typeof cur === 'string' ? Date.parse(cur) : NaN;
              const valMs = typeof val === 'string' ? Date.parse(val) : NaN;
              if (Number.isFinite(curMs) && Number.isFinite(valMs)) {
                return curMs > valMs;
              }
              return String(cur) > String(val);
            });
            return recBuilder;
          },
          maybeSingle() {
            return executeRec('maybeSingle');
          },
          then(resolve: any, reject: any) {
            return executeRec('none').then(resolve, reject);
          },
        };
        return recBuilder;
      }

      assert.equal(table, 'employee_profiles');
      const filters: Array<(row: EmployeeProfile) => boolean> = [];
      let op: 'select' | 'update' | 'delete' | 'insert' = 'select';
      let updatePatch: Partial<EmployeeProfile> | null = null;
      let insertRow: EmployeeProfile | null = null;
      let maxRows: number | null = null;

      const execute = async (singleMode: 'none' | 'maybeSingle' = 'none') => {
        if (op === 'insert' && insertRow) {
          if (self.failNextProfileInsert) {
            self.failNextProfileInsert = false;
            return { data: null, error: { message: 'Simulated rollback insert failure' } };
          }
          self.profiles.push({ ...insertRow });
          return { data: insertRow, error: null };
        }

        const matched = self.profiles.filter((r) => filters.every((fn) => fn(r)));

        if (op === 'update' && updatePatch) {
          if ('role' in updatePatch) {
            self.serviceRoleRoleUpdateCalls += 1;
          }
          if (self.failNextProfileUpdate) {
            self.failNextProfileUpdate = false;
            return {
              data: null,
              error: { code: '23505', message: 'duplicate key value', details: 'employee_profiles_email_key' },
            };
          }
          if (matched.length === 0) {
            return { data: null, error: null };
          }
          const updated = { ...matched[0], ...updatePatch };
          const idx = self.profiles.findIndex((r) => r.id === matched[0].id);
          self.profiles[idx] = updated;
          return { data: singleMode === 'maybeSingle' ? updated : [updated], error: null };
        }

        if (op === 'delete') {
          self.serviceRoleDeleteCalls += 1;
          const deleted = matched.map((r) => ({ id: r.id }));
          self.profiles = self.profiles.filter((r) => !filters.every((fn) => fn(r)));
          return { data: deleted, error: null };
        }

        const sliced = maxRows !== null ? matched.slice(0, maxRows) : matched;
        if (singleMode === 'maybeSingle') {
          return { data: sliced[0] ?? null, error: null };
        }
        return { data: sliced, error: null };
      };

      const builder: any = {
        select() {
          return builder;
        },
        update(patch: Partial<EmployeeProfile>) {
          op = 'update';
          updatePatch = patch;
          return builder;
        },
        delete() {
          op = 'delete';
          return builder;
        },
        insert(row: EmployeeProfile) {
          op = 'insert';
          insertRow = row;
          return execute('none');
        },
        eq(col: keyof EmployeeProfile, val: unknown) {
          filters.push((r) => r[col] === val);
          return builder;
        },
        neq(col: keyof EmployeeProfile, val: unknown) {
          filters.push((r) => r[col] !== val);
          return builder;
        },
        ilike(col: keyof EmployeeProfile, val: string) {
          const target = val.toLowerCase();
          filters.push((r) => String(r[col] ?? '').toLowerCase() === target);
          return builder;
        },
        limit(n: number) {
          maxRows = n;
          return execute('none');
        },
        maybeSingle() {
          return execute('maybeSingle');
        },
        then(resolve: any, reject: any) {
          return execute('none').then(resolve, reject);
        },
      };

      return builder;
    };

    return {
      from: createBuilder,
      auth: {
        admin: {
          async getUserById(uid: string) {
            if (self.failNextGetUserById) {
              const msg = self.failNextGetUserById;
              self.failNextGetUserById = null;
              return { data: { user: null }, error: { message: msg, status: 503 } };
            }
            const u = self.authUsers.get(uid);
            if (!u) return { data: { user: null }, error: { message: 'User not found', status: 404 } };
            return { data: { user: { ...u } }, error: null };
          },
          async updateUserById(
            uid: string,
            attrs: { email?: string; email_confirm?: boolean; password?: string; user_metadata?: Record<string, unknown> }
          ) {
            const u = self.authUsers.get(uid);
            if (!u) return { data: { user: null }, error: { message: 'User not found', status: 404 } };
            if (attrs.email) {
              const conflict = Array.from(self.authUsers.values()).find(
                (other) => other.id !== uid && other.email.toLowerCase() === attrs.email!.toLowerCase()
              );
              if (conflict) {
                return { data: { user: null }, error: { message: 'A user with this email address has already been registered', code: 'email_exists' } };
              }
              u.email = attrs.email.toLowerCase();
              if (attrs.email_confirm) {
                u.email_confirmed_at = u.email_confirmed_at ?? new Date().toISOString();
              }
            }
            if (attrs.password) {
              u.password = attrs.password;
            }
            if (attrs.user_metadata) {
              u.user_metadata = { ...attrs.user_metadata };
            }
            return { data: { user: { ...u } }, error: null };
          },
          async deleteUser(uid: string) {
            self.authDeleteCalls += 1;
            if (self.deleteUserDelayMs > 0) {
              await new Promise((r) => setTimeout(r, self.deleteUserDelayMs));
            }
            if (self.throwNextAuthDelete) {
              const spec = self.throwNextAuthDelete;
              self.throwNextAuthDelete = null;
              if (spec.deleteBeforeThrow) {
                self.authUsers.delete(uid);
              }
              throw new Error(spec.message);
            }
            if (self.failNextAuthDelete) {
              const msg = self.failNextAuthDelete;
              const status = self.failNextAuthDeleteStatus;
              self.failNextAuthDelete = null;
              self.failNextAuthDeleteStatus = 500;
              return { data: { user: null }, error: { message: msg, status } };
            }
            if (self.deleteUserNoOp) {
              self.deleteUserNoOp = false;
              return { data: { user: null }, error: null };
            }
            if (!self.authUsers.has(uid)) {
              return { data: { user: null }, error: { message: 'User not found', status: 404 } };
            }
            self.authUsers.delete(uid);
            return { data: { user: null }, error: null };
          },
        },
      },
    } as unknown as SupabaseClient;
  }

  asCallerRpcClient(callerAuthUserId: string): SupabaseClient {
    const self = this;
    return {
      async rpc(fn: string, params: Record<string, string>) {
        if (fn === 'admin_delete_employee_profile') {
          self.profileRpcCalls += 1;
          const caller = self.profiles.find((p) => p.auth_user_id === callerAuthUserId);
          if (
            !caller ||
            caller.account_status !== 'APPROVED' ||
            (caller.role !== 'SUPER_ADMIN' && caller.role !== 'ADMIN')
          ) {
            return {
              data: null,
              error: { code: '42501', message: 'Forbidden: Approved administrator privileges required.' },
            };
          }
          const target = self.profiles.find((p) => p.id === params.p_profile_id);
          if (!target) {
            return { data: null, error: { code: 'P0001', message: 'Employee profile not found.' } };
          }
          if (target.auth_user_id === callerAuthUserId) {
            return {
              data: null,
              error: { code: '42501', message: 'Administrators cannot delete their own account.' },
            };
          }
          if (target.role === 'SUPER_ADMIN') {
            return {
              data: null,
              error: { code: '42501', message: 'Super Admin accounts cannot be deleted.' },
            };
          }
          if (target.role === 'ADMIN' && caller.role !== 'SUPER_ADMIN') {
            return {
              data: null,
              error: { code: '42501', message: 'Only an approved Super Admin can delete Administrator accounts.' },
            };
          }
          self.profiles = self.profiles.filter((p) => p.id !== target.id);
          return { data: true, error: null };
        }

        if (fn === 'super_admin_set_employee_role') {
          const caller = self.profiles.find((p) => p.auth_user_id === callerAuthUserId);
          if (!caller || caller.account_status !== 'APPROVED' || caller.role !== 'SUPER_ADMIN') {
            return {
              data: null,
              error: {
                code: '42501',
                message: 'Forbidden: Only an approved Super Admin can promote or demote Admins.',
              },
            };
          }
          const nextRole = String(params.p_new_role || '').trim().toUpperCase();
          if (nextRole !== 'ADMIN' && nextRole !== 'EMPLOYEE') {
            return {
              data: null,
              error: { code: '22023', message: 'Invalid target role. Only ADMIN or EMPLOYEE can be assigned.' },
            };
          }
          const idx = self.profiles.findIndex((p) => p.id === params.p_profile_id);
          if (idx < 0) {
            return { data: null, error: { code: 'P0001', message: 'Employee profile not found.' } };
          }
          const target = self.profiles[idx];
          if (target.auth_user_id === callerAuthUserId) {
            return {
              data: null,
              error: { code: '42501', message: 'Super Admin cannot change their own role.' },
            };
          }
          if (target.role === 'SUPER_ADMIN') {
            return {
              data: null,
              error: { code: '42501', message: 'Super Admin accounts cannot be demoted or modified.' },
            };
          }
          if (nextRole === 'ADMIN' && target.account_status !== 'APPROVED') {
            return {
              data: null,
              error: {
                code: '42501',
                message: 'Only approved employees can be promoted to Admin. Approve this account first.',
              },
            };
          }
          const updated: EmployeeProfile = {
            ...target,
            role: nextRole as 'ADMIN' | 'EMPLOYEE',
            updated_at: new Date().toISOString(),
          };
          self.profiles[idx] = updated;
          const authUser = self.authUsers.get(target.auth_user_id);
          return {
            data: [{ ...updated, email_confirmed_at: authUser?.email_confirmed_at ?? null }],
            error: null,
          };
        }

        throw new Error(`Unexpected RPC call: ${fn}`);
      },
    } as unknown as SupabaseClient;
  }
}

function buildAdminSessionClient(rpcImpl?: (fn: string, params: any) => Promise<any>): SupabaseClient {
  const session: Session = {
    access_token: 'admin-jwt-token',
    refresh_token: 'admin-refresh',
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: {
      id: ADMIN_AUTH_ID,
      email: 'admin@bluespace.in',
      aud: 'authenticated',
      app_metadata: {},
      user_metadata: {},
      created_at: '2026-01-01T00:00:00.000Z',
    } as User,
  };
  return {
    auth: {
      async getSession() {
        return { data: { session }, error: null };
      },
    },
    rpc: rpcImpl,
  } as unknown as SupabaseClient;
}

async function runTests() {
  let passed = 0;
  const test = async (name: string, fn: () => Promise<void> | void) => {
    clearPendingDeletionReconciliationMemoryForTests();
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  };

  console.log('Running Admin Employee Edit & Delete tests...');

  await test('validateAdminEmployeeEditInput allows updating profile without changing password', () => {
    const res = validateAdminEmployeeEditInput({
      fullName: 'Priya S.',
      employeeId: 'EMP-101A',
      username: 'priya.s',
      email: 'priya.new@bluespace.in',
      mobile: '+91 99999 88888',
      password: '',
      confirmPassword: '',
    });
    assert.equal(res.valid, true);
    assert.deepEqual(res.fieldErrors, {});
  });

  await test('validateAdminEmployeeEditInput validates optional new password strength and match', () => {
    const weak = validateAdminEmployeeEditInput({
      fullName: 'Priya Sharma',
      employeeId: 'EMP-101',
      username: 'priya.sharma',
      email: 'priya@bluespace.in',
      mobile: '+91 98765 11111',
      password: 'weak',
      confirmPassword: 'weak',
    });
    assert.equal(weak.valid, false);
    assert.ok(weak.fieldErrors.password);

    const mismatch = validateAdminEmployeeEditInput({
      fullName: 'Priya Sharma',
      employeeId: 'EMP-101',
      username: 'priya.sharma',
      email: 'priya@bluespace.in',
      mobile: '+91 98765 11111',
      password: 'NewPassword1',
      confirmPassword: 'NewPassword2',
    });
    assert.equal(mismatch.valid, false);
    assert.equal(mismatch.fieldErrors.confirmPassword, 'Passwords do not match.');

    const ok = validateAdminEmployeeEditInput({
      fullName: 'Priya Sharma',
      employeeId: 'EMP-101',
      username: 'priya.sharma',
      email: 'priya@bluespace.in',
      mobile: '+91 98765 11111',
      password: 'NewPassword1',
      confirmPassword: 'NewPassword1',
    });
    assert.equal(ok.valid, true);
  });

  await test('handleAdminUpdateEmployee updates name, employeeId, username, email, mobile, and stored password', async () => {
    const mock = new MockServiceRoleSupabase();
    const res = await handleAdminUpdateEmployee(mock.asClient(), ADMIN_AUTH_ID, EMP1_PROFILE_ID, {
      fullName: 'Priya Nair',
      employeeId: 'emp-201',
      username: 'Priya.Nair',
      email: 'PRIYA.NAIR@BLUESPACE.IN',
      mobile: '+91 90000 12345',
      password: 'UpdatedPass9',
      confirmPassword: 'UpdatedPass9',
    });

    assert.equal(res.ok, true);
    assert.equal(res.status, 200);
    assert.equal(res.data?.passwordUpdated, true);
    assert.equal(res.data?.profile.full_name, 'Priya Nair');
    assert.equal(res.data?.profile.employee_id, 'EMP-201');
    assert.equal(res.data?.profile.username, 'priya.nair');
    assert.equal(res.data?.profile.email, 'priya.nair@bluespace.in');
    assert.equal(res.data?.profile.mobile, '+91 90000 12345');
    assert.equal(res.data?.profile.role, 'EMPLOYEE');
    assert.equal(res.data?.profile.account_status, 'APPROVED');
    assert.equal('password' in (res.data?.profile as unknown as Record<string, unknown>), false);

    const authUser = mock.authUsers.get(EMP1_AUTH_ID);
    assert.equal(authUser?.email, 'priya.nair@bluespace.in');
    assert.equal(authUser?.password, 'UpdatedPass9');
    assert.equal(authUser?.user_metadata.full_name, 'Priya Nair');
  });

  await test('handleAdminUpdateEmployee blocks editing self, other ADMINs, and invalid UUIDs', async () => {
    const mock = new MockServiceRoleSupabase();
    const validBody = {
      fullName: 'Hacked Name',
      employeeId: 'EMP-999',
      username: 'hacked',
      email: 'hacked@bluespace.in',
      mobile: '+91 90000 99999',
    };

    const badUuid = await handleAdminUpdateEmployee(mock.asClient(), ADMIN_AUTH_ID, 'not-a-uuid', validBody);
    assert.equal(badUuid.ok, false);
    assert.equal(badUuid.status, 400);

    const selfEdit = await handleAdminUpdateEmployee(mock.asClient(), ADMIN_AUTH_ID, ADMIN_PROFILE_ID, validBody);
    assert.equal(selfEdit.ok, false);
    assert.equal(selfEdit.status, 403);

    const otherAdminEdit = await handleAdminUpdateEmployee(
      mock.asClient(),
      ADMIN_AUTH_ID,
      OTHER_ADMIN_PROFILE_ID,
      validBody
    );
    assert.equal(otherAdminEdit.ok, false);
    assert.equal(otherAdminEdit.status, 403);
  });

  await test('handleAdminUpdateEmployee detects duplicate email/employeeId/username with 409 fieldErrors', async () => {
    const mock = new MockServiceRoleSupabase();
    const res = await handleAdminUpdateEmployee(mock.asClient(), ADMIN_AUTH_ID, EMP1_PROFILE_ID, {
      fullName: 'Priya Sharma',
      employeeId: 'EMP-102',
      username: 'rohan.verma',
      email: 'rohan@bluespace.in',
      mobile: '+91 98765 11111',
    });
    assert.equal(res.ok, false);
    assert.equal(res.status, 409);
    assert.ok(res.fieldErrors?.email);
    assert.ok(res.fieldErrors?.employeeId);
    assert.ok(res.fieldErrors?.username);
  });

  await test('handleAdminUpdateEmployee rolls back auth.users email if DB profile update fails', async () => {
    const mock = new MockServiceRoleSupabase();
    mock.failNextProfileUpdate = true;

    const res = await handleAdminUpdateEmployee(mock.asClient(), ADMIN_AUTH_ID, EMP1_PROFILE_ID, {
      fullName: 'Priya Changed',
      employeeId: 'EMP-101',
      username: 'priya.sharma',
      email: 'priya.rollback@bluespace.in',
      mobile: '+91 98765 11111',
    });

    assert.equal(res.ok, false);
    assert.equal(res.status, 409);
    assert.equal(mock.authUsers.get(EMP1_AUTH_ID)?.email, 'priya@bluespace.in');
  });

  await test('handleAdminDeleteEmployee deletes profile via caller-scoped RPC and Auth user via Auth Admin API without service-role DELETE', async () => {
    const mock = new MockServiceRoleSupabase();
    const res = await handleAdminDeleteEmployee(
      mock.asClient(),
      ADMIN_AUTH_ID,
      EMP2_PROFILE_ID,
      'ADMIN',
      mock.asCallerRpcClient(ADMIN_AUTH_ID)
    );

    assert.equal(res.ok, true);
    assert.equal(res.status, 200);
    assert.equal(res.data?.deletedProfileId, EMP2_PROFILE_ID);
    assert.equal(mock.profiles.some((p) => p.id === EMP2_PROFILE_ID), false);
    assert.equal(mock.authUsers.has(EMP2_AUTH_ID), false);
    assert.equal(mock.serviceRoleDeleteCalls, 0);
  });

  await test('handleAdminDeleteEmployee blocks deleting self and other ADMIN accounts', async () => {
    const mock = new MockServiceRoleSupabase();
    const callerSb = mock.asCallerRpcClient(ADMIN_AUTH_ID);

    const selfDel = await handleAdminDeleteEmployee(
      mock.asClient(),
      ADMIN_AUTH_ID,
      ADMIN_PROFILE_ID,
      'ADMIN',
      callerSb
    );
    assert.equal(selfDel.ok, false);
    assert.equal(selfDel.status, 403);

    const adminDel = await handleAdminDeleteEmployee(
      mock.asClient(),
      ADMIN_AUTH_ID,
      OTHER_ADMIN_PROFILE_ID,
      'ADMIN',
      callerSb
    );
    assert.equal(adminDel.ok, false);
    assert.equal(adminDel.status, 403);
    assert.equal(mock.profiles.length, 4);
    assert.equal(mock.serviceRoleDeleteCalls, 0);
  });

  await test('handleAdminDeleteEmployee restores profile row ONLY when post-delete verification confirms Auth user STILL_EXISTS', async () => {
    const mock = new MockServiceRoleSupabase();
    mock.failNextAuthDelete = 'Auth service temporarily unavailable';

    const res = await handleAdminDeleteEmployee(
      mock.asClient(),
      ADMIN_AUTH_ID,
      EMP2_PROFILE_ID,
      'ADMIN',
      mock.asCallerRpcClient(ADMIN_AUTH_ID)
    );
    assert.equal(res.ok, false);
    assert.equal(res.status, 500);
    assert.equal(res.code, 'AUTH_DELETE_FAILED');
    assert.equal(mock.profiles.some((p) => p.id === EMP2_PROFILE_ID), true);
    assert.equal(mock.authUsers.has(EMP2_AUTH_ID), true);
    assert.equal(mock.serviceRoleDeleteCalls, 0);
  });

  await test('adminUpdateEmployeeProfile uses authenticated PATCH API and falls back to RPC on 503', async () => {
    const mock = new MockServiceRoleSupabase();
    const adminProfile = mock.profiles[0];
    const emp1 = mock.profiles[2];

    // Primary API path
    let seenAuthHeader = '';
    const okFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      seenAuthHeader = String((init?.headers as Record<string, string>)?.Authorization ?? '');
      return new Response(
        JSON.stringify({
          ok: true,
          passwordUpdated: true,
          profile: { ...emp1, full_name: 'Priya API Updated', mobile: '+91 91111 22222' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const apiRes = await adminUpdateEmployeeProfile(
      emp1,
      {
        fullName: 'Priya API Updated',
        employeeId: emp1.employee_id,
        username: emp1.username,
        email: emp1.email,
        mobile: '+91 91111 22222',
        password: 'NewPassword9',
        confirmPassword: 'NewPassword9',
      },
      adminProfile,
      buildAdminSessionClient(),
      okFetch
    );
    assert.equal(apiRes.ok, true);
    assert.equal(seenAuthHeader, 'Bearer admin-jwt-token');
    assert.equal(apiRes.data?.profile.full_name, 'Priya API Updated');
    assert.equal(apiRes.data?.passwordUpdated, true);

    // Fallback RPC path when server returns 503 SERVER_ADMIN_NOT_CONFIGURED
    const unconfiguredFetch = (async () =>
      new Response(
        JSON.stringify({ ok: false, code: 'SERVER_ADMIN_NOT_CONFIGURED', error: 'Not configured' }),
        { status: 503, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;

    let rpcCalled = '';
    const rpcClient = buildAdminSessionClient(async (fn, params) => {
      rpcCalled = fn;
      return {
        data: [{ ...emp1, full_name: params.p_full_name, employee_id: params.p_employee_id }],
        error: null,
        status: 200,
      };
    });

    const fallbackRes = await adminUpdateEmployeeProfile(
      emp1,
      {
        fullName: 'Priya RPC Updated',
        employeeId: 'EMP-777',
        username: emp1.username,
        email: emp1.email,
        mobile: emp1.mobile,
      },
      adminProfile,
      rpcClient,
      unconfiguredFetch
    );
    assert.equal(fallbackRes.ok, true);
    assert.equal(rpcCalled, 'admin_update_employee_profile');
    assert.equal(fallbackRes.data?.profile.full_name, 'Priya RPC Updated');
    assert.equal(fallbackRes.data?.profile.employee_id, 'EMP-777');
  });

  await test('handleAdminDeleteEmployee strictly requires callerSb + RPC (zero bypass), handles races & uncertain network states safely', async () => {
    const mock = new MockServiceRoleSupabase();
    mock.profiles[0].role = 'SUPER_ADMIN';

    // 1. Missing callerSb returns 503 SERVER_CALLER_CLIENT_NOT_CONFIGURED with ZERO DB or Auth changes
    const missingCallerRes = await handleAdminDeleteEmployee(
      mock.asClient(),
      ADMIN_AUTH_ID,
      EMP2_PROFILE_ID,
      'SUPER_ADMIN',
      undefined as unknown as SupabaseClient
    );
    assert.equal(missingCallerRes.ok, false);
    assert.equal(missingCallerRes.status, 503);
    assert.equal(missingCallerRes.code, 'SERVER_CALLER_CLIENT_NOT_CONFIGURED');
    assert.equal(mock.profiles.some((p) => p.id === EMP2_PROFILE_ID), true);
    assert.equal(mock.authUsers.has(EMP2_AUTH_ID), true);
    assert.equal(mock.serviceRoleDeleteCalls, 0);

    // 2. Missing DB RPC (PGRST202) returns 503 DELETE_RPC_NOT_AVAILABLE — NEVER falls back to service-role DELETE
    const missingRpcClient = {
      async rpc() {
        return {
          data: null,
          error: { code: 'PGRST202', message: 'Could not find the function public.admin_delete_employee_profile' },
        };
      },
    } as unknown as SupabaseClient;
    const missingRpcRes = await handleAdminDeleteEmployee(
      mock.asClient(),
      ADMIN_AUTH_ID,
      EMP2_PROFILE_ID,
      'SUPER_ADMIN',
      missingRpcClient
    );
    assert.equal(missingRpcRes.ok, false);
    assert.equal(missingRpcRes.status, 503);
    assert.equal(missingRpcRes.code, 'DELETE_RPC_NOT_AVAILABLE');
    assert.equal(mock.profiles.some((p) => p.id === EMP2_PROFILE_ID), true);
    assert.equal(mock.authUsers.has(EMP2_AUTH_ID), true);
    assert.equal(mock.serviceRoleDeleteCalls, 0);

    // 2b. Non-true RPC return ({ data: false, error: null }) aborts with 500 PROFILE_DELETE_FAILED and never touches Auth
    const nonTrueRpcClient = {
      async rpc() {
        return { data: false, error: null };
      },
    } as unknown as SupabaseClient;
    const nonTrueRpcRes = await handleAdminDeleteEmployee(
      mock.asClient(),
      ADMIN_AUTH_ID,
      EMP2_PROFILE_ID,
      'SUPER_ADMIN',
      nonTrueRpcClient
    );
    assert.equal(nonTrueRpcRes.ok, false);
    assert.equal(nonTrueRpcRes.status, 500);
    assert.equal(nonTrueRpcRes.code, 'PROFILE_DELETE_FAILED');
    assert.equal(mock.profiles.some((p) => p.id === EMP2_PROFILE_ID), true);
    assert.equal(mock.authUsers.has(EMP2_AUTH_ID), true);
    assert.equal(mock.serviceRoleDeleteCalls, 0);

    // 3. If DB RPC denies with 42501 (e.g., concurrent role promotion to ADMIN), fails closed (403)
    const deniedRpcClient = {
      async rpc() {
        return {
          data: null,
          error: { code: '42501', message: 'Only an approved Super Admin can delete Administrator accounts.' },
        };
      },
    } as unknown as SupabaseClient;
    const deniedRes = await handleAdminDeleteEmployee(
      mock.asClient(),
      OTHER_ADMIN_AUTH_ID,
      EMP1_PROFILE_ID,
      'ADMIN',
      deniedRpcClient
    );
    assert.equal(deniedRes.ok, false);
    assert.equal(deniedRes.status, 403);
    assert.equal(mock.profiles.some((p) => p.id === EMP1_PROFILE_ID), true);
    assert.equal(mock.authUsers.has(EMP1_AUTH_ID), true);
    assert.equal(mock.serviceRoleDeleteCalls, 0);

    // 4. SUPER_ADMIN cannot delete another SUPER_ADMIN account either
    const otherSuperId = '10000000-0000-4000-8000-000000000099';
    const otherSuperAuthId = '00000000-0000-4000-8000-000000000099';
    mock.profiles.push({
      ...mock.profiles[0],
      id: otherSuperId,
      auth_user_id: otherSuperAuthId,
      email: 'super2@bluespace.in',
      role: 'SUPER_ADMIN',
    });
    const superDelSuper = await handleAdminDeleteEmployee(
      mock.asClient(),
      ADMIN_AUTH_ID,
      otherSuperId,
      'SUPER_ADMIN',
      mock.asCallerRpcClient(ADMIN_AUTH_ID)
    );
    assert.equal(superDelSuper.ok, false);
    assert.equal(superDelSuper.status, 403);
    assert.equal(superDelSuper.code, 'SUPER_ADMIN_PROTECTED');

    // 5. Network timeout AFTER Auth user was actually deleted: verification confirms DELETED -> returns 200 and does NOT restore profile
    mock.throwNextAuthDelete = { message: 'socket hang up', deleteBeforeThrow: true };
    const lateTimeoutRes = await handleAdminDeleteEmployee(
      mock.asClient(),
      ADMIN_AUTH_ID,
      EMP2_PROFILE_ID,
      'SUPER_ADMIN',
      mock.asCallerRpcClient(ADMIN_AUTH_ID)
    );
    assert.equal(lateTimeoutRes.ok, true);
    assert.equal(lateTimeoutRes.status, 200);
    assert.equal(mock.profiles.some((p) => p.id === EMP2_PROFILE_ID), false);
    assert.equal(mock.authUsers.has(EMP2_AUTH_ID), false);

    // 6. deleteUser returns OK but post-delete verification detects user STILL_EXISTS -> restores profile & returns 500 AUTH_DELETE_FAILED
    mock.deleteUserNoOp = true;
    const silentNoOpRes = await handleAdminDeleteEmployee(
      mock.asClient(),
      ADMIN_AUTH_ID,
      EMP1_PROFILE_ID,
      'SUPER_ADMIN',
      mock.asCallerRpcClient(ADMIN_AUTH_ID)
    );
    assert.equal(silentNoOpRes.ok, false);
    assert.equal(silentNoOpRes.status, 500);
    assert.equal(silentNoOpRes.code, 'AUTH_DELETE_FAILED');
    assert.equal(mock.profiles.some((p) => p.id === EMP1_PROFILE_ID), true);
    assert.equal(mock.authUsers.has(EMP1_AUTH_ID), true);

    // 7. Uncertain network failure on BOTH deleteUser AND getUserById -> does NOT restore profile,
    //    records AUTH_DELETE_PENDING, and safe retry resolves cleanly without recreating profile
    mock.throwNextAuthDelete = { message: 'ETIMEDOUT', deleteBeforeThrow: true };
    mock.failNextGetUserById = 'Upstream 503';
    const uncertainRes = await handleAdminDeleteEmployee(
      mock.asClient(),
      ADMIN_AUTH_ID,
      EMP1_PROFILE_ID,
      'SUPER_ADMIN',
      mock.asCallerRpcClient(ADMIN_AUTH_ID)
    );
    assert.equal(uncertainRes.ok, false);
    assert.equal(uncertainRes.status, 503);
    assert.equal(uncertainRes.code, 'AUTH_DELETE_RECONCILIATION_PENDING');
    assert.equal(mock.profiles.some((p) => p.id === EMP1_PROFILE_ID), false);
    assert.equal(mock.reconciliationRows.get(EMP1_PROFILE_ID)?.status, 'AUTH_DELETE_PENDING');

    // 7b. Retry safely verifies Auth user is gone, marks RESOLVED_DELETED, returns 200, and NEVER recreates profile
    clearPendingDeletionReconciliationMemoryForTests();
    const retryResolvedRes = await handleAdminDeleteEmployee(
      mock.asClient(),
      ADMIN_AUTH_ID,
      EMP1_PROFILE_ID,
      'SUPER_ADMIN',
      mock.asCallerRpcClient(ADMIN_AUTH_ID)
    );
    assert.equal(retryResolvedRes.ok, true);
    assert.equal(retryResolvedRes.status, 200);
    assert.equal(retryResolvedRes.data?.reconciledFromPending, true);
    assert.equal(retryResolvedRes.data?.resumedFromState, 'AUTH_DELETE_PENDING');
    assert.equal(mock.profiles.some((p) => p.id === EMP1_PROFILE_ID), false);
    assert.equal(mock.authUsers.has(EMP1_AUTH_ID), false);
    assert.equal(mock.reconciliationRows.get(EMP1_PROFILE_ID)?.status, 'RESOLVED_DELETED');

    // 7c. Subsequent retry after RESOLVED_DELETED is idempotent (returns 200 alreadyResolved: true, zero mutations)
    const postResolvedRes = await handleAdminDeleteEmployee(
      mock.asClient(),
      ADMIN_AUTH_ID,
      EMP1_PROFILE_ID,
      'SUPER_ADMIN',
      mock.asCallerRpcClient(ADMIN_AUTH_ID)
    );
    assert.equal(postResolvedRes.ok, true);
    assert.equal(postResolvedRes.status, 200);
    assert.equal(postResolvedRes.data?.alreadyResolved, true);
    assert.equal(mock.profiles.some((p) => p.id === EMP1_PROFILE_ID), false);

    // 8. If Auth delete fails (confirmed STILL_EXISTS) AND rollback insert fails -> returns 500 AUTH_DELETE_ROLLBACK_FAILED,
    //    records AUTH_DELETE_PENDING, blocks ordinary ADMIN retry on ADMIN target, and lets SUPER_ADMIN retry finish Auth deletion
    mock.failNextAuthDelete = 'GoTrue internal error';
    mock.failNextProfileInsert = true;
    const rollbackFailRes = await handleAdminDeleteEmployee(
      mock.asClient(),
      ADMIN_AUTH_ID,
      OTHER_ADMIN_PROFILE_ID,
      'SUPER_ADMIN',
      mock.asCallerRpcClient(ADMIN_AUTH_ID)
    );
    assert.equal(rollbackFailRes.ok, false);
    assert.equal(rollbackFailRes.status, 500);
    assert.equal(rollbackFailRes.code, 'AUTH_DELETE_ROLLBACK_FAILED');
    assert.equal(mock.reconciliationRows.get(OTHER_ADMIN_PROFILE_ID)?.status, 'AUTH_DELETE_PENDING');
    assert.equal(mock.authUsers.has(OTHER_ADMIN_AUTH_ID), true);
    assert.equal(mock.profiles.some((p) => p.id === OTHER_ADMIN_PROFILE_ID), false);

    // 8b. Ordinary ADMIN cannot reconcile a pending ADMIN deletion
    const adminRetryBlocked = await handleAdminDeleteEmployee(
      mock.asClient(),
      '00000000-0000-4000-8000-000000000077',
      OTHER_ADMIN_PROFILE_ID,
      'ADMIN',
      mock.asCallerRpcClient(ADMIN_AUTH_ID)
    );
    assert.equal(adminRetryBlocked.ok, false);
    assert.equal(adminRetryBlocked.status, 403);
    assert.equal(adminRetryBlocked.code, 'ADMIN_PROTECTED');

    // 8c. SUPER_ADMIN retry deletes the remaining Auth user, marks RESOLVED_DELETED, and NEVER recreates profile
    clearPendingDeletionReconciliationMemoryForTests();
    const superRetryCleanup = await handleAdminDeleteEmployee(
      mock.asClient(),
      ADMIN_AUTH_ID,
      OTHER_ADMIN_PROFILE_ID,
      'SUPER_ADMIN',
      mock.asCallerRpcClient(ADMIN_AUTH_ID)
    );
    assert.equal(superRetryCleanup.ok, true);
    assert.equal(superRetryCleanup.status, 200);
    assert.equal(superRetryCleanup.data?.reconciledFromPending, true);
    assert.equal(mock.authUsers.has(OTHER_ADMIN_AUTH_ID), false);
    assert.equal(mock.profiles.some((p) => p.id === OTHER_ADMIN_PROFILE_ID), false);
    assert.equal(mock.reconciliationRows.get(OTHER_ADMIN_PROFILE_ID)?.status, 'RESOLVED_DELETED');
    assert.equal(mock.serviceRoleDeleteCalls, 0);
  });

  await test('verifyStrictSupabaseAdminRequest rejects missing service credentials, missing anon key when caller client required, and missing Bearer token', async () => {
    const prevUrl = process.env.SUPABASE_URL;
    const prevKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const prevAnon = process.env.SUPABASE_ANON_KEY;
    const prevViteAnon = process.env.VITE_SUPABASE_ANON_KEY;
    const prevVitePub = process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
    try {
      delete process.env.SUPABASE_URL;
      delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      delete process.env.SUPABASE_ANON_KEY;
      delete process.env.VITE_SUPABASE_ANON_KEY;
      delete process.env.VITE_SUPABASE_PUBLISHABLE_KEY;

      const unconfigured = await verifyStrictSupabaseAdminRequest({ headers: {} } as any);
      assert.equal(unconfigured.ok, false);
      assert.equal(unconfigured.status, 503);
      assert.equal(unconfigured.code, 'SERVER_ADMIN_NOT_CONFIGURED');

      process.env.SUPABASE_URL = 'https://example.supabase.co';
      process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';

      const missingAnon = await verifyStrictSupabaseAdminRequest(
        { headers: { authorization: 'Bearer some-jwt' } } as any,
        { requireCallerClient: true }
      );
      assert.equal(missingAnon.ok, false);
      assert.equal(missingAnon.status, 503);
      assert.equal(missingAnon.code, 'SERVER_CALLER_CLIENT_NOT_CONFIGURED');

      // Service-role key mistakenly configured as SUPABASE_ANON_KEY must be rejected (503)
      process.env.SUPABASE_ANON_KEY = 'sb_secret_not_an_anon_key';
      const secretAsAnon = await verifyStrictSupabaseAdminRequest(
        { headers: { authorization: 'Bearer some-jwt' } } as any,
        { requireCallerClient: true }
      );
      assert.equal(secretAsAnon.ok, false);
      assert.equal(secretAsAnon.status, 503);
      assert.equal(secretAsAnon.code, 'SERVER_CALLER_CLIENT_NOT_CONFIGURED');

      const fakeServiceRoleJwt =
        'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.' +
        Buffer.from(JSON.stringify({ role: 'service_role' })).toString('base64url') +
        '.sig';
      process.env.SUPABASE_ANON_KEY = fakeServiceRoleJwt;
      const jwtServiceAsAnon = await verifyStrictSupabaseAdminRequest(
        { headers: { authorization: 'Bearer some-jwt' } } as any,
        { requireCallerClient: true }
      );
      assert.equal(jwtServiceAsAnon.ok, false);
      assert.equal(jwtServiceAsAnon.status, 503);
      assert.equal(jwtServiceAsAnon.code, 'SERVER_CALLER_CLIENT_NOT_CONFIGURED');

      process.env.SUPABASE_ANON_KEY = 'test-anon-key';
      const missingAuth = await verifyStrictSupabaseAdminRequest(
        { headers: {} } as any,
        { requireCallerClient: true }
      );
      assert.equal(missingAuth.ok, false);
      assert.equal(missingAuth.status, 401);
      assert.equal(missingAuth.code, 'AUTH_REQUIRED');
    } finally {
      if (prevUrl === undefined) delete process.env.SUPABASE_URL;
      else process.env.SUPABASE_URL = prevUrl;
      if (prevKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      else process.env.SUPABASE_SERVICE_ROLE_KEY = prevKey;
      if (prevAnon === undefined) delete process.env.SUPABASE_ANON_KEY;
      else process.env.SUPABASE_ANON_KEY = prevAnon;
      if (prevViteAnon === undefined) delete process.env.VITE_SUPABASE_ANON_KEY;
      else process.env.VITE_SUPABASE_ANON_KEY = prevViteAnon;
      if (prevVitePub === undefined) delete process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
      else process.env.VITE_SUPABASE_PUBLISHABLE_KEY = prevVitePub;
    }
  });

  await test('adminDeleteEmployee requires server-side DELETE API and never falls back to profile-only client RPC', async () => {
    const mock = new MockServiceRoleSupabase();
    const adminProfile = mock.profiles[0];
    const emp1 = mock.profiles[2];

    const nonAdminAttempt = await adminDeleteEmployee(emp1, emp1, buildAdminSessionClient());
    assert.equal(nonAdminAttempt.ok, false);

    const selfAttempt = await adminDeleteEmployee(adminProfile, adminProfile, buildAdminSessionClient());
    assert.equal(selfAttempt.ok, false);

    let seenMethod = '';
    let seenAuth = '';
    const apiDeleteFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      seenMethod = String(init?.method ?? '');
      seenAuth = String((init?.headers as Record<string, string>)?.Authorization ?? '');
      return new Response(JSON.stringify({ ok: true, deletedProfileId: emp1.id }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const apiRes = await adminDeleteEmployee(
      emp1,
      adminProfile,
      buildAdminSessionClient(),
      apiDeleteFetch
    );
    assert.equal(apiRes.ok, true);
    assert.equal(seenMethod, 'DELETE');
    assert.equal(seenAuth, 'Bearer admin-jwt-token');
    assert.equal(apiRes.data?.deletedProfileId, emp1.id);

    // 503 SERVER_ADMIN_NOT_CONFIGURED must fail safely and NEVER invoke profile-only client RPC
    let rpcWasCalled = false;
    const guardRpcClient = buildAdminSessionClient(async () => {
      rpcWasCalled = true;
      return { data: true, error: null, status: 200 };
    });

    const unconfiguredFetch = (async () =>
      new Response(
        JSON.stringify({ ok: false, code: 'SERVER_ADMIN_NOT_CONFIGURED', error: 'Not configured' }),
        { status: 503, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;

    const unconfiguredRes = await adminDeleteEmployee(emp1, adminProfile, guardRpcClient, unconfiguredFetch);
    assert.equal(unconfiguredRes.ok, false);
    assert.equal(unconfiguredRes.errorCode, 'SERVER_ADMIN_NOT_CONFIGURED');
    assert.equal(rpcWasCalled, false);

    // Static HTML (no backend server) must also fail safely and NEVER invoke profile-only client RPC
    const htmlFetch = (async () =>
      new Response('<!doctype html><html></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      })) as typeof fetch;

    const htmlRes = await adminDeleteEmployee(emp1, adminProfile, guardRpcClient, htmlFetch);
    assert.equal(htmlRes.ok, false);
    assert.equal(htmlRes.errorCode, 'SERVER_ADMIN_UNAVAILABLE');
    assert.equal(rpcWasCalled, false);
  });

  await test('three-tier RBAC helpers enforce SUPER_ADMIN > ADMIN > EMPLOYEE hierarchy', () => {
    const mock = new MockServiceRoleSupabase();
    const superAdmin: EmployeeProfile = { ...mock.profiles[0], role: 'SUPER_ADMIN' };
    const pendingSuperAdmin: EmployeeProfile = {
      ...mock.profiles[0],
      role: 'SUPER_ADMIN',
      account_status: 'PENDING',
    };
    const ordinaryAdmin: EmployeeProfile = { ...mock.profiles[1], role: 'ADMIN' };
    const approvedEmp: EmployeeProfile = { ...mock.profiles[2], role: 'EMPLOYEE' };
    const pendingEmp: EmployeeProfile = { ...mock.profiles[3], role: 'EMPLOYEE' };

    assert.equal(isApprovedSuperAdmin(superAdmin), true);
    assert.equal(isApprovedSuperAdmin(pendingSuperAdmin), false);
    assert.equal(isApprovedSuperAdmin(ordinaryAdmin), false);
    assert.equal(isApprovedSuperAdmin(approvedEmp), false);

    assert.equal(isApprovedAdmin(superAdmin), true);
    assert.equal(isApprovedAdmin(ordinaryAdmin), true);
    assert.equal(isApprovedAdmin(approvedEmp), false);
    assert.equal(isApprovedAdmin(pendingSuperAdmin), false);

    assert.equal(isApprovedUser(superAdmin), true);
    assert.equal(isApprovedUser(ordinaryAdmin), true);
    assert.equal(isApprovedUser(approvedEmp), true);
    assert.equal(isApprovedUser(pendingEmp), false);

    assert.equal(resolvePostLoginRoute(superAdmin), 'admin');
    assert.equal(resolvePostLoginRoute(ordinaryAdmin), 'admin');
    assert.equal(resolvePostLoginRoute(approvedEmp), 'employee-dashboard');
    assert.equal(resolvePostLoginRoute(pendingEmp), 'pending-approval');

    assert.equal(formatRoleLabel('SUPER_ADMIN'), 'Super Admin');
    assert.equal(formatRoleLabel('ADMIN'), 'Admin');
    assert.equal(formatRoleLabel('EMPLOYEE'), 'Employee');

    // Target management matrix
    assert.equal(canManageEmployeeTarget(superAdmin, superAdmin).allowed, false);
    assert.equal(canManageEmployeeTarget(superAdmin, ordinaryAdmin).allowed, true);
    assert.equal(canManageEmployeeTarget(superAdmin, approvedEmp).allowed, true);

    assert.equal(canManageEmployeeTarget(ordinaryAdmin, superAdmin).allowed, false);
    assert.equal(canManageEmployeeTarget(ordinaryAdmin, ordinaryAdmin).allowed, false);
    assert.equal(
      canManageEmployeeTarget(ordinaryAdmin, {
        auth_user_id: 'other-uid',
        role: 'ADMIN',
      }).allowed,
      false
    );
    assert.equal(canManageEmployeeTarget(ordinaryAdmin, approvedEmp).allowed, true);

    assert.equal(canManageEmployeeTarget(approvedEmp, pendingEmp).allowed, false);

    // Role change matrix (SUPER_ADMIN only)
    assert.equal(canChangeEmployeeRole(superAdmin, approvedEmp).allowed, true);
    assert.equal(canChangeEmployeeRole(superAdmin, ordinaryAdmin).allowed, true);
    assert.equal(canChangeEmployeeRole(superAdmin, superAdmin).allowed, false);
    assert.equal(canChangeEmployeeRole(ordinaryAdmin, approvedEmp).allowed, false);
    assert.equal(canChangeEmployeeRole(approvedEmp, pendingEmp).allowed, false);
  });

  await test('handleSuperAdminSetEmployeeRole enforces SUPER_ADMIN-only Make Admin / Remove Admin exclusively via caller-scoped RPC', async () => {
    const mock = new MockServiceRoleSupabase();
    mock.profiles[0].role = 'SUPER_ADMIN';
    const superCallerSb = mock.asCallerRpcClient(ADMIN_AUTH_ID);
    const adminCallerSb = mock.asCallerRpcClient(OTHER_ADMIN_AUTH_ID);

    // Missing callerSb fails closed with 503 SERVER_CALLER_CLIENT_NOT_CONFIGURED
    const missingCaller = await handleSuperAdminSetEmployeeRole(
      mock.asClient(),
      ADMIN_AUTH_ID,
      'SUPER_ADMIN',
      EMP1_PROFILE_ID,
      { role: 'ADMIN' },
      undefined as unknown as SupabaseClient
    );
    assert.equal(missingCaller.ok, false);
    assert.equal(missingCaller.status, 503);
    assert.equal(missingCaller.code, 'SERVER_CALLER_CLIENT_NOT_CONFIGURED');

    // Missing RPC returns 503 ROLE_RPC_NOT_AVAILABLE and NEVER bypasses via service-role UPDATE
    const missingRoleRpcClient = {
      async rpc() {
        return {
          data: null,
          error: { code: 'PGRST202', message: 'Could not find the function public.super_admin_set_employee_role' },
        };
      },
    } as unknown as SupabaseClient;
    const missingRoleRpc = await handleSuperAdminSetEmployeeRole(
      mock.asClient(),
      ADMIN_AUTH_ID,
      'SUPER_ADMIN',
      EMP1_PROFILE_ID,
      { role: 'ADMIN' },
      missingRoleRpcClient
    );
    assert.equal(missingRoleRpc.ok, false);
    assert.equal(missingRoleRpc.status, 503);
    assert.equal(missingRoleRpc.code, 'ROLE_RPC_NOT_AVAILABLE');
    assert.equal(mock.serviceRoleRoleUpdateCalls, 0);

    // Ordinary ADMIN is blocked
    const adminAttempt = await handleSuperAdminSetEmployeeRole(
      mock.asClient(),
      OTHER_ADMIN_AUTH_ID,
      'ADMIN',
      EMP1_PROFILE_ID,
      { role: 'ADMIN' },
      adminCallerSb
    );
    assert.equal(adminAttempt.ok, false);
    assert.equal(adminAttempt.status, 403);
    assert.equal(adminAttempt.code, 'SUPER_ADMIN_REQUIRED');

    // Non-object body rejected
    const badPayload = await handleSuperAdminSetEmployeeRole(
      mock.asClient(),
      ADMIN_AUTH_ID,
      'SUPER_ADMIN',
      EMP1_PROFILE_ID,
      'ADMIN',
      superCallerSb
    );
    assert.equal(badPayload.ok, false);
    assert.equal(badPayload.status, 400);
    assert.equal(badPayload.code, 'INVALID_PAYLOAD');

    // Promoting to SUPER_ADMIN is blocked
    const escalateAttempt = await handleSuperAdminSetEmployeeRole(
      mock.asClient(),
      ADMIN_AUTH_ID,
      'SUPER_ADMIN',
      EMP1_PROFILE_ID,
      { role: 'SUPER_ADMIN' },
      superCallerSb
    );
    assert.equal(escalateAttempt.ok, false);
    assert.equal(escalateAttempt.status, 400);
    assert.equal(escalateAttempt.code, 'INVALID_ROLE');

    // Cannot modify own role or another SUPER_ADMIN
    const selfAttempt = await handleSuperAdminSetEmployeeRole(
      mock.asClient(),
      ADMIN_AUTH_ID,
      'SUPER_ADMIN',
      ADMIN_PROFILE_ID,
      { role: 'EMPLOYEE' },
      superCallerSb
    );
    assert.equal(selfAttempt.ok, false);
    assert.equal(selfAttempt.status, 403);

    // Cannot promote PENDING employee to ADMIN
    const pendingPromote = await handleSuperAdminSetEmployeeRole(
      mock.asClient(),
      ADMIN_AUTH_ID,
      'SUPER_ADMIN',
      EMP2_PROFILE_ID,
      { role: 'ADMIN' },
      superCallerSb
    );
    assert.equal(pendingPromote.ok, false);
    assert.equal(pendingPromote.status, 400);
    assert.equal(pendingPromote.code, 'ACCOUNT_NOT_APPROVED');

    // SUPER_ADMIN promotes approved EMPLOYEE -> ADMIN (Make Admin) via caller-scoped RPC
    const promoteRes = await handleSuperAdminSetEmployeeRole(
      mock.asClient(),
      ADMIN_AUTH_ID,
      'SUPER_ADMIN',
      EMP1_PROFILE_ID,
      { role: 'ADMIN' },
      superCallerSb
    );
    assert.equal(promoteRes.ok, true);
    assert.equal(promoteRes.status, 200);
    assert.equal(promoteRes.data?.profile.role, 'ADMIN');
    assert.equal(mock.serviceRoleRoleUpdateCalls, 0);

    // SUPER_ADMIN demotes ADMIN -> EMPLOYEE (Remove Admin) via caller-scoped RPC
    const demoteRes = await handleSuperAdminSetEmployeeRole(
      mock.asClient(),
      ADMIN_AUTH_ID,
      'SUPER_ADMIN',
      EMP1_PROFILE_ID,
      { role: 'EMPLOYEE' },
      superCallerSb
    );
    assert.equal(demoteRes.ok, true);
    assert.equal(demoteRes.status, 200);
    assert.equal(demoteRes.data?.profile.role, 'EMPLOYEE');
    assert.equal(mock.serviceRoleRoleUpdateCalls, 0);
  });

  await test('SUPER_ADMIN can edit and delete ordinary ADMINs while SUPER_ADMIN remains protected from ordinary ADMINs', async () => {
    const mock = new MockServiceRoleSupabase();
    mock.profiles[0].role = 'SUPER_ADMIN';

    // Ordinary ADMIN cannot edit SUPER_ADMIN
    const adminEditSuper = await handleAdminUpdateEmployee(
      mock.asClient(),
      OTHER_ADMIN_AUTH_ID,
      ADMIN_PROFILE_ID,
      {
        fullName: 'Tampered',
        employeeId: 'ADM-001',
        username: 'neelgagan',
        email: 'admin@bluespace.in',
        mobile: '+91 98765 00001',
      },
      'ADMIN'
    );
    assert.equal(adminEditSuper.ok, false);
    assert.equal(adminEditSuper.status, 403);

    // Ordinary ADMIN cannot delete SUPER_ADMIN
    const adminDeleteSuper = await handleAdminDeleteEmployee(
      mock.asClient(),
      OTHER_ADMIN_AUTH_ID,
      ADMIN_PROFILE_ID,
      'ADMIN',
      mock.asCallerRpcClient(OTHER_ADMIN_AUTH_ID)
    );
    assert.equal(adminDeleteSuper.ok, false);
    assert.equal(adminDeleteSuper.status, 403);

    // SUPER_ADMIN can edit ordinary ADMIN
    const superEditAdmin = await handleAdminUpdateEmployee(
      mock.asClient(),
      ADMIN_AUTH_ID,
      OTHER_ADMIN_PROFILE_ID,
      {
        fullName: 'Updated Secondary Admin',
        employeeId: 'ADM-002',
        username: 'admin2',
        email: 'admin2@bluespace.in',
        mobile: '+91 98765 00002',
      },
      'SUPER_ADMIN'
    );
    assert.equal(superEditAdmin.ok, true);
    assert.equal(superEditAdmin.data?.profile.full_name, 'Updated Secondary Admin');
    assert.equal(superEditAdmin.data?.profile.role, 'ADMIN');

    // SUPER_ADMIN can delete ordinary ADMIN (via caller-scoped RPC + Auth Admin API)
    const superDeleteAdmin = await handleAdminDeleteEmployee(
      mock.asClient(),
      ADMIN_AUTH_ID,
      OTHER_ADMIN_PROFILE_ID,
      'SUPER_ADMIN',
      mock.asCallerRpcClient(ADMIN_AUTH_ID)
    );
    assert.equal(superDeleteAdmin.ok, true);
    assert.equal(mock.profiles.some((p) => p.id === OTHER_ADMIN_PROFILE_ID), false);
    assert.equal(mock.authUsers.has(OTHER_ADMIN_AUTH_ID), false);
    assert.equal(mock.serviceRoleDeleteCalls, 0);
  });

  await test('superAdminSetEmployeeRole client enforces SUPER_ADMIN and supports API + RPC fallback, preserving SUPER_ADMIN normalization', async () => {
    const mock = new MockServiceRoleSupabase();
    const superAdminProfile: EmployeeProfile = { ...mock.profiles[0], role: 'SUPER_ADMIN' };
    const ordinaryAdminProfile: EmployeeProfile = { ...mock.profiles[1], role: 'ADMIN' };
    const emp1: EmployeeProfile = { ...mock.profiles[2], role: 'EMPLOYEE' };

    // Ordinary ADMIN rejected client-side before network call
    const deniedRes = await superAdminSetEmployeeRole(
      emp1,
      'ADMIN',
      ordinaryAdminProfile,
      buildAdminSessionClient()
    );
    assert.equal(deniedRes.ok, false);
    assert.match(deniedRes.error ?? '', /super admin/i);

    // Primary PATCH API path
    let requestedUrl = '';
    let requestedMethod = '';
    const okFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      requestedUrl = String(url);
      requestedMethod = String(init?.method ?? '');
      return new Response(
        JSON.stringify({ ok: true, profile: { ...emp1, role: 'ADMIN' } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const apiRes = await superAdminSetEmployeeRole(
      emp1,
      'ADMIN',
      superAdminProfile,
      buildAdminSessionClient(),
      okFetch
    );
    assert.equal(apiRes.ok, true);
    assert.equal(requestedMethod, 'PATCH');
    assert.equal(requestedUrl, `/api/admin/employees/${encodeURIComponent(emp1.id)}/role`);
    assert.equal(apiRes.data?.role, 'ADMIN');

    // Fallback to super_admin_set_employee_role RPC on 503
    const fallbackFetch = (async () =>
      new Response(
        JSON.stringify({ ok: false, code: 'SERVER_ADMIN_NOT_CONFIGURED', error: 'Not configured' }),
        { status: 503, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;

    let calledRpc = '';
    const rpcClient = buildAdminSessionClient(async (fn, params) => {
      calledRpc = fn;
      return { data: [{ ...emp1, role: params.p_new_role }], error: null, status: 200 };
    });

    const rpcRes = await superAdminSetEmployeeRole(
      { ...emp1, role: 'ADMIN' },
      'EMPLOYEE',
      superAdminProfile,
      rpcClient,
      fallbackFetch
    );
    assert.equal(rpcRes.ok, true);
    assert.equal(calledRpc, 'super_admin_set_employee_role');
    assert.equal(rpcRes.data?.role, 'EMPLOYEE');

    // Verify fetchEmployeeProfile preserves SUPER_ADMIN role
    const superFetchClient = {
      auth: buildAdminSessionClient().auth,
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              status: 200,
              data: superAdminProfile,
              error: null,
            }),
          }),
        }),
      }),
    } as unknown as SupabaseClient;

    const fetchedSuper = await fetchEmployeeProfile(superAdminProfile.auth_user_id, superFetchClient);
    assert.equal(fetchedSuper.ok, true);
    assert.equal(fetchedSuper.data?.role, 'SUPER_ADMIN');
  });

  await test('crash recovery: server termination after EVERY workflow stage recovers cleanly from durable table with zero process memory', async () => {
    const stages = [
      'DELETE_REQUESTED',
      'AFTER_PROFILE_RPC',
      'PROFILE_DELETED',
      'AUTH_DELETE_PENDING',
      'AFTER_AUTH_DELETE',
      'RESOLVED_DELETED',
    ] as const;

    for (const crashStage of stages) {
      const mock = new MockServiceRoleSupabase();
      mock.profiles[0].role = 'SUPER_ADMIN';
      let currentClock = 1_700_000_000_000;

      // Simulate abrupt server termination immediately after `crashStage`
      await assert.rejects(
        () =>
          handleAdminDeleteEmployee(
            mock.asClient(),
            ADMIN_AUTH_ID,
            EMP1_PROFILE_ID,
            'SUPER_ADMIN',
            mock.asCallerRpcClient(ADMIN_AUTH_ID),
            {
              leaseTtlMs: 30_000,
              now: () => currentClock,
              onStageCommitted: (stage) => {
                if (stage === crashStage) {
                  throw new Error(`SIMULATED_CRASH_AT_${stage}`);
                }
              },
            }
          ),
        new RegExp(`SIMULATED_CRASH_AT_${crashStage}`)
      );

      // Verify durable record already exists on disk before crash (even for DELETE_REQUESTED & AFTER_PROFILE_RPC)
      const durableAfterCrash = mock.reconciliationRows.get(EMP1_PROFILE_ID);
      assert.ok(durableAfterCrash, `Expected durable record after crash at ${crashStage}`);

      // Simulate full server restart (clear all process memory) & advance clock past lease TTL
      clearPendingDeletionReconciliationMemoryForTests();
      currentClock += 35_000;

      // Next request resumes strictly from durable state
      const recovered = await handleAdminDeleteEmployee(
        mock.asClient(),
        ADMIN_AUTH_ID,
        EMP1_PROFILE_ID,
        'SUPER_ADMIN',
        mock.asCallerRpcClient(ADMIN_AUTH_ID),
        {
          leaseTtlMs: 30_000,
          now: () => currentClock,
        }
      );

      assert.equal(recovered.ok, true, `Recovery failed after crash at ${crashStage}: ${recovered.error}`);
      assert.equal(recovered.status, 200);
      assert.equal(mock.profiles.some((p) => p.id === EMP1_PROFILE_ID), false);
      assert.equal(mock.authUsers.has(EMP1_AUTH_ID), false);
      assert.equal(mock.reconciliationRows.get(EMP1_PROFILE_ID)?.status, 'RESOLVED_DELETED');
      assert.equal(mock.serviceRoleDeleteCalls, 0);

      if (crashStage === 'RESOLVED_DELETED') {
        assert.equal(recovered.data?.alreadyResolved, true);
      } else {
        assert.equal(recovered.data?.reconciledFromPending, true);
      }
    }
  });

  await test('crash recovery: failed reconciliation write or read BEFORE deletion aborts with HTTP 503 and makes zero profile or Auth changes', async () => {
    const mock = new MockServiceRoleSupabase();
    mock.profiles[0].role = 'SUPER_ADMIN';

    // 1. Reconciliation read failure -> 503 RECONCILIATION_UNAVAILABLE, zero mutations
    mock.failNextReconciliationRead = 'database connection refused';
    const readFailRes = await handleAdminDeleteEmployee(
      mock.asClient(),
      ADMIN_AUTH_ID,
      EMP1_PROFILE_ID,
      'SUPER_ADMIN',
      mock.asCallerRpcClient(ADMIN_AUTH_ID)
    );
    assert.equal(readFailRes.ok, false);
    assert.equal(readFailRes.status, 503);
    assert.equal(readFailRes.code, 'RECONCILIATION_UNAVAILABLE');
    assert.equal(mock.profileRpcCalls, 0);
    assert.equal(mock.authDeleteCalls, 0);
    assert.equal(mock.profiles.some((p) => p.id === EMP1_PROFILE_ID), true);
    assert.equal(mock.authUsers.has(EMP1_AUTH_ID), true);

    // 2. Reconciliation write-ahead INSERT failure -> 503 RECONCILIATION_WRITE_FAILED, zero mutations
    mock.failNextReconciliationInsert = 'disk full / read-only replica';
    const insertFailRes = await handleAdminDeleteEmployee(
      mock.asClient(),
      ADMIN_AUTH_ID,
      EMP1_PROFILE_ID,
      'SUPER_ADMIN',
      mock.asCallerRpcClient(ADMIN_AUTH_ID)
    );
    assert.equal(insertFailRes.ok, false);
    assert.equal(insertFailRes.status, 503);
    assert.equal(insertFailRes.code, 'RECONCILIATION_WRITE_FAILED');
    assert.equal(mock.profileRpcCalls, 0);
    assert.equal(mock.authDeleteCalls, 0);
    assert.equal(mock.profiles.some((p) => p.id === EMP1_PROFILE_ID), true);
    assert.equal(mock.authUsers.has(EMP1_AUTH_ID), true);
  });

  await test('concurrency: duplicate overlapping requests are serialized by atomic lease (409 DELETE_IN_PROGRESS) without double deletion', async () => {
    const mock = new MockServiceRoleSupabase();
    mock.profiles[0].role = 'SUPER_ADMIN';
    const nowMs = 1_700_000_000_000;

    // Simulate Request 1 stalling while holding an active in-flight lease on DELETE_REQUESTED
    await assert.rejects(
      () =>
        handleAdminDeleteEmployee(
          mock.asClient(),
          ADMIN_AUTH_ID,
          EMP1_PROFILE_ID,
          'SUPER_ADMIN',
          mock.asCallerRpcClient(ADMIN_AUTH_ID),
          {
            leaseTtlMs: 30_000,
            now: () => nowMs,
            onStageCommitted: (stage) => {
              if (stage === 'DELETE_REQUESTED') {
                throw new Error('PAUSE_IN_FLIGHT');
              }
            },
          }
        ),
      /PAUSE_IN_FLIGHT/
    );

    // Request 2 arrives 2 seconds later while Request 1's lease is still active -> 409 DELETE_IN_PROGRESS
    const duplicateRes = await handleAdminDeleteEmployee(
      mock.asClient(),
      ADMIN_AUTH_ID,
      EMP1_PROFILE_ID,
      'SUPER_ADMIN',
      mock.asCallerRpcClient(ADMIN_AUTH_ID),
      {
        leaseTtlMs: 30_000,
        now: () => nowMs + 2_000,
      }
    );
    assert.equal(duplicateRes.ok, false);
    assert.equal(duplicateRes.status, 409);
    assert.equal(duplicateRes.code, 'DELETE_IN_PROGRESS');
    assert.equal(mock.profileRpcCalls, 0);
    assert.equal(mock.authDeleteCalls, 0);

    // True concurrent Promise.all race on a fresh profile: exactly one wins, the other gets 409 DELETE_IN_PROGRESS or 200 alreadyResolved
    const sb = mock.asClient();
    const callerSb = mock.asCallerRpcClient(ADMIN_AUTH_ID);
    const [r1, r2] = await Promise.all([
      handleAdminDeleteEmployee(sb, ADMIN_AUTH_ID, EMP2_PROFILE_ID, 'SUPER_ADMIN', callerSb, {
        leaseTtlMs: 30_000,
        now: () => nowMs,
      }),
      handleAdminDeleteEmployee(sb, ADMIN_AUTH_ID, EMP2_PROFILE_ID, 'SUPER_ADMIN', callerSb, {
        leaseTtlMs: 30_000,
        now: () => nowMs,
      }),
    ]);

    const okCount = [r1, r2].filter((r) => r.ok && r.status === 200).length;
    const conflictCount = [r1, r2].filter((r) => !r.ok && r.status === 409 && r.code === 'DELETE_IN_PROGRESS').length;
    assert.ok(okCount >= 1);
    assert.equal(okCount + conflictCount, 2);
    assert.equal(mock.profiles.some((p) => p.id === EMP2_PROFILE_ID), false);
    assert.equal(mock.authUsers.has(EMP2_AUTH_ID), false);
    assert.equal(mock.reconciliationRows.get(EMP2_PROFILE_ID)?.status, 'RESOLVED_DELETED');
  });

  await test('timeout escalation: repeated Auth API timeouts stay AUTH_DELETE_PENDING and escalate to MANUAL_REVIEW_REQUIRED without recreating profile', async () => {
    const mock = new MockServiceRoleSupabase();
    mock.profiles[0].role = 'SUPER_ADMIN';

    // Attempt 1: Auth delete times out AND verification times out -> AUTH_DELETE_PENDING (attempt 1)
    mock.throwNextAuthDelete = { message: 'ETIMEDOUT', deleteBeforeThrow: false };
    mock.failNextGetUserById = 'Gateway Timeout 504';
    const attempt1 = await handleAdminDeleteEmployee(
      mock.asClient(),
      ADMIN_AUTH_ID,
      EMP1_PROFILE_ID,
      'SUPER_ADMIN',
      mock.asCallerRpcClient(ADMIN_AUTH_ID),
      { maxAutoReconciliationAttempts: 2 }
    );
    assert.equal(attempt1.ok, false);
    assert.equal(attempt1.status, 503);
    assert.equal(attempt1.code, 'AUTH_DELETE_RECONCILIATION_PENDING');
    assert.equal(mock.reconciliationRows.get(EMP1_PROFILE_ID)?.status, 'AUTH_DELETE_PENDING');
    assert.equal(mock.profiles.some((p) => p.id === EMP1_PROFILE_ID), false);

    // Attempt 2: Verification still times out -> reaches maxAutoReconciliationAttempts (2) -> escalates to MANUAL_REVIEW_REQUIRED
    clearPendingDeletionReconciliationMemoryForTests();
    mock.failNextGetUserById = 'Gateway Timeout 504';
    const attempt2 = await handleAdminDeleteEmployee(
      mock.asClient(),
      ADMIN_AUTH_ID,
      EMP1_PROFILE_ID,
      'SUPER_ADMIN',
      mock.asCallerRpcClient(ADMIN_AUTH_ID),
      { maxAutoReconciliationAttempts: 2 }
    );
    assert.equal(attempt2.ok, false);
    assert.equal(attempt2.status, 409);
    assert.equal(attempt2.code, 'DELETE_MANUAL_REVIEW_REQUIRED');
    assert.equal(mock.reconciliationRows.get(EMP1_PROFILE_ID)?.status, 'MANUAL_REVIEW_REQUIRED');
    assert.equal(mock.profiles.some((p) => p.id === EMP1_PROFILE_ID), false);

    // Attempt 3: Once MANUAL_REVIEW_REQUIRED, automated endpoint refuses mutations (409) and never recreates profile
    const authCallsBefore = mock.authDeleteCalls;
    const attempt3 = await handleAdminDeleteEmployee(
      mock.asClient(),
      ADMIN_AUTH_ID,
      EMP1_PROFILE_ID,
      'SUPER_ADMIN',
      mock.asCallerRpcClient(ADMIN_AUTH_ID)
    );
    assert.equal(attempt3.ok, false);
    assert.equal(attempt3.status, 409);
    assert.equal(attempt3.code, 'DELETE_MANUAL_REVIEW_REQUIRED');
    assert.equal(mock.authDeleteCalls, authCallsBefore);
    assert.equal(mock.profiles.some((p) => p.id === EMP1_PROFILE_ID), false);
  });

  await test('concurrent role change: EMPLOYEE promoted to ADMIN via super_admin_set_employee_role blocks ordinary ADMIN retry and allows SUPER_ADMIN completion', async () => {
    const mock = new MockServiceRoleSupabase();
    mock.profiles[0].role = 'SUPER_ADMIN';
    let clock = 1_700_000_000_000;

    // 1. Ordinary ADMIN initiates delete on EMPLOYEE, persists DELETE_REQUESTED, and crashes before RPC
    await assert.rejects(
      () =>
        handleAdminDeleteEmployee(
          mock.asClient(),
          OTHER_ADMIN_AUTH_ID,
          EMP1_PROFILE_ID,
          'ADMIN',
          mock.asCallerRpcClient(OTHER_ADMIN_AUTH_ID),
          {
            leaseTtlMs: 30_000,
            now: () => clock,
            onStageCommitted: (stage) => {
              if (stage === 'DELETE_REQUESTED') throw new Error('CRASH_BEFORE_RPC');
            },
          }
        ),
      /CRASH_BEFORE_RPC/
    );

    // 2. Concurrently, SUPER_ADMIN promotes EMP1 from EMPLOYEE -> ADMIN via caller-scoped RPC
    const promoted = await handleSuperAdminSetEmployeeRole(
      mock.asClient(),
      ADMIN_AUTH_ID,
      'SUPER_ADMIN',
      EMP1_PROFILE_ID,
      { role: 'ADMIN' },
      mock.asCallerRpcClient(ADMIN_AUTH_ID)
    );
    assert.equal(promoted.ok, true);
    assert.equal(promoted.data?.profile.role, 'ADMIN');

    // 3. Lease expires and ordinary ADMIN retries DELETE -> MUST be blocked (403 ADMIN_PROTECTED) against live role!
    clearPendingDeletionReconciliationMemoryForTests();
    clock += 35_000;
    const blockedRetry = await handleAdminDeleteEmployee(
      mock.asClient(),
      OTHER_ADMIN_AUTH_ID,
      EMP1_PROFILE_ID,
      'ADMIN',
      mock.asCallerRpcClient(OTHER_ADMIN_AUTH_ID),
      { leaseTtlMs: 30_000, now: () => clock }
    );
    assert.equal(blockedRetry.ok, false);
    assert.equal(blockedRetry.status, 403);
    assert.equal(blockedRetry.code, 'ADMIN_PROTECTED');
    assert.equal(mock.profiles.some((p) => p.id === EMP1_PROFILE_ID), true);
    assert.equal(mock.authUsers.has(EMP1_AUTH_ID), true);

    // 4. SUPER_ADMIN retries DELETE -> refreshes live target_role to 'ADMIN' and completes cleanly!
    const superComplete = await handleAdminDeleteEmployee(
      mock.asClient(),
      ADMIN_AUTH_ID,
      EMP1_PROFILE_ID,
      'SUPER_ADMIN',
      mock.asCallerRpcClient(ADMIN_AUTH_ID),
      { leaseTtlMs: 30_000, now: () => clock }
    );
    assert.equal(superComplete.ok, true);
    assert.equal(superComplete.status, 200);
    assert.equal(mock.profiles.some((p) => p.id === EMP1_PROFILE_ID), false);
    assert.equal(mock.authUsers.has(EMP1_AUTH_ID), false);
    assert.equal(mock.reconciliationRows.get(EMP1_PROFILE_ID)?.target_role, 'ADMIN');
    assert.equal(mock.reconciliationRows.get(EMP1_PROFILE_ID)?.status, 'RESOLVED_DELETED');
  });

  await test('lease renewal: periodic heartbeat renews lease during long-running Auth deletion and completes cleanly', async () => {
    const mock = new MockServiceRoleSupabase();
    mock.profiles[0].role = 'SUPER_ADMIN';
    mock.deleteUserDelayMs = 90;

    const res = await handleAdminDeleteEmployee(
      mock.asClient(),
      ADMIN_AUTH_ID,
      EMP1_PROFILE_ID,
      'SUPER_ADMIN',
      mock.asCallerRpcClient(ADMIN_AUTH_ID),
      {
        leaseTtlMs: 250,
        leaseRenewIntervalMs: 20,
      }
    );

    assert.equal(res.ok, true, `Expected long-running delete to succeed: ${res.error}`);
    assert.equal(res.status, 200);
    // At least 2 pre-operation renewals (BEFORE_PROFILE_RPC, BEFORE_AUTH_DELETE) plus heartbeat renewals during the 90ms Auth call
    assert.ok(
      mock.leaseRenewalCount >= 4,
      `Expected >=4 lease renewals including heartbeat ticks, got ${mock.leaseRenewalCount}`
    );
    assert.equal(mock.profiles.some((p) => p.id === EMP1_PROFILE_ID), false);
    assert.equal(mock.authUsers.has(EMP1_AUTH_ID), false);
    assert.equal(mock.reconciliationRows.get(EMP1_PROFILE_ID)?.status, 'RESOLVED_DELETED');
  });

  await test('lease expiry & stale worker rejection: expired or replaced worker is fenced before profile RPC, before Auth delete, and before profile restore', async () => {
    // 1. Lease expires before profile RPC -> 409 DELETE_LEASE_LOST, zero RPC / Auth calls, durable row stays uncorrupted
    {
      const mock = new MockServiceRoleSupabase();
      mock.profiles[0].role = 'SUPER_ADMIN';
      let clock = 1_700_000_000_000;
      mock.nowMsProvider = () => clock;

      const res = await handleAdminDeleteEmployee(
        mock.asClient(),
        ADMIN_AUTH_ID,
        EMP1_PROFILE_ID,
        'SUPER_ADMIN',
        mock.asCallerRpcClient(ADMIN_AUTH_ID),
        {
          leaseTtlMs: 30_000,
          leaseRenewIntervalMs: 0,
          now: () => clock,
          onStageCommitted: (stage) => {
            if (stage === 'BEFORE_PROFILE_RPC') {
              clock += 35_000; // Lease expires right before profile RPC
            }
          },
        }
      );

      assert.equal(res.ok, false);
      assert.equal(res.status, 409);
      assert.equal(res.code, 'DELETE_LEASE_LOST');
      assert.equal(mock.profileRpcCalls, 0);
      assert.equal(mock.authDeleteCalls, 0);
      assert.equal(mock.profiles.some((p) => p.id === EMP1_PROFILE_ID), true);
      assert.equal(mock.authUsers.has(EMP1_AUTH_ID), true);
      assert.equal(mock.reconciliationRows.get(EMP1_PROFILE_ID)?.status, 'DELETE_REQUESTED');
    }

    // 2. Worker A pauses at BEFORE_AUTH_DELETE while lease expires and Worker B takes over and finishes to RESOLVED_DELETED;
    //    stale Worker A is fenced with 409 DELETE_LEASE_LOST and never calls deleteUser or corrupts RESOLVED_DELETED.
    {
      const mock = new MockServiceRoleSupabase();
      mock.profiles[0].role = 'SUPER_ADMIN';
      let clock = 1_700_000_000_000;
      mock.nowMsProvider = () => clock;
      const workerB: { res?: Awaited<ReturnType<typeof handleAdminDeleteEmployee>> } = {};

      const workerARes = await handleAdminDeleteEmployee(
        mock.asClient(),
        ADMIN_AUTH_ID,
        EMP1_PROFILE_ID,
        'SUPER_ADMIN',
        mock.asCallerRpcClient(ADMIN_AUTH_ID),
        {
          leaseTtlMs: 30_000,
          leaseRenewIntervalMs: 0,
          now: () => clock,
          onStageCommitted: async (stage) => {
            if (stage === 'BEFORE_AUTH_DELETE') {
              clock += 35_000; // Worker A's lease expires
              workerB.res = await handleAdminDeleteEmployee(
                mock.asClient(),
                ADMIN_AUTH_ID,
                EMP1_PROFILE_ID,
                'SUPER_ADMIN',
                mock.asCallerRpcClient(ADMIN_AUTH_ID),
                {
                  leaseTtlMs: 30_000,
                  leaseRenewIntervalMs: 0,
                  now: () => clock,
                }
              );
            }
          },
        }
      );

      assert.equal(workerB.res?.ok, true);
      assert.equal(workerB.res?.status, 200);
      assert.equal(workerARes.ok, false);
      assert.equal(workerARes.status, 409);
      assert.equal(workerARes.code, 'DELETE_LEASE_LOST');
      assert.equal(mock.authDeleteCalls, 1, 'Stale Worker A must NOT call deleteUser after Worker B took over');
      assert.equal(mock.profiles.some((p) => p.id === EMP1_PROFILE_ID), false);
      assert.equal(mock.authUsers.has(EMP1_AUTH_ID), false);
      assert.equal(mock.reconciliationRows.get(EMP1_PROFILE_ID)?.status, 'RESOLVED_DELETED');
    }

    // 3. Stale Worker A sees Auth STILL_EXISTS, pauses at BEFORE_PROFILE_RESTORE while lease expires and Worker B
    //    deletes the Auth user -> stale Worker A MUST be fenced (409 DELETE_LEASE_LOST) and NEVER recreate the deleted profile!
    {
      const mock = new MockServiceRoleSupabase();
      mock.profiles[0].role = 'SUPER_ADMIN';
      mock.failNextAuthDelete = 'Transient Auth timeout for Worker A';
      let clock = 1_700_000_000_000;
      mock.nowMsProvider = () => clock;
      const workerB: { res?: Awaited<ReturnType<typeof handleAdminDeleteEmployee>> } = {};

      const workerARes = await handleAdminDeleteEmployee(
        mock.asClient(),
        ADMIN_AUTH_ID,
        EMP1_PROFILE_ID,
        'SUPER_ADMIN',
        mock.asCallerRpcClient(ADMIN_AUTH_ID),
        {
          leaseTtlMs: 30_000,
          leaseRenewIntervalMs: 0,
          now: () => clock,
          onStageCommitted: async (stage) => {
            if (stage === 'BEFORE_PROFILE_RESTORE') {
              clock += 35_000; // Worker A's lease expires before restoring profile
              workerB.res = await handleAdminDeleteEmployee(
                mock.asClient(),
                ADMIN_AUTH_ID,
                EMP1_PROFILE_ID,
                'SUPER_ADMIN',
                mock.asCallerRpcClient(ADMIN_AUTH_ID),
                {
                  leaseTtlMs: 30_000,
                  leaseRenewIntervalMs: 0,
                  now: () => clock,
                }
              );
            }
          },
        }
      );

      assert.equal(workerB.res?.ok, true);
      assert.equal(workerB.res?.status, 200);
      assert.equal(workerARes.ok, false);
      assert.equal(workerARes.status, 409);
      assert.equal(workerARes.code, 'DELETE_LEASE_LOST');
      assert.equal(
        mock.profiles.some((p) => p.id === EMP1_PROFILE_ID),
        false,
        'Stale Worker A must NEVER recreate a profile whose Auth user was deleted by Worker B'
      );
      assert.equal(mock.authUsers.has(EMP1_AUTH_ID), false);
      assert.equal(mock.reconciliationRows.get(EMP1_PROFILE_ID)?.status, 'RESOLVED_DELETED');
    }
  });

  await test('lease renewal failure: DB error during pre-operation lease verification returns 503 RECONCILIATION_LEASE_RENEWAL_FAILED without mutating profile or Auth', async () => {
    // 1. Renewal fails before profile RPC
    {
      const mock = new MockServiceRoleSupabase();
      mock.profiles[0].role = 'SUPER_ADMIN';
      mock.failReconciliationUpdateWhen = (row, patch) => {
        if (row.status === 'DELETE_REQUESTED' && !('status' in patch)) {
          return 'transient DB connection reset';
        }
        return null;
      };

      const res = await handleAdminDeleteEmployee(
        mock.asClient(),
        ADMIN_AUTH_ID,
        EMP1_PROFILE_ID,
        'SUPER_ADMIN',
        mock.asCallerRpcClient(ADMIN_AUTH_ID),
        { leaseRenewIntervalMs: 0 }
      );

      assert.equal(res.ok, false);
      assert.equal(res.status, 503);
      assert.equal(res.code, 'RECONCILIATION_LEASE_RENEWAL_FAILED');
      assert.equal(mock.profileRpcCalls, 0);
      assert.equal(mock.authDeleteCalls, 0);
      assert.equal(mock.profiles.some((p) => p.id === EMP1_PROFILE_ID), true);
      assert.equal(mock.authUsers.has(EMP1_AUTH_ID), true);
    }

    // 2. Renewal fails before Auth delete (after profile RPC succeeded)
    {
      const mock = new MockServiceRoleSupabase();
      mock.profiles[0].role = 'SUPER_ADMIN';
      mock.failReconciliationUpdateWhen = (row, patch) => {
        if (row.status === 'AUTH_DELETE_PENDING' && !('status' in patch)) {
          return 'transient DB connection reset';
        }
        return null;
      };

      const res = await handleAdminDeleteEmployee(
        mock.asClient(),
        ADMIN_AUTH_ID,
        EMP1_PROFILE_ID,
        'SUPER_ADMIN',
        mock.asCallerRpcClient(ADMIN_AUTH_ID),
        { leaseRenewIntervalMs: 0 }
      );

      assert.equal(res.ok, false);
      assert.equal(res.status, 503);
      assert.equal(res.code, 'RECONCILIATION_LEASE_RENEWAL_FAILED');
      assert.equal(mock.profileRpcCalls, 1);
      assert.equal(mock.authDeleteCalls, 0);
      assert.equal(mock.reconciliationRows.get(EMP1_PROFILE_ID)?.status, 'AUTH_DELETE_PENDING');
    }
  });

  await test('rollback transition failure & server restart recovery: restored profile is safely reconciled without accidental deletion', async () => {
    // 1. Auth delete fails (STILL_EXISTS) -> profile restore succeeds -> rollback transition to DELETE_REQUESTED fails (DB error)
    //    -> returns 503 AUTH_DELETE_ROLLBACK_STATE_FAILED.
    //    -> After server restart & lease expiry, retry detects restored profile + PROFILE_RESTORE_IN_PROGRESS + Auth STILL_EXISTS,
    //       reconciles state back to DELETE_REQUESTED (409 PROFILE_RESTORED_RECONCILED), and does NOT delete the restored profile!
    {
      const mock = new MockServiceRoleSupabase();
      mock.profiles[0].role = 'SUPER_ADMIN';
      mock.failNextAuthDelete = 'GoTrue 500 error';
      let clock = 1_700_000_000_000;
      mock.nowMsProvider = () => clock;

      mock.failReconciliationUpdateWhen = (row, patch) => {
        if (row.status === 'AUTH_DELETE_PENDING' && patch.status === 'DELETE_REQUESTED') {
          return 'simulated rollback state write failure';
        }
        return null;
      };

      const firstRes = await handleAdminDeleteEmployee(
        mock.asClient(),
        ADMIN_AUTH_ID,
        EMP1_PROFILE_ID,
        'SUPER_ADMIN',
        mock.asCallerRpcClient(ADMIN_AUTH_ID),
        { leaseTtlMs: 30_000, leaseRenewIntervalMs: 0, now: () => clock }
      );

      assert.equal(firstRes.ok, false);
      assert.equal(firstRes.status, 503);
      assert.equal(firstRes.code, 'AUTH_DELETE_ROLLBACK_STATE_FAILED');
      assert.equal(mock.profiles.some((p) => p.id === EMP1_PROFILE_ID), true, 'Profile must remain restored');
      assert.equal(mock.authUsers.has(EMP1_AUTH_ID), true, 'Auth user must still exist');
      assert.equal(mock.reconciliationRows.get(EMP1_PROFILE_ID)?.status, 'AUTH_DELETE_PENDING');
      assert.equal(
        mock.reconciliationRows.get(EMP1_PROFILE_ID)?.last_delete_outcome,
        'PROFILE_RESTORE_IN_PROGRESS'
      );

      // Clear failure injection, simulate full server restart & lease expiry
      mock.failReconciliationUpdateWhen = null;
      clearPendingDeletionReconciliationMemoryForTests();
      clock += 35_000;
      const rpcCallsBeforeRetry = mock.profileRpcCalls;
      const authDeletesBeforeRetry = mock.authDeleteCalls;

      const retryRes = await handleAdminDeleteEmployee(
        mock.asClient(),
        ADMIN_AUTH_ID,
        EMP1_PROFILE_ID,
        'SUPER_ADMIN',
        mock.asCallerRpcClient(ADMIN_AUTH_ID),
        { leaseTtlMs: 30_000, leaseRenewIntervalMs: 0, now: () => clock }
      );

      assert.equal(retryRes.ok, false);
      assert.equal(retryRes.status, 409);
      assert.equal(retryRes.code, 'PROFILE_RESTORED_RECONCILED');
      assert.equal(mock.profileRpcCalls, rpcCallsBeforeRetry, 'Retry must NOT delete the restored profile');
      assert.equal(mock.authDeleteCalls, authDeletesBeforeRetry, 'Retry must NOT delete the Auth user');
      assert.equal(mock.profiles.some((p) => p.id === EMP1_PROFILE_ID), true);
      assert.equal(mock.authUsers.has(EMP1_AUTH_ID), true);
      assert.equal(mock.reconciliationRows.get(EMP1_PROFILE_ID)?.status, 'DELETE_REQUESTED');
      assert.equal(
        mock.reconciliationRows.get(EMP1_PROFILE_ID)?.last_delete_outcome,
        'RESTORED_PROFILE_RECONCILED'
      );

      // Concurrent promotion of the restored profile to ADMIN blocks ordinary ADMIN from deleting it
      const promoted = await handleSuperAdminSetEmployeeRole(
        mock.asClient(),
        ADMIN_AUTH_ID,
        'SUPER_ADMIN',
        EMP1_PROFILE_ID,
        { role: 'ADMIN' },
        mock.asCallerRpcClient(ADMIN_AUTH_ID)
      );
      assert.equal(promoted.ok, true);

      const adminBlocked = await handleAdminDeleteEmployee(
        mock.asClient(),
        OTHER_ADMIN_AUTH_ID,
        EMP1_PROFILE_ID,
        'ADMIN',
        mock.asCallerRpcClient(OTHER_ADMIN_AUTH_ID),
        { leaseTtlMs: 30_000, leaseRenewIntervalMs: 0, now: () => clock }
      );
      assert.equal(adminBlocked.ok, false);
      assert.equal(adminBlocked.status, 403);
      assert.equal(adminBlocked.code, 'ADMIN_PROTECTED');
      assert.equal(mock.profiles.some((p) => p.id === EMP1_PROFILE_ID), true);

      // A deliberate new SUPER_ADMIN delete request now completes cleanly
      const deliberateDelete = await handleAdminDeleteEmployee(
        mock.asClient(),
        ADMIN_AUTH_ID,
        EMP1_PROFILE_ID,
        'SUPER_ADMIN',
        mock.asCallerRpcClient(ADMIN_AUTH_ID),
        { leaseTtlMs: 30_000, leaseRenewIntervalMs: 0, now: () => clock }
      );
      assert.equal(deliberateDelete.ok, true);
      assert.equal(deliberateDelete.status, 200);
      assert.equal(mock.profiles.some((p) => p.id === EMP1_PROFILE_ID), false);
      assert.equal(mock.authUsers.has(EMP1_AUTH_ID), false);
      assert.equal(mock.reconciliationRows.get(EMP1_PROFILE_ID)?.status, 'RESOLVED_DELETED');
    }

    // 2. Abrupt server crash at AFTER_PROFILE_RESTORE (before rollback transition runs) -> restart -> safe recovery
    {
      const mock = new MockServiceRoleSupabase();
      mock.profiles[0].role = 'SUPER_ADMIN';
      mock.failNextAuthDelete = 'GoTrue 500 error';
      let clock = 1_700_000_000_000;
      mock.nowMsProvider = () => clock;

      await assert.rejects(
        () =>
          handleAdminDeleteEmployee(
            mock.asClient(),
            ADMIN_AUTH_ID,
            EMP2_PROFILE_ID,
            'SUPER_ADMIN',
            mock.asCallerRpcClient(ADMIN_AUTH_ID),
            {
              leaseTtlMs: 30_000,
              leaseRenewIntervalMs: 0,
              now: () => clock,
              onStageCommitted: (stage) => {
                if (stage === 'AFTER_PROFILE_RESTORE') {
                  throw new Error('SIMULATED_CRASH_AFTER_PROFILE_RESTORE');
                }
              },
            }
          ),
        /SIMULATED_CRASH_AFTER_PROFILE_RESTORE/
      );

      assert.equal(mock.profiles.some((p) => p.id === EMP2_PROFILE_ID), true);
      assert.equal(mock.authUsers.has(EMP2_AUTH_ID), true);

      clearPendingDeletionReconciliationMemoryForTests();
      clock += 35_000;
      const rpcBefore = mock.profileRpcCalls;
      const authBefore = mock.authDeleteCalls;

      const recovered = await handleAdminDeleteEmployee(
        mock.asClient(),
        ADMIN_AUTH_ID,
        EMP2_PROFILE_ID,
        'SUPER_ADMIN',
        mock.asCallerRpcClient(ADMIN_AUTH_ID),
        { leaseTtlMs: 30_000, leaseRenewIntervalMs: 0, now: () => clock }
      );
      assert.equal(recovered.ok, false);
      assert.equal(recovered.status, 409);
      assert.equal(recovered.code, 'PROFILE_RESTORED_RECONCILED');
      assert.equal(mock.profileRpcCalls, rpcBefore);
      assert.equal(mock.authDeleteCalls, authBefore);
      assert.equal(mock.profiles.some((p) => p.id === EMP2_PROFILE_ID), true);
      assert.equal(mock.authUsers.has(EMP2_AUTH_ID), true);
      assert.equal(mock.reconciliationRows.get(EMP2_PROFILE_ID)?.status, 'DELETE_REQUESTED');
    }

    // 3. Restored profile exists in AUTH_DELETE_PENDING with PROFILE_RESTORE_IN_PROGRESS,
    //    but Auth user is already gone (anomaly) -> escalates to MANUAL_REVIEW_REQUIRED with zero deletions
    {
      const mock = new MockServiceRoleSupabase();
      mock.profiles[0].role = 'SUPER_ADMIN';
      mock.failNextAuthDelete = 'GoTrue 500 error';
      let clock = 1_700_000_000_000;
      mock.nowMsProvider = () => clock;
      mock.failReconciliationUpdateWhen = (row, patch) =>
        row.status === 'AUTH_DELETE_PENDING' && patch.status === 'DELETE_REQUESTED'
          ? 'rollback write failed'
          : null;

      const failRes = await handleAdminDeleteEmployee(
        mock.asClient(),
        ADMIN_AUTH_ID,
        EMP1_PROFILE_ID,
        'SUPER_ADMIN',
        mock.asCallerRpcClient(ADMIN_AUTH_ID),
        { leaseTtlMs: 30_000, leaseRenewIntervalMs: 0, now: () => clock }
      );
      assert.equal(failRes.code, 'AUTH_DELETE_ROLLBACK_STATE_FAILED');

      // Externally remove Auth user to simulate an inconsistent state
      mock.authUsers.delete(EMP1_AUTH_ID);
      mock.failReconciliationUpdateWhen = null;
      clearPendingDeletionReconciliationMemoryForTests();
      clock += 35_000;
      const rpcBefore = mock.profileRpcCalls;

      const anomalyRes = await handleAdminDeleteEmployee(
        mock.asClient(),
        ADMIN_AUTH_ID,
        EMP1_PROFILE_ID,
        'SUPER_ADMIN',
        mock.asCallerRpcClient(ADMIN_AUTH_ID),
        { leaseTtlMs: 30_000, leaseRenewIntervalMs: 0, now: () => clock }
      );
      assert.equal(anomalyRes.ok, false);
      assert.equal(anomalyRes.status, 409);
      assert.equal(anomalyRes.code, 'DELETE_MANUAL_REVIEW_REQUIRED');
      assert.equal(mock.profileRpcCalls, rpcBefore);
      assert.equal(mock.reconciliationRows.get(EMP1_PROFILE_ID)?.status, 'MANUAL_REVIEW_REQUIRED');
    }
  });

  console.log(`\nAll ${passed} admin employee management tests passed!`);
}

runTests().catch((err) => {
  console.error('Admin employee management test failed:', err);
  process.exit(1);
});
