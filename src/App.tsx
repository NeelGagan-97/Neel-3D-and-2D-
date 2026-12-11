import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { AccountStatusPage, ProfileLoadErrorPage } from './components/auth/AccountStatusPage';
import { AdminDashboardPage } from './components/auth/AdminDashboardPage';
import { AdminRouteGuard } from './components/auth/AdminRouteGuard';
import { EmployeeDashboardPage } from './components/auth/EmployeeDashboardPage';
import { LoginPage } from './components/auth/LoginPage';
import {
  ForgotPasswordPage,
  ResetPasswordPage,
} from './components/auth/PasswordResetPages';
import { RegisterPage } from './components/auth/RegisterPage';
import { DesignStudioPage } from './components/DesignStudioPage';
import { HomePage } from './components/HomePage';
import {
  ProjectCloudDrawerModal,
  ProjectConflictModal,
} from './components/ProjectCloudDrawerModal';
import { ProjectCreationInput } from './components/ProjectCreationModal';
import { ProjectSummaryPage } from './components/ProjectSummaryPage';
import { useAuth } from './context/AuthContext';
import { RouteNavigationProvider } from './context/RouteNavigationContext';
import { INITIAL_PROJECTS, siteToMeters } from './data/presets';
import { isSupabaseConfigured } from './lib/supabase';
import {
  computeProjectContentHash,
  duplicateCloudProject,
  enqueuePendingSyncOp,
  flushPendingSyncQueue,
  hydrateProjectOverlayFromStorage,
  listCloudProjects,
  loadUserCachedProjects,
  loadUserDeletedCachedProjects,
  migrateLocalProjectsToSupabase,
  permanentlyDeleteCloudProject,
  renameCloudProject,
  resolveProjectConflict,
  restoreCloudProject,
  saveUserCachedProjects,
  saveUserDeletedCachedProjects,
  softDeleteCloudProject,
  stripTransientCloudFields,
  subscribeToUserProjectsRealtime,
  upsertCloudProject,
} from './services/cloudProjectStorage';
import { projectStorage } from './services/projectStorage';
import { AppRoute } from './types/auth';
import {
  ProjectConflictInfo,
  ProjectData,
  ScreenId,
  SiteConfig,
  ViewMode,
} from './types/design';
import { evaluateRouteAccess, isApprovedUser } from './utils/authValidation';
import {
  buildDefaultFloorConfigs,
  createDefaultDbAndEarthingPoints,
  createDefaultWiringConfig,
  DEFAULT_SLAB_THICKNESS_M,
  getProjectFloors,
  inferBuildingType,
} from './utils/buildingWiring';
import { parseRouteFromLocation, syncBrowserPath } from './utils/router';
import { cloneProject, MAX_HISTORY_ENTRIES } from './utils/studioEditor';
import {
  hasUnsavedLocalChanges,
  materializeFallbackProjectForEdit,
  mergeHydratedCloudProjects,
  mergeProjectSyncMeta,
  reconcileRemoteUpsert,
} from './utils/workspaceSync';

interface WorkspaceState {
  projects: ProjectData[];
  deletedProjects: ProjectData[];
  activeProjectId: string;
  undoStack: ProjectData[];
  redoStack: ProjectData[];
}

type WorkspaceAction =
  | { type: 'SWITCH_PROJECT'; projectId: string }
  | {
      type: 'UPDATE_PROJECT';
      updater: (prev: ProjectData) => ProjectData;
      recordHistory: boolean;
      fallbackProject?: ProjectData;
      ownerUserId?: string | null;
    }
  | { type: 'RECORD_SNAPSHOT' }
  | { type: 'UNDO' }
  | { type: 'REDO' }
  | { type: 'CREATE_PROJECT'; project: ProjectData }
  | {
      type: 'COMPLETE_SITE_CONFIG';
      site: SiteConfig;
      fallbackProject?: ProjectData;
      ownerUserId?: string | null;
    }
  | { type: 'SAVE_AS_PROJECT'; project: ProjectData }
  | { type: 'IMPORT_PROJECT'; project: ProjectData }
  | { type: 'RENAME_PROJECT'; projectId: string; newName: string }
  | { type: 'DUPLICATE_PROJECT'; project: ProjectData }
  | { type: 'DELETE_PROJECT'; projectId: string; deletedAt: string }
  | { type: 'RESTORE_PROJECT'; projectId: string; restoredProject?: ProjectData }
  | { type: 'PERMANENT_DELETE_PROJECT'; projectId: string }
  | { type: 'HYDRATE_CLOUD_PROJECTS'; activeProjects: ProjectData[]; deletedProjects: ProjectData[] }
  | { type: 'UPDATE_PROJECT_SYNC_META'; project: ProjectData; syncedContentHash?: string }
  | { type: 'MARK_PROJECT_CONFLICT'; projectId: string; cloudId?: string }
  | { type: 'REPLACE_PROJECT_FROM_CLOUD'; project: ProjectData }
  | {
      type: 'APPLY_REMOTE_CHANGE';
      change:
        | { kind: 'upsert'; project: ProjectData }
        | { kind: 'soft-delete'; project: ProjectData }
        | { kind: 'hard-delete'; cloudId: string; clientProjectId?: string };
    };

function createInitialWorkspaceState(): WorkspaceState {
  const loaded = projectStorage.loadAll();
  const list = loaded.length > 0 ? loaded : INITIAL_PROJECTS;
  return {
    projects: list,
    deletedProjects: [],
    activeProjectId: list[0]?.id ?? INITIAL_PROJECTS[0].id,
    undoStack: [],
    redoStack: [],
  };
}

function workspaceReducer(state: WorkspaceState, action: WorkspaceAction): WorkspaceState {
  switch (action.type) {
    case 'SWITCH_PROJECT': {
      if (action.projectId === state.activeProjectId) return state;
      return {
        ...state,
        activeProjectId: action.projectId,
        undoStack: [],
        redoStack: [],
      };
    }
    case 'RECORD_SNAPSHOT': {
      const current = state.projects.find((p) => p.id === state.activeProjectId);
      if (!current) return state;
      return {
        ...state,
        undoStack: [...state.undoStack.slice(-(MAX_HISTORY_ENTRIES - 1)), cloneProject(current)],
        redoStack: [],
      };
    }
    case 'UPDATE_PROJECT': {
      const current = state.projects.find((p) => p.id === state.activeProjectId);
      if (!current) {
        // Empty workspace guard: materialize a fresh user-owned project instead of silently dropping edits
        const starter = materializeFallbackProjectForEdit(
          action.fallbackProject ?? INITIAL_PROJECTS[0],
          action.ownerUserId
        );
        const nextRaw = action.updater(starter);
        if (nextRaw === starter) return state;
        const updated: ProjectData = {
          ...nextRaw,
          id: starter.id,
          ownerUserId: starter.ownerUserId,
          updatedAt: new Date().toISOString(),
          syncStatus: action.ownerUserId ? 'pending' : nextRaw.syncStatus,
        };
        return {
          ...state,
          projects: [updated, ...state.projects],
          activeProjectId: updated.id,
          undoStack: action.recordHistory ? [cloneProject(starter)] : state.undoStack,
          redoStack: action.recordHistory ? [] : state.redoStack,
        };
      }
      const nextRaw = action.updater(current);
      if (nextRaw === current) return state;
      const updated: ProjectData = {
        ...nextRaw,
        updatedAt: new Date().toISOString(),
        syncStatus: current.cloudId || action.ownerUserId ? 'pending' : current.syncStatus,
      };
      return {
        ...state,
        projects: state.projects.map((p) => (p.id === state.activeProjectId ? updated : p)),
        undoStack: action.recordHistory
          ? [...state.undoStack.slice(-(MAX_HISTORY_ENTRIES - 1)), cloneProject(current)]
          : state.undoStack,
        redoStack: action.recordHistory ? [] : state.redoStack,
      };
    }
    case 'UNDO': {
      if (state.undoStack.length === 0) return state;
      const current = state.projects.find((p) => p.id === state.activeProjectId);
      const previous = cloneProject(state.undoStack[state.undoStack.length - 1]);
      const mergedPrev: ProjectData = {
        ...previous,
        cloudId: current?.cloudId ?? previous.cloudId,
        cloudVersion: current?.cloudVersion ?? previous.cloudVersion,
        ownerUserId: current?.ownerUserId ?? previous.ownerUserId,
        syncStatus: current?.cloudId ? 'pending' : current?.syncStatus,
        updatedAt: new Date().toISOString(),
      };
      return {
        ...state,
        projects: state.projects.map((p) => (p.id === state.activeProjectId ? mergedPrev : p)),
        undoStack: state.undoStack.slice(0, -1),
        redoStack: current
          ? [...state.redoStack.slice(-(MAX_HISTORY_ENTRIES - 1)), cloneProject(current)]
          : state.redoStack,
      };
    }
    case 'REDO': {
      if (state.redoStack.length === 0) return state;
      const current = state.projects.find((p) => p.id === state.activeProjectId);
      const next = cloneProject(state.redoStack[state.redoStack.length - 1]);
      const mergedNext: ProjectData = {
        ...next,
        cloudId: current?.cloudId ?? next.cloudId,
        cloudVersion: current?.cloudVersion ?? next.cloudVersion,
        ownerUserId: current?.ownerUserId ?? next.ownerUserId,
        syncStatus: current?.cloudId ? 'pending' : current?.syncStatus,
        updatedAt: new Date().toISOString(),
      };
      return {
        ...state,
        projects: state.projects.map((p) => (p.id === state.activeProjectId ? mergedNext : p)),
        undoStack: current
          ? [...state.undoStack.slice(-(MAX_HISTORY_ENTRIES - 1)), cloneProject(current)]
          : state.undoStack,
        redoStack: state.redoStack.slice(0, -1),
      };
    }
    case 'CREATE_PROJECT':
    case 'SAVE_AS_PROJECT':
    case 'IMPORT_PROJECT': {
      return {
        ...state,
        projects: [action.project, ...state.projects],
        activeProjectId: action.project.id,
        undoStack: [],
        redoStack: [],
      };
    }
    case 'DUPLICATE_PROJECT': {
      return {
        ...state,
        projects: [action.project, ...state.projects],
      };
    }
    case 'RENAME_PROJECT': {
      const trimmed = action.newName.trim();
      if (!trimmed) return state;
      return {
        ...state,
        projects: state.projects.map((p) =>
          p.id === action.projectId
            ? { ...p, name: trimmed, updatedAt: new Date().toISOString() }
            : p
        ),
      };
    }
    case 'COMPLETE_SITE_CONFIG': {
      const applySiteConfig = (p: ProjectData): ProjectData => {
        const { ceilingM } = siteToMeters(action.site);
        const slabM = action.site.slabThicknessM ?? DEFAULT_SLAB_THICKNESS_M;
        const existingFloors = getProjectFloors(p);
        const hasBasement = existingFloors.some((f) => f.kind === 'basement');
        const hasTerrace = existingFloors.some((f) => f.kind === 'terrace');
        const bType = inferBuildingType(p);

        const extraCount = (hasBasement ? 1 : 0) + (hasTerrace ? 1 : 0);
        const mainStoreys = Math.max(1, action.site.floors - extraCount);
        const rebuiltFloors = buildDefaultFloorConfigs({
          buildingType:
            hasBasement || hasTerrace || action.site.floors > 3
              ? 'custom'
              : action.site.floors === 1
                ? 'single'
                : action.site.floors === 2
                  ? 'duplex'
                  : action.site.floors === 3
                    ? 'triplex'
                    : bType,
          ceilingHeightM: ceilingM,
          slabThicknessM: slabM,
          customStoreys: mainStoreys,
          includeBasement: hasBasement,
          includeTerrace: hasTerrace,
        });

        const rebuiltNums = new Set(rebuiltFloors.map((f) => f.floor));
        const preservedFloors = existingFloors.filter((ef) => {
          if (rebuiltNums.has(ef.floor)) return false;
          return (
            p.rooms.some((r) => (r.floor ?? 1) === ef.floor) ||
            p.points.some((pt) => (pt.floor ?? 1) === ef.floor) ||
            p.customWalls.some((w) => (w.floor ?? 1) === ef.floor)
          );
        });
        const mergedFloors = [...rebuiltFloors, ...preservedFloors].sort(
          (a, b) => a.elevationM - b.elevationM || a.floor - b.floor
        );

        const configuredProject: ProjectData = {
          ...p,
          buildingType:
            hasBasement || hasTerrace || mergedFloors.length > 3
              ? 'custom'
              : mergedFloors.length === 1
                ? 'single'
                : mergedFloors.length === 2
                  ? 'duplex'
                  : 'triplex',
          site: {
            ...action.site,
            slabThicknessM: slabM,
            floors: mergedFloors.length,
          },
          floorConfigs: mergedFloors,
          siteConfigured: true,
          syncStatus: p.cloudId || action.ownerUserId ? 'pending' : p.syncStatus,
          updatedAt: new Date().toISOString(),
        };

        if (p.siteConfigured === false) {
          const { nextPoints } = createDefaultDbAndEarthingPoints(configuredProject);
          configuredProject.points = nextPoints;
        }

        return configuredProject;
      };

      const targetExists = state.projects.some((p) => p.id === state.activeProjectId);
      if (!targetExists) {
        const starter = materializeFallbackProjectForEdit(
          action.fallbackProject ?? INITIAL_PROJECTS[0],
          action.ownerUserId
        );
        const configured = applySiteConfig(starter);
        return {
          ...state,
          projects: [configured, ...state.projects],
          activeProjectId: configured.id,
        };
      }

      return {
        ...state,
        projects: state.projects.map((p) =>
          p.id === state.activeProjectId ? applySiteConfig(p) : p
        ),
      };
    }
    case 'DELETE_PROJECT': {
      const target = state.projects.find((p) => p.id === action.projectId);
      const next = state.projects.filter((p) => p.id !== action.projectId);
      const deletingActive = action.projectId === state.activeProjectId;
      const nextDeleted = target
        ? [
            { ...target, deletedAt: action.deletedAt },
            ...state.deletedProjects.filter((d) => d.id !== target.id),
          ]
        : state.deletedProjects;
      return {
        ...state,
        projects: next,
        deletedProjects: nextDeleted,
        activeProjectId: deletingActive ? next[0]?.id ?? '' : state.activeProjectId,
        undoStack: deletingActive ? [] : state.undoStack,
        redoStack: deletingActive ? [] : state.redoStack,
      };
    }
    case 'RESTORE_PROJECT': {
      const found =
        action.restoredProject ?? state.deletedProjects.find((p) => p.id === action.projectId);
      if (!found) return state;
      const restored: ProjectData = {
        ...found,
        deletedAt: null,
        updatedAt: found.updatedAt || new Date().toISOString(),
      };
      return {
        ...state,
        projects: [restored, ...state.projects.filter((p) => p.id !== restored.id)],
        deletedProjects: state.deletedProjects.filter((p) => p.id !== action.projectId),
        activeProjectId: state.activeProjectId || restored.id,
      };
    }
    case 'PERMANENT_DELETE_PROJECT': {
      return {
        ...state,
        deletedProjects: state.deletedProjects.filter((p) => p.id !== action.projectId),
      };
    }
    case 'HYDRATE_CLOUD_PROJECTS': {
      const nextActive = action.activeProjects;
      const activeStillExists = nextActive.some((p) => p.id === state.activeProjectId);
      return {
        ...state,
        projects: nextActive,
        deletedProjects: action.deletedProjects,
        activeProjectId: activeStillExists ? state.activeProjectId : nextActive[0]?.id ?? '',
      };
    }
    case 'UPDATE_PROJECT_SYNC_META': {
      return {
        ...state,
        projects: state.projects.map((p) =>
          p.id === action.project.id
            ? mergeProjectSyncMeta(p, action.project, action.syncedContentHash)
            : p
        ),
      };
    }
    case 'MARK_PROJECT_CONFLICT': {
      return {
        ...state,
        projects: state.projects.map((p) =>
          p.id === action.projectId
            ? {
                ...p,
                cloudId: action.cloudId ?? p.cloudId,
                syncStatus: 'conflict',
              }
            : p
        ),
      };
    }
    case 'REPLACE_PROJECT_FROM_CLOUD': {
      const exists = state.projects.some((p) => p.id === action.project.id);
      return {
        ...state,
        projects: exists
          ? state.projects.map((p) => (p.id === action.project.id ? action.project : p))
          : [action.project, ...state.projects],
        deletedProjects: state.deletedProjects.filter((p) => p.id !== action.project.id),
      };
    }
    case 'APPLY_REMOTE_CHANGE': {
      if (action.change.kind === 'hard-delete') {
        const { cloudId, clientProjectId } = action.change;
        const match = (p: ProjectData) =>
          (cloudId && p.cloudId === cloudId) || (clientProjectId && p.id === clientProjectId);
        const nextActive = state.projects.filter((p) => !match(p));
        const nextDeleted = state.deletedProjects.filter((p) => !match(p));
        const activeRemoved = !nextActive.some((p) => p.id === state.activeProjectId);
        return {
          ...state,
          projects: nextActive,
          deletedProjects: nextDeleted,
          activeProjectId: activeRemoved ? nextActive[0]?.id ?? '' : state.activeProjectId,
        };
      }
      if (action.change.kind === 'soft-delete') {
        const remote = action.change.project;
        const nextActive = state.projects.filter(
          (p) => p.id !== remote.id && (!remote.cloudId || p.cloudId !== remote.cloudId)
        );
        const nextDeleted = [
          remote,
          ...state.deletedProjects.filter(
            (p) => p.id !== remote.id && (!remote.cloudId || p.cloudId !== remote.cloudId)
          ),
        ];
        const activeRemoved = !nextActive.some((p) => p.id === state.activeProjectId);
        return {
          ...state,
          projects: nextActive,
          deletedProjects: nextDeleted,
          activeProjectId: activeRemoved ? nextActive[0]?.id ?? '' : state.activeProjectId,
        };
      }
      // Remote upsert: never silently overwrite pending or conflicted local edits
      const remote = action.change.project;
      const existing = state.projects.find(
        (p) => p.id === remote.id || (remote.cloudId && p.cloudId === remote.cloudId)
      );
      if (
        existing &&
        (existing.syncStatus === 'pending' || existing.syncStatus === 'conflict')
      ) {
        return state;
      }
      if (
        existing &&
        existing.cloudVersion !== undefined &&
        remote.cloudVersion !== undefined &&
        remote.cloudVersion < existing.cloudVersion
      ) {
        return state;
      }
      const nextActive = existing
        ? state.projects.map((p) =>
            p.id === existing.id ? { ...remote, id: existing.id } : p
          )
        : [remote, ...state.projects];
      const nextDeleted = state.deletedProjects.filter(
        (p) => p.id !== remote.id && (!remote.cloudId || p.cloudId !== remote.cloudId)
      );
      return {
        ...state,
        projects: nextActive,
        deletedProjects: nextDeleted,
        activeProjectId: state.activeProjectId || nextActive[0]?.id || '',
      };
    }
    default:
      return state;
  }
}

export default function App() {
  const {
    isAuthenticated,
    user,
    authLoading,
    profileLoading,
    authError,
    authErrorKind,
    profile,
    profileError,
    profileErrorKind,
    isRecoveryMode,
    emailVerified,
  } = useAuth();

  const [workspace, dispatchWorkspace] = useReducer(
    workspaceReducer,
    undefined,
    createInitialWorkspaceState
  );
  const { projects, deletedProjects, activeProjectId, undoStack, redoStack } = workspace;
  const [route, setRoute] = useState<AppRoute>(() =>
    typeof window !== 'undefined'
      ? parseRouteFromLocation(
          window.location.pathname,
          window.location.search,
          window.location.hash
        )
      : 'login'
  );
  const [intendedRoute, setIntendedRoute] = useState<AppRoute | null>(null);
  const [routeNotice, setRouteNotice] = useState<string | null>(null);
  const [studioInitialView, setStudioInitialView] = useState<ViewMode>('3d');
  const [activeConflict, setActiveConflict] = useState<ProjectConflictInfo | null>(null);
  const [resolvingConflict, setResolvingConflict] = useState(false);
  const [cloudModalProject, setCloudModalProject] = useState<{
    projectId: string;
    tab: 'attachments' | 'versions';
  } | null>(null);

  const cloudUserId =
    isAuthenticated && user?.id && isApprovedUser(profile, user.id) ? user.id : null;
  const cloudEnabled = Boolean(cloudUserId && isSupabaseConfigured);

  const lastSyncedHashRef = useRef<Map<string, string>>(new Map());
  const autosaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cloudHydratedForUserRef = useRef<string | null>(null);
  const cacheOwnerReadyRef = useRef<string | null>(null);
  const inFlightSyncRef = useRef<Map<string, Promise<void>>>(new Map());
  const queuedSyncOptsRef = useRef<
    Map<string, { changeSummary?: string; createVersionSnapshot?: boolean }>
  >(new Map());
  const projectsRef = useRef<ProjectData[]>(projects);
  projectsRef.current = projects;
  const activeProjectIdRef = useRef<string>(activeProjectId);
  activeProjectIdRef.current = activeProjectId;

  const activeProject = useMemo(
    () => projects.find((p) => p.id === activeProjectId) ?? projects[0] ?? INITIAL_PROJECTS[0],
    [projects, activeProjectId]
  );

  // Save offline cache (per-user only after user cache/cloud is initialized; legacy localStorage when not using Supabase)
  useEffect(() => {
    if (cloudUserId && isSupabaseConfigured) {
      if (cacheOwnerReadyRef.current !== cloudUserId) return;
      saveUserCachedProjects(cloudUserId, projects);
      saveUserDeletedCachedProjects(cloudUserId, deletedProjects);
    } else if (!isSupabaseConfigured) {
      projectStorage.saveAll(projects);
    }
  }, [projects, deletedProjects, cloudUserId]);

  const syncSingleProjectToCloud = useCallback(
    async (
      projectToSync: ProjectData,
      opts?: { changeSummary?: string; createVersionSnapshot?: boolean }
    ) => {
      if (!cloudUserId || !isSupabaseConfigured) return;

      const projectId = projectToSync.id;
      const existingInFlight = inFlightSyncRef.current.get(projectId);
      if (existingInFlight) {
        // Coalesce overlapping saves for the same project to prevent self-conflicts
        const prevQueued = queuedSyncOptsRef.current.get(projectId);
        queuedSyncOptsRef.current.set(projectId, {
          changeSummary: opts?.changeSummary ?? prevQueued?.changeSummary,
          createVersionSnapshot: Boolean(
            opts?.createVersionSnapshot || prevQueued?.createVersionSnapshot
          ),
        });
        await existingInFlight;
        return;
      }

      const runSync = async () => {
        let currentCandidate: ProjectData | undefined = projectToSync;
        let currentOpts = opts;

        while (currentCandidate) {
          const hash = computeProjectContentHash(currentCandidate);
          const skipRedundant =
            !currentOpts?.createVersionSnapshot &&
            Boolean(currentCandidate.cloudId) &&
            lastSyncedHashRef.current.get(currentCandidate.id) === hash;

          if (!skipRedundant) {
            const res = await upsertCloudProject(cloudUserId, currentCandidate, {
              expectedVersion: currentCandidate.cloudVersion,
              changeSummary: currentOpts?.changeSummary,
              createVersionSnapshot: currentOpts?.createVersionSnapshot,
            });

            if (res.ok && res.project) {
              const syncedHash = computeProjectContentHash(res.project);
              lastSyncedHashRef.current.set(res.project.id, syncedHash);
              dispatchWorkspace({
                type: 'UPDATE_PROJECT_SYNC_META',
                project: res.project,
                syncedContentHash: syncedHash,
              });
            } else if (res.conflict) {
              dispatchWorkspace({
                type: 'MARK_PROJECT_CONFLICT',
                projectId: currentCandidate.id,
                cloudId: res.conflict.cloudId,
              });
              setActiveConflict(res.conflict);
              queuedSyncOptsRef.current.delete(projectId);
              break;
            } else if (res.project) {
              dispatchWorkspace({
                type: 'UPDATE_PROJECT_SYNC_META',
                project: res.project,
              });
            }
          }

          // Check if newer edits or an explicit manual Save arrived while this request was in flight
          const nextQueued = queuedSyncOptsRef.current.get(projectId);
          queuedSyncOptsRef.current.delete(projectId);
          if (!nextQueued) {
            break;
          }
          const latestLocal = projectsRef.current.find((p) => p.id === projectId);
          if (!latestLocal) {
            break;
          }
          currentCandidate = latestLocal;
          currentOpts = nextQueued;
        }
      };

      const promise = runSync().finally(() => {
        if (inFlightSyncRef.current.get(projectId) === promise) {
          inFlightSyncRef.current.delete(projectId);
        }
      });
      inFlightSyncRef.current.set(projectId, promise);
      await promise;
    },
    [cloudUserId]
  );

  const flushPendingProjectSave = useCallback(
    (projectId: string, changeSummary = 'Auto-save before switching project') => {
      if (!cloudEnabled || !cloudUserId) return;
      if (autosaveTimerRef.current) {
        clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
      const target = projectsRef.current.find((p) => p.id === projectId);
      if (!target || !hasUnsavedLocalChanges(target, lastSyncedHashRef.current)) {
        return;
      }
      void syncSingleProjectToCloud(target, { changeSummary });
    },
    [cloudEnabled, cloudUserId, syncSingleProjectToCloud]
  );

  const flushAllDirtyProjects = useCallback(
    async (changeSummary = 'Auto-save sync') => {
      if (!cloudEnabled || !cloudUserId) return;
      if (autosaveTimerRef.current) {
        clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
      const dirtyProjects = projectsRef.current.filter((p) =>
        hasUnsavedLocalChanges(p, lastSyncedHashRef.current)
      );
      if (dirtyProjects.length === 0) return;
      await Promise.all(
        dirtyProjects.map((p) => syncSingleProjectToCloud(p, { changeSummary }))
      );
    },
    [cloudEnabled, cloudUserId, syncSingleProjectToCloud]
  );

  // Automatic Cloud Hydration, Verified localStorage Migration, Queue Flush & Realtime Cross-Device Sync
  useEffect(() => {
    if (!cloudUserId || !isSupabaseConfigured) {
      cloudHydratedForUserRef.current = null;
      cacheOwnerReadyRef.current = null;
      return;
    }

    let cancelled = false;
    lastSyncedHashRef.current.clear();

    // 1. Immediately hydrate per-user offline cache for instant startup (before allowing cache writes)
    const cachedActive = loadUserCachedProjects(cloudUserId);
    const cachedDeleted = loadUserDeletedCachedProjects(cloudUserId);
    cacheOwnerReadyRef.current = cloudUserId;
    if (cachedActive.length > 0 || cachedDeleted.length > 0) {
      for (const p of cachedActive) {
        if (p.cloudId && p.syncStatus !== 'pending' && p.syncStatus !== 'offline') {
          lastSyncedHashRef.current.set(p.id, computeProjectContentHash(p));
        }
      }
      dispatchWorkspace({
        type: 'HYDRATE_CLOUD_PROJECTS',
        activeProjects: cachedActive,
        deletedProjects: cachedDeleted,
      });
    } else {
      dispatchWorkspace({
        type: 'HYDRATE_CLOUD_PROJECTS',
        activeProjects: [],
        deletedProjects: [],
      });
    }

    const applyMergedCloudList = async (
      cloudActive: ProjectData[],
      cloudDeleted: ProjectData[]
    ) => {
      const hydratedActive = await Promise.all(
        cloudActive.map((p) => hydrateProjectOverlayFromStorage(p))
      );
      if (cancelled) return;

      const merged = mergeHydratedCloudProjects(
        projectsRef.current,
        hydratedActive,
        cloudDeleted,
        lastSyncedHashRef.current
      );

      for (const p of merged.cleanSyncedProjects) {
        lastSyncedHashRef.current.set(p.id, computeProjectContentHash(p));
      }
      cloudHydratedForUserRef.current = cloudUserId;
      dispatchWorkspace({
        type: 'HYDRATE_CLOUD_PROJECTS',
        activeProjects: merged.activeProjects,
        deletedProjects: merged.deletedProjects,
      });
      if (merged.conflicts.length > 0) {
        setActiveConflict(merged.conflicts[0]);
      }
    };

    const runCloudBootstrap = async () => {
      // 2. Migrate any existing browser localStorage projects safely (verified before cleanup)
      const migration = await migrateLocalProjectsToSupabase(cloudUserId);
      if (!cancelled && migration.migratedCount > 0) {
        setRouteNotice(
          `Migrated ${migration.migratedCount} local project${migration.migratedCount === 1 ? '' : 's'} securely to Supabase cloud storage.`
        );
      }

      // 3. Flush any pending offline queue items (including edits safely queued before reload/close)
      const flushRes = await flushPendingSyncQueue(cloudUserId);
      if (!cancelled && flushRes.conflicts.length > 0) {
        setActiveConflict(flushRes.conflicts[0]);
      }

      // 4. Load authoritative projects from Supabase PostgreSQL & merge without clobbering dirty edits
      const listRes = await listCloudProjects(cloudUserId, { includeDeleted: true });
      if (cancelled) return;

      if (listRes.ok) {
        await applyMergedCloudList(listRes.activeProjects, listRes.deletedProjects);
      } else {
        cloudHydratedForUserRef.current = cloudUserId;
      }
    };

    void runCloudBootstrap();

    // 5. Subscribe to Supabase Realtime for instant cross-device sync (conflict-safe)
    const unsubscribeRealtime = subscribeToUserProjectsRealtime(cloudUserId, {
      onUpsert: (remoteProj) => {
        if (cancelled) return;
        void hydrateProjectOverlayFromStorage(remoteProj).then((ready) => {
          if (cancelled) return;
          const decision = reconcileRemoteUpsert(
            projectsRef.current,
            ready,
            lastSyncedHashRef.current
          );
          if (decision.action === 'ignore') return;
          if (decision.action === 'conflict') {
            dispatchWorkspace({
              type: 'MARK_PROJECT_CONFLICT',
              projectId: decision.conflict.clientProjectId,
              cloudId: decision.conflict.cloudId,
            });
            setActiveConflict(decision.conflict);
            return;
          }
          lastSyncedHashRef.current.set(
            decision.project.id,
            computeProjectContentHash(decision.project)
          );
          dispatchWorkspace({
            type: 'APPLY_REMOTE_CHANGE',
            change: { kind: 'upsert', project: decision.project },
          });
        });
      },
      onSoftDelete: (remoteProj) => {
        if (cancelled) return;
        dispatchWorkspace({
          type: 'APPLY_REMOTE_CHANGE',
          change: { kind: 'soft-delete', project: remoteProj },
        });
      },
      onHardDelete: (cloudId, clientProjectId) => {
        if (cancelled) return;
        dispatchWorkspace({
          type: 'APPLY_REMOTE_CHANGE',
          change: { kind: 'hard-delete', cloudId, clientProjectId },
        });
      },
    });

    // 6. Reconnect & tab-focus sync: flush local dirty edits & offline queue FIRST, then merge & hydrate overlays
    const handleReconnect = () => {
      if (cancelled) return;
      void (async () => {
        await flushAllDirtyProjects('Auto-save on reconnect');
        const flushed = await flushPendingSyncQueue(cloudUserId);
        if (!cancelled && flushed.conflicts.length > 0) {
          setActiveConflict(flushed.conflicts[0]);
        }
        const refreshed = await listCloudProjects(cloudUserId, { includeDeleted: true });
        if (!cancelled && refreshed.ok) {
          await applyMergedCloudList(refreshed.activeProjects, refreshed.deletedProjects);
        }
      })();
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        // Persist any unsaved debounced edits durably when tab goes background
        const dirty = projectsRef.current.filter((p) =>
          hasUnsavedLocalChanges(p, lastSyncedHashRef.current)
        );
        if (dirty.length > 0) {
          saveUserCachedProjects(cloudUserId, projectsRef.current);
          for (const p of dirty) {
            enqueuePendingSyncOp(cloudUserId, {
              kind: 'upsert',
              clientProjectId: p.id,
              cloudId: p.cloudId,
              expectedVersion: p.cloudVersion,
              projectSnapshot: { ...p, syncStatus: 'pending' },
              changeSummary: 'Auto-save before tab switch',
            });
          }
          void flushAllDirtyProjects('Auto-save before tab switch');
        }
      } else if (document.visibilityState === 'visible') {
        handleReconnect();
      }
    };

    // 7. Page close / reload safeguard: synchronously persist dirty projects into durable sync queue
    const persistPendingBeforeUnload = () => {
      if (autosaveTimerRef.current) {
        clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
      const dirty = projectsRef.current.filter((p) =>
        hasUnsavedLocalChanges(p, lastSyncedHashRef.current)
      );
      if (dirty.length === 0) return;

      saveUserCachedProjects(cloudUserId, projectsRef.current);
      for (const p of dirty) {
        enqueuePendingSyncOp(cloudUserId, {
          kind: 'upsert',
          clientProjectId: p.id,
          cloudId: p.cloudId,
          expectedVersion: p.cloudVersion,
          projectSnapshot: { ...p, syncStatus: 'pending' },
          changeSummary: 'Auto-saved before tab close',
        });
        // Best-effort immediate flush alongside durable queue replay on next load
        void syncSingleProjectToCloud(p, { changeSummary: 'Auto-saved before tab close' });
      }
    };

    window.addEventListener('online', handleReconnect);
    window.addEventListener('pagehide', persistPendingBeforeUnload);
    window.addEventListener('beforeunload', persistPendingBeforeUnload);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      cancelled = true;
      unsubscribeRealtime();
      window.removeEventListener('online', handleReconnect);
      window.removeEventListener('pagehide', persistPendingBeforeUnload);
      window.removeEventListener('beforeunload', persistPendingBeforeUnload);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [cloudUserId, flushAllDirtyProjects, syncSingleProjectToCloud]);

  // Debounced automatic cloud save for active project edits (1.5s)
  useEffect(() => {
    if (!cloudEnabled || cloudHydratedForUserRef.current !== cloudUserId) return;
    const current = projects.find((p) => p.id === activeProjectId);
    if (!current) return;
    if (!hasUnsavedLocalChanges(current, lastSyncedHashRef.current)) {
      return;
    }

    if (autosaveTimerRef.current) {
      clearTimeout(autosaveTimerRef.current);
    }
    const targetProjectId = current.id;
    autosaveTimerRef.current = setTimeout(() => {
      autosaveTimerRef.current = null;
      const latest = projectsRef.current.find((p) => p.id === targetProjectId);
      if (latest && hasUnsavedLocalChanges(latest, lastSyncedHashRef.current)) {
        void syncSingleProjectToCloud(latest, { changeSummary: 'Auto-save update' });
      }
    }, 1500);

    return () => {
      if (autosaveTimerRef.current) {
        clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
    };
  }, [projects, activeProjectId, cloudEnabled, cloudUserId, syncSingleProjectToCloud]);

  const navigateRoute = useCallback((target: AppRoute, replace = false) => {
    setRoute(target);
    syncBrowserPath(target, replace);
    window.scrollTo({ top: 0, behavior: 'instant' });
  }, []);

  useEffect(() => {
    const onPopState = () => {
      const next = parseRouteFromLocation(
        window.location.pathname,
        window.location.search,
        window.location.hash
      );
      setRoute(next);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    if (isRecoveryMode && route !== 'reset-password') {
      navigateRoute('reset-password', true);
    }
  }, [isRecoveryMode, route, navigateRoute]);

  const isAuthBusy = authLoading || profileLoading;

  useEffect(() => {
    if (isAuthBusy || isRecoveryMode || !emailVerified) return;
    if (
      !isAuthenticated &&
      (route === 'login' || route === 'register' || route === 'forgot-password')
    ) {
      navigateRoute('pending-approval', true);
    }
  }, [isAuthBusy, isRecoveryMode, emailVerified, isAuthenticated, route, navigateRoute]);

  const accessDecision = useMemo(
    () =>
      evaluateRouteAccess(route, {
        isAuthenticated,
        isLoading: isAuthBusy,
        authUserId: user?.id ?? null,
        profile,
        profileError,
        isRecoveryMode,
        emailVerified,
      }),
    [
      route,
      isAuthenticated,
      isAuthBusy,
      user?.id,
      profile,
      profileError,
      isRecoveryMode,
      emailVerified,
    ]
  );

  useEffect(() => {
    if (isAuthBusy) return;
    if (!accessDecision.allowed && accessDecision.redirectTo) {
      if (accessDecision.reason === 'unauthenticated') {
        if (route === 'home') {
          setIntendedRoute('home');
        } else if (
          route === 'studio' ||
          route === 'summary' ||
          route === 'employee-dashboard' ||
          route === 'admin'
        ) {
          setIntendedRoute(route);
          setRouteNotice(
            route === 'admin'
              ? 'Sign in with an approved administrator account to access the Admin Dashboard.'
              : 'Sign in with an approved Blue Space account to access protected design tools.'
          );
        }
      } else if (accessDecision.reason === 'unauthorized-admin') {
        setRouteNotice(
          'Access denied: Administrator privileges are required to view the Admin Dashboard.'
        );
      }
      navigateRoute(accessDecision.redirectTo, true);
    }
  }, [isAuthBusy, accessDecision, route, navigateRoute]);

  const handleNavigate = useCallback(
    (target: ScreenId, initialView?: ViewMode) => {
      if (initialView) setStudioInitialView(initialView);
      navigateRoute(target);
    },
    [navigateRoute]
  );

  const handleOpenProject = useCallback(
    (projectId: string, target: ScreenId, initialView?: ViewMode) => {
      if (activeProjectIdRef.current && activeProjectIdRef.current !== projectId) {
        flushPendingProjectSave(activeProjectIdRef.current, 'Auto-save before opening another project');
      }
      dispatchWorkspace({ type: 'SWITCH_PROJECT', projectId });
      if (initialView) setStudioInitialView(initialView);
      navigateRoute(target);
    },
    [navigateRoute, flushPendingProjectSave]
  );

  const handleSwitchProject = useCallback(
    (projectId: string) => {
      if (activeProjectIdRef.current && activeProjectIdRef.current !== projectId) {
        flushPendingProjectSave(activeProjectIdRef.current, 'Auto-save before switching project');
      }
      dispatchWorkspace({ type: 'SWITCH_PROJECT', projectId });
    },
    [flushPendingProjectSave]
  );

  const handleUpdateProject = useCallback(
    (updater: (prev: ProjectData) => ProjectData, recordHistory = true) => {
      dispatchWorkspace({
        type: 'UPDATE_PROJECT',
        updater,
        recordHistory,
        fallbackProject: activeProject,
        ownerUserId: cloudUserId,
      });
    },
    [activeProject, cloudUserId]
  );

  const handleRecordSnapshot = useCallback(() => {
    dispatchWorkspace({ type: 'RECORD_SNAPSHOT' });
  }, []);

  const handleUndo = useCallback(() => {
    dispatchWorkspace({ type: 'UNDO' });
  }, []);

  const handleRedo = useCallback(() => {
    dispatchWorkspace({ type: 'REDO' });
  }, []);

  const handleSaveProject = useCallback(() => {
    if (autosaveTimerRef.current) {
      clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    if (cloudUserId && isSupabaseConfigured) {
      saveUserCachedProjects(cloudUserId, projectsRef.current);
      const current = projectsRef.current.find((p) => p.id === activeProjectIdRef.current);
      if (current) {
        void syncSingleProjectToCloud(current, {
          changeSummary: 'Manual save snapshot',
          createVersionSnapshot: true,
        });
      }
    } else {
      projectStorage.saveAll(projectsRef.current);
    }
  }, [cloudUserId, syncSingleProjectToCloud]);

  const handleCreateProject = useCallback(
    (input: ProjectCreationInput) => {
      if (!isAuthenticated || !isApprovedUser(profile, user?.id ?? null)) {
        setIntendedRoute('studio');
        setRouteNotice(
          'Sign in with an approved Blue Space account to create a new space in Design Studio.'
        );
        navigateRoute(
          isAuthenticated
            ? evaluateRouteAccess('studio', {
                isAuthenticated,
                isLoading: false,
                authUserId: user?.id ?? null,
                profile,
              }).redirectTo ?? 'login'
            : 'login'
        );
        return;
      }

      const uid = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const id = `proj-${uid}`;
      const isFeet = input.units === 'ft';
      const defaultCeilingM = isFeet ? 10 * 0.3048 : 3.0;
      const buildingType = input.buildingType ?? 'single';
      const initialFloors = buildDefaultFloorConfigs({
        buildingType,
        ceilingHeightM: defaultCeilingM,
        slabThicknessM: DEFAULT_SLAB_THICKNESS_M,
        customStoreys: input.customStoreys,
        includeBasement: input.includeBasement,
        includeTerrace: input.includeTerrace,
      });

      const newProject: ProjectData = {
        id,
        refCode: `N3D-2026-${String(projects.length + 1).padStart(3, '0')}`,
        name: input.name,
        projectType: input.projectType,
        buildingType,
        status: 'Active',
        description:
          input.description ||
          `${input.projectType} ${buildingType} architectural floor plan workspace.`,
        siteConfigured: false,
        site: {
          length: isFeet ? 40 : 12,
          width: isFeet ? 30 : 10,
          ceilingHeight: isFeet ? 10 : 3,
          wallThickness: isFeet ? 0.5 : 0.15,
          slabThicknessM: DEFAULT_SLAB_THICKNESS_M,
          units: input.units,
          floors: initialFloors.length,
        },
        floorConfigs: initialFloors,
        rooms: [],
        customWalls: [],
        openings: [],
        dimensions: [],
        furniture: [],
        staircases: [],
        points: [],
        wires: [],
        wiringConfig: createDefaultWiringConfig('IS-732'),
        ownerUserId: user?.id ?? undefined,
        updatedAt: new Date().toISOString(),
      };

      if (activeProjectIdRef.current) {
        flushPendingProjectSave(activeProjectIdRef.current, 'Auto-save before creating new project');
      }
      dispatchWorkspace({ type: 'CREATE_PROJECT', project: newProject });
      void syncSingleProjectToCloud(newProject, {
        changeSummary: 'Created new project',
        createVersionSnapshot: true,
      });
      setStudioInitialView('2d');
      navigateRoute('studio');
    },
    [
      projects.length,
      isAuthenticated,
      user?.id,
      profile,
      navigateRoute,
      syncSingleProjectToCloud,
      flushPendingProjectSave,
    ]
  );

  const handleCompleteSiteConfig = useCallback(
    (site: SiteConfig) => {
      dispatchWorkspace({
        type: 'COMPLETE_SITE_CONFIG',
        site,
        fallbackProject: activeProject,
        ownerUserId: cloudUserId,
      });
      setStudioInitialView('2d');
    },
    [activeProject, cloudUserId]
  );

  const handleSaveAsProject = useCallback(
    (newName: string) => {
      const source = projects.find((p) => p.id === activeProjectId);
      if (!source) return;
      flushPendingProjectSave(source.id, 'Auto-save before Save As copy');
      const id = `proj-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const cloned: ProjectData = {
        ...stripTransientCloudFields(cloneProject(source)),
        id,
        refCode: `N3D-2026-${String(projects.length + 1).padStart(3, '0')}`,
        name: newName,
        status: 'Saved',
        ownerUserId: cloudUserId ?? undefined,
        updatedAt: new Date().toISOString(),
      };
      dispatchWorkspace({ type: 'SAVE_AS_PROJECT', project: cloned });
      void syncSingleProjectToCloud(cloned, {
        changeSummary: `Saved copy from "${source.name}"`,
        createVersionSnapshot: true,
      });
    },
    [projects, activeProjectId, cloudUserId, syncSingleProjectToCloud, flushPendingProjectSave]
  );

  const handleRenameProject = useCallback(
    (projectId: string, newName: string) => {
      const trimmed = newName.trim();
      if (!trimmed) return;
      const target = projects.find((p) => p.id === projectId);
      if (!target) return;
      dispatchWorkspace({ type: 'RENAME_PROJECT', projectId, newName: trimmed });
      if (cloudUserId && isSupabaseConfigured) {
        void renameCloudProject(cloudUserId, target, trimmed).then((res) => {
          if (res.ok && res.project) {
            const syncedHash = computeProjectContentHash(res.project);
            lastSyncedHashRef.current.set(res.project.id, syncedHash);
            dispatchWorkspace({
              type: 'UPDATE_PROJECT_SYNC_META',
              project: res.project,
              syncedContentHash: syncedHash,
            });
          } else if (res.conflict) {
            dispatchWorkspace({
              type: 'MARK_PROJECT_CONFLICT',
              projectId: target.id,
              cloudId: res.conflict.cloudId,
            });
            setActiveConflict(res.conflict);
          }
        });
      }
    },
    [projects, cloudUserId]
  );

  const handleDuplicateProject = useCallback(
    (projectId: string) => {
      const source = projects.find((p) => p.id === projectId);
      if (!source) return;
      const copyName = `${source.name} (Copy)`;
      const id = `proj-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const refCode = `N3D-2026-${String(projects.length + 1).padStart(3, '0')}`;
      const duplicated: ProjectData = {
        ...stripTransientCloudFields(cloneProject(source)),
        id,
        refCode,
        name: copyName,
        status: 'Saved',
        ownerUserId: cloudUserId ?? undefined,
        syncStatus: cloudUserId ? 'pending' : undefined,
        updatedAt: new Date().toISOString(),
      };
      dispatchWorkspace({ type: 'DUPLICATE_PROJECT', project: duplicated });
      if (cloudUserId && isSupabaseConfigured) {
        void duplicateCloudProject(cloudUserId, source, copyName, {
          clientProjectId: id,
          refCode,
        }).then((res) => {
          if (res.ok && res.project) {
            const syncedHash = computeProjectContentHash(res.project);
            lastSyncedHashRef.current.set(res.project.id, syncedHash);
            dispatchWorkspace({
              type: 'UPDATE_PROJECT_SYNC_META',
              project: res.project,
              syncedContentHash: syncedHash,
            });
          }
        });
      }
    },
    [projects, cloudUserId]
  );

  const handleImportProject = useCallback(
    (rawJson: string): { ok: boolean; error?: string } => {
      if (!isAuthenticated || !isApprovedUser(profile, user?.id ?? null)) {
        setIntendedRoute('studio');
        setRouteNotice('Sign in with an approved account to import projects into Design Studio.');
        navigateRoute(
          isAuthenticated
            ? evaluateRouteAccess('studio', {
                isAuthenticated,
                isLoading: false,
                authUserId: user?.id ?? null,
                profile,
              }).redirectTo ?? 'login'
            : 'login'
        );
        return { ok: false, error: 'Approved employee sign-in is required to import projects.' };
      }

      try {
        const imported = projectStorage.parseImportedJson(rawJson);
        if (!imported) {
          return {
            ok: false,
            error: 'Invalid Blue Space project JSON file.',
          };
        }
        const collides = projects.some((p) => p.id === imported.id);
        const ready: ProjectData = {
          ...stripTransientCloudFields(imported),
          id: collides ? `proj-imp-${Date.now()}` : imported.id,
          ownerUserId: user?.id ?? undefined,
          updatedAt: new Date().toISOString(),
        };

        if (activeProjectIdRef.current) {
          flushPendingProjectSave(activeProjectIdRef.current, 'Auto-save before importing project');
        }
        dispatchWorkspace({ type: 'IMPORT_PROJECT', project: ready });
        void syncSingleProjectToCloud(ready, {
          changeSummary: 'Imported project file',
          createVersionSnapshot: true,
        });
        setStudioInitialView('2d');
        navigateRoute('studio');
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'Invalid project JSON file.',
        };
      }
    },
    [
      projects,
      isAuthenticated,
      user?.id,
      profile,
      navigateRoute,
      syncSingleProjectToCloud,
      flushPendingProjectSave,
    ]
  );

  const handleDeleteProject = useCallback(
    (projectId: string) => {
      const target = projects.find((p) => p.id === projectId);
      const deletedAt = new Date().toISOString();
      dispatchWorkspace({ type: 'DELETE_PROJECT', projectId, deletedAt });
      if (target && cloudUserId && isSupabaseConfigured) {
        void softDeleteCloudProject(cloudUserId, target);
      }
    },
    [projects, cloudUserId]
  );

  const handleRestoreProject = useCallback(
    (projectId: string) => {
      const target = deletedProjects.find((p) => p.id === projectId);
      if (!target) return;
      dispatchWorkspace({ type: 'RESTORE_PROJECT', projectId });
      if (cloudUserId && isSupabaseConfigured) {
        void restoreCloudProject(cloudUserId, target).then(async (res) => {
          if (res.ok && res.project) {
            const hydrated = await hydrateProjectOverlayFromStorage(res.project);
            const syncedHash = computeProjectContentHash(hydrated);
            lastSyncedHashRef.current.set(hydrated.id, syncedHash);
            dispatchWorkspace({ type: 'REPLACE_PROJECT_FROM_CLOUD', project: hydrated });
          }
        });
      }
    },
    [deletedProjects, cloudUserId]
  );

  const handlePermanentlyDeleteProject = useCallback(
    (projectId: string) => {
      const target = deletedProjects.find((p) => p.id === projectId);
      dispatchWorkspace({ type: 'PERMANENT_DELETE_PROJECT', projectId });
      if (target && cloudUserId && isSupabaseConfigured) {
        void permanentlyDeleteCloudProject(cloudUserId, target);
      }
    },
    [deletedProjects, cloudUserId]
  );

  const handleResolveConflict = useCallback(
    async (strategy: 'use-cloud' | 'keep-local' | 'keep-both') => {
      if (!activeConflict || !cloudUserId) return;
      setResolvingConflict(true);
      try {
        const res = await resolveProjectConflict(cloudUserId, activeConflict, strategy);
        if (res.ok) {
          const hydratedResolved = await Promise.all(
            res.resolvedProjects.map((p) => hydrateProjectOverlayFromStorage(p))
          );
          for (const resolvedProj of hydratedResolved) {
            lastSyncedHashRef.current.set(
              resolvedProj.id,
              computeProjectContentHash(resolvedProj)
            );
            dispatchWorkspace({ type: 'REPLACE_PROJECT_FROM_CLOUD', project: resolvedProj });
          }
          setActiveConflict(null);
        }
      } finally {
        setResolvingConflict(false);
      }
    },
    [activeConflict, cloudUserId]
  );

  const openCloudModal = useCallback((projectId: string, tab: 'attachments' | 'versions' = 'attachments') => {
    setCloudModalProject({ projectId, tab });
  }, []);

  const cloudModalTargetProject = useMemo(() => {
    if (!cloudModalProject) return null;
    return projects.find((p) => p.id === cloudModalProject.projectId) ?? null;
  }, [cloudModalProject, projects]);

  const isPublicRoute =
    route === 'login' ||
    route === 'register' ||
    route === 'forgot-password' ||
    route === 'reset-password';

  if (!isAuthBusy && !isPublicRoute && !isRecoveryMode && authError) {
    return (
      <RouteNavigationProvider
        activeRoute={route}
        navigateRoute={(target) => navigateRoute(target)}
      >
        <ProfileLoadErrorPage
          error={authError}
          errorKind={authErrorKind}
          onNavigateRoute={(r) => navigateRoute(r)}
          onRetry={() => {
            window.location.reload();
          }}
        />
      </RouteNavigationProvider>
    );
  }

  if (!isAuthBusy && isAuthenticated && !isRecoveryMode && !profile && profileError) {
    return (
      <RouteNavigationProvider
        activeRoute={route}
        navigateRoute={(target) => navigateRoute(target)}
      >
        <ProfileLoadErrorPage
          error={profileError}
          errorKind={profileErrorKind}
          onNavigateRoute={(r) => navigateRoute(r)}
        />
      </RouteNavigationProvider>
    );
  }

  if ((isAuthBusy && !isPublicRoute) || (!isAuthBusy && !accessDecision.allowed)) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-surface text-on-surface gap-gutter-md p-gutter-xl">
        <span className="material-symbols-outlined text-primary text-[32px] animate-spin" aria-hidden="true">
          progress_activity
        </span>
        <p className="font-mono text-mono-md text-on-surface-variant">
          {isAuthBusy ? 'Verifying session and employee permissions...' : 'Redirecting...'}
        </p>
      </div>
    );
  }

  let content: React.ReactNode;

  if (route === 'login') {
    content = (
      <LoginPage
        onNavigateRoute={(r) => {
          setIntendedRoute(null);
          navigateRoute(r);
        }}
        intendedRoute={intendedRoute}
        notice={routeNotice}
        onClearNotice={() => setRouteNotice(null)}
      />
    );
  } else if (route === 'register') {
    content = <RegisterPage onNavigateRoute={(r) => navigateRoute(r)} />;
  } else if (route === 'forgot-password') {
    content = <ForgotPasswordPage onNavigateRoute={(r) => navigateRoute(r)} />;
  } else if (route === 'reset-password') {
    content = (
      <ResetPasswordPage
        onNavigateRoute={(r) => navigateRoute(r)}
        onResetSuccess={() =>
          setRouteNotice('Password updated successfully. Sign in with your new password.')
        }
      />
    );
  } else if (
    route === 'pending-approval' ||
    route === 'account-rejected' ||
    route === 'account-suspended' ||
    route === 'profile-missing'
  ) {
    content = <AccountStatusPage variant={route} onNavigateRoute={(r) => navigateRoute(r)} />;
  } else if (route === 'admin') {
    content = (
      <AdminRouteGuard
        onNavigateRoute={(r) => navigateRoute(r)}
        onUnauthorized={(redirectTo, noticeMsg) => {
          if (redirectTo === 'login') {
            setIntendedRoute('admin');
          }
          if (noticeMsg) {
            setRouteNotice(noticeMsg);
          }
          navigateRoute(redirectTo, true);
        }}
      >
        <AdminDashboardPage
          onNavigate={handleNavigate}
          onNavigateRoute={(r) => navigateRoute(r)}
        />
      </AdminRouteGuard>
    );
  } else if (route === 'employee-dashboard') {
    content = (
      <EmployeeDashboardPage
        projects={projects}
        deletedProjects={deletedProjects}
        activeProjectId={activeProject.id}
        notice={routeNotice}
        onClearNotice={() => setRouteNotice(null)}
        onNavigate={handleNavigate}
        onNavigateRoute={(r) => navigateRoute(r)}
        onOpenProject={handleOpenProject}
        onCreateProject={handleCreateProject}
        onRenameProject={handleRenameProject}
        onDuplicateProject={handleDuplicateProject}
        onDeleteProject={handleDeleteProject}
        onRestoreProject={handleRestoreProject}
        onPermanentlyDeleteProject={handlePermanentlyDeleteProject}
        onOpenCloudFiles={(pid) => openCloudModal(pid, 'attachments')}
        onAiDrawingImport={(importedProject) => {
          handleImportProject(projectStorage.exportNativeBluespace(importedProject));
        }}
      />
    );
  } else if (route === 'studio') {
    content = (
      <DesignStudioPage
        key={`${activeProject.id}-${activeProject.siteConfigured ? 'ready' : 'setup'}`}
        projects={projects.length > 0 ? projects : [activeProject]}
        project={activeProject}
        initialViewMode={studioInitialView}
        canUndo={undoStack.length > 0}
        canRedo={redoStack.length > 0}
        onNavigate={(s) => handleNavigate(s)}
        onSwitchProject={handleSwitchProject}
        onUpdateProject={handleUpdateProject}
        onRecordSnapshot={handleRecordSnapshot}
        onCompleteSiteConfig={handleCompleteSiteConfig}
        onSaveAsProject={handleSaveAsProject}
        onImportProject={handleImportProject}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onSaveProject={handleSaveProject}
        onOpenCloudFiles={() => openCloudModal(activeProject.id, 'attachments')}
        onOpenVersionHistory={() => openCloudModal(activeProject.id, 'versions')}
      />
    );
  } else if (route === 'summary') {
    content = (
      <ProjectSummaryPage
        project={activeProject}
        onNavigate={(s) => handleNavigate(s)}
        onSaveProject={handleSaveProject}
        onUpdateProject={handleUpdateProject}
      />
    );
  } else {
    content = (
      <HomePage
        projects={projects}
        deletedProjects={deletedProjects}
        activeProjectId={activeProject.id}
        onNavigate={handleNavigate}
        onOpenProject={handleOpenProject}
        onCreateProject={handleCreateProject}
        onImportProject={handleImportProject}
        onRenameProject={handleRenameProject}
        onDuplicateProject={handleDuplicateProject}
        onDeleteProject={handleDeleteProject}
        onRestoreProject={handleRestoreProject}
        onPermanentlyDeleteProject={handlePermanentlyDeleteProject}
        onOpenCloudFiles={(pid) => openCloudModal(pid, 'attachments')}
      />
    );
  }

  return (
    <RouteNavigationProvider
      activeRoute={route}
      navigateRoute={(target) => navigateRoute(target)}
    >
      {content}
      {cloudModalTargetProject && (
        <ProjectCloudDrawerModal
          isOpen={Boolean(cloudModalProject)}
          project={cloudModalTargetProject}
          userId={cloudUserId}
          initialTab={cloudModalProject?.tab ?? 'attachments'}
          onClose={() => setCloudModalProject(null)}
          onVersionRestored={(restoredProj) => {
            void hydrateProjectOverlayFromStorage(restoredProj).then((hydrated) => {
              lastSyncedHashRef.current.set(
                hydrated.id,
                computeProjectContentHash(hydrated)
              );
              dispatchWorkspace({ type: 'REPLACE_PROJECT_FROM_CLOUD', project: hydrated });
            });
          }}
        />
      )}
      <ProjectConflictModal
        conflict={activeConflict}
        resolving={resolvingConflict}
        onResolve={(strategy) => void handleResolveConflict(strategy)}
        onDismiss={() => setActiveConflict(null)}
      />
    </RouteNavigationProvider>
  );
}
