import assert from 'node:assert/strict';
import type { Session, SupabaseClient, User } from '@supabase/supabase-js';
import {
  handleAdminDeleteEmployee,
  handleAdminUpdateEmployee,
} from '../src/server/adminEmployeeManagement';
import {
  adminDeleteEmployee,
  adminUpdateEmployeeProfile,
} from '../src/services/authService';
import type { EmployeeProfile } from '../src/types/auth';
import { validateAdminEmployeeEditInput } from '../src/utils/authValidation';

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
  public failNextProfileUpdate = false;
  public failNextAuthDelete: string | null = null;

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
      assert.equal(table, 'employee_profiles');
      const filters: Array<(row: EmployeeProfile) => boolean> = [];
      let op: 'select' | 'update' | 'delete' | 'insert' = 'select';
      let updatePatch: Partial<EmployeeProfile> | null = null;
      let insertRow: EmployeeProfile | null = null;
      let maxRows: number | null = null;

      const execute = async (singleMode: 'none' | 'maybeSingle' = 'none') => {
        if (op === 'insert' && insertRow) {
          self.profiles.push({ ...insertRow });
          return { data: insertRow, error: null };
        }

        const matched = self.profiles.filter((r) => filters.every((fn) => fn(r)));

        if (op === 'update' && updatePatch) {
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
          self.profiles = self.profiles.filter((r) => !filters.every((fn) => fn(r)));
          return { data: null, error: null };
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
            if (self.failNextAuthDelete) {
              const msg = self.failNextAuthDelete;
              self.failNextAuthDelete = null;
              return { data: { user: null }, error: { message: msg, status: 500 } };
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

  await test('handleAdminDeleteEmployee deletes both employee_profiles row and auth.users account', async () => {
    const mock = new MockServiceRoleSupabase();
    const res = await handleAdminDeleteEmployee(mock.asClient(), ADMIN_AUTH_ID, EMP2_PROFILE_ID);

    assert.equal(res.ok, true);
    assert.equal(res.status, 200);
    assert.equal(res.data?.deletedProfileId, EMP2_PROFILE_ID);
    assert.equal(mock.profiles.some((p) => p.id === EMP2_PROFILE_ID), false);
    assert.equal(mock.authUsers.has(EMP2_AUTH_ID), false);
  });

  await test('handleAdminDeleteEmployee blocks deleting self and other ADMIN accounts', async () => {
    const mock = new MockServiceRoleSupabase();

    const selfDel = await handleAdminDeleteEmployee(mock.asClient(), ADMIN_AUTH_ID, ADMIN_PROFILE_ID);
    assert.equal(selfDel.ok, false);
    assert.equal(selfDel.status, 403);

    const adminDel = await handleAdminDeleteEmployee(mock.asClient(), ADMIN_AUTH_ID, OTHER_ADMIN_PROFILE_ID);
    assert.equal(adminDel.ok, false);
    assert.equal(adminDel.status, 403);
    assert.equal(mock.profiles.length, 4);
  });

  await test('handleAdminDeleteEmployee restores profile row if auth deletion fails unexpectedly', async () => {
    const mock = new MockServiceRoleSupabase();
    mock.failNextAuthDelete = 'Auth service temporarily unavailable';

    const res = await handleAdminDeleteEmployee(mock.asClient(), ADMIN_AUTH_ID, EMP2_PROFILE_ID);
    assert.equal(res.ok, false);
    assert.equal(res.status, 500);
    assert.equal(mock.profiles.some((p) => p.id === EMP2_PROFILE_ID), true);
    assert.equal(mock.authUsers.has(EMP2_AUTH_ID), true);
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

  await test('adminDeleteEmployee enforces RBAC and supports both API and RPC fallback', async () => {
    const mock = new MockServiceRoleSupabase();
    const adminProfile = mock.profiles[0];
    const emp1 = mock.profiles[2];

    const nonAdminAttempt = await adminDeleteEmployee(emp1, emp1, buildAdminSessionClient());
    assert.equal(nonAdminAttempt.ok, false);

    const selfAttempt = await adminDeleteEmployee(adminProfile, adminProfile, buildAdminSessionClient());
    assert.equal(selfAttempt.ok, false);

    const apiDeleteFetch = (async () =>
      new Response(JSON.stringify({ ok: true, deletedProfileId: emp1.id }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    const apiRes = await adminDeleteEmployee(
      emp1,
      adminProfile,
      buildAdminSessionClient(),
      apiDeleteFetch
    );
    assert.equal(apiRes.ok, true);
    assert.equal(apiRes.data?.deletedProfileId, emp1.id);

    // Fallback to RPC when static HTML returned
    const htmlFetch = (async () =>
      new Response('<!doctype html><html></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      })) as typeof fetch;

    let deletedRpcId = '';
    const rpcClient = buildAdminSessionClient(async (fn, params) => {
      assert.equal(fn, 'admin_delete_employee_profile');
      deletedRpcId = params.p_profile_id;
      return { data: true, error: null, status: 200 };
    });

    const rpcRes = await adminDeleteEmployee(emp1, adminProfile, rpcClient, htmlFetch);
    assert.equal(rpcRes.ok, true);
    assert.equal(deletedRpcId, emp1.id);
  });

  console.log(`\nAll ${passed} admin employee management tests passed!`);
}

runTests().catch((err) => {
  console.error('Admin employee management test failed:', err);
  process.exit(1);
});
