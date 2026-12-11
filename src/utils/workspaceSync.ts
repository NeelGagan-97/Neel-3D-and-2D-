import {
  computeProjectContentHash,
  stripTransientCloudFields,
} from '../services/cloudProjectStorage';
import { ProjectConflictInfo, ProjectData } from '../types/design';
import { cloneProject } from './studioEditor';

/**
 * Returns true if the project has local edits that have not yet been confirmed
 * as synced to Supabase (either explicitly marked pending/offline, newly created
 * without a cloudId, or whose current content hash differs from lastSyncedHashes).
 */
export function hasUnsavedLocalChanges(
  project: ProjectData,
  lastSyncedHashes: ReadonlyMap<string, string>
): boolean {
  const currentHash = computeProjectContentHash(project);
  const syncedHash = lastSyncedHashes.get(project.id);

  if (project.syncStatus === 'pending' || project.syncStatus === 'offline') {
    return syncedHash === undefined || currentHash !== syncedHash;
  }

  if (!project.cloudId) {
    return syncedHash === undefined || currentHash !== syncedHash;
  }

  if (syncedHash !== undefined && currentHash !== syncedHash) {
    return true;
  }

  return false;
}

export function buildProjectConflictInfo(
  localProject: ProjectData,
  remoteProject: ProjectData
): ProjectConflictInfo {
  const cloudId = remoteProject.cloudId || localProject.cloudId || remoteProject.id;
  return {
    clientProjectId: localProject.id,
    cloudId,
    projectName: localProject.name || remoteProject.name,
    localVersion: localProject.cloudVersion ?? 1,
    remoteVersion: remoteProject.cloudVersion ?? (localProject.cloudVersion ?? 1) + 1,
    localUpdatedAt: localProject.updatedAt,
    remoteUpdatedAt: remoteProject.updatedAt,
    localProject: { ...localProject, cloudId, syncStatus: 'conflict' },
    remoteProject: { ...remoteProject, id: localProject.id },
  };
}

export type ReconcileRemoteUpsertResult =
  | { action: 'apply'; project: ProjectData }
  | { action: 'ignore' }
  | { action: 'conflict'; conflict: ProjectConflictInfo };

/**
 * Decides how to apply an incoming Realtime upsert without silently overwriting
 * pending local edits.
 */
export function reconcileRemoteUpsert(
  localProjects: readonly ProjectData[],
  remoteProject: ProjectData,
  lastSyncedHashes: ReadonlyMap<string, string>
): ReconcileRemoteUpsertResult {
  const existing = localProjects.find(
    (p) => p.id === remoteProject.id || (Boolean(remoteProject.cloudId) && p.cloudId === remoteProject.cloudId)
  );

  if (!existing) {
    return { action: 'apply', project: remoteProject };
  }

  const localHash = computeProjectContentHash(existing);
  const remoteHash = computeProjectContentHash(remoteProject);
  const localVersion = existing.cloudVersion ?? 0;
  const remoteVersion = remoteProject.cloudVersion ?? 0;

  // Never regress to an older cloud version
  if (localVersion > 0 && remoteVersion > 0 && remoteVersion < localVersion) {
    return { action: 'ignore' };
  }

  const localDirty = hasUnsavedLocalChanges(existing, lastSyncedHashes);
  if (localDirty && localHash !== remoteHash) {
    if (remoteVersion > localVersion) {
      return {
        action: 'conflict',
        conflict: buildProjectConflictInfo(existing, remoteProject),
      };
    }
    // Same or older version echo while user has newer unsaved local edits: keep local edits
    return { action: 'ignore' };
  }

  return {
    action: 'apply',
    project: { ...remoteProject, id: existing.id },
  };
}

export interface MergedCloudHydrationResult {
  activeProjects: ProjectData[];
  deletedProjects: ProjectData[];
  /** Clean projects accepted from cloud whose hashes should be recorded in lastSyncedHashes */
  cleanSyncedProjects: ProjectData[];
  /** Conflicts where cloud advanced while local edits were still unsaved */
  conflicts: ProjectConflictInfo[];
}

/**
 * Safely merges authoritative cloud projects with current local workspace state
 * during bootstrap, reconnect, or tab-visibility refresh. Any project with unsaved
 * local changes is preserved instead of being silently overwritten.
 */
export function mergeHydratedCloudProjects(
  localActive: readonly ProjectData[],
  cloudActive: readonly ProjectData[],
  cloudDeleted: readonly ProjectData[],
  lastSyncedHashes: ReadonlyMap<string, string>
): MergedCloudHydrationResult {
  const conflicts: ProjectConflictInfo[] = [];
  const cleanSyncedProjects: ProjectData[] = [];
  const matchedLocalIds = new Set<string>();
  const deletedCloudIds = new Set(cloudDeleted.map((d) => d.cloudId).filter(Boolean));
  const deletedClientIds = new Set(cloudDeleted.map((d) => d.id));

  const mergedActive: ProjectData[] = cloudActive.map((remote) => {
    const localMatch = localActive.find(
      (p) => p.id === remote.id || (Boolean(remote.cloudId) && p.cloudId === remote.cloudId)
    );

    if (!localMatch) {
      cleanSyncedProjects.push(remote);
      return remote;
    }

    matchedLocalIds.add(localMatch.id);
    const localDirty = hasUnsavedLocalChanges(localMatch, lastSyncedHashes);
    const localHash = computeProjectContentHash(localMatch);
    const remoteHash = computeProjectContentHash(remote);

    if (!localDirty || localHash === remoteHash) {
      const aligned = { ...remote, id: localMatch.id };
      cleanSyncedProjects.push(aligned);
      return aligned;
    }

    // Local project has unsaved changes that differ from cloud
    const localVer = localMatch.cloudVersion ?? 0;
    const remoteVer = remote.cloudVersion ?? 0;
    if (remoteVer > localVer) {
      const conflict = buildProjectConflictInfo(localMatch, remote);
      conflicts.push(conflict);
      return {
        ...localMatch,
        cloudId: remote.cloudId ?? localMatch.cloudId,
        syncStatus: 'conflict',
      };
    }

    return {
      ...localMatch,
      cloudId: remote.cloudId ?? localMatch.cloudId,
      syncStatus: 'pending',
    };
  });

  // Retain newly-created unsaved local projects that have not yet reached Supabase
  for (const localProj of localActive) {
    if (matchedLocalIds.has(localProj.id)) continue;
    const isSoftDeletedInCloud =
      deletedClientIds.has(localProj.id) ||
      (Boolean(localProj.cloudId) && deletedCloudIds.has(localProj.cloudId));
    if (isSoftDeletedInCloud) continue;

    if (!localProj.cloudId && hasUnsavedLocalChanges(localProj, lastSyncedHashes)) {
      mergedActive.unshift(localProj);
    }
  }

  return {
    activeProjects: mergedActive,
    deletedProjects: [...cloudDeleted],
    cleanSyncedProjects,
    conflicts,
  };
}

/**
 * Merges confirmed cloud sync metadata back into the live local project without
 * clobbering newer edits made while the async save was in flight.
 */
export function mergeProjectSyncMeta(
  localProject: ProjectData,
  syncedProject: ProjectData,
  syncedContentHash?: string
): ProjectData {
  const currentHash = computeProjectContentHash(localProject);
  const targetHash = syncedContentHash ?? computeProjectContentHash(syncedProject);
  const hasNewerLocalEdits =
    syncedProject.syncStatus === 'synced' && currentHash !== targetHash;

  // Preserve offloaded Storage path metadata if upsertCloudProject just offloaded a heavy overlay
  const syncedOverlay = syncedProject.aiDrawingImport?.referenceOverlay;
  const localOverlay = localProject.aiDrawingImport?.referenceOverlay;
  const nextAiDrawingImport =
    syncedOverlay?.storagePath && localOverlay && !localOverlay.storagePath
      ? {
          ...localProject.aiDrawingImport!,
          referenceOverlay: {
            ...localOverlay,
            storageBucket: syncedOverlay.storageBucket ?? localOverlay.storageBucket,
            storagePath: syncedOverlay.storagePath,
          },
        }
      : localProject.aiDrawingImport;

  return {
    ...localProject,
    aiDrawingImport: nextAiDrawingImport,
    cloudId: syncedProject.cloudId ?? localProject.cloudId,
    ownerUserId: syncedProject.ownerUserId ?? localProject.ownerUserId,
    cloudVersion: syncedProject.cloudVersion ?? localProject.cloudVersion,
    lastSyncedAt: syncedProject.lastSyncedAt ?? localProject.lastSyncedAt,
    syncStatus: hasNewerLocalEdits
      ? 'pending'
      : (syncedProject.syncStatus ?? localProject.syncStatus),
  };
}

/**
 * Materializes a fresh, uniquely-identified, user-owned project when a user starts
 * editing in an empty workspace so UPDATE_PROJECT / COMPLETE_SITE_CONFIG never
 * silently drop edits against a read-only starter fallback.
 */
export function materializeFallbackProjectForEdit(
  fallbackTemplate: ProjectData,
  ownerUserId?: string | null
): ProjectData {
  const uniqueSuffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const cloned = stripTransientCloudFields(cloneProject(fallbackTemplate));
  return {
    ...cloned,
    id: `proj-${uniqueSuffix}`,
    refCode: `N3D-2026-001`,
    status: 'Active',
    ownerUserId: ownerUserId ?? undefined,
    syncStatus: ownerUserId ? 'pending' : undefined,
    updatedAt: new Date().toISOString(),
  };
}
