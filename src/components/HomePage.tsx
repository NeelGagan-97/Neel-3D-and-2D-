import React, { useEffect, useMemo, useRef, useState } from 'react';
import { computeProjectMetrics } from '../data/presets';
import type { ProjectOwnerSummary } from '../services/cloudProjectStorage';
import { ParsedImportPreview, projectStorage } from '../services/projectStorage';
import { ProjectData, ScreenId, ViewMode } from '../types/design';
import { downloadProjectJson } from '../utils/exporters';
import { DrawingInstructionsModal } from './DrawingInstructionsModal';
import { FloorPlan2D } from './FloorPlan2D';
import { ImportProjectPreviewModal } from './ImportProjectPreviewModal';
import { Navbar } from './Navbar';
import { ProjectCreationInput, ProjectCreationModal } from './ProjectCreationModal';
import { AiDrawingImporterModal } from './aiDrawing/AiDrawingImporterModal';

interface HomePageProps {
  projects: ProjectData[];
  deletedProjects?: ProjectData[];
  activeProjectId: string;
  isSuperAdmin?: boolean;
  currentUserId?: string | null;
  projectOwners?: Record<string, ProjectOwnerSummary>;
  onNavigate: (screen: ScreenId, initialView?: ViewMode) => void;
  onOpenProject: (projectId: string, targetScreen: ScreenId, initialView?: ViewMode) => void;
  onCreateProject: (input: ProjectCreationInput) => void;
  onImportProject: (rawJson: string) => { ok: boolean; error?: string };
  onRenameProject?: (projectId: string, newName: string) => void;
  onDuplicateProject?: (projectId: string) => void;
  onDeleteProject: (projectId: string) => void;
  onRestoreProject?: (projectId: string) => void;
  onPermanentlyDeleteProject?: (projectId: string) => void;
  onOpenCloudFiles?: (projectId: string) => void;
}

export const HomePage: React.FC<HomePageProps> = ({
  projects,
  deletedProjects = [],
  activeProjectId,
  isSuperAdmin = false,
  currentUserId = null,
  projectOwners = {},
  onNavigate,
  onOpenProject,
  onCreateProject,
  onImportProject,
  onRenameProject,
  onDuplicateProject,
  onDeleteProject,
  onRestoreProject,
  onPermanentlyDeleteProject,
  onOpenCloudFiles,
}) => {
  const [showProjectsModal, setShowProjectsModal] = useState(false);
  const [showNewModal, setShowNewModal] = useState(false);
  const [showAiDrawingModal, setShowAiDrawingModal] = useState(false);
  const [showGuideModal, setShowGuideModal] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [showDeletedDrawer, setShowDeletedDrawer] = useState(false);
  const [projectSearch, setProjectSearch] = useState('');
  const [ownerFilter, setOwnerFilter] = useState<string>('ALL');
  const [importError, setImportError] = useState<string | null>(null);
  const [importPreview, setImportPreview] = useState<ParsedImportPreview | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const getOwnerDisplay = (ownerUserId?: string) => {
    if (!ownerUserId) return 'Unassigned';
    if (currentUserId && ownerUserId === currentUserId) return 'My Project';
    const owner = projectOwners[ownerUserId];
    if (owner) {
      return `${owner.fullName}${owner.employeeId ? ` (${owner.employeeId})` : ''}`;
    }
    return `User ${ownerUserId.slice(0, 8)}`;
  };

  const ownerFilterOptions = useMemo(() => {
    if (!isSuperAdmin) return [];
    const ids = new Set<string>();
    for (const p of [...projects, ...deletedProjects]) {
      if (p.ownerUserId && p.ownerUserId !== currentUserId) {
        ids.add(p.ownerUserId);
      }
    }
    return Array.from(ids)
      .map((id) => ({
        id,
        label: projectOwners[id]
          ? `${projectOwners[id].fullName}${projectOwners[id].employeeId ? ` (${projectOwners[id].employeeId})` : ''}`
          : `User ${id.slice(0, 8)}`,
      }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [isSuperAdmin, projects, deletedProjects, currentUserId, projectOwners]);

  const matchesProjectQuery = (proj: ProjectData) => {
    if (isSuperAdmin && ownerFilter !== 'ALL') {
      if (ownerFilter === 'MINE') {
        if (proj.ownerUserId !== currentUserId) return false;
      } else if (proj.ownerUserId !== ownerFilter) {
        return false;
      }
    }
    const q = projectSearch.trim().toLowerCase();
    if (!q) return true;
    const owner = proj.ownerUserId ? projectOwners[proj.ownerUserId] : undefined;
    return (
      proj.name.toLowerCase().includes(q) ||
      (proj.refCode || '').toLowerCase().includes(q) ||
      (proj.projectType || '').toLowerCase().includes(q) ||
      (proj.description || '').toLowerCase().includes(q) ||
      (isSuperAdmin &&
        Boolean(
          owner &&
            (owner.fullName.toLowerCase().includes(q) ||
              owner.email.toLowerCase().includes(q) ||
              owner.employeeId.toLowerCase().includes(q))
        ))
    );
  };

  const filteredProjects = useMemo(
    () => projects.filter(matchesProjectQuery),
    [projects, projectSearch, ownerFilter, isSuperAdmin, currentUserId, projectOwners]
  );

  const filteredDeletedProjects = useMemo(
    () => deletedProjects.filter(matchesProjectQuery),
    [deletedProjects, projectSearch, ownerFilter, isSuperAdmin, currentUserId, projectOwners]
  );

  useEffect(() => {
    if (!showProjectsModal) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !showNewModal && !importPreview) {
        setShowProjectsModal(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showProjectsModal, showNewModal, importPreview]);

  const handleImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const raw = String(reader.result ?? '');
      const preview = projectStorage.parseNativeProjectFile(raw);
      if (!preview) {
        setImportError('Could not parse project file. Please select a valid .bluespace or .json project.');
        return;
      }
      setImportError(null);
      setImportPreview(preview);
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleConfirmSafeImport = (finalName: string) => {
    if (!importPreview) return;
    const renamed: ProjectData = {
      ...importPreview.project,
      name: finalName,
    };
    const res = onImportProject(projectStorage.exportNativeBluespace(renamed));
    setImportPreview(null);
    if (!res.ok) {
      setImportError(res.error ?? 'Could not import project file.');
    } else {
      setImportError(null);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bluespace-page-bg text-on-surface">
      <Navbar
        activeScreen="home"
        onNavigate={(s) => onNavigate(s)}
        rightSlot={
          <button
            type="button"
            onClick={() => onNavigate('studio', '3d')}
            className="inline-flex items-center justify-center gap-gutter-sm bg-primary text-on-primary px-gutter-lg py-gutter-sm rounded-md font-label text-label-md transition-colors duration-state-change hover:bg-on-primary-container cursor-pointer whitespace-nowrap"
          >
            <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
              add_box
            </span>
            <span>Launch Studio</span>
          </button>
        }
      />

      <main className="flex-1">
        {/* Hero Section */}
        <section className="border-b border-outline-variant overflow-x-clip">
          <div className="max-w-7xl mx-auto px-gutter-lg lg:px-gutter-xl py-section">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-2xl items-center">
              <div className="lg:col-span-5 flex flex-col gap-gutter-lg">
                <h1 className="font-display text-display-lg-mobile lg:text-display-lg text-on-surface text-balance">
                  Design Your Home. Plan Every Electrical Detail.
                </h1>

                <p className="font-body text-body-lg text-on-surface-variant text-pretty max-w-prose">
                  Precision architectural floor planning paired with real-time 3D residential visualization, circuit-level electrical placement, connected load calculation, and automated Bill of Quantities.
                </p>

                <div className="flex flex-wrap items-center gap-gutter-md pt-gutter-sm">
                  <button
                    type="button"
                    onClick={() => setShowNewModal(true)}
                    className="inline-flex items-center justify-center gap-gutter-sm bg-primary text-on-primary px-gutter-xl py-gutter-md rounded-md font-label text-label-lg transition-colors duration-state-change hover:bg-on-primary-container focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary cursor-pointer whitespace-nowrap"
                  >
                    <span className="material-symbols-outlined text-[20px]" aria-hidden="true">
                      architecture
                    </span>
                    <span>CREATE YOUR OWN SPACE</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setShowAiDrawingModal(true)}
                    className="inline-flex items-center justify-center gap-gutter-sm bg-primary-container/40 text-primary border border-primary/60 px-gutter-lg py-gutter-md rounded-md font-label text-label-lg transition-colors duration-state-change hover:bg-primary hover:text-on-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary cursor-pointer whitespace-nowrap"
                  >
                    <span className="material-symbols-outlined text-[20px]" aria-hidden="true">
                      auto_awesome
                    </span>
                    <span>Upload File</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onNavigate('studio', '3d')}
                    className="inline-flex items-center justify-center gap-gutter-sm bg-surface-container-high text-on-surface border border-outline px-gutter-xl py-gutter-md rounded-md font-label text-label-lg transition-colors duration-state-change hover:border-primary hover:text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary cursor-pointer whitespace-nowrap"
                  >
                    <span className="material-symbols-outlined text-[20px]" aria-hidden="true">
                      view_in_ar
                    </span>
                    <span>EXPLORE 3D DESIGN</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setShowGuideModal(true)}
                    className="inline-flex items-center justify-center gap-gutter-sm bg-surface-container text-primary border border-primary/60 px-gutter-lg py-gutter-sm rounded-md font-label text-label-md transition-colors duration-state-change hover:bg-primary-container/30 hover:border-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary cursor-pointer whitespace-nowrap"
                  >
                    <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                      menu_book
                    </span>
                    <span>HOW TO WORK ON DRAWINGS</span>
                  </button>
                </div>

                <div className="grid grid-cols-3 gap-gutter-md pt-gutter-lg border-t border-outline-variant">
                  <div className="flex flex-col gap-gutter-xs">
                    <span className="font-mono text-headline-sm text-primary tabular-nums">0.1m</span>
                    <span className="font-body text-body-sm text-on-surface-variant">Snap Grid Accuracy</span>
                  </div>
                  <div className="flex flex-col gap-gutter-xs">
                    <span className="font-mono text-headline-sm text-secondary tabular-nums">230V</span>
                    <span className="font-body text-body-sm text-on-surface-variant">IS-Standard Circuits</span>
                  </div>
                  <div className="flex flex-col gap-gutter-xs">
                    <span className="font-mono text-headline-sm text-on-surface tabular-nums">Instant</span>
                    <span className="font-body text-body-sm text-on-surface-variant">Room-Wise BOQ</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* My Projects Action Bar */}
        <section className="max-w-7xl mx-auto px-gutter-lg lg:px-gutter-xl py-gutter-2xl">
          <div className="flex flex-wrap items-center gap-gutter-md">
            <button
              type="button"
              onClick={() => setShowProjectsModal(true)}
              className="inline-flex items-center justify-center gap-gutter-sm bg-primary text-on-primary px-gutter-xl py-gutter-md rounded-md font-label text-label-lg transition-colors duration-state-change hover:bg-on-primary-container focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary cursor-pointer whitespace-nowrap"
            >
              <span className="material-symbols-outlined text-[20px]" aria-hidden="true">
                folder_open
              </span>
              <span>{isSuperAdmin ? 'ALL PROJECTS' : 'MY PROJECTS'}</span>
              <span className="px-2 py-0.5 rounded-full bg-on-primary/15 font-mono text-mono-sm tabular-nums">
                {projects.length}
              </span>
            </button>

            <button
              type="button"
              onClick={() => importInputRef.current?.click()}
              className="inline-flex items-center gap-gutter-xs px-gutter-md py-gutter-md rounded-md bg-surface-container border border-outline-variant text-on-surface-variant hover:text-on-surface hover:border-outline font-label text-label-md transition-colors duration-state-change cursor-pointer whitespace-nowrap"
            >
              <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                upload_file
              </span>
              <span>Import (.bluespace / .json)</span>
            </button>
            <input
              ref={importInputRef}
              type="file"
              accept=".bluespace,.json,application/json"
              className="hidden"
              onChange={handleImportFile}
            />

            <button
              type="button"
              onClick={() => setShowNewModal(true)}
              className="inline-flex items-center gap-gutter-xs px-gutter-lg py-gutter-md rounded-md bg-surface-container-high border border-outline text-on-surface hover:border-primary font-label text-label-md transition-colors duration-state-change cursor-pointer whitespace-nowrap"
            >
              <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                add
              </span>
              <span>New Project</span>
            </button>
          </div>

          {!showProjectsModal && importError && (
            <div className="mt-gutter-lg px-gutter-md py-gutter-sm rounded-sm bg-error/15 border border-error text-error font-mono text-mono-sm flex items-center justify-between">
              <span>{importError}</span>
              <button
                type="button"
                onClick={() => setImportError(null)}
                className="underline cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}
        </section>
      </main>

      {/* Footer */}
      <footer className="bg-surface-container border-t border-outline-variant">
        <div className="max-w-7xl mx-auto px-gutter-lg lg:px-gutter-xl py-gutter-xl flex flex-col md:flex-row items-start md:items-center justify-between gap-gutter-lg">
          <div className="flex items-center gap-gutter-sm">
            <img
              src="/assets/aistudio/Create_favicon_and_transparent_p__21f5ae8d_2K_3f0575c9.png"
              alt="Blue Space logo"
              className="w-8 h-8 object-contain shrink-0"
            />
            <div className="flex flex-col gap-gutter-xs">
              <span className="font-headline text-title-sm text-on-surface uppercase tracking-wide">
                BLUE SPACE
              </span>
              <span className="font-mono text-mono-sm text-on-surface-variant uppercase">
                DESIGN YOUR SPACE. POWER YOUR WORLD.
              </span>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-gutter-xl">
            <button
              type="button"
              onClick={() => onNavigate('home')}
              className="font-label text-label-md text-on-surface-variant hover:text-primary cursor-pointer"
            >
              Home
            </button>
            <button
              type="button"
              onClick={() => onNavigate('studio')}
              className="font-label text-label-md text-on-surface-variant hover:text-primary cursor-pointer"
            >
              Design Studio
            </button>
            <button
              type="button"
              onClick={() => onNavigate('summary')}
              className="font-label text-label-md text-on-surface-variant hover:text-primary cursor-pointer"
            >
              Project Summary
            </button>
          </div>
          <span className="font-mono text-mono-sm text-on-surface-variant">
            IS 732 / NBC Residential Electrical Standard
          </span>
        </div>
      </footer>

      {/* My Saved Projects Modal */}
      {showProjectsModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="my-projects-modal-title"
          className="fixed inset-0 z-40 bg-deep-navy/80 backdrop-blur-xs flex items-center justify-center p-gutter-md sm:p-gutter-xl"
          onClick={() => setShowProjectsModal(false)}
        >
          <div
            className="w-full max-w-7xl max-h-[90vh] bg-surface-container-low border border-outline rounded-xl shadow-2xl flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="px-gutter-lg lg:px-gutter-xl py-gutter-lg border-b border-outline-variant bg-surface-container flex flex-col sm:flex-row sm:items-center justify-between gap-gutter-md shrink-0">
              <div className="flex flex-col gap-gutter-xs">
                <h2
                  id="my-projects-modal-title"
                  className="font-headline text-headline-md text-on-surface"
                >
                  {isSuperAdmin ? 'All Workspace Projects' : 'My Saved Projects'}
                </h2>
                <p className="font-body text-body-md text-on-surface-variant">
                  {isSuperAdmin
                    ? 'SUPER ADMIN · View, search, edit, delete, and restore projects across all Blue Space users.'
                    : 'Resume active residential floor plans or inspect their engineering summaries.'}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-gutter-sm self-start sm:self-auto">
                <button
                  type="button"
                  onClick={() => importInputRef.current?.click()}
                  className="inline-flex items-center gap-gutter-xs px-gutter-md py-gutter-sm rounded-md bg-surface-container-low border border-outline-variant text-on-surface-variant hover:text-on-surface hover:border-outline font-label text-label-md transition-colors duration-state-change cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                    upload_file
                  </span>
                  <span>Import (.bluespace / .json)</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowNewModal(true)}
                  className="inline-flex items-center gap-gutter-xs px-gutter-lg py-gutter-sm rounded-md bg-surface-container-high border border-outline text-on-surface hover:border-primary font-label text-label-md transition-colors duration-state-change cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                    add
                  </span>
                  <span>New Project</span>
                </button>
                {deletedProjects.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowDeletedDrawer((v) => !v)}
                    className="inline-flex items-center gap-gutter-xs px-gutter-md py-gutter-sm rounded-md bg-surface-container-low border border-outline-variant text-on-surface-variant hover:text-on-surface hover:border-outline font-label text-label-md transition-colors cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                      restore_from_trash
                    </span>
                    <span>Deleted ({deletedProjects.length})</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowProjectsModal(false)}
                  aria-label="Close My Projects"
                  className="w-9 h-9 inline-flex items-center justify-center rounded-md bg-surface-container-low border border-outline-variant text-on-surface-variant hover:text-on-surface hover:border-outline transition-colors cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[20px]" aria-hidden="true">
                    close
                  </span>
                </button>
              </div>
            </div>

            {/* Modal Body */}
            <div className="flex-1 overflow-y-auto px-gutter-lg lg:px-gutter-xl py-gutter-xl">
              <div className="mb-gutter-lg flex flex-col sm:flex-row items-stretch sm:items-center gap-gutter-sm">
                <div className="relative flex-1">
                  <span
                    className="material-symbols-outlined text-[18px] text-on-surface-variant absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                    aria-hidden="true"
                  >
                    search
                  </span>
                  <input
                    type="search"
                    value={projectSearch}
                    onChange={(e) => setProjectSearch(e.target.value)}
                    placeholder={
                      isSuperAdmin
                        ? 'Search projects by name, ref code, type, or owner name/email/ID...'
                        : 'Search projects by name, ref code, or type...'
                    }
                    aria-label="Search projects"
                    className="w-full pl-9 pr-3 py-2 rounded-md bg-surface-container border border-outline-variant text-on-surface font-body text-body-sm focus:outline-none focus:border-primary"
                  />
                </div>
                {isSuperAdmin && (
                  <select
                    value={ownerFilter}
                    onChange={(e) => setOwnerFilter(e.target.value)}
                    aria-label="Filter projects by owner"
                    className="px-3 py-2 rounded-md bg-surface-container border border-outline-variant text-on-surface font-body text-body-sm focus:outline-none focus:border-primary"
                  >
                    <option value="ALL">All Users ({projects.length})</option>
                    <option value="MINE">My Projects</option>
                    {ownerFilterOptions.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              {showDeletedDrawer && filteredDeletedProjects.length > 0 && (
                <div className="mb-gutter-lg p-gutter-md rounded-md bg-surface-container border border-outline-variant flex flex-col gap-gutter-sm">
                  <div className="flex items-center justify-between">
                    <h3 className="font-title text-title-sm text-on-surface">
                      Recently Deleted Projects
                    </h3>
                    <button
                      type="button"
                      onClick={() => setShowDeletedDrawer(false)}
                      className="font-label text-label-sm text-on-surface-variant hover:text-on-surface cursor-pointer"
                    >
                      Hide
                    </button>
                  </div>
                  <div className="flex flex-col gap-gutter-xs">
                    {filteredDeletedProjects.map((delProj) => (
                      <div
                        key={delProj.id}
                        className="px-gutter-md py-gutter-sm rounded-sm bg-surface-container-low border border-outline-variant flex flex-wrap items-center justify-between gap-gutter-sm"
                      >
                        <div>
                          <div className="font-title text-title-sm text-on-surface">{delProj.name}</div>
                          <div className="font-mono text-mono-sm text-on-surface-variant">
                            {delProj.refCode}
                            {isSuperAdmin ? ` • Owner: ${getOwnerDisplay(delProj.ownerUserId)}` : ''} • Deleted{' '}
                            {delProj.deletedAt ? new Date(delProj.deletedAt).toLocaleString() : 'recently'}
                          </div>
                        </div>
                        <div className="flex items-center gap-gutter-xs">
                          {onRestoreProject && (
                            <button
                              type="button"
                              onClick={() => onRestoreProject(delProj.id)}
                              className="inline-flex items-center gap-1 px-gutter-sm py-1 rounded-sm bg-primary-container border border-primary text-primary hover:bg-primary hover:text-on-primary font-label text-label-sm cursor-pointer"
                            >
                              <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
                                restore
                              </span>
                              <span>Restore</span>
                            </button>
                          )}
                          {onPermanentlyDeleteProject && (
                            <button
                              type="button"
                              onClick={() => onPermanentlyDeleteProject(delProj.id)}
                              title="Delete permanently"
                              className="inline-flex items-center gap-1 px-gutter-sm py-1 rounded-sm bg-surface-container border border-outline-variant text-error hover:border-error font-label text-label-sm cursor-pointer"
                            >
                              <span>Delete Permanently</span>
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {importError && (
                <div className="mb-gutter-lg px-gutter-md py-gutter-sm rounded-sm bg-error/15 border border-error text-error font-mono text-mono-sm flex items-center justify-between">
                  <span>{importError}</span>
                  <button
                    type="button"
                    onClick={() => setImportError(null)}
                    className="underline cursor-pointer"
                  >
                    Dismiss
                  </button>
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-3 gap-gutter-lg items-stretch">
                {filteredProjects.length === 0 ? (
                  <div className="md:col-span-3 bg-surface-container border border-dashed border-outline rounded-lg p-gutter-2xl flex flex-col items-center justify-center text-center gap-gutter-md">
                    <span className="material-symbols-outlined text-on-surface-variant text-[36px]" aria-hidden="true">
                      folder_off
                    </span>
                    <p className="font-body text-body-md text-on-surface-variant">
                      {projects.length === 0
                        ? 'No saved projects yet. Create a new architectural space or import a project JSON file.'
                        : 'No projects match your current search or owner filter.'}
                    </p>
                    {projects.length === 0 && (
                      <button
                        type="button"
                        onClick={() => setShowNewModal(true)}
                        className="inline-flex items-center gap-gutter-xs px-gutter-lg py-gutter-sm rounded-md bg-primary text-on-primary font-label text-label-md hover:bg-on-primary-container cursor-pointer"
                      >
                        <span className="material-symbols-outlined text-[18px]" aria-hidden="true">add</span>
                        <span>Create New Project</span>
                      </button>
                    )}
                  </div>
                ) : (
                  filteredProjects.map((proj) => {
                    const metrics = computeProjectMetrics(proj);
                    const isCurrent = proj.id === activeProjectId;
                    const isConfirmingDelete = confirmDeleteId === proj.id;
                    const statusStyle =
                      proj.status === 'Active' || isCurrent
                        ? 'bg-primary-container text-on-primary-container'
                        : proj.status === 'BOQ Ready'
                          ? 'bg-secondary-container text-on-secondary-container'
                          : 'bg-surface-container-high text-on-surface-variant';

                    return (
                      <article
                        key={proj.id}
                        className={`bg-surface-container border rounded-lg overflow-hidden flex flex-col h-full transition-colors duration-state-change ${
                          isCurrent ? 'border-primary' : 'border-outline-variant'
                        }`}
                      >
                        <div
                          onClick={() => {
                            setShowProjectsModal(false);
                            onOpenProject(proj.id, 'studio', '2d');
                          }}
                          className="aspect-video bg-surface-container-low border-b border-outline-variant overflow-hidden cursor-pointer"
                          title={`Edit ${proj.name}`}
                        >
                          <FloorPlan2D project={proj} previewOnly={true} />
                        </div>
                        <div className="p-gutter-lg flex flex-col gap-gutter-sm flex-1">
                          <header className="flex items-start justify-between gap-gutter-sm">
                            <div className="min-w-0 flex-1">
                              {renamingId === proj.id ? (
                                <form
                                  onSubmit={(e) => {
                                    e.preventDefault();
                                    const trimmed = renameDraft.trim();
                                    if (trimmed && onRenameProject) {
                                      onRenameProject(proj.id, trimmed);
                                    }
                                    setRenamingId(null);
                                  }}
                                  className="flex items-center gap-1"
                                >
                                  <input
                                    type="text"
                                    value={renameDraft}
                                    onChange={(e) => setRenameDraft(e.target.value)}
                                    autoFocus
                                    aria-label="Rename project"
                                    className="w-full px-2 py-1 rounded-sm bg-surface-container-low border border-primary text-on-surface font-title text-title-sm focus:outline-none"
                                  />
                                  <button
                                    type="submit"
                                    title="Save Name"
                                    className="w-7 h-7 inline-flex items-center justify-center rounded-sm bg-primary text-on-primary cursor-pointer shrink-0"
                                  >
                                    <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
                                      check
                                    </span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setRenamingId(null)}
                                    title="Cancel Rename"
                                    className="w-7 h-7 inline-flex items-center justify-center rounded-sm bg-surface-container-low border border-outline-variant text-on-surface-variant cursor-pointer shrink-0"
                                  >
                                    <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
                                      close
                                    </span>
                                  </button>
                                </form>
                              ) : (
                                <h3 className="font-headline text-headline-sm text-on-surface truncate">
                                  {proj.name}
                                </h3>
                              )}
                              <p className="font-mono text-mono-sm text-on-surface-variant tabular-nums">
                                {metrics.dimensionsDisplay} • {metrics.totalKw.toFixed(2)} kW
                              </p>
                              {isSuperAdmin && proj.ownerUserId && (
                                <p className="font-mono text-mono-sm text-primary truncate mt-0.5">
                                  Owner: {getOwnerDisplay(proj.ownerUserId)}
                                </p>
                              )}
                            </div>
                            <span
                              className={`px-gutter-sm py-gutter-xs rounded-full font-label text-label-sm shrink-0 ${statusStyle}`}
                            >
                              {isCurrent ? 'Active' : proj.status}
                            </span>
                          </header>
                          <p className="font-body text-body-sm text-on-surface-variant">
                            {proj.site.floors > 1 ? `${proj.site.floors} floors, ` : ''}
                            {proj.rooms.length} rooms, {metrics.totalPoints} electrical points. {proj.description}
                          </p>
                        </div>
                        <footer className="px-gutter-lg py-gutter-sm border-t border-outline-variant flex items-center justify-between gap-gutter-sm bg-surface-container-low">
                          <div className="flex items-center gap-gutter-xs">
                            {/* Edit Symbol */}
                            <button
                              type="button"
                              onClick={() => {
                                setShowProjectsModal(false);
                                onOpenProject(proj.id, 'studio', '2d');
                              }}
                              title="Edit Project in Design Studio"
                              aria-label={`Edit ${proj.name}`}
                              className="w-9 h-9 inline-flex items-center justify-center rounded-sm bg-surface-container border border-outline-variant text-primary hover:bg-primary-container hover:border-primary transition-colors cursor-pointer"
                            >
                              <span className="material-symbols-outlined text-[19px]" aria-hidden="true">
                                edit
                              </span>
                            </button>

                            {/* Rename Symbol */}
                            {onRenameProject && (
                              <button
                                type="button"
                                onClick={() => {
                                  setRenamingId(proj.id);
                                  setRenameDraft(proj.name);
                                }}
                                title="Rename Project"
                                aria-label={`Rename ${proj.name}`}
                                className="w-9 h-9 inline-flex items-center justify-center rounded-sm bg-surface-container border border-outline-variant text-on-surface-variant hover:text-primary hover:border-primary transition-colors cursor-pointer"
                              >
                                <span className="material-symbols-outlined text-[19px]" aria-hidden="true">
                                  drive_file_rename_outline
                                </span>
                              </button>
                            )}

                            {/* Duplicate Symbol */}
                            {onDuplicateProject && (
                              <button
                                type="button"
                                onClick={() => onDuplicateProject(proj.id)}
                                title="Duplicate Project"
                                aria-label={`Duplicate ${proj.name}`}
                                className="w-9 h-9 inline-flex items-center justify-center rounded-sm bg-surface-container border border-outline-variant text-on-surface-variant hover:text-primary hover:border-primary transition-colors cursor-pointer"
                              >
                                <span className="material-symbols-outlined text-[19px]" aria-hidden="true">
                                  content_copy
                                </span>
                              </button>
                            )}

                            {/* Download Symbol */}
                            <button
                              type="button"
                              onClick={() => downloadProjectJson(proj)}
                              title="Download Project (.json)"
                              aria-label={`Download ${proj.name}`}
                              className="w-9 h-9 inline-flex items-center justify-center rounded-sm bg-surface-container border border-outline-variant text-secondary hover:bg-secondary-container/40 hover:border-secondary transition-colors cursor-pointer"
                            >
                              <span className="material-symbols-outlined text-[19px]" aria-hidden="true">
                                download
                              </span>
                            </button>

                            {/* Delete Symbol (with inline symbol confirmation — zero window.confirm) */}
                            {isConfirmingDelete ? (
                              <div className="inline-flex items-center gap-1 bg-error/15 border border-error rounded-sm p-0.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setConfirmDeleteId(null);
                                    onDeleteProject(proj.id);
                                  }}
                                  title="Confirm Delete"
                                  aria-label={`Confirm delete ${proj.name}`}
                                  className="w-8 h-8 inline-flex items-center justify-center rounded-sm bg-error text-on-primary hover:opacity-90 cursor-pointer"
                                >
                                  <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                                    check
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(null)}
                                  title="Cancel Delete"
                                  aria-label="Cancel delete"
                                  className="w-8 h-8 inline-flex items-center justify-center rounded-sm bg-surface-container text-on-surface-variant hover:text-on-surface cursor-pointer"
                                >
                                  <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                                    close
                                  </span>
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(proj.id)}
                                title="Delete Project"
                                aria-label={`Delete ${proj.name}`}
                                className="w-9 h-9 inline-flex items-center justify-center rounded-sm bg-surface-container border border-outline-variant text-error hover:bg-error/15 hover:border-error transition-colors cursor-pointer"
                              >
                                <span className="material-symbols-outlined text-[19px]" aria-hidden="true">
                                  delete
                                </span>
                              </button>
                            )}
                          </div>

                          <div className="flex items-center gap-gutter-xs">
                            {onOpenCloudFiles && (
                              <button
                                type="button"
                                onClick={() => onOpenCloudFiles(proj.id)}
                                title="Cloud Attachments & Version History"
                                aria-label={`Cloud files for ${proj.name}`}
                                className="w-9 h-9 inline-flex items-center justify-center rounded-sm bg-surface-container border border-outline-variant text-on-surface-variant hover:text-primary hover:border-primary transition-colors cursor-pointer"
                              >
                                <span className="material-symbols-outlined text-[19px]" aria-hidden="true">
                                  cloud_queue
                                </span>
                              </button>
                            )}

                            {/* Project Summary Symbol */}
                            <button
                              type="button"
                              onClick={() => {
                                setShowProjectsModal(false);
                                onOpenProject(proj.id, 'summary');
                              }}
                              title="View Project Summary & BOQ"
                              aria-label={`View summary for ${proj.name}`}
                              className="w-9 h-9 inline-flex items-center justify-center rounded-sm bg-surface-container border border-outline-variant text-on-surface-variant hover:text-primary hover:border-primary transition-colors cursor-pointer"
                            >
                              <span className="material-symbols-outlined text-[19px]" aria-hidden="true">
                                summarize
                              </span>
                            </button>
                          </div>
                        </footer>
                      </article>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Phase 1: Project Creation Modal */}
      {showNewModal && (
        <ProjectCreationModal
          onCancel={() => setShowNewModal(false)}
          onCreate={(input) => {
            setShowNewModal(false);
            setShowProjectsModal(false);
            onCreateProject(input);
          }}
        />
      )}

      {/* Drawing & Multi-Floor Instructions Modal */}
      {showGuideModal && (
        <DrawingInstructionsModal
          onClose={() => setShowGuideModal(false)}
          onStartDesigning={() => setShowNewModal(true)}
        />
      )}

      {/* Safe Native Project Import Preview Modal */}
      <ImportProjectPreviewModal
        preview={importPreview}
        onCancel={() => setImportPreview(null)}
        onConfirmImport={handleConfirmSafeImport}
      />

      {/* Upload File & Intelligent Architectural Conversion Importer Modal */}
      <AiDrawingImporterModal
        isOpen={showAiDrawingModal}
        initialStep={2}
        onClose={() => setShowAiDrawingModal(false)}
        onImportComplete={(result) => {
          const res = onImportProject(projectStorage.exportNativeBluespace(result.project));
          if (!res.ok) {
            setImportError(res.error ?? 'Could not import generated 2D project.');
          } else {
            setImportError(null);
          }
        }}
      />
    </div>
  );
};
