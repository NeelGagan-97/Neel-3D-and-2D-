import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import {
  adminDeleteEmployee,
  adminGetEmployeeProfile,
  adminUpdateEmployeeProfile,
  adminUpdateEmployeeStatus,
  fetchAllEmployeeProfiles,
  superAdminSetEmployeeRole,
} from '../../services/authService';
import {
  AccountStatus,
  AdminUpdateEmployeeInput,
  AppRoute,
  EmployeeProfile,
  EmployeeRole,
} from '../../types/auth';
import { ScreenId, ViewMode } from '../../types/design';
import {
  canChangeEmployeeRole,
  canManageEmployeeTarget,
  computeAdminStats,
  formatRoleLabel,
  isApprovedAdmin,
  isApprovedSuperAdmin,
  validateAdminEmployeeEditInput,
} from '../../utils/authValidation';
import { Navbar } from '../Navbar';

interface AdminDashboardPageProps {
  onNavigate: (screen: ScreenId, initialView?: ViewMode) => void;
  onNavigateRoute: (route: AppRoute) => void;
}

type StatusFilter = 'ALL' | AccountStatus;
type AdminActionType = 'APPROVE' | 'REJECT' | 'SUSPEND' | 'REACTIVATE';

interface PendingConfirmation {
  employee: EmployeeProfile;
  action: AdminActionType;
  targetStatus: Extract<AccountStatus, 'APPROVED' | 'REJECTED' | 'SUSPENDED'>;
}

interface PendingRoleChange {
  employee: EmployeeProfile;
  targetRole: Extract<EmployeeRole, 'ADMIN' | 'EMPLOYEE'>;
}

const EMPTY_EDIT_FORM: AdminUpdateEmployeeInput = {
  fullName: '',
  employeeId: '',
  username: '',
  email: '',
  mobile: '',
  password: '',
  confirmPassword: '',
};

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-IN', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function formatFullTimestamp(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-IN', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function statusTextClass(status: AccountStatus): string {
  if (status === 'APPROVED') return 'text-success';
  if (status === 'PENDING') return 'text-warning';
  return 'text-error';
}

function roleBadgeClass(role: EmployeeRole): string {
  if (role === 'SUPER_ADMIN') {
    return 'bg-amber-500/15 border-amber-400/70 text-amber-300';
  }
  if (role === 'ADMIN') {
    return 'bg-primary-container/60 border-primary/70 text-primary';
  }
  return 'bg-surface-container-low border-outline text-on-surface-variant';
}

export const AdminDashboardPage: React.FC<AdminDashboardPageProps> = ({
  onNavigate,
  onNavigateRoute,
}) => {
  const {
    isAuthenticated,
    isAdmin,
    isSuperAdmin,
    authLoading,
    profileLoading,
    user,
    profile: currentAdmin,
  } = useAuth();
  const isVerifiedAdmin =
    isAuthenticated &&
    !authLoading &&
    !profileLoading &&
    isAdmin &&
    isApprovedAdmin(currentAdmin, user?.id ?? null);
  const isVerifiedSuperAdmin =
    isVerifiedAdmin &&
    isSuperAdmin &&
    isApprovedSuperAdmin(currentAdmin, user?.id ?? null);

  const [employees, setEmployees] = useState<EmployeeProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
  const [selectedEmployee, setSelectedEmployee] = useState<EmployeeProfile | null>(null);
  const [confirmAction, setConfirmAction] = useState<PendingConfirmation | null>(null);
  const [actionLoading, setActionLoading] = useState(false);

  const [roleChangeTarget, setRoleChangeTarget] = useState<PendingRoleChange | null>(null);
  const [roleChangeLoading, setRoleChangeLoading] = useState(false);

  const [editingEmployee, setEditingEmployee] = useState<EmployeeProfile | null>(null);
  const [editForm, setEditForm] = useState<AdminUpdateEmployeeInput>(EMPTY_EDIT_FORM);
  const [editFieldErrors, setEditFieldErrors] = useState<Record<string, string>>({});
  const [editError, setEditError] = useState<string | null>(null);
  const [editSaving, setEditSaving] = useState(false);
  const [showEditPassword, setShowEditPassword] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<EmployeeProfile | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteLoading, setDeleteLoading] = useState(false);

  const loadEmployees = useCallback(async () => {
    if (!isVerifiedAdmin || !currentAdmin) {
      setEmployees([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    const res = await fetchAllEmployeeProfiles(currentAdmin);
    if (res.ok && res.data) {
      setEmployees(res.data);
    } else {
      setError(res.error ?? 'Failed to load employee records.');
    }
    setLoading(false);
  }, [isVerifiedAdmin, currentAdmin]);

  useEffect(() => {
    if (!isVerifiedAdmin) return;
    void loadEmployees();
  }, [isVerifiedAdmin, loadEmployees]);

  const handleOpenDetails = useCallback(
    async (emp: EmployeeProfile) => {
      if (!isVerifiedAdmin || !currentAdmin) return;
      setSelectedEmployee(emp);
      const res = await adminGetEmployeeProfile(emp.id, currentAdmin);
      if (res.ok && res.data) {
        setSelectedEmployee((prev) => (prev?.id === emp.id ? res.data! : prev));
      }
    },
    [isVerifiedAdmin, currentAdmin]
  );

  const stats = useMemo(() => computeAdminStats(employees), [employees]);

  const filteredEmployees = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return employees
      .filter((emp) => {
        if (statusFilter !== 'ALL' && emp.account_status !== statusFilter) {
          return false;
        }
        if (!q) return true;
        return (
          emp.full_name.toLowerCase().includes(q) ||
          emp.employee_id.toLowerCase().includes(q) ||
          emp.username.toLowerCase().includes(q) ||
          emp.email.toLowerCase().includes(q) ||
          (emp.mobile ?? '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        if (a.account_status === 'PENDING' && b.account_status !== 'PENDING') return -1;
        if (b.account_status === 'PENDING' && a.account_status !== 'PENDING') return 1;
        return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
      });
  }, [employees, searchQuery, statusFilter]);

  const openConfirmation = (employee: EmployeeProfile, action: AdminActionType) => {
    const targetStatus: PendingConfirmation['targetStatus'] =
      action === 'APPROVE' || action === 'REACTIVATE'
        ? 'APPROVED'
        : action === 'REJECT'
          ? 'REJECTED'
          : 'SUSPENDED';

    setConfirmAction({ employee, action, targetStatus });
  };

  const executeConfirmedAction = async () => {
    if (!confirmAction) return;
    setActionLoading(true);
    setToast(null);
    try {
      const res = await adminUpdateEmployeeStatus(
        confirmAction.employee,
        confirmAction.targetStatus,
        currentAdmin
      );

      if (!res.ok || !res.data) {
        setToast({
          kind: 'error',
          text: res.error ?? 'Failed to update employee status.',
        });
        return;
      }

      const updated = res.data;
      if (selectedEmployee?.id === updated.id) {
        setSelectedEmployee(updated);
      }

      const actionPastTense =
        confirmAction.action === 'APPROVE'
          ? 'approved'
          : confirmAction.action === 'REACTIVATE'
            ? 'reactivated'
            : confirmAction.action === 'REJECT'
              ? 'rejected'
              : 'suspended';

      setConfirmAction(null);
      await loadEmployees();

      setToast({
        kind: 'success',
        text: `${updated.full_name} (${updated.employee_id}) has been ${actionPastTense}.`,
      });
    } finally {
      setActionLoading(false);
    }
  };

  const openRoleChangeConfirmation = (
    employee: EmployeeProfile,
    targetRole: Extract<EmployeeRole, 'ADMIN' | 'EMPLOYEE'>
  ) => {
    setRoleChangeTarget({ employee, targetRole });
  };

  const executeRoleChange = async () => {
    if (!roleChangeTarget || roleChangeLoading) return;
    setRoleChangeLoading(true);
    setToast(null);
    try {
      const { employee, targetRole } = roleChangeTarget;
      const res = await superAdminSetEmployeeRole(employee, targetRole, currentAdmin);
      if (!res.ok || !res.data) {
        setToast({
          kind: 'error',
          text: res.error ?? 'Failed to update user role.',
        });
        return;
      }

      const updated = res.data;
      if (selectedEmployee?.id === updated.id) {
        setSelectedEmployee(updated);
      }
      setRoleChangeTarget(null);
      await loadEmployees();

      setToast({
        kind: 'success',
        text:
          targetRole === 'ADMIN'
            ? `${updated.full_name} (${updated.employee_id}) has been promoted to Admin.`
            : `${updated.full_name} (${updated.employee_id}) has been changed to Employee.`,
      });
    } finally {
      setRoleChangeLoading(false);
    }
  };

  const openEditModal = (emp: EmployeeProfile) => {
    setEditingEmployee(emp);
    setEditForm({
      fullName: emp.full_name,
      employeeId: emp.employee_id,
      username: emp.username,
      email: emp.email,
      mobile: emp.mobile ?? '',
      password: '',
      confirmPassword: '',
    });
    setEditFieldErrors({});
    setEditError(null);
    setShowEditPassword(false);
  };

  const closeEditModal = () => {
    if (editSaving) return;
    setEditingEmployee(null);
    setEditForm(EMPTY_EDIT_FORM);
    setEditFieldErrors({});
    setEditError(null);
    setShowEditPassword(false);
  };

  const updateEditField = (key: keyof AdminUpdateEmployeeInput, value: string) => {
    setEditForm((prev) => ({ ...prev, [key]: value }));
    if (editFieldErrors[key]) {
      setEditFieldErrors((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
    if (editError) setEditError(null);
  };

  const handleSaveEmployeeEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingEmployee || editSaving) return;

    const validation = validateAdminEmployeeEditInput(editForm);
    if (!validation.valid) {
      setEditFieldErrors(validation.fieldErrors);
      setEditError('Please correct the highlighted fields before saving.');
      return;
    }

    setEditSaving(true);
    setEditError(null);
    setEditFieldErrors({});
    setToast(null);

    try {
      const res = await adminUpdateEmployeeProfile(editingEmployee, editForm, currentAdmin);
      if (!res.ok || !res.data) {
        if (res.fieldErrors) {
          setEditFieldErrors(res.fieldErrors);
        }
        setEditError(res.error ?? 'Failed to update employee account.');
        return;
      }

      const { profile: updated, passwordUpdated } = res.data;
      if (selectedEmployee?.id === updated.id) {
        setSelectedEmployee(updated);
      }

      setEditingEmployee(null);
      setEditForm(EMPTY_EDIT_FORM);
      setShowEditPassword(false);
      await loadEmployees();

      setToast({
        kind: 'success',
        text: passwordUpdated
          ? `Updated ${updated.full_name} (${updated.employee_id}) including stored password.`
          : `Updated employee details for ${updated.full_name} (${updated.employee_id}).`,
      });
    } finally {
      setEditSaving(false);
    }
  };

  const openDeleteConfirmation = (emp: EmployeeProfile) => {
    setDeleteTarget(emp);
    setDeleteError(null);
  };

  const executeDeleteEmployee = async () => {
    if (!deleteTarget || deleteLoading) return;
    setDeleteLoading(true);
    setDeleteError(null);
    setToast(null);

    try {
      const target = deleteTarget;
      const res = await adminDeleteEmployee(target, currentAdmin);
      if (!res.ok) {
        setDeleteError(res.error ?? 'Failed to delete employee account.');
        return;
      }

      if (selectedEmployee?.id === target.id) {
        setSelectedEmployee(null);
      }
      if (editingEmployee?.id === target.id) {
        setEditingEmployee(null);
      }

      setDeleteTarget(null);
      await loadEmployees();

      setToast({
        kind: 'success',
        text: `Deleted ${target.full_name} (${target.employee_id}) and removed stored login credentials.`,
      });
    } finally {
      setDeleteLoading(false);
    }
  };

  const filterTabs: { id: StatusFilter; label: string; count: number }[] = [
    { id: 'ALL', label: 'All', count: stats.total },
    { id: 'PENDING', label: 'Pending', count: stats.pending },
    { id: 'APPROVED', label: 'Approved', count: stats.approved },
    { id: 'REJECTED', label: 'Rejected', count: stats.rejected },
    { id: 'SUSPENDED', label: 'Suspended', count: stats.suspended },
  ];

  if (!isVerifiedAdmin) {
    return null;
  }

  return (
    <div className="min-h-screen flex flex-col bluespace-page-bg text-on-surface">
      <Navbar
        activeScreen="home"
        activeRoute="admin"
        onNavigate={(s) => onNavigate(s)}
        onNavigateRoute={onNavigateRoute}
        rightSlot={
          <button
            type="button"
            onClick={() => onNavigate('studio', '3d')}
            className="inline-flex items-center justify-center gap-gutter-sm bg-primary text-on-primary px-gutter-lg py-gutter-sm rounded-md font-label text-label-md transition-colors hover:bg-on-primary-container cursor-pointer whitespace-nowrap"
          >
            <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
              view_in_ar
            </span>
            <span>Open 3D Studio</span>
          </button>
        }
      />

      <main className="flex-1 max-w-[1600px] w-full mx-auto px-gutter-md sm:px-gutter-lg lg:px-gutter-xl py-gutter-2xl flex flex-col gap-gutter-xl">
        {/* Top Header */}
        <section className="flex flex-col lg:flex-row lg:items-end justify-between gap-gutter-lg pb-gutter-lg border-b border-outline-variant">
          <div className="flex flex-col gap-gutter-xs">
            <div className="flex flex-wrap items-center gap-gutter-sm font-mono text-mono-sm text-on-surface-variant">
              <span className="text-primary">ADMINISTRATION</span>
              <span aria-hidden="true">·</span>
              <span>Signed in as {currentAdmin?.full_name ?? 'Administrator'}</span>
              {currentAdmin && (
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-sm border font-mono text-[11px] font-semibold uppercase tracking-wide ${roleBadgeClass(
                    currentAdmin.role
                  )}`}
                >
                  {formatRoleLabel(currentAdmin.role)}
                </span>
              )}
            </div>
            <h1 className="font-headline text-headline-lg-mobile lg:text-headline-lg text-on-surface text-balance">
              Employee Management Dashboard
            </h1>
            <p className="font-body text-body-md text-on-surface-variant">
              Review employee registrations, approve or suspend workspace access, and audit account
              permissions for Blue Space.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-gutter-sm">
            <button
              type="button"
              onClick={() => void loadEmployees()}
              disabled={loading}
              className="inline-flex items-center gap-gutter-xs px-gutter-md py-gutter-sm rounded-md bg-surface-container border border-outline text-on-surface hover:border-primary font-label text-label-md disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              <span
                className={`material-symbols-outlined text-[18px] ${loading ? 'animate-spin' : ''}`}
                aria-hidden="true"
              >
                refresh
              </span>
              <span>Refresh</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('studio', '3d')}
              className="inline-flex items-center gap-gutter-xs px-gutter-lg py-gutter-sm rounded-md bg-primary text-on-primary hover:bg-on-primary-container font-label text-label-md cursor-pointer whitespace-nowrap"
            >
              <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                view_in_ar
              </span>
              <span>3D Design Studio</span>
            </button>
          </div>
        </section>

        {/* KPI Metrics Grid */}
        <section aria-label="Employee Statistics" className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-gutter-md">
          <div className="bg-surface-container border border-outline-variant rounded-lg p-gutter-lg flex flex-col gap-1">
            <span className="font-body text-body-sm text-on-surface-variant">Total Employees</span>
            <span className="font-mono text-headline-md text-on-surface tabular-nums">
              {stats.total}
            </span>
          </div>
          <div className="bg-surface-container border border-outline-variant rounded-lg p-gutter-lg flex flex-col gap-1">
            <span className="font-body text-body-sm text-on-surface-variant">
              Pending Registrations
            </span>
            <span className="font-mono text-headline-md text-warning tabular-nums">
              {stats.pending}
            </span>
          </div>
          <div className="bg-surface-container border border-outline-variant rounded-lg p-gutter-lg flex flex-col gap-1">
            <span className="font-body text-body-sm text-on-surface-variant">
              Approved Employees
            </span>
            <span className="font-mono text-headline-md text-success tabular-nums">
              {stats.approved}
            </span>
          </div>
          <div className="bg-surface-container border border-outline-variant rounded-lg p-gutter-lg flex flex-col gap-1">
            <span className="font-body text-body-sm text-on-surface-variant">
              Rejected Employees
            </span>
            <span className="font-mono text-headline-md text-error tabular-nums">
              {stats.rejected}
            </span>
          </div>
          <div className="bg-surface-container border border-outline-variant rounded-lg p-gutter-lg flex flex-col gap-1 col-span-2 sm:col-span-1">
            <span className="font-body text-body-sm text-on-surface-variant">
              Suspended Employees
            </span>
            <span className="font-mono text-headline-md text-error tabular-nums">
              {stats.suspended}
            </span>
          </div>
        </section>

        {/* Feedback banners */}
        {toast && (
          <div
            role="status"
            className={`p-gutter-md rounded-md border text-body-sm flex items-center justify-between gap-gutter-md ${
              toast.kind === 'success'
                ? 'bg-success/15 border-success text-on-surface'
                : 'bg-error/15 border-error text-on-surface'
            }`}
          >
            <span>{toast.text}</span>
            <button
              type="button"
              onClick={() => setToast(null)}
              className="underline text-label-sm cursor-pointer shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="p-gutter-md rounded-md bg-error/15 border border-error text-on-surface text-body-sm flex items-center justify-between gap-gutter-md"
          >
            <span>{error}</span>
            <button
              type="button"
              onClick={() => void loadEmployees()}
              className="underline text-label-sm cursor-pointer shrink-0"
            >
              Retry
            </button>
          </div>
        )}

        {/* Pending Registration Requests Highlight */}
        {!loading && stats.pending > 0 && (
          <div
            role="status"
            className="p-gutter-md rounded-lg bg-warning/10 border border-warning/40 text-on-surface text-body-sm flex flex-wrap items-center justify-between gap-gutter-md"
          >
            <div className="flex items-center gap-gutter-sm">
              <span className="material-symbols-outlined text-warning text-[20px]" aria-hidden="true">
                pending_actions
              </span>
              <span>
                <strong className="font-semibold">
                  {stats.pending} Pending Registration {stats.pending === 1 ? 'Request' : 'Requests'}
                </strong>{' '}
                awaiting administrator review.
              </span>
            </div>
            <button
              type="button"
              onClick={() => setStatusFilter(statusFilter === 'PENDING' ? 'ALL' : 'PENDING')}
              className="px-gutter-md py-1 rounded-sm border border-warning text-warning hover:bg-warning/15 font-label text-label-sm cursor-pointer whitespace-nowrap"
            >
              {statusFilter === 'PENDING' ? 'Show All Employees' : `Review Pending (${stats.pending})`}
            </button>
          </div>
        )}

        {/* Filter & Search Bar */}
        <section className="flex flex-col lg:flex-row lg:items-center justify-between gap-gutter-md">
          <div
            role="tablist"
            aria-label="Filter employees by account status"
            className="inline-flex flex-wrap items-center gap-1 p-1 rounded-md bg-surface-container border border-outline-variant"
          >
            {filterTabs.map((tab) => {
              const active = statusFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setStatusFilter(tab.id)}
                  className={`px-gutter-md py-1.5 rounded-sm font-label text-label-sm transition-colors cursor-pointer whitespace-nowrap ${
                    active
                      ? 'bg-primary-container text-primary border border-primary'
                      : 'text-on-surface-variant hover:text-on-surface border border-transparent'
                  }`}
                >
                  <span>{tab.label}</span>{' '}
                  <span className="font-mono tabular-nums opacity-80">({tab.count})</span>
                </button>
              );
            })}
          </div>

          <div className="relative w-full lg:w-80">
            <span
              className="material-symbols-outlined text-[18px] text-on-surface-variant absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            >
              search
            </span>
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search name, ID, username, email..."
              aria-label="Search employees"
              className="w-full pl-9 pr-gutter-md py-gutter-xs rounded-md bg-surface-container border border-outline text-body-sm text-on-surface placeholder:text-on-surface-variant/60 focus:outline-none focus:border-primary"
            />
          </div>
        </section>

        {/* Employee Management Table */}
        <section className="bg-surface-container border border-outline-variant rounded-lg overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-outline-variant bg-surface-container-low font-label text-label-sm text-on-surface-variant">
                  <th className="py-2.5 px-3 whitespace-nowrap">Full Name</th>
                  <th className="py-2.5 px-2.5 whitespace-nowrap">Employee ID</th>
                  <th className="py-2.5 px-2.5 whitespace-nowrap">Username</th>
                  <th className="py-2.5 px-2.5 whitespace-nowrap">Email</th>
                  <th className="py-2.5 px-2.5 whitespace-nowrap">Mobile</th>
                  <th className="py-2.5 px-2.5 whitespace-nowrap">Registered</th>
                  <th className="py-2.5 px-2.5 whitespace-nowrap">Email Status</th>
                  <th className="py-2.5 px-2.5 whitespace-nowrap">Account Status</th>
                  <th className="py-2.5 px-2.5 whitespace-nowrap">Role</th>
                  <th className="py-2.5 px-3 text-center whitespace-nowrap sticky right-0 z-10 bg-surface-container-low border-l border-outline-variant/60">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-outline-variant text-body-sm">
                {loading ? (
                  Array.from({ length: 4 }).map((_, i) => (
                    <tr key={i}>
                      <td colSpan={10} className="py-gutter-md px-gutter-md">
                        <div className="h-5 rounded bg-surface-container-high animate-pulse" />
                      </td>
                    </tr>
                  ))
                ) : filteredEmployees.length === 0 ? (
                  <tr>
                    <td
                      colSpan={10}
                      className="py-gutter-2xl px-gutter-lg text-center text-on-surface-variant"
                    >
                      {employees.length === 0
                        ? 'No employee records found in public.employee_profiles.'
                        : 'No employees match the active search or status filter.'}
                    </td>
                  </tr>
                ) : (
                  filteredEmployees.map((emp) => {
                    const isSelf = emp.auth_user_id === currentAdmin?.auth_user_id;
                    const manageCheck = canManageEmployeeTarget(currentAdmin, emp);
                    const canManage = manageCheck.allowed;
                    const canPromoteToAdmin =
                      isVerifiedSuperAdmin &&
                      emp.role === 'EMPLOYEE' &&
                      canChangeEmployeeRole(currentAdmin, emp, 'ADMIN').allowed;
                    const canRemoveAdmin =
                      isVerifiedSuperAdmin &&
                      emp.role === 'ADMIN' &&
                      canChangeEmployeeRole(currentAdmin, emp, 'EMPLOYEE').allowed;

                    return (
                      <tr key={emp.id} className="group hover:bg-surface-container-high/40">
                        <td className="py-2.5 px-3 font-medium text-on-surface whitespace-nowrap">
                          {emp.full_name}
                          {isSelf && (
                            <span className="ml-1.5 font-mono text-mono-sm text-primary">(You)</span>
                          )}
                        </td>
                        <td className="py-2.5 px-2.5 font-mono text-xs tabular-nums text-on-surface whitespace-nowrap">
                          {emp.employee_id}
                        </td>
                        <td
                          title={emp.username}
                          className="py-2.5 px-2.5 font-mono text-xs text-on-surface-variant whitespace-nowrap max-w-[150px] truncate"
                        >
                          {emp.username}
                        </td>
                        <td
                          title={emp.email}
                          className="py-2.5 px-2.5 font-mono text-xs text-on-surface-variant whitespace-nowrap max-w-[210px] truncate"
                        >
                          {emp.email}
                        </td>
                        <td className="py-2.5 px-2.5 font-mono text-xs tabular-nums text-on-surface-variant whitespace-nowrap">
                          {emp.mobile || '—'}
                        </td>
                        <td className="py-2.5 px-2.5 font-mono text-xs tabular-nums text-on-surface-variant whitespace-nowrap">
                          {formatDateTime(emp.created_at)}
                        </td>
                        <td className="py-2.5 px-2.5 font-mono text-mono-sm whitespace-nowrap">
                          {emp.email_confirmed_at === undefined ? (
                            <span className="text-on-surface-variant">—</span>
                          ) : emp.email_confirmed_at ? (
                            <span className="text-success">Confirmed</span>
                          ) : (
                            <span className="text-warning">Unconfirmed</span>
                          )}
                        </td>
                        <td
                          className={`py-2.5 px-2.5 font-mono text-mono-sm font-semibold whitespace-nowrap ${statusTextClass(
                            emp.account_status
                          )}`}
                        >
                          {emp.account_status}
                        </td>
                        <td className="py-2.5 px-2.5 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-sm border font-mono text-[11px] font-semibold uppercase tracking-wide ${roleBadgeClass(
                              emp.role
                            )}`}
                          >
                            {emp.role === 'SUPER_ADMIN' && (
                              <span
                                className="material-symbols-outlined text-[13px] leading-none"
                                aria-hidden="true"
                              >
                                verified_user
                              </span>
                            )}
                            <span>{formatRoleLabel(emp.role)}</span>
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap sticky right-0 z-10 bg-surface-container group-hover:bg-surface-container-high border-l border-outline-variant/60">
                          <div className="inline-flex items-center justify-end gap-1.5 flex-nowrap">
                            <button
                              type="button"
                              onClick={() => void handleOpenDetails(emp)}
                              className="inline-flex items-center justify-center h-7 px-2.5 rounded-sm border border-outline text-on-surface-variant hover:text-on-surface hover:border-primary font-label text-label-sm leading-none whitespace-nowrap cursor-pointer"
                            >
                              Details
                            </button>

                            {!canManage ? (
                              <span className="inline-flex items-center gap-1 h-7 px-2 font-mono text-mono-sm text-on-surface-variant whitespace-nowrap">
                                <span
                                  className="material-symbols-outlined text-[14px] leading-none"
                                  aria-hidden="true"
                                >
                                  lock
                                </span>
                                <span>
                                  {emp.role === 'SUPER_ADMIN'
                                    ? 'Protected Super Admin'
                                    : isSelf
                                      ? 'Your Account'
                                      : 'Protected Admin'}
                                </span>
                              </span>
                            ) : (
                              <>
                                {canPromoteToAdmin && (
                                  <button
                                    type="button"
                                    onClick={() => openRoleChangeConfirmation(emp, 'ADMIN')}
                                    className="inline-flex items-center justify-center gap-1 h-7 px-2.5 rounded-sm border border-amber-400/70 bg-amber-500/15 text-amber-300 hover:bg-amber-500 hover:text-black font-label text-label-sm leading-none whitespace-nowrap cursor-pointer"
                                  >
                                    <span
                                      className="material-symbols-outlined text-[14px] leading-none"
                                      aria-hidden="true"
                                    >
                                      add_moderator
                                    </span>
                                    <span>Make Admin</span>
                                  </button>
                                )}

                                {canRemoveAdmin && (
                                  <button
                                    type="button"
                                    onClick={() => openRoleChangeConfirmation(emp, 'EMPLOYEE')}
                                    className="inline-flex items-center justify-center gap-1 h-7 px-2.5 rounded-sm border border-amber-400/60 bg-amber-500/10 text-amber-200 hover:bg-amber-500 hover:text-black font-label text-label-sm leading-none whitespace-nowrap cursor-pointer"
                                  >
                                    <span
                                      className="material-symbols-outlined text-[14px] leading-none"
                                      aria-hidden="true"
                                    >
                                      remove_moderator
                                    </span>
                                    <span>Remove Admin</span>
                                  </button>
                                )}

                                <button
                                  type="button"
                                  onClick={() => openEditModal(emp)}
                                  className="inline-flex items-center justify-center gap-1 h-7 px-2.5 rounded-sm border border-primary/60 bg-primary-container/40 text-primary hover:bg-primary hover:text-on-primary font-label text-label-sm leading-none whitespace-nowrap cursor-pointer"
                                >
                                  <span
                                    className="material-symbols-outlined text-[14px] leading-none"
                                    aria-hidden="true"
                                  >
                                    edit
                                  </span>
                                  <span>Edit</span>
                                </button>

                                {emp.account_status === 'PENDING' && (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => openConfirmation(emp, 'APPROVE')}
                                      className="inline-flex items-center justify-center h-7 px-2.5 rounded-sm bg-success/20 border border-success text-success hover:bg-success hover:text-on-success font-label text-label-sm leading-none whitespace-nowrap cursor-pointer"
                                    >
                                      Approve
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => openConfirmation(emp, 'REJECT')}
                                      className="inline-flex items-center justify-center h-7 px-2.5 rounded-sm bg-error/15 border border-error text-error hover:bg-error hover:text-on-primary font-label text-label-sm leading-none whitespace-nowrap cursor-pointer"
                                    >
                                      Reject
                                    </button>
                                  </>
                                )}

                                {emp.account_status === 'APPROVED' && (
                                  <button
                                    type="button"
                                    onClick={() => openConfirmation(emp, 'SUSPEND')}
                                    className="inline-flex items-center justify-center h-7 px-2.5 rounded-sm bg-error/15 border border-error text-error hover:bg-error hover:text-on-primary font-label text-label-sm leading-none whitespace-nowrap cursor-pointer"
                                  >
                                    Suspend
                                  </button>
                                )}

                                {(emp.account_status === 'SUSPENDED' ||
                                  emp.account_status === 'REJECTED') && (
                                  <button
                                    type="button"
                                    onClick={() => openConfirmation(emp, 'REACTIVATE')}
                                    className="inline-flex items-center justify-center h-7 px-2.5 rounded-sm bg-primary-container border border-primary text-primary hover:bg-primary hover:text-on-primary font-label text-label-sm leading-none whitespace-nowrap cursor-pointer"
                                  >
                                    Reactivate
                                  </button>
                                )}

                                <button
                                  type="button"
                                  onClick={() => openDeleteConfirmation(emp)}
                                  className="inline-flex items-center justify-center gap-1 h-7 px-2.5 rounded-sm border border-error/60 bg-error/10 text-error hover:bg-error hover:text-on-primary font-label text-label-sm leading-none whitespace-nowrap cursor-pointer"
                                >
                                  <span
                                    className="material-symbols-outlined text-[14px] leading-none"
                                    aria-hidden="true"
                                  >
                                    delete
                                  </span>
                                  <span>Delete</span>
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      </main>

      {/* Employee Details Modal */}
      {selectedEmployee && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="employee-details-title"
          className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-gutter-lg"
          onClick={() => setSelectedEmployee(null)}
        >
          <div
            className="w-full max-w-xl bg-surface-container border border-outline rounded-xl p-gutter-xl flex flex-col gap-gutter-lg"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-gutter-md pb-gutter-md border-b border-outline-variant">
              <div>
                <h2
                  id="employee-details-title"
                  className="font-headline text-headline-sm text-on-surface"
                >
                  {selectedEmployee.full_name}
                </h2>
                <div className="flex flex-wrap items-center gap-2 mt-1 font-mono text-mono-sm text-on-surface-variant">
                  <span>{selectedEmployee.employee_id}</span>
                  <span aria-hidden="true">·</span>
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-sm border text-[11px] font-semibold uppercase ${roleBadgeClass(
                      selectedEmployee.role
                    )}`}
                  >
                    {formatRoleLabel(selectedEmployee.role)}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className={statusTextClass(selectedEmployee.account_status)}>
                    {selectedEmployee.account_status}
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedEmployee(null)}
                aria-label="Close details"
                className="p-1 text-on-surface-variant hover:text-on-surface cursor-pointer"
              >
                <span className="material-symbols-outlined text-[20px]" aria-hidden="true">
                  close
                </span>
              </button>
            </div>

            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-md text-body-sm">
              <div>
                <dt className="text-on-surface-variant">Username</dt>
                <dd className="font-mono text-on-surface mt-0.5">{selectedEmployee.username}</dd>
              </div>
              <div>
                <dt className="text-on-surface-variant">Email Address</dt>
                <dd className="font-mono text-on-surface break-all mt-0.5">
                  {selectedEmployee.email}
                </dd>
              </div>
              <div>
                <dt className="text-on-surface-variant">Mobile Number</dt>
                <dd className="font-mono text-on-surface mt-0.5">
                  {selectedEmployee.mobile || '—'}
                </dd>
              </div>
              <div>
                <dt className="text-on-surface-variant">Registered On</dt>
                <dd className="font-mono text-on-surface tabular-nums mt-0.5">
                  {formatFullTimestamp(selectedEmployee.created_at)}
                </dd>
              </div>
              <div>
                <dt className="text-on-surface-variant">Email Confirmation</dt>
                <dd className="font-mono text-on-surface tabular-nums mt-0.5">
                  {selectedEmployee.email_confirmed_at === undefined
                    ? '—'
                    : selectedEmployee.email_confirmed_at
                      ? `Confirmed (${formatFullTimestamp(selectedEmployee.email_confirmed_at)})`
                      : 'Unconfirmed'}
                </dd>
              </div>
              <div>
                <dt className="text-on-surface-variant">Approved At</dt>
                <dd className="font-mono text-on-surface tabular-nums mt-0.5">
                  {formatFullTimestamp(selectedEmployee.approved_at)}
                </dd>
              </div>
              <div>
                <dt className="text-on-surface-variant">Approved By (Admin UUID)</dt>
                <dd className="font-mono text-mono-sm text-on-surface break-all mt-0.5">
                  {selectedEmployee.approved_by ?? '—'}
                </dd>
              </div>
              <div className="sm:col-span-2">
                <dt className="text-on-surface-variant">Supabase Auth User ID</dt>
                <dd className="font-mono text-mono-sm text-on-surface-variant break-all mt-0.5">
                  {selectedEmployee.auth_user_id}
                </dd>
              </div>
            </dl>

            <div className="pt-gutter-md border-t border-outline-variant flex flex-wrap items-center justify-end gap-gutter-sm">
              {canManageEmployeeTarget(currentAdmin, selectedEmployee).allowed && (
                  <>
                    {isVerifiedSuperAdmin &&
                      selectedEmployee.role === 'EMPLOYEE' &&
                      canChangeEmployeeRole(currentAdmin, selectedEmployee, 'ADMIN').allowed && (
                        <button
                          type="button"
                          onClick={() => openRoleChangeConfirmation(selectedEmployee, 'ADMIN')}
                          className="inline-flex items-center gap-1 px-gutter-md py-gutter-xs rounded-md bg-amber-500/15 border border-amber-400/70 text-amber-300 hover:bg-amber-500 hover:text-black font-label text-label-md cursor-pointer"
                        >
                          <span className="material-symbols-outlined text-[17px]" aria-hidden="true">
                            add_moderator
                          </span>
                          <span>Make Admin</span>
                        </button>
                      )}
                    {isVerifiedSuperAdmin &&
                      selectedEmployee.role === 'ADMIN' &&
                      canChangeEmployeeRole(currentAdmin, selectedEmployee, 'EMPLOYEE').allowed && (
                        <button
                          type="button"
                          onClick={() => openRoleChangeConfirmation(selectedEmployee, 'EMPLOYEE')}
                          className="inline-flex items-center gap-1 px-gutter-md py-gutter-xs rounded-md bg-amber-500/10 border border-amber-400/60 text-amber-200 hover:bg-amber-500 hover:text-black font-label text-label-md cursor-pointer"
                        >
                          <span className="material-symbols-outlined text-[17px]" aria-hidden="true">
                            remove_moderator
                          </span>
                          <span>Remove Admin</span>
                        </button>
                      )}
                    <button
                      type="button"
                      onClick={() => openEditModal(selectedEmployee)}
                      className="inline-flex items-center gap-1 px-gutter-md py-gutter-xs rounded-md bg-primary-container border border-primary text-primary hover:bg-primary hover:text-on-primary font-label text-label-md cursor-pointer"
                    >
                      <span className="material-symbols-outlined text-[17px]" aria-hidden="true">
                        edit
                      </span>
                      <span>Edit Employee</span>
                    </button>
                    {selectedEmployee.account_status === 'PENDING' && (
                      <>
                        <button
                          type="button"
                          onClick={() => openConfirmation(selectedEmployee, 'APPROVE')}
                          className="px-gutter-md py-gutter-xs rounded-md bg-success text-on-success font-label text-label-md cursor-pointer"
                        >
                          Approve
                        </button>
                        <button
                          type="button"
                          onClick={() => openConfirmation(selectedEmployee, 'REJECT')}
                          className="px-gutter-md py-gutter-xs rounded-md bg-error/15 border border-error text-error font-label text-label-md cursor-pointer"
                        >
                          Reject
                        </button>
                      </>
                    )}
                    {selectedEmployee.account_status === 'APPROVED' && (
                      <button
                        type="button"
                        onClick={() => openConfirmation(selectedEmployee, 'SUSPEND')}
                        className="px-gutter-md py-gutter-xs rounded-md bg-error/15 border border-error text-error font-label text-label-md cursor-pointer"
                      >
                        Suspend
                      </button>
                    )}
                    {(selectedEmployee.account_status === 'SUSPENDED' ||
                      selectedEmployee.account_status === 'REJECTED') && (
                      <button
                        type="button"
                        onClick={() => openConfirmation(selectedEmployee, 'REACTIVATE')}
                        className="px-gutter-md py-gutter-xs rounded-md bg-primary text-on-primary font-label text-label-md cursor-pointer"
                      >
                        Reactivate
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => openDeleteConfirmation(selectedEmployee)}
                      className="inline-flex items-center gap-1 px-gutter-md py-gutter-xs rounded-md bg-error/15 border border-error text-error hover:bg-error hover:text-on-primary font-label text-label-md cursor-pointer"
                    >
                      <span className="material-symbols-outlined text-[17px]" aria-hidden="true">
                        delete
                      </span>
                      <span>Delete</span>
                    </button>
                  </>
                )}
              <button
                type="button"
                onClick={() => setSelectedEmployee(null)}
                className="px-gutter-md py-gutter-xs rounded-md border border-outline text-on-surface-variant hover:text-on-surface font-label text-label-md cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Employee Modal */}
      {editingEmployee && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-employee-title"
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-gutter-lg overflow-y-auto"
          onClick={closeEditModal}
        >
          <div
            className="w-full max-w-xl bg-surface-container border border-outline rounded-xl p-gutter-xl flex flex-col gap-gutter-lg my-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-gutter-md pb-gutter-md border-b border-outline-variant">
              <div>
                <h2
                  id="edit-employee-title"
                  className="font-headline text-headline-sm text-on-surface"
                >
                  Edit Employee Details
                </h2>
                <p className="font-mono text-mono-sm text-on-surface-variant">
                  {editingEmployee.employee_id} · {editingEmployee.role} ·{' '}
                  <span className={statusTextClass(editingEmployee.account_status)}>
                    {editingEmployee.account_status}
                  </span>
                </p>
              </div>
              <button
                type="button"
                disabled={editSaving}
                onClick={closeEditModal}
                aria-label="Close edit employee dialog"
                className="p-1 text-on-surface-variant hover:text-on-surface disabled:opacity-50 cursor-pointer"
              >
                <span className="material-symbols-outlined text-[20px]" aria-hidden="true">
                  close
                </span>
              </button>
            </div>

            {editError && (
              <div
                role="alert"
                className="p-gutter-md rounded-md bg-error/15 border border-error text-on-surface text-body-sm"
              >
                {editError}
              </div>
            )}

            <form onSubmit={(e) => void handleSaveEmployeeEdit(e)} className="flex flex-col gap-gutter-md" noValidate>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-md">
                <div className="flex flex-col gap-gutter-xs sm:col-span-2">
                  <label htmlFor="edit-emp-fullname" className="font-label text-label-md text-on-surface">
                    Employee Name
                  </label>
                  <input
                    id="edit-emp-fullname"
                    type="text"
                    value={editForm.fullName}
                    onChange={(e) => updateEditField('fullName', e.target.value)}
                    placeholder="Full name"
                    disabled={editSaving}
                    aria-invalid={Boolean(editFieldErrors.fullName)}
                    className={`w-full px-gutter-md py-gutter-sm rounded-md bg-surface-container-low border text-body-md text-on-surface placeholder:text-on-surface-variant/60 focus:outline-none focus:border-primary ${
                      editFieldErrors.fullName ? 'border-error' : 'border-outline'
                    }`}
                  />
                  {editFieldErrors.fullName && (
                    <p className="text-body-sm text-error">{editFieldErrors.fullName}</p>
                  )}
                </div>

                <div className="flex flex-col gap-gutter-xs">
                  <label htmlFor="edit-emp-id" className="font-label text-label-md text-on-surface">
                    Employee ID
                  </label>
                  <input
                    id="edit-emp-id"
                    type="text"
                    value={editForm.employeeId}
                    onChange={(e) => updateEditField('employeeId', e.target.value)}
                    placeholder="e.g. EMP-1042"
                    disabled={editSaving}
                    aria-invalid={Boolean(editFieldErrors.employeeId)}
                    className={`w-full px-gutter-md py-gutter-sm rounded-md bg-surface-container-low border font-mono text-body-md text-on-surface placeholder:text-on-surface-variant/60 focus:outline-none focus:border-primary ${
                      editFieldErrors.employeeId ? 'border-error' : 'border-outline'
                    }`}
                  />
                  {editFieldErrors.employeeId && (
                    <p className="text-body-sm text-error">{editFieldErrors.employeeId}</p>
                  )}
                </div>

                <div className="flex flex-col gap-gutter-xs">
                  <label htmlFor="edit-emp-username" className="font-label text-label-md text-on-surface">
                    Username
                  </label>
                  <input
                    id="edit-emp-username"
                    type="text"
                    value={editForm.username ?? ''}
                    onChange={(e) => updateEditField('username', e.target.value)}
                    placeholder="e.g. aarav.sharma"
                    disabled={editSaving}
                    aria-invalid={Boolean(editFieldErrors.username)}
                    className={`w-full px-gutter-md py-gutter-sm rounded-md bg-surface-container-low border font-mono text-body-md text-on-surface placeholder:text-on-surface-variant/60 focus:outline-none focus:border-primary ${
                      editFieldErrors.username ? 'border-error' : 'border-outline'
                    }`}
                  />
                  {editFieldErrors.username && (
                    <p className="text-body-sm text-error">{editFieldErrors.username}</p>
                  )}
                </div>

                <div className="flex flex-col gap-gutter-xs">
                  <label htmlFor="edit-emp-email" className="font-label text-label-md text-on-surface">
                    Email Address
                  </label>
                  <input
                    id="edit-emp-email"
                    type="email"
                    value={editForm.email}
                    onChange={(e) => updateEditField('email', e.target.value)}
                    placeholder="employee@company.com"
                    disabled={editSaving}
                    aria-invalid={Boolean(editFieldErrors.email)}
                    className={`w-full px-gutter-md py-gutter-sm rounded-md bg-surface-container-low border text-body-md text-on-surface placeholder:text-on-surface-variant/60 focus:outline-none focus:border-primary ${
                      editFieldErrors.email ? 'border-error' : 'border-outline'
                    }`}
                  />
                  {editFieldErrors.email && (
                    <p className="text-body-sm text-error">{editFieldErrors.email}</p>
                  )}
                </div>

                <div className="flex flex-col gap-gutter-xs">
                  <label htmlFor="edit-emp-mobile" className="font-label text-label-md text-on-surface">
                    Mobile No
                  </label>
                  <input
                    id="edit-emp-mobile"
                    type="tel"
                    value={editForm.mobile}
                    onChange={(e) => updateEditField('mobile', e.target.value)}
                    placeholder="+91 98765 43210"
                    disabled={editSaving}
                    aria-invalid={Boolean(editFieldErrors.mobile)}
                    className={`w-full px-gutter-md py-gutter-sm rounded-md bg-surface-container-low border font-mono text-body-md text-on-surface placeholder:text-on-surface-variant/60 focus:outline-none focus:border-primary ${
                      editFieldErrors.mobile ? 'border-error' : 'border-outline'
                    }`}
                  />
                  {editFieldErrors.mobile && (
                    <p className="text-body-sm text-error">{editFieldErrors.mobile}</p>
                  )}
                </div>
              </div>

              <div className="pt-gutter-md border-t border-outline-variant flex flex-col gap-gutter-sm">
                <div className="flex flex-col gap-0.5">
                  <span className="font-label text-label-md text-on-surface">
                    Update Stored Password (Optional)
                  </span>
                  <p className="text-body-sm text-on-surface-variant">
                    Leave blank to keep the existing password. Entering a new password securely
                    replaces the stored password hash immediately.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-md">
                  <div className="flex flex-col gap-gutter-xs">
                    <label htmlFor="edit-emp-password" className="font-label text-label-md text-on-surface">
                      New Password
                    </label>
                    <div className="relative">
                      <input
                        id="edit-emp-password"
                        type={showEditPassword ? 'text' : 'password'}
                        autoComplete="new-password"
                        value={editForm.password ?? ''}
                        onChange={(e) => updateEditField('password', e.target.value)}
                        placeholder="Min 8 chars, A-Z, a-z, 0-9"
                        disabled={editSaving}
                        aria-invalid={Boolean(editFieldErrors.password)}
                        className={`w-full pl-gutter-md pr-11 py-gutter-sm rounded-md bg-surface-container-low border text-body-md text-on-surface placeholder:text-on-surface-variant/60 focus:outline-none focus:border-primary ${
                          editFieldErrors.password ? 'border-error' : 'border-outline'
                        }`}
                      />
                      <button
                        type="button"
                        onClick={() => setShowEditPassword((v) => !v)}
                        aria-label={showEditPassword ? 'Hide password' : 'Show password'}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-on-surface-variant hover:text-on-surface cursor-pointer"
                      >
                        <span className="material-symbols-outlined text-[19px]" aria-hidden="true">
                          {showEditPassword ? 'visibility_off' : 'visibility'}
                        </span>
                      </button>
                    </div>
                    {editFieldErrors.password && (
                      <p className="text-body-sm text-error">{editFieldErrors.password}</p>
                    )}
                  </div>

                  <div className="flex flex-col gap-gutter-xs">
                    <label
                      htmlFor="edit-emp-confirm-password"
                      className="font-label text-label-md text-on-surface"
                    >
                      Confirm New Password
                    </label>
                    <input
                      id="edit-emp-confirm-password"
                      type={showEditPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      value={editForm.confirmPassword ?? ''}
                      onChange={(e) => updateEditField('confirmPassword', e.target.value)}
                      placeholder="Re-enter new password"
                      disabled={editSaving}
                      aria-invalid={Boolean(editFieldErrors.confirmPassword)}
                      className={`w-full px-gutter-md py-gutter-sm rounded-md bg-surface-container-low border text-body-md text-on-surface placeholder:text-on-surface-variant/60 focus:outline-none focus:border-primary ${
                        editFieldErrors.confirmPassword ? 'border-error' : 'border-outline'
                      }`}
                    />
                    {editFieldErrors.confirmPassword && (
                      <p className="text-body-sm text-error">{editFieldErrors.confirmPassword}</p>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-end gap-gutter-sm pt-gutter-md border-t border-outline-variant">
                <button
                  type="button"
                  disabled={editSaving}
                  onClick={closeEditModal}
                  className="px-gutter-md py-gutter-xs rounded-md border border-outline text-on-surface-variant hover:text-on-surface font-label text-label-md disabled:opacity-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={editSaving}
                  className="px-gutter-lg py-gutter-xs rounded-md bg-primary text-on-primary hover:bg-on-primary-container font-label text-label-md disabled:opacity-50 cursor-pointer"
                >
                  {editSaving ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Employee Confirmation Dialog */}
      {deleteTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-delete-employee-title"
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-gutter-lg"
          onClick={() => !deleteLoading && setDeleteTarget(null)}
        >
          <div
            className="w-full max-w-md bg-surface-container border border-outline rounded-xl p-gutter-xl flex flex-col gap-gutter-lg"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex flex-col gap-gutter-xs">
              <h2
                id="confirm-delete-employee-title"
                className="font-headline text-headline-sm text-on-surface"
              >
                Delete Employee Account
              </h2>
              <p className="font-body text-body-md text-on-surface-variant">
                You are about to permanently delete{' '}
                <strong className="text-on-surface">{deleteTarget.full_name}</strong> (
                <span className="font-mono">{deleteTarget.employee_id}</span> ·{' '}
                <span className="font-mono">{deleteTarget.email}</span>).
              </p>
              <p className="font-body text-body-sm text-on-surface-variant">
                This will permanently remove both their employee profile and stored login
                credentials (email and password). This action cannot be undone.
              </p>
            </div>

            {deleteError && (
              <div
                role="alert"
                className="p-gutter-md rounded-md bg-error/15 border border-error text-on-surface text-body-sm"
              >
                {deleteError}
              </div>
            )}

            <div className="flex items-center justify-end gap-gutter-sm pt-gutter-sm border-t border-outline-variant">
              <button
                type="button"
                disabled={deleteLoading}
                onClick={() => setDeleteTarget(null)}
                className="px-gutter-md py-gutter-xs rounded-md border border-outline text-on-surface-variant hover:text-on-surface font-label text-label-md disabled:opacity-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleteLoading}
                onClick={() => void executeDeleteEmployee()}
                className="px-gutter-lg py-gutter-xs rounded-md bg-error text-on-primary hover:opacity-90 font-label text-label-md disabled:opacity-50 cursor-pointer"
              >
                {deleteLoading ? 'Deleting...' : 'Delete Employee'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Dialog before any administrative action */}
      {confirmAction && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-admin-action-title"
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-gutter-lg"
          onClick={() => !actionLoading && setConfirmAction(null)}
        >
          <div
            className="w-full max-w-md bg-surface-container border border-outline rounded-xl p-gutter-xl flex flex-col gap-gutter-lg"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex flex-col gap-gutter-xs">
              <h2
                id="confirm-admin-action-title"
                className="font-headline text-headline-sm text-on-surface"
              >
                Confirm{' '}
                {confirmAction.action === 'APPROVE'
                  ? 'Employee Approval'
                  : confirmAction.action === 'REACTIVATE'
                    ? 'Account Reactivation'
                    : confirmAction.action === 'REJECT'
                      ? 'Registration Rejection'
                      : 'Account Suspension'}
              </h2>
              <p className="font-body text-body-md text-on-surface-variant">
                You are about to update{' '}
                <strong className="text-on-surface">{confirmAction.employee.full_name}</strong> (
                <span className="font-mono">{confirmAction.employee.employee_id}</span>) from{' '}
                <span className="font-mono">{confirmAction.employee.account_status}</span> to{' '}
                <span className={`font-mono font-semibold ${statusTextClass(confirmAction.targetStatus)}`}>
                  {confirmAction.targetStatus}
                </span>
                .
              </p>
              {confirmAction.targetStatus === 'APPROVED' && (
                <p className="font-body text-body-sm text-on-surface-variant">
                  This will record your administrator UUID as <code className="font-mono">approved_by</code>{' '}
                  and stamp the current timestamp in <code className="font-mono">approved_at</code>,
                  granting access to the 3D Design Studio.
                </p>
              )}
              {(confirmAction.targetStatus === 'REJECTED' ||
                confirmAction.targetStatus === 'SUSPENDED') && (
                <p className="font-body text-body-sm text-on-surface-variant">
                  This immediately restricts access to the 3D Design Studio and Project Summary.
                </p>
              )}
            </div>

            <div className="flex items-center justify-end gap-gutter-sm pt-gutter-sm border-t border-outline-variant">
              <button
                type="button"
                disabled={actionLoading}
                onClick={() => setConfirmAction(null)}
                className="px-gutter-md py-gutter-xs rounded-md border border-outline text-on-surface-variant hover:text-on-surface font-label text-label-md disabled:opacity-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={actionLoading}
                onClick={() => void executeConfirmedAction()}
                className={`px-gutter-lg py-gutter-xs rounded-md font-label text-label-md disabled:opacity-50 cursor-pointer ${
                  confirmAction.targetStatus === 'APPROVED'
                    ? 'bg-primary text-on-primary hover:bg-on-primary-container'
                    : 'bg-error text-on-primary hover:opacity-90'
                }`}
              >
                {actionLoading ? 'Updating...' : 'Confirm Action'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Dialog for Super Admin Role Changes (Make Admin / Remove Admin) */}
      {roleChangeTarget && isVerifiedSuperAdmin && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-role-change-title"
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-gutter-lg"
          onClick={() => !roleChangeLoading && setRoleChangeTarget(null)}
        >
          <div
            className="w-full max-w-md bg-surface-container border border-outline rounded-xl p-gutter-xl flex flex-col gap-gutter-lg"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex flex-col gap-gutter-xs">
              <h2
                id="confirm-role-change-title"
                className="font-headline text-headline-sm text-on-surface"
              >
                {roleChangeTarget.targetRole === 'ADMIN'
                  ? 'Promote to Admin'
                  : 'Remove Admin Privileges'}
              </h2>
              <p className="font-body text-body-md text-on-surface-variant">
                You are about to change{' '}
                <strong className="text-on-surface">{roleChangeTarget.employee.full_name}</strong> (
                <span className="font-mono">{roleChangeTarget.employee.employee_id}</span>) from{' '}
                <span className="font-mono font-semibold text-on-surface">
                  {formatRoleLabel(roleChangeTarget.employee.role)}
                </span>{' '}
                to{' '}
                <span className="font-mono font-semibold text-primary">
                  {formatRoleLabel(roleChangeTarget.targetRole)}
                </span>
                .
              </p>
              {roleChangeTarget.targetRole === 'ADMIN' ? (
                <p className="font-body text-body-sm text-on-surface-variant">
                  Admins can add, edit, delete, and import central catalogue products, manufacturers,
                  and pricing, and manage standard Employee accounts. Admins cannot promote/demote
                  other Admins or modify Super Admin.
                </p>
              ) : (
                <p className="font-body text-body-sm text-on-surface-variant">
                  This account will revert to standard Employee access: able to browse, compare, and
                  add catalogue products to projects, with central catalogue editing and Admin
                  Dashboard access immediately revoked.
                </p>
              )}
            </div>

            <div className="flex items-center justify-end gap-gutter-sm pt-gutter-sm border-t border-outline-variant">
              <button
                type="button"
                disabled={roleChangeLoading}
                onClick={() => setRoleChangeTarget(null)}
                className="px-gutter-md py-gutter-xs rounded-md border border-outline text-on-surface-variant hover:text-on-surface font-label text-label-md disabled:opacity-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={roleChangeLoading}
                onClick={() => void executeRoleChange()}
                className="px-gutter-lg py-gutter-xs rounded-md bg-primary text-on-primary hover:bg-on-primary-container font-label text-label-md disabled:opacity-50 cursor-pointer"
              >
                {roleChangeLoading
                  ? 'Updating Role...'
                  : roleChangeTarget.targetRole === 'ADMIN'
                    ? 'Confirm Make Admin'
                    : 'Confirm Remove Admin'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
