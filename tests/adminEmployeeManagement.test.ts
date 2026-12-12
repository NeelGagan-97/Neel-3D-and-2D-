import assert from 'node:assert/strict';
import type { Session, SupabaseClient, User } from '@supabase/supabase-js';
import {
  handleAdminDeleteEmployee,
  handleAdminUpdateEmployee,
  handleSuperAdminSetEmployeeRole,
  verifyStrictSupabaseAdminRequest,
} from '../src/server/adminEmployeeManagement';
import {
  adminDeleteEmployee,
  adminUpdateEmployeeProfile,
  adminUpdateEmployeeStatus,
  superAdminSetEmployeeRole,
} from '../src/services/authService';
import type { EmployeeProfile } from '../src/types/auth';
import {
  canChangeTargetRole,
  canManageTargetProfile,
  isApprovedAdmin,
  isApprovedSuperAdmin,
  validateAdminEmployeeEditInput,
} from '../src/utils/authValidation';

const SUPER_ADMIN_AUTH_ID = '94fd4f13-09e4-4fa4-a83f-4900649b1ffc';
const SUPER_ADMIN_PROFILE_ID = '10000000-0000-4000-8000-000000000000';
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
  public failAllProfileUpdates = false;
  public failNextProfileInsert = false;
  public failNextProfileDeleteEmpty = false;
  public failNextAuthUpdate: { message: string; code?: string; status?: number } | null = null;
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
      {
        id: SUPER_ADMIN_PROFILE_ID,
        auth_user_id: SUPER_ADMIN_AUTH_ID,
        full_name: 'Neelgagan Super Admin',
        employee_id: 'SADM-001',
        username: 'neelgagan.super',
        email: 'neelgaganat97@gmail.com',
        mobile: '+91 98765 00000',
        role: 'SUPER_ADMIN',
        account_status: 'APPROVED',
        approved_at: '2026-01-01T00:00:00.000Z',
        approved_by: SUPER_ADMIN_AUTH_ID,
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:00:00.000Z',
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
          if (self.failNextProfileInsert) {
            self.failNextProfileInsert = false;
            return { data: null, error: { code: '500', message: 'Simulated profile insert failure' } };
          }
          self.profiles.push({ ...insertRow });
          return { data: insertRow, error: null };
        }

        const matched = self.profiles.filter((r) => filters.every((fn) => fn(r)));

        if (op === 'update' && updatePatch) {
          if (self.failNextProfileUpdate || self.failAllProfileUpdates) {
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
          if (self.failNextProfileDeleteEmpty) {
            self.failNextProfileDeleteEmpty = false;
            return { data: singleMode === 'maybeSingle' ? null : [], error: null };
          }
          self.profiles = self.profiles.filter((r) => !filters.every((fn) => fn(r)));
          return { data: singleMode === 'maybeSingle' ? (matched[0] ?? null) : matched, error: null };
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
            if (self.failNextAuthUpdate) {
              const err = self.failNextAuthUpdate;
              self.failNextAuthUpdate = null;
              return { data: { user: null }, error: err };
            }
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

function buildAdminSessionClient(
  rpcImpl?: (fn: string, params: any) => Promise<any>,
  actor: { id: string; email: string; token?: string } = {
    id: ADMIN_AUTH_ID,
    email: 'admin@bluespace.in',
    token: 'admin-jwt-token',
  }
): SupabaseClient {
  const session: Session = {
    access_token: actor.token ?? 'admin-jwt-token',
    refresh_token: 'admin-refresh',
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: {
      id: actor.id,
      email: actor.email,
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

  await test('handleAdminUpdateEmployee leaves auth email and password untouched if DB profile update fails', async () => {
    const mock = new MockServiceRoleSupabase();
    mock.failNextProfileUpdate = true;

    const res = await handleAdminUpdateEmployee(mock.asClient(), ADMIN_AUTH_ID, EMP1_PROFILE_ID, {
      fullName: 'Priya Changed',
      employeeId: 'EMP-101',
      username: 'priya.sharma',
      email: 'priya.rollback@bluespace.in',
      mobile: '+91 98765 11111',
      password: 'NewPassword9',
      confirmPassword: 'NewPassword9',
    });

    assert.equal(res.ok, false);
    assert.equal(res.status, 409);
    assert.equal(mock.authUsers.get(EMP1_AUTH_ID)?.email, 'priya@bluespace.in');
    assert.equal(mock.authUsers.get(EMP1_AUTH_ID)?.password, 'OldPassword1');
  });

  await test('handleAdminUpdateEmployee losslessly rolls back employee_profiles when Auth Admin API update fails', async () => {
    const mock = new MockServiceRoleSupabase();
    mock.failNextAuthUpdate = { message: 'Auth Admin API unavailable', status: 502 };

    const res = await handleAdminUpdateEmployee(mock.asClient(), ADMIN_AUTH_ID, EMP1_PROFILE_ID, {
      fullName: 'Priya Should Rollback',
      employeeId: 'EMP-909',
      username: 'priya.rb',
      email: 'priya.rb@bluespace.in',
      mobile: '+91 99999 00000',
      password: 'NewPassword9',
      confirmPassword: 'NewPassword9',
    });

    assert.equal(res.ok, false);
    assert.equal(res.status, 502);
    assert.equal(res.code, 'AUTH_UPDATE_FAILED');
    const profileAfter = mock.profiles.find((p) => p.id === EMP1_PROFILE_ID);
    assert.equal(profileAfter?.full_name, 'Priya Sharma');
    assert.equal(profileAfter?.employee_id, 'EMP-101');
    assert.equal(profileAfter?.username, 'priya.sharma');
    assert.equal(profileAfter?.email, 'priya@bluespace.in');
    assert.equal(profileAfter?.mobile, '+91 98765 11111');
    assert.equal(mock.authUsers.get(EMP1_AUTH_ID)?.email, 'priya@bluespace.in');
    assert.equal(mock.authUsers.get(EMP1_AUTH_ID)?.password, 'OldPassword1');
  });

  await test('handleAdminUpdateEmployee protects SUPER_ADMIN immutability and enforces role hierarchy', async () => {
    const mock = new MockServiceRoleSupabase();
    const validBody = {
      fullName: 'Updated Name',
      employeeId: 'ADM-222',
      username: 'updated.admin',
      email: 'updated.admin@bluespace.in',
      mobile: '+91 90000 11111',
    };

    // Even SUPER_ADMIN cannot edit SUPER_ADMIN profile (self or via impersonated caller)
    const selfSuperEdit = await handleAdminUpdateEmployee(
      mock.asClient(),
      SUPER_ADMIN_AUTH_ID,
      SUPER_ADMIN_PROFILE_ID,
      validBody,
      'SUPER_ADMIN'
    );
    assert.equal(selfSuperEdit.ok, false);
    assert.equal(selfSuperEdit.status, 403);

    const adminEditsSuper = await handleAdminUpdateEmployee(
      mock.asClient(),
      ADMIN_AUTH_ID,
      SUPER_ADMIN_PROFILE_ID,
      validBody,
      'ADMIN'
    );
    assert.equal(adminEditsSuper.ok, false);
    assert.equal(adminEditsSuper.status, 403);
    assert.equal(adminEditsSuper.code, 'SUPER_ADMIN_PROTECTED');

    // Cannot assign the sole Super Admin email to any other account
    const reservedEmailEdit = await handleAdminUpdateEmployee(
      mock.asClient(),
      SUPER_ADMIN_AUTH_ID,
      EMP1_PROFILE_ID,
      { ...validBody, email: 'NEELGAGANAT97@GMAIL.COM' },
      'SUPER_ADMIN'
    );
    assert.equal(reservedEmailEdit.ok, false);
    assert.equal(reservedEmailEdit.status, 403);
    assert.equal(reservedEmailEdit.code, 'SUPER_ADMIN_PROTECTED');

    // SUPER_ADMIN can edit an ADMIN account
    const superEditsAdmin = await handleAdminUpdateEmployee(
      mock.asClient(),
      SUPER_ADMIN_AUTH_ID,
      OTHER_ADMIN_PROFILE_ID,
      validBody,
      'SUPER_ADMIN'
    );
    assert.equal(superEditsAdmin.ok, true);
    assert.equal(superEditsAdmin.status, 200);
    assert.equal(superEditsAdmin.data?.profile.email, 'updated.admin@bluespace.in');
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

  await test('handleAdminDeleteEmployee blocks deleting self, SUPER_ADMIN, and ADMIN (for standard ADMIN)', async () => {
    const mock = new MockServiceRoleSupabase();

    const selfDel = await handleAdminDeleteEmployee(mock.asClient(), ADMIN_AUTH_ID, ADMIN_PROFILE_ID);
    assert.equal(selfDel.ok, false);
    assert.equal(selfDel.status, 403);

    const adminDel = await handleAdminDeleteEmployee(mock.asClient(), ADMIN_AUTH_ID, OTHER_ADMIN_PROFILE_ID);
    assert.equal(adminDel.ok, false);
    assert.equal(adminDel.status, 403);

    const superDelByAdmin = await handleAdminDeleteEmployee(
      mock.asClient(),
      ADMIN_AUTH_ID,
      SUPER_ADMIN_PROFILE_ID,
      'ADMIN'
    );
    assert.equal(superDelByAdmin.ok, false);
    assert.equal(superDelByAdmin.status, 403);
    assert.equal(superDelByAdmin.code, 'SUPER_ADMIN_PROTECTED');

    const superSelfDel = await handleAdminDeleteEmployee(
      mock.asClient(),
      SUPER_ADMIN_AUTH_ID,
      SUPER_ADMIN_PROFILE_ID,
      'SUPER_ADMIN'
    );
    assert.equal(superSelfDel.ok, false);
    assert.equal(superSelfDel.status, 403);

    assert.equal(mock.profiles.length, 5);

    // SUPER_ADMIN can delete an ADMIN account
    const superDeletesAdmin = await handleAdminDeleteEmployee(
      mock.asClient(),
      SUPER_ADMIN_AUTH_ID,
      OTHER_ADMIN_PROFILE_ID,
      'SUPER_ADMIN'
    );
    assert.equal(superDeletesAdmin.ok, true);
    assert.equal(mock.profiles.some((p) => p.id === OTHER_ADMIN_PROFILE_ID), false);
    assert.equal(mock.authUsers.has(OTHER_ADMIN_AUTH_ID), false);
  });

  await test('handleAdminDeleteEmployee aborts before Auth deletion if 0 profile rows matched concurrently', async () => {
    const mock = new MockServiceRoleSupabase();
    mock.failNextProfileDeleteEmpty = true;

    const res = await handleAdminDeleteEmployee(mock.asClient(), ADMIN_AUTH_ID, EMP2_PROFILE_ID);
    assert.equal(res.ok, false);
    assert.equal(res.status, 409);
    assert.equal(res.code, 'TARGET_CHANGED');
    assert.equal(mock.authUsers.has(EMP2_AUTH_ID), true);
  });

  await test('handleAdminDeleteEmployee restores profile row if auth deletion fails unexpectedly and reports rollback failure', async () => {
    const mock = new MockServiceRoleSupabase();
    mock.failNextAuthDelete = 'Auth service temporarily unavailable';

    const res = await handleAdminDeleteEmployee(mock.asClient(), ADMIN_AUTH_ID, EMP2_PROFILE_ID);
    assert.equal(res.ok, false);
    assert.equal(res.status, 500);
    assert.equal(res.code, 'AUTH_DELETE_FAILED');
    assert.equal(mock.profiles.some((p) => p.id === EMP2_PROFILE_ID), true);
    assert.equal(mock.authUsers.has(EMP2_AUTH_ID), true);

    // If rollback insert itself fails, return explicit AUTH_DELETE_ROLLBACK_FAILED
    mock.failNextAuthDelete = 'Auth service down';
    mock.failNextProfileInsert = true;
    const rollbackFailRes = await handleAdminDeleteEmployee(mock.asClient(), ADMIN_AUTH_ID, EMP2_PROFILE_ID);
    assert.equal(rollbackFailRes.ok, false);
    assert.equal(rollbackFailRes.status, 500);
    assert.equal(rollbackFailRes.code, 'AUTH_DELETE_ROLLBACK_FAILED');
  });

  await test('handleSuperAdminSetEmployeeRole enforces sole Super Admin identity and protects SUPER_ADMIN', async () => {
    const mock = new MockServiceRoleSupabase();

    // Non-Super-Admin blocked
    const byAdmin = await handleSuperAdminSetEmployeeRole(
      mock.asClient(),
      ADMIN_AUTH_ID,
      'ADMIN',
      EMP1_PROFILE_ID,
      { role: 'ADMIN' }
    );
    assert.equal(byAdmin.ok, false);
    assert.equal(byAdmin.status, 403);

    // Assigning SUPER_ADMIN blocked
    const assignSuper = await handleSuperAdminSetEmployeeRole(
      mock.asClient(),
      SUPER_ADMIN_AUTH_ID,
      'SUPER_ADMIN',
      EMP1_PROFILE_ID,
      { role: 'SUPER_ADMIN' }
    );
    assert.equal(assignSuper.ok, false);
    assert.equal(assignSuper.status, 403);

    // Demoting SUPER_ADMIN blocked
    const demoteSuper = await handleSuperAdminSetEmployeeRole(
      mock.asClient(),
      SUPER_ADMIN_AUTH_ID,
      'SUPER_ADMIN',
      SUPER_ADMIN_PROFILE_ID,
      { role: 'ADMIN' }
    );
    assert.equal(demoteSuper.ok, false);
    assert.equal(demoteSuper.status, 403);

    // Legitimate promotion EMPLOYEE -> ADMIN succeeds
    const promoteEmp = await handleSuperAdminSetEmployeeRole(
      mock.asClient(),
      SUPER_ADMIN_AUTH_ID,
      'SUPER_ADMIN',
      EMP1_PROFILE_ID,
      { role: 'ADMIN' }
    );
    assert.equal(promoteEmp.ok, true);
    assert.equal(promoteEmp.data?.profile.role, 'ADMIN');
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

  await test('Super Admin dashboard RBAC matrix (canManageTargetProfile & canChangeTargetRole) enforces strict hierarchy', () => {
    const mock = new MockServiceRoleSupabase();
    const admin1 = mock.profiles[0];
    const admin2 = mock.profiles[1];
    const approvedEmp = mock.profiles[2];
    const pendingEmp = mock.profiles[3];
    const superAdmin = mock.profiles[4];

    // Both ADMIN and SUPER_ADMIN are recognized as approved admins; only SUPER_ADMIN passes isApprovedSuperAdmin
    assert.equal(isApprovedAdmin(superAdmin, SUPER_ADMIN_AUTH_ID), true);
    assert.equal(isApprovedSuperAdmin(superAdmin, SUPER_ADMIN_AUTH_ID), true);
    assert.equal(isApprovedAdmin(admin1, ADMIN_AUTH_ID), true);
    assert.equal(isApprovedSuperAdmin(admin1, ADMIN_AUTH_ID), false);
    assert.equal(isApprovedSuperAdmin(superAdmin, ADMIN_AUTH_ID), false);

    // SUPER_ADMIN can manage ADMIN and EMPLOYEE accounts, but NEVER self / SUPER_ADMIN
    assert.equal(canManageTargetProfile(superAdmin, superAdmin, SUPER_ADMIN_AUTH_ID), false);
    assert.equal(canManageTargetProfile(superAdmin, admin1, SUPER_ADMIN_AUTH_ID), true);
    assert.equal(canManageTargetProfile(superAdmin, approvedEmp, SUPER_ADMIN_AUTH_ID), true);
    assert.equal(canManageTargetProfile(superAdmin, pendingEmp, SUPER_ADMIN_AUTH_ID), true);

    // SUPER_ADMIN can promote APPROVED EMPLOYEE -> ADMIN and demote ADMIN -> EMPLOYEE
    assert.equal(canChangeTargetRole(superAdmin, approvedEmp, 'ADMIN', SUPER_ADMIN_AUTH_ID), true);
    assert.equal(canChangeTargetRole(superAdmin, approvedEmp, 'EMPLOYEE', SUPER_ADMIN_AUTH_ID), false);
    assert.equal(canChangeTargetRole(superAdmin, pendingEmp, 'ADMIN', SUPER_ADMIN_AUTH_ID), false);
    assert.equal(canChangeTargetRole(superAdmin, admin1, 'EMPLOYEE', SUPER_ADMIN_AUTH_ID), true);
    assert.equal(canChangeTargetRole(superAdmin, admin1, 'ADMIN', SUPER_ADMIN_AUTH_ID), false);
    assert.equal(canChangeTargetRole(superAdmin, admin1, 'SUPER_ADMIN', SUPER_ADMIN_AUTH_ID), false);
    assert.equal(canChangeTargetRole(superAdmin, superAdmin, 'ADMIN', SUPER_ADMIN_AUTH_ID), false);
    assert.equal(canChangeTargetRole(superAdmin, superAdmin, 'EMPLOYEE', SUPER_ADMIN_AUTH_ID), false);

    // Standard ADMIN can manage EMPLOYEE only, never other ADMINs, never SUPER_ADMIN, never change roles
    assert.equal(canManageTargetProfile(admin1, approvedEmp, ADMIN_AUTH_ID), true);
    assert.equal(canManageTargetProfile(admin1, pendingEmp, ADMIN_AUTH_ID), true);
    assert.equal(canManageTargetProfile(admin1, admin1, ADMIN_AUTH_ID), false);
    assert.equal(canManageTargetProfile(admin1, admin2, ADMIN_AUTH_ID), false);
    assert.equal(canManageTargetProfile(admin1, superAdmin, ADMIN_AUTH_ID), false);
    assert.equal(canChangeTargetRole(admin1, approvedEmp, 'ADMIN', ADMIN_AUTH_ID), false);
    assert.equal(canChangeTargetRole(admin1, admin2, 'EMPLOYEE', ADMIN_AUTH_ID), false);
  });

  await test('superAdminSetEmployeeRole uses secure role endpoint, falls back to Migration 007 RPC, and blocks unauthorized callers', async () => {
    const mock = new MockServiceRoleSupabase();
    const adminProfile = mock.profiles[0];
    const approvedEmp = mock.profiles[2];
    const pendingEmp = mock.profiles[3];
    const superAdminProfile = mock.profiles[4];

    const superClient = (rpcImpl?: (fn: string, params: any) => Promise<any>) =>
      buildAdminSessionClient(rpcImpl, {
        id: SUPER_ADMIN_AUTH_ID,
        email: 'neelgaganat97@gmail.com',
        token: 'super-admin-jwt',
      });

    // Standard ADMIN cannot promote
    const adminAttempt = await superAdminSetEmployeeRole(
      approvedEmp,
      'ADMIN',
      adminProfile,
      buildAdminSessionClient()
    );
    assert.equal(adminAttempt.ok, false);

    // SUPER_ADMIN cannot demote self or promote pending employee
    const selfAttempt = await superAdminSetEmployeeRole(
      superAdminProfile,
      'EMPLOYEE',
      superAdminProfile,
      superClient()
    );
    assert.equal(selfAttempt.ok, false);

    const pendingAttempt = await superAdminSetEmployeeRole(
      pendingEmp,
      'ADMIN',
      superAdminProfile,
      superClient()
    );
    assert.equal(pendingAttempt.ok, false);

    // Primary API path: PATCH /api/admin/employees/:profileId/role
    let seenUrl = '';
    let seenAuth = '';
    let seenBody = '';
    const promoteFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      seenUrl = String(url);
      seenAuth = String((init?.headers as Record<string, string>)?.Authorization ?? '');
      seenBody = String(init?.body ?? '');
      return new Response(
        JSON.stringify({
          ok: true,
          previousRole: 'EMPLOYEE',
          roleChanged: true,
          profile: { ...approvedEmp, role: 'ADMIN' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const apiPromote = await superAdminSetEmployeeRole(
      approvedEmp,
      'ADMIN',
      superAdminProfile,
      superClient(),
      promoteFetch
    );
    assert.equal(apiPromote.ok, true);
    assert.equal(seenUrl, `/api/admin/employees/${approvedEmp.id}/role`);
    assert.equal(seenAuth, 'Bearer super-admin-jwt');
    assert.equal(seenBody, JSON.stringify({ role: 'ADMIN' }));
    assert.equal(apiPromote.data?.profile.role, 'ADMIN');

    // RPC fallback path when server returns 503 SERVER_ADMIN_NOT_CONFIGURED -> super_admin_set_employee_role
    const unconfiguredFetch = (async () =>
      new Response(
        JSON.stringify({ ok: false, code: 'SERVER_ADMIN_NOT_CONFIGURED', error: 'Not configured' }),
        { status: 503, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;

    let calledRpc = '';
    let calledRole = '';
    const rpcRes = await superAdminSetEmployeeRole(
      adminProfile,
      'EMPLOYEE',
      superAdminProfile,
      superClient(async (fn, params) => {
        calledRpc = fn;
        calledRole = params.p_new_role;
        return {
          data: [{ ...adminProfile, role: 'EMPLOYEE' }],
          error: null,
          status: 200,
        };
      }),
      unconfiguredFetch
    );
    assert.equal(rpcRes.ok, true);
    assert.equal(calledRpc, 'super_admin_set_employee_role');
    assert.equal(calledRole, 'EMPLOYEE');
    assert.equal(rpcRes.data?.profile.role, 'EMPLOYEE');
  });

  await test('adminUpdateEmployeeStatus allows SUPER_ADMIN to suspend/reactivate ADMIN via RPC and blocks ADMIN from touching ADMIN/SUPER_ADMIN', async () => {
    const mock = new MockServiceRoleSupabase();
    const admin1 = mock.profiles[0];
    const admin2 = mock.profiles[1];
    const superAdmin = mock.profiles[4];

    // Standard ADMIN blocked from suspending another ADMIN or SUPER_ADMIN
    const adminSuspendsAdmin = await adminUpdateEmployeeStatus(
      admin2,
      'SUSPENDED',
      admin1,
      buildAdminSessionClient()
    );
    assert.equal(adminSuspendsAdmin.ok, false);

    const adminSuspendsSuper = await adminUpdateEmployeeStatus(
      superAdmin,
      'SUSPENDED',
      admin1,
      buildAdminSessionClient()
    );
    assert.equal(adminSuspendsSuper.ok, false);

    // SUPER_ADMIN blocked from suspending SUPER_ADMIN
    const superSuspendsSelf = await adminUpdateEmployeeStatus(
      superAdmin,
      'SUSPENDED',
      superAdmin,
      buildAdminSessionClient(undefined, {
        id: SUPER_ADMIN_AUTH_ID,
        email: 'neelgaganat97@gmail.com',
      })
    );
    assert.equal(superSuspendsSelf.ok, false);

    // SUPER_ADMIN can suspend an ADMIN via admin_update_employee_status RPC
    let calledRpc = '';
    const superSuspendsAdmin = await adminUpdateEmployeeStatus(
      admin2,
      'SUSPENDED',
      superAdmin,
      buildAdminSessionClient(
        async (fn, params) => {
          calledRpc = fn;
          assert.equal(params.p_profile_id, admin2.id);
          assert.equal(params.p_new_status, 'SUSPENDED');
          return { data: { ...admin2, account_status: 'SUSPENDED' }, error: null, status: 200 };
        },
        {
          id: SUPER_ADMIN_AUTH_ID,
          email: 'neelgaganat97@gmail.com',
        }
      )
    );
    assert.equal(superSuspendsAdmin.ok, true);
    assert.equal(calledRpc, 'admin_update_employee_status');
    assert.equal(superSuspendsAdmin.data?.account_status, 'SUSPENDED');
  });

  await test('verifyStrictSupabaseAdminRequest classifies project mismatch, unreachable auth, invalid session, and valid Super Admin cleanly', async () => {
    const savedEnv = {
      SUPABASE_URL: process.env.SUPABASE_URL,
      VITE_SUPABASE_URL: process.env.VITE_SUPABASE_URL,
      SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    };

    const makeJwtWithIss = (iss: string): string => {
      const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
      const payload = Buffer.from(JSON.stringify({ sub: SUPER_ADMIN_AUTH_ID, iss })).toString('base64url');
      return `${header}.${payload}.sig`;
    };

    try {
      process.env.SUPABASE_URL = 'https://sandbox-ref.supabase.co';
      process.env.VITE_SUPABASE_URL = 'https://prod-ref.supabase.co';
      process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';

      const prodJwt = makeJwtWithIss('https://prod-ref.supabase.co/auth/v1');

      // 1) Cross-project mismatch when backend SUPABASE_URL differs from token issuer / frontend URL
      const mismatchRes = await verifyStrictSupabaseAdminRequest(
        { headers: { authorization: `Bearer ${prodJwt}` } },
        {
          createSupabaseClient: () =>
            ({
              auth: {
                async getUser() {
                  return {
                    data: { user: null },
                    error: { name: 'AuthRetryableFetchError', status: 0, message: 'fetch failed' },
                  };
                },
              },
            }) as unknown as SupabaseClient,
        }
      );
      assert.equal(mismatchRes.ok, false);
      assert.equal(mismatchRes.status, 503);
      assert.equal(mismatchRes.code, 'SERVER_SUPABASE_PROJECT_MISMATCH');
      assert.match(mismatchRes.error || '', /sandbox-ref\.supabase\.co.*prod-ref\.supabase\.co/i);

      // 2) Same project but upstream Auth server is unreachable -> 503 SERVER_AUTH_UNREACHABLE (NOT 401)
      process.env.SUPABASE_URL = 'https://prod-ref.supabase.co';
      const unreachableRes = await verifyStrictSupabaseAdminRequest(
        { headers: { authorization: `Bearer ${prodJwt}` } },
        {
          createSupabaseClient: () =>
            ({
              auth: {
                async getUser() {
                  return {
                    data: { user: null },
                    error: { name: 'AuthRetryableFetchError', status: 0, message: 'fetch failed' },
                  };
                },
              },
            }) as unknown as SupabaseClient,
        }
      );
      assert.equal(unreachableRes.ok, false);
      assert.equal(unreachableRes.status, 503);
      assert.equal(unreachableRes.code, 'SERVER_AUTH_UNREACHABLE');

      // 3) Same project and genuine invalid/expired JWT -> 401 INVALID_SESSION
      const invalidRes = await verifyStrictSupabaseAdminRequest(
        { headers: { authorization: `Bearer ${prodJwt}` } },
        {
          createSupabaseClient: () =>
            ({
              auth: {
                async getUser() {
                  return {
                    data: { user: null },
                    error: { name: 'AuthApiError', status: 401, message: 'invalid JWT: token is expired' },
                  };
                },
              },
            }) as unknown as SupabaseClient,
        }
      );
      assert.equal(invalidRes.ok, false);
      assert.equal(invalidRes.status, 401);
      assert.equal(invalidRes.code, 'INVALID_SESSION');

      // 4) Valid Super Admin token + approved SUPER_ADMIN profile -> 200 ok
      const validRes = await verifyStrictSupabaseAdminRequest(
        { headers: { authorization: `bearer ${prodJwt}` } },
        {
          createSupabaseClient: () =>
            ({
              auth: {
                async getUser(tok: string) {
                  assert.equal(tok, prodJwt);
                  return { data: { user: { id: SUPER_ADMIN_AUTH_ID } }, error: null };
                },
              },
              from() {
                return {
                  select() {
                    return {
                      eq() {
                        return {
                          async maybeSingle() {
                            return {
                              data: {
                                id: SUPER_ADMIN_PROFILE_ID,
                                auth_user_id: SUPER_ADMIN_AUTH_ID,
                                email: 'neelgaganat97@gmail.com',
                                role: 'SUPER_ADMIN',
                                account_status: 'APPROVED',
                              },
                              error: null,
                            };
                          },
                        };
                      },
                    };
                  },
                };
              },
            }) as unknown as SupabaseClient,
        }
      );
      assert.equal(validRes.ok, true);
      assert.equal(validRes.status, 200);
      assert.equal(validRes.adminRole, 'SUPER_ADMIN');
      assert.equal(validRes.isSuperAdmin, true);
    } finally {
      for (const [k, v] of Object.entries(savedEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  await test('adminDeleteEmployee refreshes session and retries once on 401 INVALID_SESSION, and surfaces 503 project mismatch directly', async () => {
    const mock = new MockServiceRoleSupabase();
    const superAdmin = mock.profiles[4];
    const emp1 = mock.profiles[2];

    let refreshCount = 0;
    const authHeadersSent: string[] = [];

    const refreshingClient = {
      auth: {
        async getSession() {
          return {
            data: {
              session: {
                access_token: 'stale-access-token',
                expires_at: Math.floor(Date.now() / 1000) + 3600,
                user: { id: SUPER_ADMIN_AUTH_ID, email: 'neelgaganat97@gmail.com' } as User,
              } as Session,
            },
            error: null,
          };
        },
        async refreshSession() {
          refreshCount += 1;
          return {
            data: {
              session: {
                access_token: 'fresh-refreshed-token',
                expires_at: Math.floor(Date.now() / 1000) + 3600,
                user: { id: SUPER_ADMIN_AUTH_ID, email: 'neelgaganat97@gmail.com' } as User,
              } as Session,
            },
            error: null,
          };
        },
      },
    } as unknown as SupabaseClient;

    const retryFetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      authHeadersSent.push(headers.Authorization || '');
      if (authHeadersSent.length === 1) {
        return new Response(
          JSON.stringify({
            ok: false,
            code: 'INVALID_SESSION',
            error: 'Invalid or expired authentication session.',
          }),
          { status: 401, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ ok: true, deletedProfileId: emp1.id }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const retryRes = await adminDeleteEmployee(emp1, superAdmin, refreshingClient, retryFetch);
    assert.equal(retryRes.ok, true);
    assert.equal(retryRes.data?.deletedProfileId, emp1.id);
    assert.equal(refreshCount, 1);
    assert.deepEqual(authHeadersSent, ['Bearer stale-access-token', 'Bearer fresh-refreshed-token']);

    // 503 SERVER_SUPABASE_PROJECT_MISMATCH must NOT fall back to retired RPC and must surface the error directly
    let rpcCalledOnMismatch = false;
    const mismatchClient = {
      ...refreshingClient,
      async rpc() {
        rpcCalledOnMismatch = true;
        return { data: null, error: { message: 'Should not be called' }, status: 404 };
      },
    } as unknown as SupabaseClient;

    const mismatchFetch = (async () =>
      new Response(
        JSON.stringify({
          ok: false,
          code: 'SERVER_SUPABASE_PROJECT_MISMATCH',
          error: 'Server Supabase configuration (sandbox) does not match the active sign-in project (prod).',
        }),
        { status: 503, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;

    const mismatchRes = await adminDeleteEmployee(emp1, superAdmin, mismatchClient, mismatchFetch);
    assert.equal(mismatchRes.ok, false);
    assert.equal(mismatchRes.httpStatus, 503);
    assert.equal(mismatchRes.errorCode, 'SERVER_SUPABASE_PROJECT_MISMATCH');
    assert.equal(rpcCalledOnMismatch, false);
  });

  console.log(`\nAll ${passed} admin employee management tests passed!`);
}

runTests().catch((err) => {
  console.error('Admin employee management test failed:', err);
  process.exit(1);
});
