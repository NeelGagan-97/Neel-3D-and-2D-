import {
  AdminDashboardStats,
  AdminUpdateEmployeeInput,
  AppRoute,
  AuthValidationResult,
  EmployeeProfile,
  EmployeeRegistrationInput,
  EmployeeRole,
} from '../types/auth';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const USERNAME_REGEX = /^[a-zA-Z0-9._-]{3,32}$/;
const EMPLOYEE_ID_REGEX = /^[A-Za-z0-9_-]{3,24}$/;
const MOBILE_REGEX = /^\+?[0-9\s\-()]{7,20}$/;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidUuid(value: string): boolean {
  return UUID_REGEX.test(value.trim());
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function normalizeUsername(username: string): string {
  return username.trim().toLowerCase();
}

export function normalizeEmployeeId(employeeId: string): string {
  return employeeId.trim().toUpperCase();
}

export function validatePasswordStrength(password: string): string | null {
  if (!password) return 'Password is required.';
  if (password.length < 8) return 'Password must be at least 8 characters long.';
  if (!/[A-Z]/.test(password)) return 'Password must include at least one uppercase letter.';
  if (!/[a-z]/.test(password)) return 'Password must include at least one lowercase letter.';
  if (!/[0-9]/.test(password)) return 'Password must include at least one number.';
  return null;
}

export function validateLoginInput(email: string, password: string): AuthValidationResult {
  const fieldErrors: Record<string, string> = {};
  const trimmedEmail = normalizeEmail(email);

  if (!trimmedEmail) {
    fieldErrors.email = 'Email address is required.';
  } else if (!EMAIL_REGEX.test(trimmedEmail)) {
    fieldErrors.email = 'Enter a valid email address.';
  }

  if (!password) {
    fieldErrors.password = 'Password is required.';
  }

  return {
    valid: Object.keys(fieldErrors).length === 0,
    fieldErrors,
  };
}

export function validateRegistrationInput(
  input: EmployeeRegistrationInput
): AuthValidationResult {
  const fieldErrors: Record<string, string> = {};

  const fullName = input.fullName.trim();
  const employeeId = input.employeeId.trim();
  const username = input.username.trim();
  const email = normalizeEmail(input.email);
  const mobile = input.mobile.trim();

  if (!fullName) {
    fieldErrors.fullName = 'Full name is required.';
  } else if (fullName.length < 2) {
    fieldErrors.fullName = 'Full name must be at least 2 characters.';
  } else if (fullName.length > 100) {
    fieldErrors.fullName = 'Full name must be 100 characters or fewer.';
  }

  if (!employeeId) {
    fieldErrors.employeeId = 'Employee ID is required.';
  } else if (!EMPLOYEE_ID_REGEX.test(employeeId)) {
    fieldErrors.employeeId =
      'Employee ID must be 3–24 characters using letters, numbers, hyphens, or underscores.';
  }

  if (!username) {
    fieldErrors.username = 'Username is required.';
  } else if (!USERNAME_REGEX.test(username)) {
    fieldErrors.username =
      'Username must be 3–32 characters using letters, numbers, dots, underscores, or hyphens.';
  }

  if (!email) {
    fieldErrors.email = 'Email address is required.';
  } else if (!EMAIL_REGEX.test(email)) {
    fieldErrors.email = 'Enter a valid email address.';
  }

  const digitsOnly = mobile.replace(/\D/g, '');
  if (!mobile) {
    fieldErrors.mobile = 'Mobile number is required.';
  } else if (!MOBILE_REGEX.test(mobile) || digitsOnly.length < 7 || digitsOnly.length > 15) {
    fieldErrors.mobile = 'Enter a valid mobile number (7–15 digits).';
  }

  const passwordErr = validatePasswordStrength(input.password);
  if (passwordErr) {
    fieldErrors.password = passwordErr;
  }

  if (!input.confirmPassword) {
    fieldErrors.confirmPassword = 'Please confirm your password.';
  } else if (input.password !== input.confirmPassword) {
    fieldErrors.confirmPassword = 'Passwords do not match.';
  }

  return {
    valid: Object.keys(fieldErrors).length === 0,
    fieldErrors,
  };
}

export function validateAdminEmployeeEditInput(
  input: AdminUpdateEmployeeInput
): AuthValidationResult {
  const fieldErrors: Record<string, string> = {};

  const fullName = input.fullName.trim();
  const employeeId = input.employeeId.trim();
  const username = typeof input.username === 'string' ? input.username.trim() : '';
  const email = normalizeEmail(input.email);
  const mobile = input.mobile.trim();
  const password = typeof input.password === 'string' ? input.password : '';
  const confirmPassword = typeof input.confirmPassword === 'string' ? input.confirmPassword : '';

  if (!fullName) {
    fieldErrors.fullName = 'Employee name is required.';
  } else if (fullName.length < 2) {
    fieldErrors.fullName = 'Employee name must be at least 2 characters.';
  } else if (fullName.length > 100) {
    fieldErrors.fullName = 'Employee name must be 100 characters or fewer.';
  }

  if (!employeeId) {
    fieldErrors.employeeId = 'Employee ID is required.';
  } else if (!EMPLOYEE_ID_REGEX.test(employeeId)) {
    fieldErrors.employeeId =
      'Employee ID must be 3–24 characters using letters, numbers, hyphens, or underscores.';
  }

  if (input.username !== undefined) {
    if (!username) {
      fieldErrors.username = 'Username is required.';
    } else if (!USERNAME_REGEX.test(username)) {
      fieldErrors.username =
        'Username must be 3–32 characters using letters, numbers, dots, underscores, or hyphens.';
    }
  }

  if (!email) {
    fieldErrors.email = 'Email address is required.';
  } else if (!EMAIL_REGEX.test(email)) {
    fieldErrors.email = 'Enter a valid email address.';
  }

  const digitsOnly = mobile.replace(/\D/g, '');
  if (!mobile) {
    fieldErrors.mobile = 'Mobile number is required.';
  } else if (!MOBILE_REGEX.test(mobile) || digitsOnly.length < 7 || digitsOnly.length > 15) {
    fieldErrors.mobile = 'Enter a valid mobile number (7–15 digits).';
  }

  if (password || confirmPassword) {
    if (!password) {
      fieldErrors.password = 'Enter a new password or clear the confirmation field.';
    } else {
      const passwordErr = validatePasswordStrength(password);
      if (passwordErr) {
        fieldErrors.password = passwordErr;
      }
    }

    if (!confirmPassword) {
      fieldErrors.confirmPassword = 'Please confirm the new password.';
    } else if (password && password !== confirmPassword) {
      fieldErrors.confirmPassword = 'Passwords do not match.';
    }
  }

  return {
    valid: Object.keys(fieldErrors).length === 0,
    fieldErrors,
  };
}

export function validateForgotPasswordEmail(email: string): AuthValidationResult {
  const fieldErrors: Record<string, string> = {};
  const trimmedEmail = normalizeEmail(email);

  if (!trimmedEmail) {
    fieldErrors.email = 'Email address is required.';
  } else if (!EMAIL_REGEX.test(trimmedEmail)) {
    fieldErrors.email = 'Enter a valid email address.';
  }

  return {
    valid: Object.keys(fieldErrors).length === 0,
    fieldErrors,
  };
}

export function validateResetPasswordInput(
  password: string,
  confirmPassword: string
): AuthValidationResult {
  const fieldErrors: Record<string, string> = {};

  if (!password) {
    fieldErrors.password = 'New password is required.';
  } else {
    const strengthErr = validatePasswordStrength(password);
    if (strengthErr) {
      fieldErrors.password = strengthErr;
    }
  }

  if (!confirmPassword) {
    fieldErrors.confirmPassword = 'Please confirm your new password.';
  } else if (password !== confirmPassword) {
    fieldErrors.confirmPassword = 'Passwords do not match.';
  }

  return {
    valid: Object.keys(fieldErrors).length === 0,
    fieldErrors,
  };
}

/**
 * Grants Super Admin access ONLY when:
 *   1. profile exists,
 *   2. profile.role === 'SUPER_ADMIN' AND profile.account_status === 'APPROVED', and
 *   3. when authUserId is supplied, profile.auth_user_id strictly matches authUserId.
 * Never trusts email, username, localStorage, or hardcoded roles.
 */
export function isApprovedSuperAdmin(
  profile: EmployeeProfile | null,
  authUserId?: string | null
): boolean {
  if (!profile) return false;
  if (authUserId !== undefined) {
    if (!authUserId || profile.auth_user_id !== authUserId) {
      return false;
    }
  }
  return profile.role === 'SUPER_ADMIN' && profile.account_status === 'APPROVED';
}

/**
 * Grants administrator access ONLY when:
 *   1. profile exists,
 *   2. profile.role is 'ADMIN' or 'SUPER_ADMIN' AND profile.account_status === 'APPROVED', and
 *   3. when authUserId is supplied, profile.auth_user_id strictly matches authUserId.
 * Never trusts email, username, localStorage, or hardcoded roles.
 */
export function isApprovedAdmin(
  profile: EmployeeProfile | null,
  authUserId?: string | null
): boolean {
  if (!profile) return false;
  if (authUserId !== undefined) {
    if (!authUserId || profile.auth_user_id !== authUserId) {
      return false;
    }
  }
  return (
    (profile.role === 'SUPER_ADMIN' || profile.role === 'ADMIN') &&
    profile.account_status === 'APPROVED'
  );
}

export function isApprovedUser(
  profile: EmployeeProfile | null,
  authUserId?: string | null
): boolean {
  if (!profile) return false;
  if (authUserId !== undefined) {
    if (!authUserId || profile.auth_user_id !== authUserId) {
      return false;
    }
  }
  return (
    (profile.role === 'SUPER_ADMIN' ||
      profile.role === 'ADMIN' ||
      profile.role === 'EMPLOYEE') &&
    profile.account_status === 'APPROVED'
  );
}

/**
 * Centralized role-hierarchy check for administrative profile mutations:
 * - Never allows self-modification or self-deletion.
 * - Never allows modifying or deleting any SUPER_ADMIN account.
 * - Approved SUPER_ADMIN may manage ADMIN and EMPLOYEE accounts.
 * - Approved ADMIN may manage EMPLOYEE accounts only.
 */
export function canManageTargetProfile(
  actor: EmployeeProfile | null,
  target: EmployeeProfile | null,
  actorAuthUserId?: string | null
): boolean {
  if (!actor || !target) return false;
  if (!isApprovedAdmin(actor, actorAuthUserId)) return false;
  if (target.auth_user_id === actor.auth_user_id) return false;
  if (actorAuthUserId && target.auth_user_id === actorAuthUserId) return false;
  if (target.role === 'SUPER_ADMIN') return false;
  if (target.role === 'ADMIN') {
    return isApprovedSuperAdmin(actor, actorAuthUserId);
  }
  return target.role === 'EMPLOYEE';
}

/**
 * Centralized role-hierarchy check for role promotion/demotion:
 * - Only approved SUPER_ADMIN may change roles.
 * - Never allows self-promotion/self-demotion.
 * - Never allows modifying or assigning SUPER_ADMIN.
 * - Allows transitions strictly between EMPLOYEE and ADMIN (no-ops return false).
 * - Requires target account_status === 'APPROVED' before promoting EMPLOYEE to ADMIN.
 */
export function canChangeTargetRole(
  actor: EmployeeProfile | null,
  target: EmployeeProfile | null,
  nextRole: EmployeeRole,
  actorAuthUserId?: string | null
): boolean {
  if (!actor || !target) return false;
  if (!isApprovedSuperAdmin(actor, actorAuthUserId)) return false;
  if (target.auth_user_id === actor.auth_user_id) return false;
  if (actorAuthUserId && target.auth_user_id === actorAuthUserId) return false;
  if (target.role === 'SUPER_ADMIN') return false;
  if (target.role !== 'EMPLOYEE' && target.role !== 'ADMIN') return false;
  if (nextRole !== 'ADMIN' && nextRole !== 'EMPLOYEE') return false;
  if (target.role === nextRole) return false;
  if (nextRole === 'ADMIN' && target.account_status !== 'APPROVED') return false;
  return true;
}

/**
 * Authoritative predicate for rendering Admin navigation links, buttons, or tabs.
 * Always returns false while loading, when unauthenticated, when identity does not match,
 * or for any non-ADMIN/non-SUPER_ADMIN or non-APPROVED account.
 */
export function canViewAdminNavigation(ctx: {
  isAuthenticated: boolean;
  isLoading: boolean;
  authUserId?: string | null;
  profile: EmployeeProfile | null;
}): boolean {
  if (!ctx.isAuthenticated || ctx.isLoading) {
    return false;
  }
  if (!ctx.authUserId) {
    return false;
  }
  return isApprovedAdmin(ctx.profile, ctx.authUserId);
}

/**
 * Determines the authoritative landing route for an authenticated user based on
 * their employee_profiles record. Never defaults to ADMIN when profile is missing
 * or when auth_user_id does not match the authenticated session user.
 */
export function resolvePostLoginRoute(
  profile: EmployeeProfile | null,
  authUserId?: string | null,
  options?: { emailVerified?: boolean }
): AppRoute {
  if (!profile) {
    return options?.emailVerified ? 'pending-approval' : 'profile-missing';
  }

  if (authUserId !== undefined && (!authUserId || profile.auth_user_id !== authUserId)) {
    return 'profile-missing';
  }

  if (profile.account_status === 'REJECTED') {
    return 'account-rejected';
  }
  if (profile.account_status === 'SUSPENDED') {
    return 'account-suspended';
  }
  if (profile.account_status === 'PENDING') {
    return 'pending-approval';
  }

  // All approved users land on the public Home page after sign-in.
  // Admin and employee dashboards remain available through their explicit navigation links.
  if (
    isApprovedAdmin(profile, authUserId) ||
    (profile.role === 'EMPLOYEE' && profile.account_status === 'APPROVED')
  ) {
    return 'home';
  }

  return 'profile-missing';
}

export interface RouteAccessContext {
  isAuthenticated: boolean;
  isLoading: boolean;
  authUserId?: string | null;
  profile: EmployeeProfile | null;
  profileError?: string | null;
  isRecoveryMode?: boolean;
  emailVerified?: boolean;
}

export interface RouteAccessDecision {
  allowed: boolean;
  redirectTo?: AppRoute;
  reason?:
    | 'loading'
    | 'unauthenticated'
    | 'unauthorized-admin'
    | 'identity-mismatch'
    | 'pending'
    | 'rejected'
    | 'suspended'
    | 'missing-profile'
    | 'profile-error'
    | 'already-authenticated';
}

const PUBLIC_ROUTES = new Set<AppRoute>([
  'login',
  'register',
  'forgot-password',
  'reset-password',
]);

const PROTECTED_DESIGN_ROUTES = new Set<AppRoute>([
  'home',
  'studio',
  'summary',
  'employee-dashboard',
]);

/**
 * Evaluates whether the current user may view a given route, including direct URL visits
 * and browser refreshes. Never grants access to /admin or protected routes while loading.
 */
export function evaluateRouteAccess(
  route: AppRoute,
  ctx: RouteAccessContext
): RouteAccessDecision {
  if (ctx.isLoading) {
    if (PUBLIC_ROUTES.has(route)) {
      return { allowed: true };
    }
    return { allowed: false, reason: 'loading' };
  }

  // Always allow password reset page when in recovery mode or unauthenticated recovery link
  if (route === 'reset-password') {
    return { allowed: true };
  }

  // Authenticated user whose profile query failed (RLS, network, or DB error) — never treat as missing profile
  if (ctx.isAuthenticated && !ctx.isRecoveryMode && !ctx.profile && ctx.profileError) {
    return {
      allowed: false,
      reason: 'profile-error',
    };
  }

  // Auth entry routes (login, register, forgot-password)
  if (route === 'login' || route === 'register' || route === 'forgot-password') {
    if (ctx.isAuthenticated && !ctx.isRecoveryMode) {
      return {
        allowed: false,
        redirectTo: resolvePostLoginRoute(ctx.profile, ctx.authUserId, {
          emailVerified: ctx.emailVerified,
        }),
        reason: 'already-authenticated',
      };
    }
    return { allowed: true };
  }

  // Allow viewing /pending-approval immediately after email verification even if no session was minted
  if (!ctx.isAuthenticated) {
    if (route === 'pending-approval' && ctx.emailVerified) {
      return { allowed: true };
    }
    if (!PUBLIC_ROUTES.has(route)) {
      return {
        allowed: false,
        redirectTo: 'login',
        reason: 'unauthenticated',
      };
    }
    return { allowed: true };
  }

  // Authenticated user without an employee_profiles row yet
  if (!ctx.profile) {
    // After email verification, always present Pending Approval rather than "Employee Profile Not Found"
    // while keeping Design Studio, Employee Dashboard, and Admin strictly locked.
    if (ctx.emailVerified) {
      if (route === 'pending-approval') {
        return { allowed: true };
      }
      return {
        allowed: false,
        redirectTo: 'pending-approval',
        reason: 'pending',
      };
    }
    if (route === 'profile-missing') {
      return { allowed: true };
    }
    return {
      allowed: false,
      redirectTo: 'profile-missing',
      reason: 'missing-profile',
    };
  }

  // Verify the authenticated session user's UUID strictly matches profile.auth_user_id
  if (ctx.authUserId !== undefined && (!ctx.authUserId || ctx.profile.auth_user_id !== ctx.authUserId)) {
    if (route === 'profile-missing') {
      return { allowed: true };
    }
    return {
      allowed: false,
      redirectTo: 'profile-missing',
      reason: 'identity-mismatch',
    };
  }

  // Status-restricted users cannot access any protected studio, dashboard, or admin route
  if (ctx.profile.account_status === 'PENDING') {
    if (route === 'pending-approval') return { allowed: true };
    return { allowed: false, redirectTo: 'pending-approval', reason: 'pending' };
  }
  if (ctx.profile.account_status === 'REJECTED') {
    if (route === 'account-rejected') return { allowed: true };
    return { allowed: false, redirectTo: 'account-rejected', reason: 'rejected' };
  }
  if (ctx.profile.account_status === 'SUSPENDED') {
    if (route === 'account-suspended') return { allowed: true };
    return { allowed: false, redirectTo: 'account-suspended', reason: 'suspended' };
  }

  // Approved user visiting a non-approved status page -> send to their dashboard
  if (
    route === 'pending-approval' ||
    route === 'account-rejected' ||
    route === 'account-suspended' ||
    route === 'profile-missing'
  ) {
    return {
      allowed: false,
      redirectTo: resolvePostLoginRoute(ctx.profile, ctx.authUserId),
    };
  }

  // Admin dashboard strictly requires APPROVED ADMIN or SUPER_ADMIN + verified auth_user_id match
  if (route === 'admin') {
    if (isApprovedAdmin(ctx.profile, ctx.authUserId)) {
      return { allowed: true };
    }
    return {
      allowed: false,
      redirectTo: isApprovedUser(ctx.profile, ctx.authUserId)
        ? 'employee-dashboard'
        : resolvePostLoginRoute(ctx.profile, ctx.authUserId),
      reason: 'unauthorized-admin',
    };
  }

  // Protected Design Studio, Summary, and Employee Dashboard require APPROVED status
  if (PROTECTED_DESIGN_ROUTES.has(route)) {
    if (isApprovedUser(ctx.profile, ctx.authUserId)) {
      return { allowed: true };
    }
    return {
      allowed: false,
      redirectTo: resolvePostLoginRoute(ctx.profile, ctx.authUserId),
      reason: 'missing-profile',
    };
  }

  return { allowed: true };
}

export function computeAdminStats(profiles: EmployeeProfile[]): AdminDashboardStats {
  let pending = 0;
  let approved = 0;
  let rejected = 0;
  let suspended = 0;

  for (const p of profiles) {
    if (p.account_status === 'PENDING') pending += 1;
    else if (p.account_status === 'APPROVED') approved += 1;
    else if (p.account_status === 'REJECTED') rejected += 1;
    else if (p.account_status === 'SUSPENDED') suspended += 1;
  }

  return {
    total: profiles.length,
    pending,
    approved,
    rejected,
    suspended,
  };
}
