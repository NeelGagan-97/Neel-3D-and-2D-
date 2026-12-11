import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import {
  ELECTRICAL_LIBRARY_BY_ID,
  ELECTRICAL_LIBRARY_ITEMS,
  filterCatalogueProductsForSelection,
  GENERIC_COMPANY_LABEL,
  resolveManufacturerMatch,
} from '../data/electricalLibrary';
import {
  FURNITURE_CATALOG,
  getFurnitureEffectiveElevationZ,
  getFurnitureEffectiveHeight,
} from '../data/furnitureApplianceLibrary';
import {
  CATALOG_MAP,
  CIRCUITS,
  computeProjectMetrics,
  ELECTRICAL_CATALOG,
  FT_TO_M,
  M_TO_FT,
  ROOM_LIBRARY,
  siteToMeters,
} from '../data/presets';
import {
  hydrateCentralCatalogue,
  inferMappedItemType,
  loadCatalogueManufacturers,
  loadCatalogueProducts,
  resolveProductWithVariant,
  subscribeCentralCatalogue,
} from '../services/productCatalogueStorage';
import { sanitizeSafeCatalogueImageUrl } from '../utils/urlSecurity';
import { buildAuthenticatedHeaders } from '../services/apiAuthHeaders';
import { ParsedImportPreview, projectStorage } from '../services/projectStorage';
import { ProductCatalogueItem } from '../types/catalogue';
import { ConvertTo2DResult } from '../utils/aiDrawingConverter';
import { AiDrawingImporterModal } from './aiDrawing/AiDrawingImporterModal';
import { ElectricalLibraryMenu } from './ElectricalLibraryMenu';
import { FurnitureApplianceLibraryMenu } from './FurnitureApplianceLibraryMenu';
import { SearchableCompanySelect } from './SearchableCompanySelect';
import {
  ArchitecturalOpening,
  BuildingType,
  CableMaterial,
  CameraMode,
  CameraPreset,
  CanvasTool,
  CircuitCableConfig,
  CircuitId,
  DistributionBoardConfig,
  EarthingPointConfig,
  ElectricalItemType,
  ElectricalPoint,
  ElectricalWire,
  FloorView3DMode,
  FurnitureItem,
  FurnitureKind,
  LightingMode,
  PhaseDesignation,
  ProjectData,
  RoomType,
  RoomZone,
  SavedCameraView,
  ScreenId,
  SelectedEntity,
  SiteConfig,
  StaircaseItem,
  StaircaseType,
  StudioEntityRef,
  StudioFocusTarget,
  UnitSystem,
  ViewMode,
  WireCategory,
  WireLineStyle,
  WireRoutingMode,
  WireStandard,
  WireWaypoint,
  WiringDisplayConfig,
} from '../types/design';
import {
  addFloorToProject,
  applyBuildingTypeSafely,
  autoRouteUnwiredCables,
  buildCircuitCableWireFields,
  BUILDING_TYPE_LABELS,
  CIRCUIT_CABLE_RANGES,
  computeActualGeometryBounds,
  computeWireLengthBreakdown,
  computeWireLengthMeters,
  countElementsOnFloor,
  createDefaultDbAndEarthingPoints,
  createDefaultStaircase,
  createElectricalWire,
  duplicateFloorInProject,
  evaluateCableSizingEngineering,
  fitSiteToActualGeometry,
  generateAutoRouteWaypoints,
  generateWallAlignedWaypoints,
  getFloorLabel,
  getProjectFloors,
  getWiringConfig,
  inferBuildingType,
  isDuplicateWireConnection,
  INDIAN_STANDARD_WIRE_PRESETS,
  removeFloorFromProject,
  SELECTABLE_WIRE_SIZES_SQ_MM,
  setProjectFloorCountSafely,
  updateFloorConfigInProject,
  validateBuildingAndElectrical,
  validateCableSizeForCircuit,
  validateWireRoutePath,
  WIRE_CATEGORY_LABELS,
  WIRE_STANDARD_COLORS,
  WIRE_STANDARD_LABELS,
} from '../utils/buildingWiring';
import { downloadExcelBoq } from '../utils/excelBoqExporter';
import { downloadValidatedProjectDxf } from '../utils/dxfExporter';
import type { CadCapabilitiesResponse } from '../types/aiDrawing';
import {
  downloadFloorPlanPdf,
  downloadFloorPlanPng,
  downloadNativeBluespace,
  downloadProjectJson,
} from '../utils/exporters';
import {
  extractMergedWalls,
  findNearestValidPosition,
  formatArea,
  formatFloorLabel,
  formatLength,
  fromMeters,
  getItemFloor,
  MergedWallSegment,
  sliceProjectForFloor,
  toMeters,
  validateRoomPlacement,
} from '../utils/geometry';
import {
  addWireWaypointToProject,
  applyCircuitCableConfigToProject,
  applyWallCutawayPreset,
  assignCatalogueCableToCircuit,
  clearFloorInProject,
  copyEntitiesToClipboard,
  copyFloorBelowInProject,
  countHiddenWallsOnFloor,
  deleteEntitiesFromProject,
  deleteWireWaypointFromProject,
  duplicateEntitiesInProject,
  eraseEntityFromProject,
  FindCategoryFilter,
  FURNITURE_MAP,
  generateUniqueEntityId,
  getEntityFocusPoint,
  getFloorBelow,
  isEditableEventTarget,
  materializeWallForEdit,
  moveAllOnFloorInProject,
  moveWireWaypointInProject,
  pasteClipboardIntoProject,
  placeElectricalPointInRoom,
  pruneSelectionToProject,
  removeWallFromProject,
  resolve3DWalkCommand,
  resolveStudioShortcut,
  restoreAllHiddenWallsInProject,
  rotateEntitiesInProject,
  searchStudioComponents,
  selectAllEntitiesOnFloor,
  StudioClipboard,
  StudioSearchResult,
  toggleEntityInSelection,
  toggleWallVisibilityInProject,
  updateCustomWallEndpoints,
  updateWireRoutingModeInProject,
  WallCutawayPreset,
} from '../utils/studioEditor';
import { ActiveCableConfigState, CableConfigModal } from './CableConfigModal';
import {
  Area2DBoundary,
  Area2DContextMenuRequest,
  clampPointToArea,
  roomToAreaBoundary,
  Saved2DCameraState,
} from '../utils/areaNavigation2D';
import { CanvasContextMenu, CanvasContextMenuItem } from './CanvasContextMenu';
import { CreateRoomModal } from './CreateRoomModal';
import { DrawingInstructionsModal } from './DrawingInstructionsModal';
import { FindComponentPanel } from './FindComponentPanel';
import { FloorPlan2D } from './FloorPlan2D';
import { ImportProjectPreviewModal } from './ImportProjectPreviewModal';
import { Navbar } from './Navbar';
import { PdfExportModal } from './PdfExportModal';
import { ProductCatalogueModal } from './ProductCatalogueModal';
import { SiteConfigStep } from './SiteConfigStep';
import { Viewport3D } from './Viewport3D';

interface DesignStudioPageProps {
  projects: ProjectData[];
  project: ProjectData;
  initialViewMode: ViewMode;
  canUndo: boolean;
  canRedo: boolean;
  onNavigate: (screen: ScreenId) => void;
  onSwitchProject: (projectId: string) => void;
  onUpdateProject: (updater: (prev: ProjectData) => ProjectData, recordHistory?: boolean) => void;
  onRecordSnapshot?: () => void;
  onCompleteSiteConfig: (site: SiteConfig) => void;
  onSaveAsProject: (newName: string) => void;
  onImportProject: (rawJson: string) => { ok: boolean; error?: string };
  onUndo: () => void;
  onRedo: () => void;
  onSaveProject: () => void;
  onOpenCloudFiles?: () => void;
  onOpenVersionHistory?: () => void;
}

const DRAWING_TOOLS: { id: CanvasTool; label: string; icon: string; hint: string }[] = [
  { id: 'select', label: 'Select', icon: 'arrow_selector_tool', hint: 'Default mouse Select: click any object, cable, room, or wall to select & move (double-click a room for isolated room view)' },
  { id: 'draw-wall', label: 'Draw Wall', icon: 'horizontal_rule', hint: 'Click & drag to draw a wall (auto H/V snap; hold Shift for angled)' },
  { id: 'hide-wall', label: 'Hide / Cut Wall', icon: 'visibility_off', hint: 'Click any wall in 2D or 3D to hide/show it for cross-section & cutaway views (rooms & wiring stay intact)' },
  { id: 'add-room', label: 'Add Room', icon: 'add_box', hint: 'Click any empty area inside the site boundary to create a room' },
  { id: 'add-door', label: 'Add Door', icon: 'door_front', hint: 'Click on any exterior or interior wall to place a door' },
  { id: 'add-window', label: 'Add Window', icon: 'window', hint: 'Click on any wall to snap a parametric window' },
  { id: 'add-staircase', label: 'Staircase', icon: 'stairs', hint: 'Click inside the plan to place a parametric inter-floor staircase' },
  { id: 'add-wire', label: 'Route Cable', icon: 'cable', hint: 'Click once on the canvas to start cable, move cursor freely, and click once more to end (Esc to cancel)' },
  { id: 'erase', label: 'Erase', icon: 'ink_eraser', hint: 'Click any room, wall, door, window, staircase, wire, dimension, or electrical point to remove' },
  { id: 'dimension', label: 'Dimension', icon: 'straighten', hint: 'Click & drag between two points to place a measurement annotation' },
  { id: 'move', label: 'Move', icon: 'open_with', hint: 'Drag any room, staircase, wire waypoint, or electrical point to reposition it' },
  { id: 'rotate', label: 'Rotate', icon: 'rotate_right', hint: 'Click any room, staircase, or door/window to rotate 90°' },
  { id: 'pan', label: 'Pan', icon: 'pan_tool', hint: 'Pan active — drag anywhere on the model to move it freely inside the canvas' },
];

export const DesignStudioPage: React.FC<DesignStudioPageProps> = ({
  projects,
  project,
  initialViewMode,
  canUndo,
  canRedo,
  onNavigate,
  onSwitchProject,
  onUpdateProject,
  onRecordSnapshot,
  onCompleteSiteConfig,
  onSaveAsProject,
  onImportProject,
  onUndo,
  onRedo,
  onSaveProject,
  onOpenCloudFiles,
  onOpenVersionHistory,
}) => {
  const { isAdmin, isApproved } = useAuth();

  const [viewMode, setViewMode] = useState<ViewMode>(
    project.siteConfigured === false ? '2d' : initialViewMode
  );
  const [activeFloor, setActiveFloor] = useState<number>(1);
  const [floorView3D, setFloorView3D] = useState<FloorView3DMode>('active-only');
  const [showGuideModal, setShowGuideModal] = useState<boolean>(false);
  const [cameraMode, setCameraMode] = useState<CameraMode>('orbit');
  const requestFpsPointerLockRef = useRef<(() => void) | null>(null);
  const [cameraPreset, setCameraPreset] = useState<CameraPreset>('perspective');
  const [appliedSavedView, setAppliedSavedView] = useState<SavedCameraView | null>(null);
  const captureCameraRef = useRef<(() => SavedCameraView | null) | null>(null);
  const [savedViewLabel, setSavedViewLabel] = useState<string>('');
  const [lightingMode, setLightingMode] = useState<LightingMode>('daylight');
  const [zoom, setZoom] = useState<number>(100);
  const [panOffset, setPanOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [canvasContextMenu, setCanvasContextMenu] = useState<{
    x: number;
    y: number;
    area2D?: Area2DBoundary | null;
    inEnteredArea2D?: boolean;
    targetPointId?: string | null;
  } | null>(null);
  const [selectedArea2D, setSelectedArea2D] = useState<Area2DBoundary | null>(null);
  const [activeArea2D, setActiveArea2D] = useState<Area2DBoundary | null>(null);
  const savedCamera2DRef = useRef<Saved2DCameraState | null>(null);
  const [areaCameraCommand, setAreaCameraCommand] = useState<{
    kind: 'fit-area';
    area: Area2DBoundary;
    nonce: number;
  } | null>(null);
  const showGrid = true;
  const snapEnabled = true;
  const [activeTool, setActiveTool] = useState<CanvasTool>('select');

  // Interactive wiring, product catalogue, PDF package & safe import states
  const [activeWireCategory, setActiveWireCategory] = useState<WireCategory>('phase');
  const [activeWireRoutingMode, setActiveWireRoutingMode] = useState<WireRoutingMode>('freeform');
  const [wireGridSnap, setWireGridSnap] = useState<boolean>(false);
  const [wireConfigModalOpen, setWireConfigModalOpen] = useState<boolean>(false);
  const [wireConfigConfirmed, setWireConfigConfirmed] = useState<boolean>(true);
  const [pendingStartWirePointId, setPendingStartWirePointId] = useState<string | null>(null);
  const [pendingStartWireCoord, setPendingStartWireCoord] = useState<{ x: number; y: number } | null>(null);
  const [activeCableSpec, setActiveCableSpec] = useState<ActiveCableConfigState>({
    productId: '',
    wireType: 'FR PVC Insulated Copper',
    brand: '',
    manufacturer: '',
    productName: '',
    modelNumber: '',
    specification: 'IS 694 1100V',
    cableSizeSqMm: 1.5,
    cableMaterial: 'Copper',
    routeHeightZ: '',
  });
  const [isolatedRoomId, setIsolatedRoomId] = useState<string | null>(null);
  const [allowInterFloorWiring, setAllowInterFloorWiring] = useState<boolean>(false);
  const [catalogueOpen, setCatalogueOpen] = useState<boolean>(false);
  const [catalogueVersion, setCatalogueVersion] = useState<number>(0);
  const [pdfModalOpen, setPdfModalOpen] = useState<boolean>(false);
  const [aiDrawingModalOpen, setAiDrawingModalOpen] = useState<boolean>(false);
  const [importPreview, setImportPreview] = useState<ParsedImportPreview | null>(null);
  const [pendingDeleteFloor, setPendingDeleteFloor] = useState<number | null>(null);

  useEffect(() => {
    setCanvasContextMenu(null);
    setOpenToolbarDropdown(null);
  }, [viewMode, activeFloor, project.id]);

  useEffect(() => {
    setActiveTool('select');
    setPendingPlaceItem(null);
  }, [project.id]);

  const projectFloors = useMemo(() => getProjectFloors(project), [project]);
  const totalFloors = projectFloors.length;
  const wiringConfig = useMemo(() => getWiringConfig(project), [project]);
  const validationIssues = useMemo(() => validateBuildingAndElectrical(project), [project]);
  const [libraryCatalogueSearch, setLibraryCatalogueSearch] = useState('');
  const [inspectorCatalogueSearch, setInspectorCatalogueSearch] = useState('');

  useEffect(() => {
    const unsub = subscribeCentralCatalogue(() => {
      setCatalogueVersion((v) => v + 1);
    });
    hydrateCentralCatalogue().then(() => {
      setCatalogueVersion((v) => v + 1);
    });
    return unsub;
  }, []);

  const catalogueProducts = useMemo(
    () => loadCatalogueProducts(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [catalogueVersion, catalogueOpen]
  );
  const catalogueManufacturers = useMemo(
    () => loadCatalogueManufacturers(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [catalogueVersion, catalogueOpen]
  );
  const cableCatalogueProducts = useMemo(
    () => catalogueProducts.filter((p) => p.category === 'Cables & Wires'),
    [catalogueProducts]
  );
  const quickLibraryProducts = useMemo(() => {
    const q = libraryCatalogueSearch.trim().toLowerCase();
    if (!q) return catalogueProducts.slice(0, 8);
    return catalogueProducts
      .filter(
        (p) =>
          p.productName.toLowerCase().includes(q) ||
          p.manufacturer.toLowerCase().includes(q) ||
          p.brand.toLowerCase().includes(q) ||
          p.category.toLowerCase().includes(q) ||
          (p.subcategory || '').toLowerCase().includes(q) ||
          p.modelNumber.toLowerCase().includes(q)
      )
      .slice(0, 12);
  }, [catalogueProducts, libraryCatalogueSearch]);
  const hasDbPoint = useMemo(
    () => project.points.some((p) => p.itemType === 'distribution_board'),
    [project.points]
  );
  const hasEarthingPoint = useMemo(
    () => project.points.some((p) => p.itemType === 'earthing_point'),
    [project.points]
  );

  useEffect(() => {
    if (!projectFloors.some((f) => f.floor === activeFloor)) {
      setActiveFloor(projectFloors.find((f) => f.floor === 1)?.floor ?? projectFloors[0]?.floor ?? 1);
    }
  }, [activeFloor, projectFloors]);

  const floorProject = useMemo(
    () => sliceProjectForFloor(project, activeFloor),
    [project, activeFloor]
  );

  // Multi-selection state (length 1 -> single entity inspector; length > 1 -> multi-selection inspector)
  const [selectedEntities, setSelectedEntities] = useState<StudioEntityRef[]>(() =>
    project.rooms[0] ? [{ kind: 'room', id: project.rooms[0].id }] : []
  );
  const [allSelected, setAllSelected] = useState<boolean>(false);
  const [pendingPlaceItem, setPendingPlaceItem] = useState<ElectricalItemType | null>(null);
  const [pendingPlaceLibraryId, setPendingPlaceLibraryId] = useState<string | null>(null);
  const [pendingPlaceFurniture, setPendingPlaceFurniture] = useState<FurnitureKind | null>(null);
  const [inspectorShowAllCompanySkus, setInspectorShowAllCompanySkus] = useState<boolean>(false);
  const [pendingRoomModal, setPendingRoomModal] = useState<{
    x: number;
    y: number;
    roomType?: RoomType;
  } | null>(null);

  // Simulink-style Clipboard & Find Component state
  const [clipboard, setClipboard] = useState<StudioClipboard | null>(null);
  const pasteStepRef = useRef<number>(1);
  const [findOpen, setFindOpen] = useState<boolean>(false);
  const [findQuery, setFindQuery] = useState<string>('');
  const [findCategory, setFindCategory] = useState<FindCategoryFilter>('all');
  const [findActiveIndex, setFindActiveIndex] = useState<number>(0);
  const [focusTarget, setFocusTarget] = useState<StudioFocusTarget | null>(null);

  // Tracks whether a text/number inspector edit session already recorded an undo snapshot
  const inspectorSnapshotGuardRef = useRef<string | null>(null);
  const ensureInspectorSnapshot = (fieldKey: string) => {
    if (inspectorSnapshotGuardRef.current !== fieldKey) {
      inspectorSnapshotGuardRef.current = fieldKey;
      onRecordSnapshot?.();
    }
  };
  const resetInspectorSnapshotGuard = () => {
    inspectorSnapshotGuardRef.current = null;
  };

  // Convenience setters that keep selectedEntities & allSelected synchronized
  const setSelectedEntity = useCallback((entity: SelectedEntity, additive = false) => {
    resetInspectorSnapshotGuard();
    if (!entity) {
      setSelectedEntities([]);
      return;
    }
    setSelectedEntities((prev) => toggleEntityInSelection(prev, entity, additive));
  }, []);

  // Automatically prune deleted/undone entities from selection so Inspector never references stale IDs
  useEffect(() => {
    setSelectedEntities((prev) => {
      const pruned = pruneSelectionToProject(prev, project);
      return pruned.length === prev.length ? prev : pruned;
    });
  }, [project]);

  const selectedEntity: SelectedEntity =
    selectedEntities.length === 1 ? selectedEntities[0] : null;

  const [showExportMenu, setShowExportMenu] = useState(false);
  const [cadCapabilities, setCadCapabilities] = useState<CadCapabilitiesResponse | null>(null);

  useEffect(() => {
    if (!isApproved) return;
    const ctrl = new AbortController();
    void buildAuthenticatedHeaders({ Accept: 'application/json' })
      .then((headers) => fetch('/api/cad/capabilities', { headers, signal: ctrl.signal }))
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && typeof data.dxfReady === 'boolean') {
          setCadCapabilities(data as CadCapabilitiesResponse);
        }
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, [isApproved]);

  const ensureExportAuthorized = (): boolean => {
    if (!isApproved) {
      notify('An approved employee session is required to export project files.', 'error');
      return false;
    }
    return true;
  };

  const handleExportValidatedDxf = () => {
    if (!ensureExportAuthorized()) return;
    const res = downloadValidatedProjectDxf(project, activeFloor);
    if (!res.ok) {
      notify(res.error, 'error');
      return;
    }
    notify(
      `Exported validated editable AutoCAD DXF (${res.bundle.validation.entityCount} entities across ${res.bundle.validation.layerNames.length} CAD layers).`,
      'success'
    );
  };

  const handleExportNativeDwg = async () => {
    if (!ensureExportAuthorized()) return;
    if (!cadCapabilities?.dwgReady) {
      notify(
        cadCapabilities?.dwgReason ||
          'Native binary DWG export requires an installed licensed CAD converter (ODA File Converter or LibreDWG dxf2dwg). Use validated AutoCAD DXF export instead — Blue Space never renames DXF as DWG.',
        'warning'
      );
      return;
    }
    try {
      const headers = await buildAuthenticatedHeaders({ 'Content-Type': 'application/json' });
      const resp = await fetch('/api/cad/export-dwg', {
        method: 'POST',
        headers,
        body: JSON.stringify({ project, activeFloor }),
      });
      if (!resp.ok) {
        const errJson = await resp.json().catch(() => null);
        notify(errJson?.error || 'Native DWG export failed.', 'error');
        return;
      }
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${project.name.replace(/[^a-zA-Z0-9_-]+/g, '-') || 'bluespace-cad'}.dwg`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      notify(`Exported native binary DWG via ${cadCapabilities.dwgEngine}.`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Native DWG export failed.', 'error');
    }
  };

  const handleApprove2DFor3D = () => {
    onUpdateProject(
      (prev) => ({
        ...prev,
        aiDrawingImport: prev.aiDrawingImport
          ? {
              ...prev.aiDrawingImport,
              approvedFor3D: true,
              approvedFor3DAt: new Date().toISOString(),
            }
          : prev.aiDrawingImport,
      }),
      true
    );
    setViewMode('3d');
    notify('2D CAD approved — 3D architectural & electrical model synchronized in Blue Space.', 'success');
  };

  const requestSwitchTo3D = () => {
    if (project.aiDrawingImport && project.aiDrawingImport.approvedFor3D === false) {
      notify(
        'Review your reconstructed 2D CAD layers first, then click "Approve 2D & Open 3D" on the top-left overlay bar to convert the approved 2D model into 3D.',
        'warning'
      );
      return;
    }
    setViewMode('3d');
    notify('3D Preview synchronized from 2D floor plan geometry');
  };
  const [openToolbarDropdown, setOpenToolbarDropdown] = useState<'view' | 'camera' | 'sky' | null>(null);
  const [openDrawer, setOpenDrawer] = useState<
    'tools' | 'rooms' | 'site' | 'electrical' | 'wiring' | 'furniture' | 'floors' | 'properties' | null
  >(null);
  const [showSaveAsModal, setShowSaveAsModal] = useState(false);
  const [saveAsName, setSaveAsName] = useState(`${project.name} (Copy)`);
  const [saveAsError, setSaveAsError] = useState<string | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const [inspectorWarning, setInspectorWarning] = useState<string | null>(null);
  type NotificationTone = 'info' | 'success' | 'warning' | 'error';
  const [statusMessage, setStatusMessage] = useState<{
    id: number;
    text: string;
    tone: NotificationTone;
  } | null>(null);
  const statusTimerRef = useRef<number | null>(null);
  const lastStatusRef = useRef<{ text: string; tone: NotificationTone; ts: number } | null>(null);

  useEffect(() => {
    return () => {
      if (statusTimerRef.current !== null) {
        window.clearTimeout(statusTimerRef.current);
        statusTimerRef.current = null;
      }
    };
  }, []);

  const dismissNotification = useCallback(() => {
    if (statusTimerRef.current !== null) {
      window.clearTimeout(statusTimerRef.current);
      statusTimerRef.current = null;
    }
    setStatusMessage(null);
  }, []);

  const notify = useCallback((text: string, tone: NotificationTone = 'info') => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const now = Date.now();
    const last = lastStatusRef.current;
    // Deduplicate rapid repeated identical notifications
    if (last && last.text === trimmed && last.tone === tone && now - last.ts < 800) {
      return;
    }
    lastStatusRef.current = { text: trimmed, tone, ts: now };

    if (statusTimerRef.current !== null) {
      window.clearTimeout(statusTimerRef.current);
      statusTimerRef.current = null;
    }

    setStatusMessage({ id: now, text: trimmed, tone });

    const durationMs = tone === 'error' ? 7000 : tone === 'warning' ? 5500 : 4000;
    statusTimerRef.current = window.setTimeout(() => {
      statusTimerRef.current = null;
      setStatusMessage(null);
    }, durationMs);
  }, []);

  const metrics = useMemo(() => computeProjectMetrics(project), [project]);
  const units = project.site.units;
  const unitShort = units === 'ft' ? 'ft' : 'm';

  const isolatedRoom = useMemo(() => {
    if (!isolatedRoomId) return null;
    return project.rooms.find((r) => r.id === isolatedRoomId) ?? null;
  }, [project.rooms, isolatedRoomId]);

  // Keep activeArea2D synchronized if the underlying room is renamed/edited or deleted
  useEffect(() => {
    if (!activeArea2D) return;
    if (activeArea2D.source === 'room' && activeArea2D.roomId) {
      const liveRoom = project.rooms.find((r) => r.id === activeArea2D.roomId);
      if (!liveRoom) {
        const saved = savedCamera2DRef.current;
        savedCamera2DRef.current = null;
        setActiveArea2D(null);
        if (saved) {
          setZoom(saved.zoom);
          setPanOffset(saved.panOffset);
        }
        return;
      }
      if (
        liveRoom.name !== activeArea2D.name ||
        liveRoom.x !== activeArea2D.bounds.minX ||
        liveRoom.y !== activeArea2D.bounds.minY ||
        liveRoom.width !== activeArea2D.bounds.width ||
        liveRoom.height !== activeArea2D.bounds.height
      ) {
        setActiveArea2D(roomToAreaBoundary(liveRoom));
      }
    }
  }, [project.rooms, activeArea2D]);

  useEffect(() => {
    if (isolatedRoomId && !project.rooms.some((r) => r.id === isolatedRoomId)) {
      setIsolatedRoomId(null);
    }
  }, [project.rooms, isolatedRoomId]);

  const hiddenWallCount = useMemo(
    () => countHiddenWallsOnFloor(project, activeFloor),
    [project, activeFloor]
  );

  const selectedRoom = useMemo(() => {
    if (selectedEntity?.kind !== 'room') return null;
    return project.rooms.find((r) => r.id === selectedEntity.id) ?? null;
  }, [project.rooms, selectedEntity]);

  const selectedWall = useMemo(() => {
    if (selectedEntity?.kind !== 'wall') return null;
    const custom = project.customWalls.find((w) => w.id === selectedEntity.id);
    if (custom) {
      return {
        id: custom.id,
        x1: custom.x1,
        y1: custom.y1,
        x2: custom.x2,
        y2: custom.y2,
        thickness: custom.thickness,
        wallKind: custom.wallKind ?? ('internal' as const),
        source: 'custom' as const,
        isHidden: Boolean(custom.hidden) || Boolean(project.hiddenWallIds?.includes(`f${getItemFloor(custom)}:${custom.id}`)),
        floor: getItemFloor(custom),
        segment: null as MergedWallSegment | null,
      };
    }
    const seg = extractMergedWalls(floorProject, { includeHidden: true, floor: activeFloor }).find(
      (s) => s.id === selectedEntity.id
    );
    if (!seg) return null;
    return {
      id: seg.id,
      x1: seg.x1,
      y1: seg.y1,
      x2: seg.x2,
      y2: seg.y2,
      thickness: seg.thickness,
      wallKind: (seg.isExterior ? 'external' : 'internal') as 'internal' | 'external',
      source: seg.source,
      isHidden: Boolean(seg.isHidden),
      floor: seg.floor ?? activeFloor,
      segment: seg,
    };
  }, [project.customWalls, project.hiddenWallIds, floorProject, activeFloor, selectedEntity]);

  const selectedOpening = useMemo(() => {
    if (selectedEntity?.kind !== 'opening') return null;
    return project.openings.find((o) => o.id === selectedEntity.id) ?? null;
  }, [project.openings, selectedEntity]);

  const selectedPoint = useMemo(() => {
    if (selectedEntity?.kind !== 'point') return null;
    return project.points.find((p) => p.id === selectedEntity.id) ?? null;
  }, [project.points, selectedEntity]);

  const selectedFurniture = useMemo(() => {
    if (selectedEntity?.kind !== 'furniture') return null;
    return project.furniture.find((f) => f.id === selectedEntity.id) ?? null;
  }, [project.furniture, selectedEntity]);

  const selectedStaircase = useMemo(() => {
    if (selectedEntity?.kind !== 'staircase') return null;
    return (project.staircases ?? []).find((s) => s.id === selectedEntity.id) ?? null;
  }, [project.staircases, selectedEntity]);

  const selectedWire = useMemo(() => {
    if (selectedEntity?.kind !== 'wire') return null;
    return (project.wires ?? []).find((w) => w.id === selectedEntity.id) ?? null;
  }, [project.wires, selectedEntity]);

  // Live Find Component search results across placed canvas entities + component library
  const findResults = useMemo(
    () => (findOpen ? searchStudioComponents(project, findQuery, findCategory) : []),
    [findOpen, project, findQuery, findCategory]
  );

  // Keep active search index in bounds when query or filter changes
  useEffect(() => {
    if (!findOpen) return;
    setFindActiveIndex(0);
  }, [findQuery, findCategory, findOpen]);

  const highlightedIds = useMemo(() => {
    const set = new Set<string>();
    if (!findOpen) return set;
    findResults.forEach((res) => {
      if (res.source === 'placed' && res.entity) {
        set.add(res.entity.id);
      }
    });
    return set;
  }, [findOpen, findResults]);

  const activeHighlightId = useMemo(() => {
    if (!findOpen || findResults.length === 0) return null;
    const clampedIdx = Math.max(0, Math.min(findActiveIndex, findResults.length - 1));
    const active = findResults[clampedIdx];
    return active?.source === 'placed' && active.entity ? active.entity.id : null;
  }, [findOpen, findResults, findActiveIndex]);

  // --- Simulink-Style Selection & Clipboard Operations (Work in BOTH 2D & 3D) ---

  const getActiveSelectionForOp = useCallback((): StudioEntityRef[] => {
    if (allSelected) {
      return selectAllEntitiesOnFloor(project, activeFloor);
    }
    return selectedEntities;
  }, [allSelected, project, activeFloor, selectedEntities]);

  const handleSelectAll = useCallback(() => {
    const allOnFloor = selectAllEntitiesOnFloor(project, activeFloor);
    setSelectedEntities(allOnFloor);
    setAllSelected(true);
    setInspectorWarning(null);
    notify(
      allOnFloor.length > 0
        ? `Selected all ${allOnFloor.length} components on ${formatFloorLabel(activeFloor)} — Ctrl+C Copy, Ctrl+D Duplicate, Delete to remove, Esc to clear`
        : `${formatFloorLabel(activeFloor)} has no components to select yet`
    );
  }, [project, activeFloor, notify]);

  const handleCopySelection = useCallback(() => {
    const targets = getActiveSelectionForOp();
    const clip = copyEntitiesToClipboard(project, targets, activeFloor);
    if (!clip) {
      notify('Select one or more components first before copying (Ctrl+C)', 'warning');
      return;
    }
    const count =
      clip.points.length +
      clip.rooms.length +
      clip.customWalls.length +
      clip.openings.length +
      clip.furniture.length;
    setClipboard(clip);
    pasteStepRef.current = 1;
    notify(`Copied ${count} component${count === 1 ? '' : 's'} to clipboard — press Ctrl+V to paste`);
  }, [getActiveSelectionForOp, project, activeFloor, notify]);

  const handlePasteClipboard = useCallback(() => {
    if (!clipboard) {
      notify('Clipboard is empty — select a component and press Ctrl+C first', 'warning');
      return;
    }
    const step = pasteStepRef.current;
    pasteStepRef.current += 1;
    const result = pasteClipboardIntoProject(project, clipboard, activeFloor, step);
    if (result.pastedEntities.length === 0) return;

    onUpdateProject(() => result.project, true);
    setAllSelected(false);
    setSelectedEntities(result.pastedEntities);
    setInspectorWarning(null);
    notify(
      `Pasted ${result.pastedEntities.length} independent component${result.pastedEntities.length === 1 ? '' : 's'} onto ${formatFloorLabel(activeFloor)}`
    );
  }, [clipboard, project, activeFloor, onUpdateProject, notify]);

  const handleDuplicateSelection = useCallback(() => {
    const targets = getActiveSelectionForOp();
    if (targets.length === 0) {
      notify('Select one or more components first to duplicate (Ctrl+D)', 'warning');
      return;
    }
    const result = duplicateEntitiesInProject(project, targets, activeFloor);
    if (result.duplicatedEntities.length === 0) return;

    onUpdateProject(() => result.project, true);
    setAllSelected(false);
    setSelectedEntities(result.duplicatedEntities);
    setInspectorWarning(null);
    notify(
      `Duplicated ${result.duplicatedEntities.length} component${result.duplicatedEntities.length === 1 ? '' : 's'} with unique IDs`
    );
  }, [getActiveSelectionForOp, project, activeFloor, onUpdateProject, notify]);

  const handleDeleteSelection = useCallback(() => {
    const targets = getActiveSelectionForOp();
    if (targets.length === 0 && !allSelected) return;

    if (allSelected) {
      const clearedProject = clearFloorInProject(project, activeFloor);
      const clearedCount =
        (project.rooms.length - clearedProject.rooms.length) +
        (project.customWalls.length - clearedProject.customWalls.length) +
        (project.openings.length - clearedProject.openings.length) +
        ((project.dimensions?.length ?? 0) - (clearedProject.dimensions?.length ?? 0)) +
        (project.furniture.length - clearedProject.furniture.length) +
        (project.points.length - clearedProject.points.length) +
        ((project.staircases?.length ?? 0) - (clearedProject.staircases?.length ?? 0)) +
        ((project.wires?.length ?? 0) - (clearedProject.wires?.length ?? 0));
      if (clearedCount === 0) {
        setAllSelected(false);
        setSelectedEntities([]);
        notify(`${getFloorLabel(project, activeFloor)} has no elements to clear.`, 'info');
        return;
      }
      onUpdateProject(() => clearedProject, true);
      setAllSelected(false);
      setSelectedEntities([]);
      notify(
        `Cleared ${clearedCount} element${clearedCount === 1 ? '' : 's'} on ${getFloorLabel(project, activeFloor)} (Ctrl+Z to undo)`,
        'success'
      );
      return;
    }

    const result = deleteEntitiesFromProject(project, targets);
    if (result.deletedCount === 0) return;
    onUpdateProject(() => result.project, true);
    setSelectedEntities([]);
    setAllSelected(false);
    notify(
      `Deleted ${result.deletedCount} component${result.deletedCount === 1 ? '' : 's'} (Ctrl+Z to restore)`
    );
  }, [getActiveSelectionForOp, allSelected, project, activeFloor, onUpdateProject, notify]);

  const handleRotateSelection = useCallback(() => {
    const targets = getActiveSelectionForOp();
    if (targets.length === 0) {
      notify('Select one or more components to rotate 90°', 'warning');
      return;
    }
    const result = rotateEntitiesInProject(project, targets, 90);
    if (result.rotatedCount === 0) {
      notify('Selected item cannot be rotated', 'warning');
      return;
    }
    onUpdateProject(() => result.project, true);
    notify(`Rotated ${result.rotatedCount} component${result.rotatedCount === 1 ? '' : 's'} by 90°`);
  }, [getActiveSelectionForOp, project, onUpdateProject, notify]);

  const handleFocusAndSelectEntity = useCallback(
    (entity: StudioEntityRef, targetProject: ProjectData = project) => {
      const focus = getEntityFocusPoint(targetProject, entity);
      if (focus) {
        if (focus.floor !== activeFloor) {
          setActiveFloor(focus.floor);
          setFloorView3D('active-only');
        }
        setFocusTarget({
          x: focus.x,
          y: focus.y,
          z: focus.z,
          floor: focus.floor,
          nonce: Date.now() + Math.random(),
        });
      }
      setAllSelected(false);
      setSelectedEntities([entity]);
      setInspectorWarning(null);
    },
    [project, activeFloor]
  );

  const handlePlaceFurnitureFromLibrary = useCallback(
    (kind: FurnitureItem['kind']) => {
      const meta = FURNITURE_MAP[kind];
      const targetRoom =
        (selectedRoom && getItemFloor(selectedRoom) === activeFloor ? selectedRoom : null) ??
        floorProject.rooms[0];
      const { lengthM, widthM } = siteToMeters(project.site);
      const cx = targetRoom ? targetRoom.x + targetRoom.width / 2 : lengthM / 2;
      const cy = targetRoom ? targetRoom.y + targetRoom.height / 2 : widthM / 2;
      const existingIds = new Set(project.furniture.map((f) => f.id));
      const newFurn: FurnitureItem = {
        id: generateUniqueEntityId('fn', existingIds),
        floor: activeFloor,
        kind,
        category: meta.category,
        label: meta.label,
        roomId: targetRoom?.id ?? '',
        x: Number(cx.toFixed(2)),
        y: Number(cy.toFixed(2)),
        elevationZ: meta.defaultElevationZ,
        width: meta.defaultWidth,
        depth: meta.defaultDepth,
        height: meta.defaultHeight,
        color: meta.defaultColor,
        rotation: 0,
      };
      onUpdateProject(
        (prev) => ({
          ...prev,
          furniture: [...prev.furniture, newFurn],
        }),
        true
      );
      setPendingPlaceFurniture(null);
      setAllSelected(false);
      setSelectedEntities([{ kind: 'furniture', id: newFurn.id }]);
      setFocusTarget({
        x: newFurn.x,
        y: newFurn.y,
        z: meta.defaultElevationZ + meta.defaultHeight * 0.5,
        floor: activeFloor,
        nonce: Date.now() + Math.random(),
      });
      notify(`Placed ${meta.label} on ${formatFloorLabel(activeFloor)}`, 'success');
    },
    [selectedRoom, activeFloor, floorProject.rooms, project.site, project.furniture, onUpdateProject, notify]
  );

  const handlePlaceFurnitureAt = useCallback(
    (kind: FurnitureKind, x: number, y: number, roomId: string) => {
      const meta = FURNITURE_MAP[kind];
      if (!meta) return;
      const existingIds = new Set(project.furniture.map((f) => f.id));
      const newFurn: FurnitureItem = {
        id: generateUniqueEntityId('fn', existingIds),
        floor: activeFloor,
        kind,
        category: meta.category,
        label: meta.label,
        roomId: roomId || floorProject.rooms[0]?.id || '',
        x: Number(x.toFixed(2)),
        y: Number(y.toFixed(2)),
        elevationZ: meta.defaultElevationZ,
        width: meta.defaultWidth,
        depth: meta.defaultDepth,
        height: meta.defaultHeight,
        color: meta.defaultColor,
        rotation: 0,
      };
      onUpdateProject(
        (prev) => ({
          ...prev,
          furniture: [...prev.furniture, newFurn],
        }),
        true
      );
      setPendingPlaceFurniture(null);
      setAllSelected(false);
      setSelectedEntities([{ kind: 'furniture', id: newFurn.id }]);
      notify(`Placed ${meta.label} on ${formatFloorLabel(activeFloor)}`, 'success');
    },
    [activeFloor, floorProject.rooms, project.furniture, onUpdateProject, notify]
  );

  // Global Simulink-Style Keyboard Shortcuts (Active in BOTH 2D & 3D modes, Input-Safe)
  useEffect(() => {
    if (project.siteConfigured === false) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      const modalBlocking = Boolean(
        pendingRoomModal ||
          showSaveAsModal ||
          showGuideModal ||
          catalogueOpen ||
          pdfModalOpen ||
          importPreview ||
          wireConfigModalOpen
      );

      // Allow Ctrl+S save even when Find input is open (prevent browser Save Page dialog)
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 's' && !modalBlocking) {
        if (!isEditableEventTarget(e.target) || findOpen) {
          e.preventDefault();
          onSaveProject();
          notify(`Saved "${project.name}" to workspace`);
          return;
        }
      }

      const isEditable = isEditableEventTarget(e.target);

      // 'E' / 'e' command in 3D Preview: Enter / Exit 3D Walk Mode
      const walkCmd = resolve3DWalkCommand(e, {
        isEditable,
        modalBlocking,
        viewMode,
      });
      if (walkCmd === 'toggle-3d-walk') {
        e.preventDefault();
        setCanvasContextMenu(null);
        setOpenDrawer(null);
        if (cameraMode === 'fps') {
          try {
            if (document.pointerLockElement) {
              document.exitPointerLock?.();
            }
          } catch {
            // Ignore pointer lock exit errors
          }
          setCameraMode('orbit');
          notify('Exited First-Person Navigation back to Orbit view');
        } else {
          setCameraMode('fps');
          requestFpsPointerLockRef.current?.();
          notify(
            `Entered First-Person Navigation (1.65m eye level) on ${formatFloorLabel(activeFloor)} — Mouse to look, WASD to move, ESC to exit`
          );
        }
        return;
      }

      const action = resolveStudioShortcut(e, {
        isEditable,
        modalBlocking,
      });
      if (!action) return;

      switch (action) {
        case 'find':
          e.preventDefault();
          setCanvasContextMenu(null);
          setOpenDrawer(null);
          setFindOpen(true);
          notify('Find Component open — type name, category, type, or ID (Esc to close)');
          break;
        case 'undo':
          e.preventDefault();
          if (canUndo) {
            onUndo();
            notify('Undid last action (Ctrl+Z)');
          }
          break;
        case 'redo':
          e.preventDefault();
          if (canRedo) {
            onRedo();
            notify('Redid action (Ctrl+Y)');
          }
          break;
        case 'copy':
          e.preventDefault();
          handleCopySelection();
          break;
        case 'paste':
          e.preventDefault();
          handlePasteClipboard();
          break;
        case 'duplicate':
          e.preventDefault();
          handleDuplicateSelection();
          break;
        case 'delete':
          if (selectedEntities.length > 0 || allSelected) {
            e.preventDefault();
            handleDeleteSelection();
          }
          break;
        case 'select-all':
          e.preventDefault();
          handleSelectAll();
          break;
        case 'save':
          e.preventDefault();
          onSaveProject();
          notify(`Saved "${project.name}" to workspace`);
          break;
        case 'escape':
          e.preventDefault();
          if (openToolbarDropdown) {
            setOpenToolbarDropdown(null);
          } else if (canvasContextMenu) {
            setCanvasContextMenu(null);
          } else if (viewMode === '3d' && cameraMode === 'fps') {
            try {
              if (document.pointerLockElement) {
                document.exitPointerLock?.();
              }
            } catch {
              // Ignore
            }
            setCameraMode('orbit');
            notify('Exited First-Person Navigation back to Orbit view');
          } else if (findOpen) {
            setFindOpen(false);
            notify('Closed Find Component');
          } else if (openDrawer) {
            setOpenDrawer(null);
          } else if (pendingPlaceItem) {
            setPendingPlaceItem(null);
            notify('Cancelled component placement');
          } else if (pendingPlaceFurniture) {
            setPendingPlaceFurniture(null);
            notify('Cancelled furniture placement');
          } else if (activeTool !== 'select') {
            setActiveTool('select');
            notify('Switched back to Select tool');
          } else if (viewMode === '2d' && activeArea2D) {
            const saved = savedCamera2DRef.current;
            savedCamera2DRef.current = null;
            setActiveArea2D(null);
            if (saved) {
              setZoom(saved.zoom);
              setPanOffset(saved.panOffset);
            } else {
              setZoom(100);
              setPanOffset({ x: 0, y: 0 });
            }
            notify('Exited Area — restored complete 2D floor plan');
          } else if (isolatedRoomId) {
            setIsolatedRoomId(null);
            notify('Exited Room Top View — restored complete building view');
          } else {
            setAllSelected(false);
            setSelectedEntities([]);
            setSelectedArea2D(null);
            setInspectorWarning(null);
          }
          break;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    project.siteConfigured,
    project.name,
    viewMode,
    cameraMode,
    activeFloor,
    activeTool,
    canvasContextMenu,
    openToolbarDropdown,
    pendingRoomModal,
    showSaveAsModal,
    showGuideModal,
    catalogueOpen,
    pdfModalOpen,
    importPreview,
    wireConfigModalOpen,
    findOpen,
    openDrawer,
    pendingPlaceItem,
    pendingPlaceFurniture,
    activeArea2D,
    isolatedRoomId,
    canUndo,
    canRedo,
    selectedEntities.length,
    allSelected,
    onUndo,
    onRedo,
    onSaveProject,
    handleCopySelection,
    handlePasteClipboard,
    handleDuplicateSelection,
    handleDeleteSelection,
    handleSelectAll,
    notify,
  ]);

  // PHASE 2: If this project has not configured its site yet, show Site Dimension Configuration first
  if (project.siteConfigured === false) {
    return (
      <div className="min-h-screen flex flex-col bg-surface text-on-surface">
        <Navbar
          activeScreen="studio"
          onNavigate={onNavigate}
          compact={true}
          rightSlot={
            <span className="font-mono text-mono-sm text-primary">
              PROJECT: {project.name}
            </span>
          }
        />
        <SiteConfigStep
          project={project}
          onCreateSite={(site) => {
            onCompleteSiteConfig(site);
            setViewMode('2d');
            setZoom(100);
            setPanOffset({ x: 0, y: 0 });
            setSelectedEntity(null);
            notify(
              `Site created (${site.length} ${site.units} × ${site.width} ${site.units}) — click inside the boundary to add your first room`
            );
          }}
          onBackHome={() => onNavigate('home')}
        />
      </div>
    );
  }

  // --- Handlers ---

  const handleSelectTool = (tool: CanvasTool) => {
    setActiveTool(tool);
    setPendingPlaceItem(null);
    if (tool === 'add-wire') {
      setViewMode('2d');
      const preselectedPoint =
        selectedPoint &&
        (allowInterFloorWiring || getItemFloor(selectedPoint) === activeFloor)
          ? selectedPoint
          : null;
      setPendingStartWirePointId(preselectedPoint ? preselectedPoint.id : null);
      setPendingStartWireCoord(null);
      setWireConfigConfirmed(false);
      setWireConfigModalOpen(true);
      notify(
        preselectedPoint
          ? `Select Indian Standard cable size (1.5–6 sq.mm) to route from ${preselectedPoint.code}.`
          : 'Select Indian Standard cable size (1.5–6 sq.mm) to start routing.'
      );
      return;
    }
    if (tool !== 'select' && tool !== 'hide-wall') {
      setViewMode('2d');
    }
    const meta = DRAWING_TOOLS.find((t) => t.id === tool);
    if (meta) notify(meta.hint);
  };

  const handleEnterRoomView = (roomId: string) => {
    const room = project.rooms.find((r) => r.id === roomId);
    if (!room) return;
    const roomFloor = getItemFloor(room);
    if (roomFloor !== activeFloor) {
      setActiveFloor(roomFloor);
    }
    if (cameraMode === 'fps') {
      try {
        if (document.pointerLockElement) {
          document.exitPointerLock?.();
        }
      } catch {
        // Ignore
      }
      setCameraMode('orbit');
    }
    setIsolatedRoomId(room.id);
    setSelectedEntity({ kind: 'room', id: room.id });
    setAllSelected(false);
    setOpenDrawer(null);
    notify(
      `Room Top View: "${room.name}" — drag & drop or click electrical products to design this room (Press ESC to exit)`
    );
  };

  // --- 2D-Only Enter Area / Exit Area Navigation Handlers (never touches 3D viewport) ---
  const handleEnterArea2D = (area: Area2DBoundary) => {
    if (viewMode !== '2d') return;
    if (!activeArea2D) {
      // Save exact full-plan 2D zoom & pan before entering area
      savedCamera2DRef.current = {
        zoom,
        panOffset: { x: panOffset.x, y: panOffset.y },
      };
    }
    if (area.floor !== activeFloor) {
      setActiveFloor(area.floor);
    }
    setActiveArea2D(area);
    setSelectedArea2D(area);
    setAllSelected(false);
    setSelectedEntities([]);
    setOpenDrawer(null);
    setCanvasContextMenu(null);
    setAreaCameraCommand({
      kind: 'fit-area',
      area,
      nonce: Date.now() + Math.random(),
    });
    notify(
      `Entered Area: "${area.name}" — edit symbols & wiring in original floor-plan coordinates (Right-click or press ESC to exit)`
    );
  };

  const handleZoomToArea2D = (area: Area2DBoundary) => {
    if (viewMode !== '2d') return;
    setSelectedArea2D(area);
    setCanvasContextMenu(null);
    setAreaCameraCommand({
      kind: 'fit-area',
      area,
      nonce: Date.now() + Math.random(),
    });
    notify(`Zoomed to "${area.name}"`);
  };

  const handleFitActiveArea2D = () => {
    if (viewMode !== '2d' || !activeArea2D) return;
    setCanvasContextMenu(null);
    setAreaCameraCommand({
      kind: 'fit-area',
      area: activeArea2D,
      nonce: Date.now() + Math.random(),
    });
  };

  const handleExitArea2D = () => {
    if (!activeArea2D) return;
    const prevName = activeArea2D.name;
    const saved = savedCamera2DRef.current;
    savedCamera2DRef.current = null;
    setActiveArea2D(null);
    setCanvasContextMenu(null);
    if (saved) {
      setZoom(saved.zoom);
      setPanOffset(saved.panOffset);
    } else {
      setZoom(100);
      setPanOffset({ x: 0, y: 0 });
    }
    notify(`Exited Area "${prevName}" — restored complete 2D floor plan`);
  };

  const handleRequestAreaContextMenu = (req: Area2DContextMenuRequest) => {
    setOpenDrawer(null);
    if (activeArea2D) {
      setCanvasContextMenu({
        x: req.clientX,
        y: req.clientY,
        area2D: activeArea2D,
        inEnteredArea2D: true,
        targetPointId: req.targetPointId ?? null,
      });
      return;
    }
    setCanvasContextMenu({
      x: req.clientX,
      y: req.clientY,
      area2D: req.targetArea,
      inEnteredArea2D: false,
      targetPointId: req.targetPointId ?? null,
    });
  };

  const handleSwitchFloor = (floorNum: number) => {
    const targetCfg = projectFloors.find((f) => f.floor === floorNum) ?? projectFloors[0];
    if (!targetCfg) return;
    if (activeArea2D) {
      savedCamera2DRef.current = null;
      setActiveArea2D(null);
      setZoom(100);
      setPanOffset({ x: 0, y: 0 });
    }
    setSelectedArea2D(null);
    setActiveFloor(targetCfg.floor);
    setFloorView3D('active-only');
    setSelectedEntity(null);
    setAllSelected(false);
    setInspectorWarning(null);
    const elev =
      targetCfg.elevationM !== 0
        ? ` · Elevation ${targetCfg.elevationM >= 0 ? '+' : ''}${formatLength(targetCfg.elevationM, units, 1)}`
        : ' · Ground Level';
    notify(`Showing ${targetCfg.name}${elev}`);
  };

  const handleToggleElevatedView = () => {
    setFloorView3D('all');
    setViewMode('3d');
    setSelectedEntity(null);
    setAllSelected(false);
    setInspectorWarning(null);
    notify(`Complete Building View — displaying all ${totalFloors} floors stacked together`);
  };

  const handleToggleExplodedView = () => {
    setFloorView3D('exploded');
    setViewMode('3d');
    setSelectedEntity(null);
    setAllSelected(false);
    setInspectorWarning(null);
    notify(`Exploded 3D View — inspecting all ${totalFloors} floors with vertical separation`);
  };

  const floorBelowConfig = useMemo(
    () => getFloorBelow(project, activeFloor),
    [project, activeFloor]
  );

  const handleCopyFloorBelow = () => {
    const result = copyFloorBelowInProject(project, activeFloor);
    if (!result.ok) {
      notify(result.reason ?? 'Unable to copy floor below.', 'warning');
      return;
    }
    onUpdateProject(() => result.project, true);
    setSelectedEntity(null);
    setAllSelected(false);
    const srcLabel =
      result.sourceFloor !== undefined
        ? getFloorLabel(project, result.sourceFloor)
        : 'floor below';
    notify(
      `Copied ${srcLabel} onto ${getFloorLabel(project, activeFloor)} (${result.clonedRoomCount} rooms, ${result.clonedPointCount} points, ${result.clonedWireCount} cables — Ctrl+Z to undo)`,
      'success'
    );
  };

  const handleMoveAll = (dxM: number, dyM: number) => {
    onUpdateProject((prev) => moveAllOnFloorInProject(prev, activeFloor, dxM, dyM), true);
    notify(`Moved all elements on ${getFloorLabel(project, activeFloor)} (Ctrl+Z to undo)`);
  };

  const handleClearAllSelected = () => {
    const clearedProject = clearFloorInProject(project, activeFloor);
    const clearedCount =
      (project.rooms.length - clearedProject.rooms.length) +
      (project.customWalls.length - clearedProject.customWalls.length) +
      (project.openings.length - clearedProject.openings.length) +
      ((project.dimensions?.length ?? 0) - (clearedProject.dimensions?.length ?? 0)) +
      (project.furniture.length - clearedProject.furniture.length) +
      (project.points.length - clearedProject.points.length) +
      ((project.staircases?.length ?? 0) - (clearedProject.staircases?.length ?? 0)) +
      ((project.wires?.length ?? 0) - (clearedProject.wires?.length ?? 0));
    if (clearedCount === 0) {
      setAllSelected(false);
      setSelectedEntity(null);
      notify(`${getFloorLabel(project, activeFloor)} is already empty.`, 'info');
      return;
    }
    onUpdateProject(() => clearedProject, true);
    setAllSelected(false);
    setSelectedEntity(null);
    notify(
      `Cleared ${clearedCount} element${clearedCount === 1 ? '' : 's'} on ${getFloorLabel(project, activeFloor)} (click Undo to restore)`,
      'success'
    );
  };

  const handleFitToScreen = () => {
    setZoom(100);
    setPanOffset({ x: 0, y: 0 });
    notify('Canvas reset to Fit to Screen (100%)');
  };

  const handleEmptySiteClick = (xM: number, yM: number) => {
    setInspectorWarning(null);
    setPendingRoomModal({ x: xM, y: yM });
  };

  const handleOpenRoomLibraryModal = (type: RoomType) => {
    const tpl = ROOM_LIBRARY.find((r) => r.type === type) ?? ROOM_LIBRARY[0];
    const defaultW = units === 'ft' ? tpl.defaultLengthFt * FT_TO_M : tpl.defaultW;
    const defaultH = units === 'ft' ? tpl.defaultWidthFt * FT_TO_M : tpl.defaultH;
    const suggested = findNearestValidPosition(0, 0, defaultW, defaultH, floorProject);
    setViewMode('2d');
    setInspectorWarning(null);
    setPendingRoomModal({
      x: suggested?.x ?? 0,
      y: suggested?.y ?? 0,
      roomType: type,
    });
  };

  const handlePlaceRoomFromModal = (payload: {
    name: string;
    type: RoomType;
    x: number;
    y: number;
    width: number;
    height: number;
    finish: 'wood' | 'tile' | 'stone' | 'terrazzo';
  }) => {
    const check = validateRoomPlacement(payload, floorProject);
    if (!check.valid) {
      notify(check.reason ?? 'Invalid room placement.', 'warning');
      return;
    }

    const { wallThickM } = siteToMeters(project.site);
    const newId = `rm-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const newRoom: RoomZone = {
      id: newId,
      name: payload.name,
      type: payload.type,
      floor: activeFloor,
      x: payload.x,
      y: payload.y,
      width: payload.width,
      height: payload.height,
      wallThickness: Number(Math.max(0.11, wallThickM * 0.72).toFixed(3)),
      rotation: 0,
      floorFinish: payload.finish,
    };

    onUpdateProject((prev) => ({
      ...prev,
      rooms: [...prev.rooms, newRoom],
    }));

    setPendingRoomModal(null);
    setSelectedEntity({ kind: 'room', id: newId });
    setActiveTool('select');
    notify(
      `Placed ${newRoom.name} on ${formatFloorLabel(activeFloor)} (${formatLength(newRoom.width, units)} × ${formatLength(newRoom.height, units)})`
    );
  };

  const handleUpdateRoom = (
    roomId: string,
    patch: Partial<RoomZone>,
    recordHistory = true
  ) => {
    const current = project.rooms.find((r) => r.id === roomId);
    if (!current) return;
    const next = { ...current, ...patch };

    if (!Number.isFinite(next.width) || !Number.isFinite(next.height) || next.width <= 0.1 || next.height <= 0.1) {
      const msg = 'Room length and width must be greater than zero.';
      setInspectorWarning(msg);
      notify(msg, 'warning');
      return;
    }

    const dx = Number((next.x - current.x).toFixed(3));
    const dy = Number((next.y - current.y).toFixed(3));
    const movedPos = Math.abs(dx) > 0.0001 || Math.abs(dy) > 0.0001;

    // Non-blocking geometric check: lets users dismantle & place sections freely anywhere on canvas
    const check = validateRoomPlacement(
      { x: next.x, y: next.y, width: next.width, height: next.height },
      floorProject,
      roomId
    );
    if (!check.valid) {
      setInspectorWarning(null);
      notify(`Placed "${next.name}" freely on canvas (${check.reason})`);
    } else {
      setInspectorWarning(null);
      if (movedPos) {
        notify(`Moved "${next.name}"`);
      }
    }

    onUpdateProject(
      (prev) => ({
        ...prev,
        rooms: prev.rooms.map((r) => (r.id === roomId ? next : r)),
        // Carry attached furniture & electrical points along with the dismantled room section
        furniture: movedPos
          ? prev.furniture.map((f) =>
              f.roomId === roomId
                ? { ...f, x: Number((f.x + dx).toFixed(3)), y: Number((f.y + dy).toFixed(3)) }
                : f
            )
          : prev.furniture,
        points: movedPos
          ? prev.points.map((p) =>
              p.roomId === roomId
                ? { ...p, x: Number((p.x + dx).toFixed(3)), y: Number((p.y + dy).toFixed(3)) }
                : p
            )
          : prev.points,
      }),
      recordHistory
    );
  };

  const handleDismantleRoom = (roomId: string) => {
    const room = project.rooms.find((r) => r.id === roomId);
    if (!room) return;
    const { lengthM } = siteToMeters(project.site);
    const detachedX = Number((lengthM + 1.2).toFixed(2));
    handleUpdateRoom(room.id, { x: detachedX, y: room.y }, true);
    notify(`Dismantled "${room.name}" onto open canvas — drag freely anywhere to re-place`);
  };

  const handleRotateRoom = (roomId: string) => {
    const room = project.rooms.find((r) => r.id === roomId);
    if (!room) return;
    // Rotate 90° around room center or anchor at top-left, keeping valid inside site
    const swappedW = room.height;
    const swappedH = room.width;
    const checkAnchor = validateRoomPlacement(
      { x: room.x, y: room.y, width: swappedW, height: swappedH },
      floorProject,
      room.id
    );

    if (checkAnchor.valid) {
      handleUpdateRoom(
        room.id,
        {
          width: swappedW,
          height: swappedH,
          rotation: ((room.rotation ?? 0) + 90) % 360,
        },
        true
      );
      notify(`Rotated ${room.name} 90°`);
      return;
    }

    // Try nearest valid position near current center without resizing
    const nearest = findNearestValidPosition(room.x, room.y, swappedW, swappedH, floorProject, room.id);
    if (nearest) {
      handleUpdateRoom(
        room.id,
        {
          x: nearest.x,
          y: nearest.y,
          width: swappedW,
          height: swappedH,
          rotation: ((room.rotation ?? 0) + 90) % 360,
        },
        true
      );
      notify(`Rotated ${room.name} 90° and aligned to clear space`);
    } else {
      const msg = `Cannot rotate "${room.name}" 90° here — rotated footprint (${formatLength(swappedW, units)} × ${formatLength(swappedH, units)}) exceeds available space.`;
      setInspectorWarning(msg);
      notify(msg, 'warning');
    }
  };

  const handleDuplicateRoom = (roomId: string) => {
    const room = project.rooms.find((r) => r.id === roomId);
    if (!room) return;
    const spot = findNearestValidPosition(
      room.x + room.width,
      room.y,
      room.width,
      room.height,
      floorProject
    );
    if (!spot) {
      const msg = `No open space available inside the site to duplicate "${room.name}" (${formatLength(room.width, units)} × ${formatLength(room.height, units)}).`;
      setInspectorWarning(msg);
      notify(msg, 'warning');
      return;
    }

    const newId = `rm-${Date.now()}-dup`;
    const sameTypeCount = floorProject.rooms.filter((r) => r.type === room.type).length;
    const copy: RoomZone = {
      ...room,
      id: newId,
      floor: activeFloor,
      name: `${room.name.replace(/\s+\d+$/, '')} ${sameTypeCount + 1}`,
      x: spot.x,
      y: spot.y,
    };

    onUpdateProject((prev) => ({
      ...prev,
      rooms: [...prev.rooms, copy],
    }));
    setSelectedEntity({ kind: 'room', id: newId });
    setInspectorWarning(null);
    notify(`Duplicated room as "${copy.name}"`);
  };

  const handleAddCustomWall = (x1: number, y1: number, x2: number, y2: number) => {
    const { wallThickM } = siteToMeters(project.site);
    const id = `cw-${Date.now()}`;
    onUpdateProject((prev) => ({
      ...prev,
      customWalls: [
        ...prev.customWalls,
        {
          id,
          floor: activeFloor,
          x1,
          y1,
          x2,
          y2,
          thickness: Number(Math.max(0.11, wallThickM * 0.75).toFixed(3)),
          wallKind: 'internal',
        },
      ],
    }));
    setSelectedEntity({ kind: 'wall', id });
    notify(`Added wall on ${formatFloorLabel(activeFloor)} (${formatLength(Math.hypot(x2 - x1, y2 - y1), units)})`);
  };

  const handleUpdateWall = (
    wallId: string,
    patch: {
      x1?: number;
      y1?: number;
      x2?: number;
      y2?: number;
      thickness?: number;
      wallKind?: 'internal' | 'external';
      lengthM?: number;
    }
  ) => {
    let workingProject = project;
    let targetId = wallId;
    let wall = workingProject.customWalls.find((w) => w.id === targetId);

    if (!wall) {
      const seg = extractMergedWalls(floorProject, { includeHidden: true, floor: activeFloor }).find(
        (s) => s.id === wallId
      );
      if (!seg) return;
      const mat = materializeWallForEdit(workingProject, activeFloor, seg);
      workingProject = mat.project;
      targetId = mat.customWallId;
      wall = workingProject.customWalls.find((w) => w.id === targetId);
      if (!wall) return;
      setSelectedEntity({ kind: 'wall', id: targetId });
    }

    const { lengthM: siteL, widthM: siteW } = siteToMeters(workingProject.site);
    let x1 = patch.x1 ?? wall.x1;
    let y1 = patch.y1 ?? wall.y1;
    let x2 = patch.x2 ?? wall.x2;
    let y2 = patch.y2 ?? wall.y2;

    if (patch.lengthM !== undefined && patch.lengthM >= 0.2) {
      const dx = x2 - x1;
      const dy = y2 - y1;
      const curLen = Math.hypot(dx, dy) || 1;
      const ux = dx / curLen;
      const uy = dy / curLen;
      x2 = Number(Math.max(0, Math.min(siteL, x1 + ux * patch.lengthM)).toFixed(3));
      y2 = Number(Math.max(0, Math.min(siteW, y1 + uy * patch.lengthM)).toFixed(3));
    }

    const updated = updateCustomWallEndpoints(workingProject, targetId, {
      x1,
      y1,
      x2,
      y2,
      thickness: patch.thickness ?? wall.thickness,
      wallKind: patch.wallKind ?? wall.wallKind,
    });
    onUpdateProject(() => updated, true);
  };

  const handleToggleHideWall = (floorNum: number, wallId: string) => {
    const res = toggleWallVisibilityInProject(project, floorNum, wallId);
    onUpdateProject(() => res.project, true);
    notify(
      res.hidden
        ? 'Wall hidden for cutaway / cross-section view (rooms, appliances & wiring preserved — Ctrl+Z or Restore to bring back)'
        : 'Restored hidden wall'
    );
  };

  const handleRestoreAllHiddenWalls = () => {
    const res = restoreAllHiddenWallsInProject(project, activeFloor);
    if (res.restoredCount === 0) {
      notify('No hidden walls on this floor.');
      return;
    }
    onUpdateProject(() => res.project, true);
    notify(
      `Restored ${res.restoredCount} hidden wall${res.restoredCount === 1 ? '' : 's'} on ${formatFloorLabel(activeFloor)}`
    );
  };

  const handleApplyWallCutawayPreset = (preset: WallCutawayPreset) => {
    const nextProj = applyWallCutawayPreset(project, activeFloor, preset);
    onUpdateProject(() => nextProj, true);
    const labelMap: Record<WallCutawayPreset, string> = {
      front: 'Front Wall Cutaway active — interior exposed (rooms & wiring preserved)',
      'south-east': 'South + East Corner Cutaway active — cross-section view ready',
      exterior: 'All Exterior Walls hidden — interior cutaway view active',
      restore: `Restored all walls on ${formatFloorLabel(activeFloor)}`,
    };
    notify(labelMap[preset]);
  };

  const handleUpdateWallEndpoints = (
    wallId: string,
    patch: { x1?: number; y1?: number; x2?: number; y2?: number },
    recordHistory = false
  ) => {
    onUpdateProject((prev) => updateCustomWallEndpoints(prev, wallId, patch), recordHistory);
  };

  const handleMaterializeAndSelectWall = (wallSeg: MergedWallSegment): string | null => {
    if (wallSeg.source === 'custom' && wallSeg.customWallId) {
      setSelectedEntity({ kind: 'wall', id: wallSeg.customWallId });
      return wallSeg.customWallId;
    }
    const mat = materializeWallForEdit(project, wallSeg.floor ?? activeFloor, wallSeg);
    onUpdateProject(() => mat.project, true);
    setSelectedEntity({ kind: 'wall', id: mat.customWallId });
    return mat.customWallId;
  };

  const handleAddOpening = (kind: 'door' | 'window', x: number, y: number, rotation: number) => {
    const id = `op-${Date.now()}`;
    onUpdateProject((prev) => ({
      ...prev,
      openings: [
        ...prev.openings,
        {
          id,
          floor: activeFloor,
          kind,
          x,
          y,
          width: kind === 'door' ? 0.92 : 1.5,
          rotation,
        },
      ],
    }));
    setSelectedEntity({ kind: 'opening', id });
    notify(`Placed ${kind} on ${formatFloorLabel(activeFloor)}`);
  };

  const handleUpdateOpening = (
    openingId: string,
    patch: { x?: number; y?: number; width?: number; rotation?: number }
  ) => {
    onUpdateProject((prev) => ({
      ...prev,
      openings: prev.openings.map((op) => (op.id === openingId ? { ...op, ...patch } : op)),
    }));
  };

  const handleAddDimension = (x1: number, y1: number, x2: number, y2: number) => {
    onUpdateProject((prev) => ({
      ...prev,
      dimensions: [
        ...(prev.dimensions ?? []),
        { id: `dim-${Date.now()}`, floor: activeFloor, x1, y1, x2, y2 },
      ],
    }));
    notify(`Added dimension (${formatLength(Math.hypot(x2 - x1, y2 - y1), units)})`);
  };

  const handleEraseEntity = (
    entity: NonNullable<SelectedEntity> | { kind: 'dimension'; id: string }
  ) => {
    if (entity.kind === 'wall') {
      const removed = removeWallFromProject(project, activeFloor, entity.id);
      if (!removed.removed) return;
      onUpdateProject(() => removed.project, true);
      setSelectedEntities((prev) =>
        prev.filter((s) => !(s.kind === 'wall' && s.id === entity.id))
      );
      notify(
        removed.mode === 'deleted-custom'
          ? 'Removed custom wall (rooms, electrical objects & wiring preserved — Ctrl+Z to undo)'
          : 'Removed wall segment for cutaway view (rooms, electrical objects & wiring preserved — Restore All or Ctrl+Z to bring back)'
      );
      return;
    }

    const result = eraseEntityFromProject(project, entity);
    if (!result.deleted) return;

    const rm = entity.kind === 'room' ? project.rooms.find((r) => r.id === entity.id) : null;
    const pt = entity.kind === 'point' ? project.points.find((p) => p.id === entity.id) : null;
    const w = entity.kind === 'wire' ? (project.wires ?? []).find((item) => item.id === entity.id) : null;

    onUpdateProject(() => result.project, true);

    if (entity.kind !== 'dimension') {
      setSelectedEntities((prev) =>
        prev.filter((s) => !(s.kind === entity.kind && s.id === entity.id))
      );
    }

    if (entity.kind === 'room') {
      if (isolatedRoomId === entity.id) setIsolatedRoomId(null);
      notify(`Deleted room "${rm?.name ?? 'Room'}"`);
    } else if (entity.kind === 'opening') {
      notify('Deleted door/window');
    } else if (entity.kind === 'point') {
      notify(
        result.removedWireCount > 0
          ? `Deleted ${pt?.code ?? 'electrical point'} and ${result.removedWireCount} connected cable${result.removedWireCount === 1 ? '' : 's'} (Ctrl+Z to undo)`
          : `Deleted ${pt?.code ?? 'electrical point'} (Ctrl+Z to undo)`
      );
    } else if (entity.kind === 'furniture') {
      notify('Deleted furniture item');
    } else if (entity.kind === 'staircase') {
      notify('Deleted staircase');
    } else if (entity.kind === 'wire') {
      notify(`Deleted cable ${w?.code ?? ''} (connected electrical components preserved)`);
    } else if (entity.kind === 'dimension') {
      notify('Deleted dimension annotation');
    }
  };

  const handleRotateEntity = (entity: NonNullable<SelectedEntity>) => {
    if (entity.kind === 'room') {
      handleRotateRoom(entity.id);
    } else if (entity.kind === 'opening') {
      const op = project.openings.find((o) => o.id === entity.id);
      if (op) {
        handleUpdateOpening(op.id, { rotation: (op.rotation + 90) % 360 });
        notify(`Rotated ${op.kind} 90°`);
      }
    } else if (entity.kind === 'point') {
      const pt = project.points.find((p) => p.id === entity.id);
      if (pt) {
        onUpdateProject((prev) => ({
          ...prev,
          points: prev.points.map((p) =>
            p.id === pt.id ? { ...p, rotation: (p.rotation + 90) % 360 } : p
          ),
        }));
        notify(`Rotated ${pt.code} 90°`);
      }
    } else if (entity.kind === 'furniture') {
      const fn = project.furniture.find((f) => f.id === entity.id);
      if (fn) {
        onUpdateProject((prev) => ({
          ...prev,
          furniture: prev.furniture.map((f) =>
            f.id === fn.id ? { ...f, rotation: (f.rotation + 90) % 360 } : f
          ),
        }));
        notify(`Rotated ${fn.label || FURNITURE_MAP[fn.kind]?.label || fn.kind.replace(/-/g, ' ')} 90°`);
      }
    } else if (entity.kind === 'staircase') {
      const st = (project.staircases ?? []).find((s) => s.id === entity.id);
      if (st) {
        onUpdateProject((prev) => ({
          ...prev,
          staircases: (prev.staircases ?? []).map((s) =>
            s.id === st.id ? { ...s, rotation: (s.rotation + 90) % 360 } : s
          ),
        }));
        notify(`Rotated ${st.name} 90°`);
      }
    }
  };

  // --- Additive Staircase, Cable Routing, DB/Earthing, Catalogue & Camera Handlers ---

  const handleAddStaircase = (x: number, y: number) => {
    const stair = createDefaultStaircase(project, activeFloor, x, y, 'straight');
    onUpdateProject(
      (prev) => ({
        ...prev,
        staircases: [...(prev.staircases ?? []), stair],
      }),
      true
    );
    setSelectedEntity({ kind: 'staircase', id: stair.id });
    setActiveTool('select');
    notify(
      `Placed ${stair.name} (${getFloorLabel(project, stair.fromFloor)} → ${getFloorLabel(project, stair.toFloor)})`
    );
  };

  const handleMoveStaircase = (staircaseId: string, x: number, y: number) => {
    onUpdateProject(
      (prev) => ({
        ...prev,
        staircases: (prev.staircases ?? []).map((s) =>
          s.id === staircaseId ? { ...s, x, y } : s
        ),
      }),
      false
    );
  };

  const handleUpdateStaircase = (
    staircaseId: string,
    patch: Partial<StaircaseItem>,
    recordHistory = true
  ) => {
    onUpdateProject(
      (prev) => ({
        ...prev,
        staircases: (prev.staircases ?? []).map((s) =>
          s.id === staircaseId ? { ...s, ...patch } : s
        ),
      }),
      recordHistory
    );
  };

  const handleCreateWire = (
    fromPointId: string,
    toPointId: string,
    waypoints: WireWaypoint[]
  ) => {
    const fromPt = project.points.find((p) => p.id === fromPointId);
    const toPt = project.points.find((p) => p.id === toPointId);
    if (!fromPt || !toPt) return;

    if (isDuplicateWireConnection(project.wires ?? [], fromPointId, toPointId, activeWireCategory)) {
      notify(
        `A ${WIRE_CATEGORY_LABELS[activeWireCategory]} wire already connects ${fromPt.code} and ${toPt.code}.`,
        'warning'
      );
      return;
    }

    const pathCheck = validateWireRoutePath(fromPt, toPt, waypoints, project);
    if (!pathCheck.valid) {
      notify(pathCheck.reason ?? 'Cable path is invalid or zero length.', 'warning');
      return;
    }

    const targetCircuit = fromPt.circuit || toPt.circuit;
    const circuitCfg = targetCircuit ? project.circuitCableConfigs?.[targetCircuit] : undefined;
    const chosenSize = activeCableSpec.cableSizeSqMm ?? circuitCfg?.cableSizeSqMm ?? null;
    const chosenMaterial = activeCableSpec.cableMaterial ?? circuitCfg?.cableMaterial ?? 'Copper';
    const hasCustomSpec = Boolean(
      activeCableSpec.productId ||
        activeCableSpec.brand.trim() ||
        activeCableSpec.wireType.trim() ||
        activeCableSpec.specification.trim()
    );

    const newWire = createElectricalWire({
      project,
      fromPoint: fromPt,
      toPoint: toPt,
      waypoints,
      category: activeWireCategory,
      circuit: targetCircuit,
      cableMaterial: chosenMaterial,
      cableSizeSqMm: chosenSize,
      routingMode: activeWireRoutingMode,
      wireType: activeCableSpec.wireType.trim() || undefined,
      productId: activeCableSpec.productId || undefined,
      manufacturer: activeCableSpec.manufacturer.trim() || activeCableSpec.brand.trim() || undefined,
      brand: activeCableSpec.brand.trim() || activeCableSpec.manufacturer.trim() || undefined,
      productName: activeCableSpec.productName.trim() || undefined,
      modelNumber: activeCableSpec.modelNumber.trim() || undefined,
      specification: activeCableSpec.specification.trim() || undefined,
      unitPricePerM: activeCableSpec.unitPricePerM,
      gstPercent: activeCableSpec.gstPercent,
    });

    const circuitFields = buildCircuitCableWireFields(circuitCfg);
    const enrichedWire: ElectricalWire = hasCustomSpec
      ? {
          ...circuitFields,
          ...newWire,
          ...(activeCableSpec.productId
            ? {
                productId: activeCableSpec.productId,
                manufacturer: activeCableSpec.manufacturer || activeCableSpec.brand,
                brand: activeCableSpec.brand || activeCableSpec.manufacturer,
                productName: activeCableSpec.productName,
                modelNumber: activeCableSpec.modelNumber,
                specification: activeCableSpec.specification,
                unit: activeCableSpec.unit || 'm',
                unitPricePerM: activeCableSpec.unitPricePerM,
                mrpPerM: activeCableSpec.mrpPerM ?? null,
                discountPercent: activeCableSpec.discountPercent ?? null,
                gstPercent: activeCableSpec.gstPercent,
                ...(activeCableSpec.variantSku ? { variantSku: activeCableSpec.variantSku } : {}),
                ...(activeCableSpec.variantLabel
                  ? { variantLabel: activeCableSpec.variantLabel }
                  : {}),
                priceCapturedAt: activeCableSpec.priceCapturedAt ?? new Date().toISOString(),
              }
            : {}),
        }
      : {
          ...newWire,
          ...circuitFields,
        };

    onUpdateProject(
      (prev) => ({
        ...prev,
        wiringConfig:
          prev.wiringConfig && !prev.wiringConfig.showWires
            ? { ...prev.wiringConfig, showWires: true }
            : prev.wiringConfig,
        wires: [...(prev.wires ?? []), enrichedWire],
      }),
      true
    );
    setSelectedEntity({ kind: 'wire', id: enrichedWire.id });
    const wireLen = computeWireLengthMeters(enrichedWire, {
      ...project,
      wires: [...(project.wires ?? []), enrichedWire],
    });
    notify(
      `Routed ${enrichedWire.code} (${fromPt.code} → ${toPt.code}, ${wireLen.toFixed(2)} m · ${activeWireRoutingMode})`
    );
  };

  const handleUpdateWireWaypoints = (
    wireId: string,
    waypoints: WireWaypoint[],
    recordHistory = false
  ) => {
    onUpdateProject(
      (prev) => ({
        ...prev,
        wires: (prev.wires ?? []).map((w) =>
          w.id === wireId ? { ...w, waypoints } : w
        ),
      }),
      recordHistory
    );
  };

  const handleUpdateWireWaypoint = (
    wireId: string,
    index: number,
    patch: { x?: number; y?: number; z?: number },
    recordHistory = false
  ) => {
    onUpdateProject(
      (prev) => moveWireWaypointInProject(prev, wireId, index, patch),
      recordHistory
    );
  };

  const handleAddWireWaypoint = (wireId: string) => {
    const wire = (project.wires ?? []).find((w) => w.id === wireId);
    if (!wire) return;
    const fromPt = project.points.find((p) => p.id === wire.fromPointId);
    const toPt = project.points.find((p) => p.id === wire.toPointId);
    if (!fromPt || !toPt) return;
    const pts = wire.waypoints ?? [];
    const lastA = pts.length > 0 ? pts[pts.length - 1] : { x: fromPt.x, y: fromPt.y, z: fromPt.z };
    const midX = Number(((lastA.x + toPt.x) / 2).toFixed(2));
    const midY = Number(((lastA.y + toPt.y) / 2).toFixed(2));
    const midZ =
      typeof lastA.z === 'number'
        ? lastA.z
        : Number((((fromPt.z ?? 1.2) + (toPt.z ?? 1.2)) / 2).toFixed(2));
    onUpdateProject(
      (prev) => addWireWaypointToProject(prev, wireId, pts.length, { x: midX, y: midY, z: midZ }),
      true
    );
    notify(`Added waypoint #${pts.length + 1} on ${wire.code}`);
  };

  const handleDeleteWireWaypoint = (wireId: string, index: number) => {
    onUpdateProject((prev) => deleteWireWaypointFromProject(prev, wireId, index), true);
    notify(`Deleted waypoint #${index + 1}`);
  };

  const handleUpdateWire = (
    wireId: string,
    patch: Partial<ElectricalWire>,
    recordHistory = true
  ) => {
    onUpdateProject(
      (prev) => ({
        ...prev,
        wires: (prev.wires ?? []).map((w) =>
          w.id === wireId ? { ...w, ...patch } : w
        ),
      }),
      recordHistory
    );
  };

  const handleUpdateWiringConfig = (patch: Partial<WiringDisplayConfig>) => {
    onUpdateProject(
      (prev) => {
        const current = getWiringConfig(prev);
        const next: WiringDisplayConfig = { ...current, ...patch };
        // When standard changes, update wire colors that still match the previous standard's default
        const nextWires =
          patch.standard && patch.standard !== current.standard
            ? (prev.wires ?? []).map((w) => ({
                ...w,
                color: WIRE_STANDARD_COLORS[patch.standard!][w.category],
              }))
            : prev.wires;
        return {
          ...prev,
          wiringConfig: next,
          ...(nextWires ? { wires: nextWires } : {}),
        };
      },
      true
    );
  };

  const handleUpdateCircuitCableConfig = (
    circuit: CircuitId,
    patch: Partial<CircuitCableConfig>,
    applyToCircuitWires = true
  ) => {
    onUpdateProject(
      (prev) => applyCircuitCableConfigToProject(prev, circuit, patch, applyToCircuitWires),
      true
    );
  };

  const handleAddMissingDbAndEarthing = () => {
    const res = createDefaultDbAndEarthingPoints(project);
    if (res.added.length === 0) {
      notify('Distribution Board (DB) and Earthing Point are already present in this design.');
      return;
    }
    onUpdateProject(
      (prev) => {
        const built = createDefaultDbAndEarthingPoints(prev);
        return {
          ...prev,
          points: built.nextPoints,
        };
      },
      true
    );
    setSelectedEntity({ kind: 'point', id: res.added[0].id });
    setOpenDrawer('properties');
    notify(
      `Added ${res.added.map((a) => `${a.code} (${a.name})`).join(' & ')} on Ground Floor`
    );
  };

  const handleAutoRouteFromDb = () => {
    const dbCheck = createDefaultDbAndEarthingPoints(project);
    const preparedProject: ProjectData =
      dbCheck.added.length > 0 ? { ...project, points: dbCheck.nextPoints } : project;
    const routed = autoRouteUnwiredCables(preparedProject);
    if (routed.addedCount === 0 && dbCheck.added.length === 0) {
      notify('All branch electrical points are already connected with routed cables.');
      return;
    }
    const nextProj: ProjectData = {
      ...preparedProject,
      wires: routed.nextWires,
    };
    const totalLen = routed.nextWires.reduce(
      (sum, w) => sum + computeWireLengthMeters(w, nextProj),
      0
    );
    onUpdateProject(() => nextProj, true);
    notify(
      `Routed ${routed.addedCount} wall-aligned cable run${routed.addedCount === 1 ? '' : 's'} from DB-1 (Total: ${totalLen.toFixed(1)} m)`
    );
  };

  const handleFitSiteToGeometry = () => {
    const fitted = fitSiteToActualGeometry(project);
    if (!fitted.changed) {
      notify('Site boundary already encloses all room and electrical geometry.');
      return;
    }
    onUpdateProject(
      (prev) => fitSiteToActualGeometry(prev).project,
      true
    );
    notify(
      `Expanded site boundary to ${fitted.nextLength} ${project.site.units} × ${fitted.nextWidth} ${project.site.units} (all rooms preserved)`
    );
  };

  const handleAddCatalogueProductToProject = (product: ProductCatalogueItem) => {
    const mappedType: ElectricalItemType =
      product.mappedItemType ?? inferMappedItemType(product.category) ?? 'switch';
    const cat = CATALOG_MAP[mappedType];
    const targetRoom =
      (selectedRoom && getItemFloor(selectedRoom) === activeFloor ? selectedRoom : null) ??
      floorProject.rooms[0];
    const { lengthM, widthM } = siteToMeters(project.site);

    const existingCount = project.points.filter((p) => p.itemType === mappedType).length + 1;
    const code = `${cat.shortCode}-${String(existingCount).padStart(2, '0')}`;
    const offsetAngle = (existingCount * 1.35) % (Math.PI * 2);
    const rx = targetRoom ? Math.min(targetRoom.width * 0.25, 0.7) : 0.6;
    const ry = targetRoom ? Math.min(targetRoom.height * 0.25, 0.7) : 0.6;
    const px = Number(
      (
        (targetRoom ? targetRoom.x + targetRoom.width / 2 : lengthM / 2) +
        Math.cos(offsetAngle) * rx
      ).toFixed(2)
    );
    const py = Number(
      (
        (targetRoom ? targetRoom.y + targetRoom.height / 2 : widthM / 2) +
        Math.sin(offsetAngle) * ry
      ).toFixed(2)
    );

    const matchedMfr = resolveManufacturerMatch(
      catalogueManufacturers,
      product.manufacturerId,
      product.manufacturer
    );
    const newPoint: ElectricalPoint = {
      id: `pt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      floor: activeFloor,
      code,
      name: `${product.brand || product.manufacturer} ${product.productName}`.trim(),
      itemType: mappedType,
      category: cat.category,
      roomId: targetRoom?.id ?? 'site',
      x: px,
      y: py,
      z: cat.defaultMountHeight,
      rotation: 0,
      wattage: product.wattageW ?? cat.defaultWattage,
      voltage: 230,
      circuit: cat.defaultCircuit,
      unit: product.unit || 'Nos',
      unitCost: product.unitPrice ?? 0,
      mrp: product.mrp ?? null,
      discountPercent: product.discountPercent ?? null,
      productId: product.id,
      manufacturerId: matchedMfr?.id || product.manufacturerId || matchedMfr?.slug || null,
      manufacturer: matchedMfr?.name || product.manufacturer,
      brand: product.brand || matchedMfr?.name || product.manufacturer,
      modelNumber: product.modelNumber,
      specification: product.specification,
      gstPercent: product.gstPercent ?? undefined,
      variantId: product.variants?.[0]?.id ?? null,
      variantSku: product.sku || undefined,
      variantLabel: product.variants?.[0]?.label,
      priceCapturedAt: new Date().toISOString(),
    };

    onUpdateProject(
      (prev) => ({
        ...prev,
        points: [...prev.points, newPoint],
      }),
      true
    );
    setSelectedEntity({ kind: 'point', id: newPoint.id });
    setCatalogueOpen(false);
    setOpenDrawer('properties');
    notify(
      `Added ${product.manufacturer} ${product.productName} (${code}) to ${getFloorLabel(project, activeFloor)}`
    );
  };

  const handleAssignCableToCircuit = (product: ProductCatalogueItem, circuit: CircuitId) => {
    onUpdateProject((prev) => assignCatalogueCableToCircuit(prev, product, circuit), true);
    setCatalogueOpen(false);
    const priceSuffix =
      product.unitPrice !== null
        ? ` · ₹${product.unitPrice}/${product.unit || 'm'}${
            product.gstPercent !== null ? ` + ${product.gstPercent}% GST` : ''
          }`
        : '';
    notify(
      `Assigned ${product.manufacturer} ${product.productName}${
        product.cableSizeSqMm ? ` (${product.cableSizeSqMm} sq.mm)` : ''
      }${priceSuffix} to ${circuit}`,
      'success'
    );
  };

  const handleSaveCurrentCameraView = () => {
    const captured = captureCameraRef.current?.();
    if (!captured) {
      notify('Switch to 3D Preview to save the current camera angle.', 'warning');
      return;
    }
    const existingCount = (project.savedCameraViews ?? []).length;
    const namedView: SavedCameraView = {
      ...captured,
      name: savedViewLabel.trim() || `View ${existingCount + 1} (${cameraPreset.toUpperCase()})`,
    };
    onUpdateProject(
      (prev) => ({
        ...prev,
        savedCameraViews: [...(prev.savedCameraViews ?? []), namedView],
      }),
      true
    );
    setSavedViewLabel('');
    notify(`Saved 3D camera view "${namedView.name}"`);
  };

  const handleDeleteSavedCameraView = (viewId: string) => {
    onUpdateProject(
      (prev) => ({
        ...prev,
        savedCameraViews: (prev.savedCameraViews ?? []).filter((v) => v.id !== viewId),
      }),
      true
    );
    notify('Removed saved camera view');
  };

  // --- Electrical helpers (preserved & multi-floor + room-isolation + 10-category library aware) ---
  const handlePlaceElectrical = (itemType: ElectricalItemType, libraryItemId?: string) => {
    const libItem = libraryItemId ? ELECTRICAL_LIBRARY_BY_ID[libraryItemId] : undefined;
    const effectiveType: ElectricalItemType = libItem?.itemType ?? itemType;

    // Support placing electrical components directly inside a custom wall-enclosed 2D area
    if (
      viewMode === '2d' &&
      activeArea2D &&
      activeArea2D.floor === activeFloor &&
      activeArea2D.source === 'enclosed-walls'
    ) {
      const existingCount =
        project.points.filter((p) =>
          libraryItemId ? p.libraryItemId === libraryItemId : p.itemType === effectiveType
        ).length + 1;
      const offsetAngle = (existingCount * 1.35) % (Math.PI * 2);
      const rx = Math.min(activeArea2D.bounds.width * 0.24, 0.65);
      const ry = Math.min(activeArea2D.bounds.height * 0.24, 0.65);
      const clamped = clampPointToArea(
        activeArea2D.centroid.x + Math.cos(offsetAngle) * rx,
        activeArea2D.centroid.y + Math.sin(offsetAngle) * ry,
        activeArea2D
      );
      handlePlacePointAt(effectiveType, clamped.x, clamped.y, '', libraryItemId);
      return;
    }

    const activeArea2DRoom =
      viewMode === '2d' &&
      activeArea2D &&
      activeArea2D.floor === activeFloor &&
      activeArea2D.roomId
        ? floorProject.rooms.find((r) => r.id === activeArea2D.roomId) ?? null
        : null;

    const targetRoom =
      activeArea2DRoom ??
      (isolatedRoom && getItemFloor(isolatedRoom) === activeFloor ? isolatedRoom : null) ??
      (selectedRoom && getItemFloor(selectedRoom) === activeFloor ? selectedRoom : null) ??
      floorProject.rooms[0];
    if (!targetRoom) {
      notify(
        `Create at least one room on ${formatFloorLabel(activeFloor)} first, or click on the 2D floor plan to place electrical items.`,
        'warning'
      );
      setPendingPlaceItem(effectiveType);
      setPendingPlaceLibraryId(libraryItemId ?? null);
      setViewMode('2d');
      return;
    }

    const existingCount =
      project.points.filter((p) =>
        libraryItemId ? p.libraryItemId === libraryItemId : p.itemType === effectiveType
      ).length + 1;
    const offsetAngle = (existingCount * 1.35) % (Math.PI * 2);
    const rx = Math.min(targetRoom.width * 0.26, 0.75);
    const ry = Math.min(targetRoom.height * 0.26, 0.75);
    const px = Number((targetRoom.x + targetRoom.width / 2 + Math.cos(offsetAngle) * rx).toFixed(2));
    const py = Number((targetRoom.y + targetRoom.height / 2 + Math.sin(offsetAngle) * ry).toFixed(2));

    const placed = placeElectricalPointInRoom(project, effectiveType, targetRoom.id, px, py, {
      libraryItemId,
    });
    if (!placed) return;
    const newPoint = placed.point;

    onUpdateProject((prev) => {
      const res = placeElectricalPointInRoom(prev, effectiveType, targetRoom.id, px, py, {
        libraryItemId,
      });
      if (!res) return prev;
      return {
        ...res.project,
        points: [...prev.points, newPoint],
        ...(prev.summaryOverrides?.deletedBoqKeys?.includes(effectiveType)
          ? {
              summaryOverrides: {
                ...prev.summaryOverrides,
                deletedBoqKeys: prev.summaryOverrides.deletedBoqKeys.filter(
                  (k) => k !== effectiveType
                ),
              },
            }
          : {}),
      };
    });

    setSelectedEntity({ kind: 'point', id: newPoint.id });
    setInspectorShowAllCompanySkus(false);
    notify(`Placed ${newPoint.name} (${newPoint.wattage} W) in ${targetRoom.name}`);
  };

  const handlePlacePointAt = (
    itemType: ElectricalItemType,
    x: number,
    y: number,
    roomId: string,
    libraryItemId?: string
  ) => {
    const resolvedLibId = libraryItemId ?? pendingPlaceLibraryId ?? undefined;
    const libItem = resolvedLibId ? ELECTRICAL_LIBRARY_BY_ID[resolvedLibId] : undefined;
    const effectiveType: ElectricalItemType = libItem?.itemType ?? itemType;
    const inCustomEnclosedArea =
      viewMode === '2d' &&
      !!activeArea2D &&
      activeArea2D.floor === activeFloor &&
      activeArea2D.source === 'enclosed-walls';
    const effectiveRoomId =
      viewMode === '2d' && activeArea2D && activeArea2D.floor === activeFloor
        ? (activeArea2D.roomId ?? '')
        : isolatedRoom
          ? isolatedRoom.id
          : roomId;
    const targetRoom = inCustomEnclosedArea
      ? undefined
      : floorProject.rooms.find((r) => r.id === effectiveRoomId) ??
        (effectiveRoomId ? undefined : floorProject.rooms[0]);

    if (targetRoom) {
      const placed = placeElectricalPointInRoom(project, effectiveType, targetRoom.id, x, y, {
        libraryItemId: resolvedLibId,
      });
      if (placed) {
        const newPoint = placed.point;
        onUpdateProject((prev) => ({
          ...prev,
          points: [...prev.points, newPoint],
          ...(prev.summaryOverrides?.deletedBoqKeys?.includes(effectiveType)
            ? {
                summaryOverrides: {
                  ...prev.summaryOverrides,
                  deletedBoqKeys: prev.summaryOverrides.deletedBoqKeys.filter(
                    (k) => k !== effectiveType
                  ),
                },
              }
            : {}),
        }));
        setSelectedEntity({ kind: 'point', id: newPoint.id });
        setPendingPlaceItem(null);
        setPendingPlaceLibraryId(null);
        setInspectorShowAllCompanySkus(false);
        notify(`Placed ${newPoint.name} (${newPoint.x}m, ${newPoint.y}m, Z=${newPoint.z}m)`);
        return;
      }
    }

    const cat = CATALOG_MAP[effectiveType];
    const usedCodes = new Set(project.points.map((p) => p.code));
    const codePrefix = libItem ? libItem.shortCode : cat.shortCode;
    let idx = 1;
    let code = `${codePrefix}-${String(idx).padStart(2, '0')}`;
    while (usedCodes.has(code)) {
      idx += 1;
      code = `${codePrefix}-${String(idx).padStart(2, '0')}`;
    }
    const newPoint: ElectricalPoint = {
      id: `pt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      floor: activeFloor,
      code,
      name: libItem ? libItem.name : `${cat.label.replace(/s$/, '')} — Site`,
      itemType: effectiveType,
      category: cat.category,
      roomId: '',
      x,
      y,
      z: libItem ? libItem.defaultMountHeight : cat.defaultMountHeight,
      rotation: 0,
      wattage: libItem ? libItem.defaultWattage : cat.defaultWattage,
      voltage: 230,
      circuit: libItem ? libItem.defaultCircuit : cat.defaultCircuit,
      unit: libItem ? libItem.unit : 'Nos',
      unitCost: libItem ? 0 : cat.unitCost,
      ...(libItem
        ? {
            libraryItemId: libItem.id,
            libraryCategory: libItem.category,
            librarySubcategory: libItem.name,
          }
        : {}),
    };

    onUpdateProject((prev) => ({
      ...prev,
      points: [...prev.points, newPoint],
      ...(prev.summaryOverrides?.deletedBoqKeys?.includes(effectiveType)
        ? {
            summaryOverrides: {
              ...prev.summaryOverrides,
              deletedBoqKeys: prev.summaryOverrides.deletedBoqKeys.filter(
                (k) => k !== effectiveType
              ),
            },
          }
        : {}),
    }));
    setSelectedEntity({ kind: 'point', id: newPoint.id });
    setPendingPlaceItem(null);
    setPendingPlaceLibraryId(null);
    setInspectorShowAllCompanySkus(false);
    notify(`Placed ${newPoint.name} on ${formatFloorLabel(activeFloor)}`);
  };

  const handleUpdateSelectedPoint = (patch: Partial<ElectricalPoint>, recordHistory = false) => {
    if (!selectedPoint) return;
    onUpdateProject(
      (prev) => ({
        ...prev,
        points: prev.points.map((p) => (p.id === selectedPoint.id ? { ...p, ...patch } : p)),
      }),
      recordHistory
    );
  };

  const handleMovePoint = (pointId: string, x: number, y: number, roomId: string) => {
    onUpdateProject(
      (prev) => ({
        ...prev,
        points: prev.points.map((p) =>
          p.id === pointId ? { ...p, x, y, roomId: roomId || p.roomId } : p
        ),
      }),
      false
    );
  };

  // --- Ctrl + Left Click Free Duplication Handlers (2D & 3D) ---
  const handleDuplicatePoint = (pointId: string): ElectricalPoint | null => {
    const src = project.points.find((p) => p.id === pointId);
    if (!src) return null;
    const cat = CATALOG_MAP[src.itemType];
    const targetFloor = getItemFloor(src);
    const { lengthM, widthM } = siteToMeters(project.site);
    const existingCount = project.points.filter((p) => p.itemType === src.itemType).length + 1;
    const shortCode = cat?.shortCode ?? 'PT';
    const nextCode = `${shortCode}-${String(existingCount).padStart(2, '0')}`;

    // Slight visible offset so quick Ctrl+Click clearly separates the duplicate, clamped cleanly
    const nextX = Number(Math.min(lengthM - 0.25, Math.max(0.25, src.x + 0.65)).toFixed(2));
    const nextY = Number(Math.min(widthM - 0.25, Math.max(0.25, src.y + 0.45)).toFixed(2));
    const floorRooms = project.rooms.filter((r) => getItemFloor(r) === targetFloor);
    const targetRoom =
      floorRooms.find(
        (r) => nextX >= r.x && nextX <= r.x + r.width && nextY >= r.y && nextY <= r.y + r.height
      ) ?? floorRooms.find((r) => r.id === src.roomId);

    const duplicated: ElectricalPoint = {
      ...src,
      id: `pt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      floor: targetFloor,
      code: nextCode,
      roomId: targetRoom?.id ?? src.roomId,
      x: nextX,
      y: nextY,
    };

    onUpdateProject((prev) => ({
      ...prev,
      points: [...prev.points, duplicated],
      ...(prev.summaryOverrides?.deletedBoqKeys?.includes(src.itemType)
        ? {
            summaryOverrides: {
              ...prev.summaryOverrides,
              deletedBoqKeys: prev.summaryOverrides.deletedBoqKeys.filter(
                (k) => k !== src.itemType
              ),
            },
          }
        : {}),
    }));
    setSelectedEntity({ kind: 'point', id: duplicated.id });
    notify(`Duplicated ${src.code} as ${duplicated.code} — drag freely to position`);
    return duplicated;
  };

  const handleDuplicateRoomFree = (roomId: string): RoomZone | null => {
    const src = project.rooms.find((r) => r.id === roomId);
    if (!src) return null;
    const targetFloor = getItemFloor(src);
    const sameTypeCount = floorProject.rooms.filter((r) => r.type === src.type).length;
    const spot = findNearestValidPosition(
      src.x + src.width,
      src.y,
      src.width,
      src.height,
      floorProject
    );
    const copy: RoomZone = {
      ...src,
      id: `rm-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      floor: targetFloor,
      name: `${src.name.replace(/\s+\d+$/, '')} ${sameTypeCount + 1}`,
      x: spot ? spot.x : Number((src.x + 0.7).toFixed(2)),
      y: spot ? spot.y : Number((src.y + 0.7).toFixed(2)),
    };
    onUpdateProject((prev) => ({
      ...prev,
      rooms: [...prev.rooms, copy],
    }));
    setSelectedEntity({ kind: 'room', id: copy.id });
    notify(`Duplicated "${src.name}" as "${copy.name}" — drag freely to position`);
    return copy;
  };

  const handleDuplicateOpening = (openingId: string): ArchitecturalOpening | null => {
    const src = project.openings.find((o) => o.id === openingId);
    if (!src) return null;
    const copy: ArchitecturalOpening = {
      ...src,
      id: `op-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      floor: getItemFloor(src),
      x: Number((src.x + 0.6).toFixed(2)),
      y: Number((src.y + 0.4).toFixed(2)),
    };
    onUpdateProject((prev) => ({
      ...prev,
      openings: [...prev.openings, copy],
    }));
    setSelectedEntity({ kind: 'opening', id: copy.id });
    notify(`Duplicated ${src.kind} — drag freely to position`);
    return copy;
  };

  const handleMoveOpening = (openingId: string, x: number, y: number) => {
    onUpdateProject(
      (prev) => ({
        ...prev,
        openings: prev.openings.map((o) => (o.id === openingId ? { ...o, x, y } : o)),
      }),
      false
    );
  };

  const handleDuplicateWall = (wallId: string) => {
    const src = project.customWalls.find((w) => w.id === wallId);
    if (!src) return;
    const copy = {
      ...src,
      id: `cw-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      floor: getItemFloor(src),
      x1: Number((src.x1 + 0.5).toFixed(2)),
      y1: Number((src.y1 + 0.5).toFixed(2)),
      x2: Number((src.x2 + 0.5).toFixed(2)),
      y2: Number((src.y2 + 0.5).toFixed(2)),
    };
    onUpdateProject((prev) => ({
      ...prev,
      customWalls: [...prev.customWalls, copy],
    }));
    setSelectedEntity({ kind: 'wall', id: copy.id });
    notify('Duplicated custom wall');
  };

  const handleDuplicateFurniture = (furnitureId: string): FurnitureItem | null => {
    const src = project.furniture.find((f) => f.id === furnitureId);
    if (!src) return null;
    const { lengthM, widthM } = siteToMeters(project.site);
    const copy: FurnitureItem = {
      ...src,
      id: `fn-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      floor: getItemFloor(src),
      x: Number(Math.min(lengthM - 0.4, Math.max(0.4, src.x + 0.7)).toFixed(2)),
      y: Number(Math.min(widthM - 0.4, Math.max(0.4, src.y + 0.5)).toFixed(2)),
    };
    onUpdateProject((prev) => ({
      ...prev,
      furniture: [...prev.furniture, copy],
    }));
    setSelectedEntity({ kind: 'furniture', id: copy.id });
    notify(`Duplicated ${src.kind.replace('-', ' ')} — drag freely to position`);
    return copy;
  };

  const handleMoveFurniture = (furnitureId: string, x: number, y: number, roomId: string) => {
    onUpdateProject(
      (prev) => ({
        ...prev,
        furniture: prev.furniture.map((f) =>
          f.id === furnitureId ? { ...f, x, y, roomId: roomId || f.roomId } : f
        ),
      }),
      false
    );
  };

  const handleUpdateFurnitureById = (
    furnitureId: string,
    patch: Partial<FurnitureItem>,
    recordHistory = true
  ) => {
    onUpdateProject(
      (prev) => ({
        ...prev,
        furniture: prev.furniture.map((f) =>
          f.id === furnitureId ? { ...f, ...patch } : f
        ),
      }),
      recordHistory
    );
  };

  const handleRotateFurnitureBy = (furnitureId: string, deltaDeg: number) => {
    const fn = project.furniture.find((f) => f.id === furnitureId);
    if (!fn) return;
    const nextRot = ((fn.rotation + deltaDeg) % 360 + 360) % 360;
    handleUpdateFurnitureById(furnitureId, { rotation: nextRot }, true);
  };

  const handleUpdateSelectedFurniture = (
    patch: Partial<FurnitureItem>,
    recordHistory = true
  ) => {
    if (!selectedFurniture) return;
    handleUpdateFurnitureById(selectedFurniture.id, patch, recordHistory);
  };

  // --- Find Component Panel Navigation Handlers ---
  const handleSelectFindResult = (result: StudioSearchResult, index: number) => {
    setFindActiveIndex(index);
    if (result.source === 'placed' && result.entity) {
      handleFocusAndSelectEntity(result.entity);
      notify(`Selected "${result.title}" (${result.badge})`);
    } else if (result.source === 'library') {
      if (result.libraryKind === 'electrical' && result.electricalType) {
        handlePlaceElectrical(result.electricalType);
        setFindOpen(false);
      } else if (result.libraryKind === 'furniture' && result.furnitureKind) {
        handlePlaceFurnitureFromLibrary(result.furnitureKind);
        setFindOpen(false);
      } else if (result.libraryKind === 'room' && result.roomType) {
        setFindOpen(false);
        handleOpenRoomLibraryModal(result.roomType);
      }
    }
  };

  const handleStepFindResult = (delta: 1 | -1) => {
    if (findResults.length === 0) return;
    const nextIdx = (findActiveIndex + delta + findResults.length) % findResults.length;
    setFindActiveIndex(nextIdx);
    const nextRes = findResults[nextIdx];
    if (nextRes?.source === 'placed' && nextRes.entity) {
      handleFocusAndSelectEntity(nextRes.entity);
    }
  };

  const handleSiteChange = <K extends keyof SiteConfig>(field: K, value: SiteConfig[K]) => {
    if (field === 'floors') {
      const safe = setProjectFloorCountSafely(project, Number(value));
      if (safe.blockedReason) {
        notify(safe.blockedReason, 'warning');
        return;
      }
      onUpdateProject(() => safe.project, true);
      return;
    }

    onUpdateProject((prev) => {
      const nextSite = { ...prev.site, [field]: value };
      return {
        ...prev,
        site: nextSite,
      };
    });

    if (field === 'length' || field === 'width') {
      const nextSite = { ...project.site, [field]: value };
      const { lengthM: nextL, widthM: nextW } = siteToMeters(nextSite);
      const overflowRooms = project.rooms.filter(
        (r) => r.x + r.width > nextL + 0.04 || r.y + r.height > nextW + 0.04
      );
      if (overflowRooms.length > 0) {
        notify(
          `Validation Error: ${overflowRooms.length} room(s) now exceed the ${nextSite.length} × ${nextSite.width} ${nextSite.units} site boundary. Resize rooms or expand site dimensions.`,
          'warning'
        );
      }
    }
  };

  const handleSaveAsSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = saveAsName.trim();
    if (trimmed.length < 2 || /[<>:"/\\|?*]/.test(trimmed)) {
      setSaveAsError('Enter a valid project name (2+ characters, no special file characters).');
      return;
    }
    onSaveAsProject(trimmed);
    setShowSaveAsModal(false);
    setSaveAsError(null);
    notify(`Saved project copy as "${trimmed}"`);
  };

  const handleImportFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const raw = String(reader.result ?? '');
      const preview = projectStorage.parseNativeProjectFile(raw);
      if (!preview) {
        notify(
          `Could not parse "${file.name}". Please select a valid Blue Space (.bluespace or .json) file.`,
          'warning'
        );
        return;
      }
      setImportPreview(preview);
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleConfirmSafeImport = (finalName: string) => {
    if (!importPreview) return;
    const renamedProject: ProjectData = {
      ...importPreview.project,
      name: finalName,
    };
    const serialized = projectStorage.exportNativeBluespace(renamedProject);
    const result = onImportProject(serialized);
    setImportPreview(null);
    if (result.ok) {
      notify(`Imported "${finalName}" as a new project (existing projects preserved)`);
    } else {
      notify(result.error ?? 'Failed to import project file.', 'warning');
    }
  };

  const selectedRoomArea = selectedRoom
    ? formatArea(selectedRoom.width * selectedRoom.height, units)
    : '—';

  const inspectorBadgeLabel = allSelected
    ? 'ALL SELECTED'
    : selectedEntities.length > 1
      ? `${selectedEntities.length} SELECTED`
      : selectedRoom
        ? 'ROOM'
        : selectedWall
          ? 'WALL'
          : selectedOpening
            ? selectedOpening.kind
            : selectedStaircase
              ? 'STAIRCASE'
              : selectedWire
                ? 'CABLE'
                : selectedPoint
                  ? selectedPoint.itemType === 'distribution_board'
                    ? 'DIST. BOARD'
                    : selectedPoint.itemType === 'earthing_point'
                      ? 'EARTHING'
                      : 'ELECTRICAL'
                  : selectedFurniture
                    ? 'FURNITURE'
                    : 'SITE';

  return (
    <div className="min-h-screen lg:h-screen lg:overflow-hidden flex flex-col bg-surface text-on-surface">
      {/* Shared Top Navigation */}
      <Navbar
        activeScreen="studio"
        onNavigate={onNavigate}
        compact={true}
      />

      {/* PHASE 3 TOP TOOLBAR */}
      <div className="px-gutter-md py-gutter-xs bg-surface-container-low border-b border-outline-variant flex flex-wrap items-center justify-between gap-gutter-sm">
        {/* Left: Project Selector + Save / Save As / Export */}
        <div className="flex flex-wrap items-center gap-gutter-sm min-w-0">
          <div className="flex items-center gap-gutter-xs bg-surface-container border border-outline-variant rounded-sm px-gutter-sm py-1">
            <span className="material-symbols-outlined text-primary text-[16px] shrink-0" aria-hidden="true">
              folder_open
            </span>
            <select
              aria-label="Active Project"
              value={project.id}
              onChange={(e) => {
                onSwitchProject(e.target.value);
                setSelectedEntity(null);
                setPanOffset({ x: 0, y: 0 });
                setZoom(100);
              }}
              className="bg-transparent font-title text-title-sm text-on-surface focus:outline-none focus:text-primary cursor-pointer truncate max-w-[200px]"
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id} className="bg-surface-container text-on-surface">
                  {p.name}
                </option>
              ))}
            </select>
          </div>

          <button
            type="button"
            onClick={() => {
              onSaveProject();
              notify(`Saved "${project.name}" to workspace`);
            }}
            title="Save Project (Ctrl+S)"
            className="inline-flex items-center gap-1 px-gutter-sm py-1 rounded-sm bg-surface-container-high border border-outline text-on-surface hover:border-primary font-label text-label-sm cursor-pointer"
          >
            <span className="material-symbols-outlined text-[15px]" aria-hidden="true">save</span>
            <span>Save</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setSaveAsName(`${project.name} (Copy)`);
              setSaveAsError(null);
              setShowSaveAsModal(true);
            }}
            className="inline-flex items-center gap-1 px-gutter-sm py-1 rounded-sm bg-surface-container border border-outline-variant text-on-surface-variant hover:text-on-surface hover:border-outline font-label text-label-sm cursor-pointer"
          >
            <span className="material-symbols-outlined text-[15px]" aria-hidden="true">save_as</span>
            <span>Save As</span>
          </button>

          {onOpenCloudFiles && (
            <button
              type="button"
              onClick={onOpenCloudFiles}
              title="Project Cloud Attachments & Version History"
              className="inline-flex items-center gap-1 px-gutter-sm py-1 rounded-sm bg-surface-container border border-outline-variant text-on-surface-variant hover:text-primary hover:border-primary font-label text-label-sm cursor-pointer"
            >
              <span className="material-symbols-outlined text-[15px]" aria-hidden="true">cloud_queue</span>
              <span>Files</span>
            </button>
          )}

          {onOpenVersionHistory && (
            <button
              type="button"
              onClick={onOpenVersionHistory}
              title="View & Restore Cloud Project Versions"
              className="inline-flex items-center gap-1 px-gutter-sm py-1 rounded-sm bg-surface-container border border-outline-variant text-on-surface-variant hover:text-primary hover:border-primary font-label text-label-sm cursor-pointer"
            >
              <span className="material-symbols-outlined text-[15px]" aria-hidden="true">history</span>
              <span>Versions</span>
            </button>
          )}

          {/* AI Drawing Import Direct Entry Point */}
          <button
            type="button"
            onClick={() => setAiDrawingModalOpen(true)}
            title="Convert a PDF, PNG, or JPG drawing into an editable 2D Blue Space model"
            className="inline-flex items-center gap-1 px-gutter-sm py-1 rounded-sm bg-primary-container/40 border border-primary/60 text-primary hover:bg-primary hover:text-on-primary font-label text-label-sm cursor-pointer whitespace-nowrap"
          >
            <span className="material-symbols-outlined text-[15px]" aria-hidden="true">auto_awesome</span>
            <span>AI Drawing Import</span>
          </button>

          {/* Export & Import Dropdown */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setShowExportMenu((v) => !v)}
              className="inline-flex items-center gap-1 px-gutter-sm py-1 rounded-sm bg-surface-container border border-outline-variant text-on-surface-variant hover:text-on-surface hover:border-primary font-label text-label-sm cursor-pointer"
            >
              <span className="material-symbols-outlined text-[15px]" aria-hidden="true">download</span>
              <span>Export</span>
              <span className="material-symbols-outlined text-[14px]" aria-hidden="true">expand_more</span>
            </button>

            {showExportMenu && (
              <div
                className="absolute left-0 top-full mt-1 w-64 z-40 bg-surface-container border border-outline rounded-md shadow-xl py-1 flex flex-col"
                onMouseLeave={() => setShowExportMenu(false)}
              >
                <button
                  type="button"
                  onClick={() => {
                    setShowExportMenu(false);
                    if (!ensureExportAuthorized()) return;
                    downloadNativeBluespace(project);
                    notify(`Downloaded lossless native project (${project.name}.bluespace)`);
                  }}
                  className="px-gutter-md py-gutter-xs text-left font-label text-label-sm text-primary hover:bg-surface-container-high flex items-center gap-gutter-sm cursor-pointer"
                >
                  <span className="material-symbols-outlined text-primary text-[16px]">deployed_code</span>
                  <span>Download Native (.bluespace)</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowExportMenu(false);
                    if (!ensureExportAuthorized()) return;
                    downloadProjectJson(project);
                    notify(`Downloaded ${project.name}.json`);
                  }}
                  className="px-gutter-md py-gutter-xs text-left font-label text-label-sm text-on-surface hover:bg-surface-container-high flex items-center gap-gutter-sm cursor-pointer"
                >
                  <span className="material-symbols-outlined text-primary text-[16px]">data_object</span>
                  <span>Download JSON (.json)</span>
                </button>
                <div className="my-1 border-t border-outline-variant" />
                <button
                  type="button"
                  onClick={() => {
                    setShowExportMenu(false);
                    if (!ensureExportAuthorized()) return;
                    setPdfModalOpen(true);
                  }}
                  className="px-gutter-md py-gutter-xs text-left font-label text-label-sm text-secondary hover:bg-surface-container-high flex items-center gap-gutter-sm cursor-pointer"
                >
                  <span className="material-symbols-outlined text-secondary text-[16px]">auto_stories</span>
                  <span>Drawing Package (Multi-Page PDF)...</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowExportMenu(false);
                    if (!ensureExportAuthorized()) return;
                    void downloadExcelBoq(project)
                      .then(() => {
                        notify(
                          `Exported multi-sheet Excel BOQ (.xlsx) for "${project.name}"`,
                          'success'
                        );
                      })
                      .catch((err) => {
                        notify(
                          err instanceof Error
                            ? `Excel BOQ export failed: ${err.message}`
                            : 'Excel BOQ export failed.',
                          'error'
                        );
                      });
                  }}
                  className="px-gutter-md py-gutter-xs text-left font-label text-label-sm text-on-surface hover:bg-surface-container-high flex items-center gap-gutter-sm cursor-pointer"
                >
                  <span className="material-symbols-outlined text-secondary text-[16px]">table_view</span>
                  <span>Export Excel BOQ (.xlsx)</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowExportMenu(false);
                    if (!ensureExportAuthorized()) return;
                    downloadFloorPlanPdf(project, activeFloor);
                    notify(`Exported ${project.name} (${getFloorLabel(project, activeFloor)}) PDF`);
                  }}
                  className="px-gutter-md py-gutter-xs text-left font-label text-label-sm text-on-surface hover:bg-surface-container-high flex items-center gap-gutter-sm cursor-pointer"
                >
                  <span className="material-symbols-outlined text-secondary text-[16px]">picture_as_pdf</span>
                  <span>Export Active Floor (PDF)</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowExportMenu(false);
                    if (!ensureExportAuthorized()) return;
                    downloadFloorPlanPng(project, activeFloor);
                    notify(`Exported ${project.name} (${getFloorLabel(project, activeFloor)}) PNG`);
                  }}
                  className="px-gutter-md py-gutter-xs text-left font-label text-label-sm text-on-surface hover:bg-surface-container-high flex items-center gap-gutter-sm cursor-pointer"
                >
                  <span className="material-symbols-outlined text-primary text-[16px]">image</span>
                  <span>Export Active Floor (PNG)</span>
                </button>
                <div className="my-1 border-t border-outline-variant" />
                <button
                  type="button"
                  onClick={() => {
                    setShowExportMenu(false);
                    handleExportValidatedDxf();
                  }}
                  className="px-gutter-md py-gutter-xs text-left font-label text-label-sm text-primary hover:bg-surface-container-high flex items-center gap-gutter-sm cursor-pointer"
                >
                  <span className="material-symbols-outlined text-primary text-[16px]">architecture</span>
                  <span>Export Editable CAD (.dxf)</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowExportMenu(false);
                    void handleExportNativeDwg();
                  }}
                  className={`px-gutter-md py-gutter-xs text-left font-label text-label-sm hover:bg-surface-container-high flex items-center gap-gutter-sm cursor-pointer ${
                    cadCapabilities?.dwgReady ? 'text-on-surface' : 'text-on-surface-variant'
                  }`}
                  title={
                    cadCapabilities?.dwgReady
                      ? `Native DWG via ${cadCapabilities.dwgEngine}`
                      : cadCapabilities?.dwgReason ||
                        'Native DWG requires an installed ODA/LibreDWG converter on the server (DXF is never renamed as DWG)'
                  }
                >
                  <span className="material-symbols-outlined text-[16px]">deployed_code_alert</span>
                  <span>
                    Export Native DWG (.dwg)
                    {!cadCapabilities?.dwgReady ? ' — Needs Engine' : ''}
                  </span>
                </button>
                <div className="my-1 border-t border-outline-variant" />
                <button
                  type="button"
                  onClick={() => {
                    setShowExportMenu(false);
                    importInputRef.current?.click();
                  }}
                  className="px-gutter-md py-gutter-xs text-left font-label text-label-sm text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high flex items-center gap-gutter-sm cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[16px]">upload_file</span>
                  <span>Import (.bluespace / .json)</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowExportMenu(false);
                    setAiDrawingModalOpen(true);
                  }}
                  className="px-gutter-md py-gutter-xs text-left font-label text-label-sm text-primary hover:bg-surface-container-high flex items-center gap-gutter-sm cursor-pointer"
                >
                  <span className="material-symbols-outlined text-primary text-[16px]">auto_awesome</span>
                  <span>AI Drawing Import (PDF / Image)...</span>
                </button>
              </div>
            )}
            <input
              ref={importInputRef}
              type="file"
              accept=".bluespace,.json,application/json"
              className="hidden"
              onChange={handleImportFileChange}
            />
          </div>
        </div>

        {/* Right: Simulink Editing Controls (Find, Undo/Redo, Copy/Paste/Duplicate/Rotate/Delete/Select All), Zoom, 2D/3D, Summary */}
        <div className="flex flex-wrap items-center gap-gutter-xs">
          {/* Find Component (Ctrl+F) */}
          <button
            type="button"
            onClick={() => {
              setOpenDrawer(null);
              setFindOpen((prev) => !prev);
            }}
            title="Find Component (Ctrl+F)"
            aria-label="Find Component"
            className={`inline-flex items-center gap-1 px-2 py-1 rounded-sm border font-label text-label-sm cursor-pointer whitespace-nowrap transition-colors ${
              findOpen
                ? 'bg-primary text-on-primary border-primary'
                : 'bg-surface-container border-outline-variant text-on-surface-variant hover:text-primary hover:border-primary'
            }`}
          >
            <span className="material-symbols-outlined text-[15px]" aria-hidden="true">search</span>
            <span>Find</span>
            <span className="font-mono text-[10px] opacity-75 hidden xl:inline">Ctrl+F</span>
          </button>

          {/* Component Operations: Rotate / Delete */}
          <div className="inline-flex items-center rounded-sm border border-outline-variant bg-surface-container">
            <button
              type="button"
              disabled={selectedEntities.length === 0 && !allSelected}
              onClick={handleRotateSelection}
              title="Rotate Selected 90°"
              aria-label="Rotate Selected"
              className="px-1.5 py-1 text-on-surface-variant hover:text-primary hover:bg-surface-container-high border-r border-outline-variant disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
            >
              <span className="material-symbols-outlined text-[15px]" aria-hidden="true">rotate_right</span>
            </button>
            <button
              type="button"
              disabled={selectedEntities.length === 0 && !allSelected}
              onClick={handleDeleteSelection}
              title="Delete Selected (Delete / Backspace)"
              aria-label="Delete Selected"
              className="px-1.5 py-1 text-on-surface-variant hover:text-error hover:bg-error/10 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
            >
              <span className="material-symbols-outlined text-[15px]" aria-hidden="true">delete</span>
            </button>
          </div>

          {/* Zoom In / Out / Fit to Screen */}
          <div className="inline-flex items-center rounded-sm border border-outline-variant bg-surface-container">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(40, z - 15))}
              title="Zoom Out"
              aria-label="Zoom Out"
              className="px-1.5 py-1 text-on-surface-variant hover:text-on-surface cursor-pointer"
            >
              <span className="material-symbols-outlined text-[16px]" aria-hidden="true">zoom_out</span>
            </button>
            <span className="px-1.5 font-mono text-mono-sm text-on-surface tabular-nums">
              {zoom}%
            </span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(250, z + 15))}
              title="Zoom In"
              aria-label="Zoom In"
              className="px-1.5 py-1 text-on-surface-variant hover:text-on-surface cursor-pointer"
            >
              <span className="material-symbols-outlined text-[16px]" aria-hidden="true">zoom_in</span>
            </button>
            <button
              type="button"
              onClick={handleFitToScreen}
              title="Fit to Screen"
              className="px-2 py-1 border-l border-outline-variant font-label text-label-sm text-on-surface-variant hover:text-primary cursor-pointer"
            >
              Fit
            </button>
          </div>

          {/* Separate Dropdown 1: View Mode (2D View / 3D Preview) */}
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setShowExportMenu(false);
                setOpenToolbarDropdown((prev) => (prev === 'view' ? null : 'view'));
              }}
              title="Switch between 2D View and 3D Preview"
              className="inline-flex items-center gap-1 px-gutter-sm py-1 rounded-sm bg-primary text-on-primary border border-primary font-label text-label-sm cursor-pointer whitespace-nowrap"
            >
              <span className="material-symbols-outlined text-[15px]" aria-hidden="true">
                {viewMode === '2d' ? 'grid_on' : 'view_in_ar'}
              </span>
              <span>{viewMode === '2d' ? '2D View' : '3D Preview'}</span>
              <span className="material-symbols-outlined text-[14px]" aria-hidden="true">expand_more</span>
            </button>

            {openToolbarDropdown === 'view' && (
              <div
                className="absolute right-0 top-full mt-1 w-44 z-40 bg-surface-container border border-outline rounded-md shadow-xl py-1 flex flex-col"
                onMouseLeave={() => setOpenToolbarDropdown(null)}
              >
                <button
                  type="button"
                  onClick={() => {
                    setViewMode('2d');
                    setOpenToolbarDropdown(null);
                  }}
                  className={`px-gutter-md py-gutter-xs text-left font-label text-label-sm hover:bg-surface-container-high flex items-center justify-between gap-2 cursor-pointer ${
                    viewMode === '2d' ? 'text-primary' : 'text-on-surface'
                  }`}
                >
                  <span className="inline-flex items-center gap-gutter-xs">
                    <span className="material-symbols-outlined text-[16px]" aria-hidden="true">grid_on</span>
                    <span>2D View</span>
                  </span>
                  {viewMode === '2d' && (
                    <span className="material-symbols-outlined text-[15px]" aria-hidden="true">check</span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setOpenToolbarDropdown(null);
                    requestSwitchTo3D();
                  }}
                  className={`px-gutter-md py-gutter-xs text-left font-label text-label-sm hover:bg-surface-container-high flex items-center justify-between gap-2 cursor-pointer ${
                    viewMode === '3d' ? 'text-primary' : 'text-on-surface'
                  }`}
                >
                  <span className="inline-flex items-center gap-gutter-xs">
                    <span className="material-symbols-outlined text-[16px]" aria-hidden="true">view_in_ar</span>
                    <span>
                      3D Preview
                      {project.aiDrawingImport?.approvedFor3D === false ? ' (Approve 2D)' : ''}
                    </span>
                  </span>
                  {viewMode === '3d' && (
                    <span className="material-symbols-outlined text-[15px]" aria-hidden="true">check</span>
                  )}
                </button>
              </div>
            )}
          </div>

          {/* Separate Dropdown 2: 3D Camera Mode & Architectural Projections */}
          {viewMode === '3d' && (
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setShowExportMenu(false);
                  setOpenToolbarDropdown((prev) => (prev === 'camera' ? null : 'camera'));
                }}
                title="3D Camera Modes, Elevations & Saved Views"
                className="inline-flex items-center gap-1 px-gutter-sm py-1 rounded-sm bg-surface-container border border-outline-variant text-on-surface hover:border-primary font-label text-label-sm cursor-pointer whitespace-nowrap"
              >
                <span className="material-symbols-outlined text-primary text-[15px]" aria-hidden="true">
                  {cameraMode === 'fps' ? 'directions_walk' : '3d_rotation'}
                </span>
                <span>
                  {cameraMode === 'fps'
                    ? 'Walk'
                    : cameraPreset === 'perspective'
                      ? 'Orbit'
                      : cameraPreset.charAt(0).toUpperCase() + cameraPreset.slice(1)}
                </span>
                <span className="material-symbols-outlined text-[14px] text-on-surface-variant" aria-hidden="true">
                  expand_more
                </span>
              </button>

              {openToolbarDropdown === 'camera' && (
                <div
                  className="absolute right-0 top-full mt-1 w-64 z-40 bg-surface-container border border-outline rounded-md shadow-xl py-1 flex flex-col max-h-[75vh] overflow-y-auto"
                >
                  <div className="px-gutter-md py-1 font-mono text-[10px] uppercase text-on-surface-variant">
                    Navigation Modes
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setCameraMode('orbit');
                      setCameraPreset('perspective');
                      setAppliedSavedView(null);
                      setOpenToolbarDropdown(null);
                    }}
                    className={`px-gutter-md py-gutter-xs text-left font-label text-label-sm hover:bg-surface-container-high flex items-center justify-between gap-2 cursor-pointer ${
                      cameraMode === 'orbit' && cameraPreset === 'perspective' ? 'text-primary' : 'text-on-surface'
                    }`}
                  >
                    <span className="inline-flex items-center gap-gutter-xs">
                      <span className="material-symbols-outlined text-[16px]" aria-hidden="true">3d_rotation</span>
                      <span>Perspective Orbit</span>
                    </span>
                    {cameraMode === 'orbit' && cameraPreset === 'perspective' && (
                      <span className="material-symbols-outlined text-[15px]" aria-hidden="true">check</span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCameraMode('fps');
                      setCameraPreset('perspective');
                      setAppliedSavedView(null);
                      setOpenToolbarDropdown(null);
                      requestFpsPointerLockRef.current?.();
                      notify(
                        `Entered First-Person Navigation (1.65m eye level) on ${getFloorLabel(project, activeFloor)} — Mouse to look, WASD to move, ESC to exit`
                      );
                    }}
                    className={`px-gutter-md py-gutter-xs text-left font-label text-label-sm hover:bg-surface-container-high flex items-center justify-between gap-2 cursor-pointer ${
                      cameraMode === 'fps' ? 'text-primary' : 'text-on-surface'
                    }`}
                  >
                    <span className="inline-flex items-center gap-gutter-xs">
                      <span className="material-symbols-outlined text-[16px]" aria-hidden="true">directions_walk</span>
                      <span>Walk (E)</span>
                    </span>
                    {cameraMode === 'fps' && (
                      <span className="material-symbols-outlined text-[15px]" aria-hidden="true">check</span>
                    )}
                  </button>

                  <div className="my-1 border-t border-outline-variant" />
                  <div className="px-gutter-md py-1 font-mono text-[10px] uppercase text-on-surface-variant">
                    Orthographic &amp; Elevation Views
                  </div>
                  {(
                    [
                      { id: 'top', label: 'Orthographic Top', icon: 'vertical_align_top' },
                      { id: 'isometric', label: 'Isometric 3D', icon: 'view_in_ar' },
                      { id: 'front', label: 'Front Elevation', icon: 'crop_landscape' },
                      { id: 'rear', label: 'Rear Elevation', icon: 'flip' },
                      { id: 'left', label: 'Left Elevation', icon: 'west' },
                      { id: 'right', label: 'Right Elevation', icon: 'east' },
                    ] as const
                  ).map((preset) => {
                    const active = cameraMode === 'orbit' && cameraPreset === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => {
                          setCameraMode('orbit');
                          setCameraPreset(preset.id);
                          setAppliedSavedView(null);
                          setOpenToolbarDropdown(null);
                          notify(`Switched 3D camera to ${preset.label}`);
                        }}
                        className={`px-gutter-md py-gutter-xs text-left font-label text-label-sm hover:bg-surface-container-high flex items-center justify-between gap-2 cursor-pointer ${
                          active ? 'text-primary' : 'text-on-surface'
                        }`}
                      >
                        <span className="inline-flex items-center gap-gutter-xs">
                          <span className="material-symbols-outlined text-[15px]" aria-hidden="true">
                            {preset.icon}
                          </span>
                          <span>{preset.label}</span>
                        </span>
                        {active && (
                          <span className="material-symbols-outlined text-[15px]" aria-hidden="true">check</span>
                        )}
                      </button>
                    );
                  })}

                  <div className="my-1 border-t border-outline-variant" />
                  <div className="px-gutter-md py-1 font-mono text-[10px] uppercase text-on-surface-variant">
                    Saved Camera Views ({(project.savedCameraViews ?? []).length})
                  </div>
                  <div className="px-gutter-sm py-1 flex items-center gap-1">
                    <input
                      type="text"
                      placeholder="Angle name..."
                      value={savedViewLabel}
                      onChange={(e) => setSavedViewLabel(e.target.value)}
                      className="flex-1 min-w-0 bg-surface border border-outline rounded-sm px-2 py-1 font-body text-xs text-on-surface focus:border-primary focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={handleSaveCurrentCameraView}
                      className="px-2 py-1 rounded-sm bg-primary text-on-primary font-label text-[11px] cursor-pointer whitespace-nowrap"
                    >
                      Save
                    </button>
                  </div>
                  {(project.savedCameraViews ?? []).length > 0 && (
                    <div className="flex flex-col px-1 pb-1 gap-0.5">
                      {(project.savedCameraViews ?? []).map((sv) => (
                        <div
                          key={sv.id}
                          className="flex items-center justify-between gap-1 px-2 py-1 rounded-sm hover:bg-surface-container-high"
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setCameraMode('orbit');
                              setCameraPreset(sv.preset);
                              setAppliedSavedView({ ...sv });
                              setOpenToolbarDropdown(null);
                              notify(`Loaded saved view "${sv.name}"`);
                            }}
                            className="flex-1 text-left font-body text-xs text-on-surface truncate cursor-pointer"
                          >
                            {sv.name}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteSavedCameraView(sv.id)}
                            title="Delete saved view"
                            className="text-on-surface-variant hover:text-error cursor-pointer"
                          >
                            <span className="material-symbols-outlined text-[14px]">delete</span>
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Separate Dropdown 3: 3D Sky & Atmosphere (Sunrise / Sun / Sunset / Night) */}
          {viewMode === '3d' && (
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setShowExportMenu(false);
                  setOpenToolbarDropdown((prev) => (prev === 'sky' ? null : 'sky'));
                }}
                title="3D Sky & Atmosphere Effects"
                className="inline-flex items-center gap-1 px-gutter-sm py-1 rounded-sm bg-surface-container border border-outline-variant text-on-surface hover:border-secondary font-label text-label-sm cursor-pointer whitespace-nowrap"
              >
                <span className="material-symbols-outlined text-secondary text-[15px]" aria-hidden="true">
                  {lightingMode === 'sunrise'
                    ? 'wb_twilight'
                    : lightingMode === 'daylight'
                      ? 'light_mode'
                      : lightingMode === 'sunset'
                        ? 'wb_sunny'
                        : 'dark_mode'}
                </span>
                <span>
                  {lightingMode === 'sunrise'
                    ? 'Sunrise'
                    : lightingMode === 'daylight'
                      ? 'Sun'
                      : lightingMode === 'sunset'
                        ? 'Sunset'
                        : 'Night'}
                </span>
                <span className="material-symbols-outlined text-[14px] text-on-surface-variant" aria-hidden="true">
                  expand_more
                </span>
              </button>

              {openToolbarDropdown === 'sky' && (
                <div
                  className="absolute right-0 top-full mt-1 w-48 z-40 bg-surface-container border border-outline rounded-md shadow-xl py-1 flex flex-col"
                  onMouseLeave={() => setOpenToolbarDropdown(null)}
                >
                  {(
                    [
                      { id: 'sunrise', label: 'Sunrise', icon: 'wb_twilight', title: 'Golden Sunrise with Clouds & Birds' },
                      { id: 'daylight', label: 'Sun (Daylight)', icon: 'light_mode', title: 'Sunlit Daylight Sky with Clouds & Birds' },
                      { id: 'sunset', label: 'Sunset', icon: 'wb_sunny', title: 'Warm Sunset Sky with Clouds & Soaring Birds' },
                      { id: 'evening', label: 'Night', icon: 'dark_mode', title: 'Starlit Night Sky with Interior Lighting' },
                    ] as const
                  ).map((sky) => {
                    const active = lightingMode === sky.id;
                    return (
                      <button
                        key={sky.id}
                        type="button"
                        title={sky.title}
                        onClick={() => {
                          setLightingMode(sky.id);
                          setOpenToolbarDropdown(null);
                        }}
                        className={`px-gutter-md py-gutter-xs text-left font-label text-label-sm hover:bg-surface-container-high flex items-center justify-between gap-2 cursor-pointer ${
                          active ? 'text-secondary' : 'text-on-surface'
                        }`}
                      >
                        <span className="inline-flex items-center gap-gutter-xs">
                          <span className="material-symbols-outlined text-secondary text-[16px]" aria-hidden="true">
                            {sky.icon}
                          </span>
                          <span>{sky.label}</span>
                        </span>
                        {active && (
                          <span className="material-symbols-outlined text-[15px]" aria-hidden="true">check</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Drawing Instructions Guide */}
          <button
            type="button"
            onClick={() => setShowGuideModal(true)}
            title="How to Work on Drawings & Multi-Floor Models"
            className="inline-flex items-center gap-1 px-gutter-sm py-1 rounded-sm bg-surface-container border border-outline-variant text-on-surface-variant hover:text-primary hover:border-primary font-label text-label-sm cursor-pointer whitespace-nowrap"
          >
            <span className="material-symbols-outlined text-[15px]" aria-hidden="true">menu_book</span>
            <span>Guide</span>
          </button>
        </div>
      </div>

      {/* MAIN CAD WORKSPACE (Full-width canvas; Properties Inspector opens as a dropdown) */}
      <div className="flex-1 flex flex-col min-h-0 relative">
        {/* PRIMARY WORKSPACE: A. Drawing Tools + B/C/D Drawers + Properties Dropdown + Floor Strip + Full-Width 2D/3D Canvas */}
        <main className="flex-1 min-w-0 min-h-[520px] lg:min-h-0 bg-surface cad-grid relative flex flex-col p-gutter-sm gap-gutter-xs">
          {/* Summary Components Row with A. Drawing Tools positioned beside B. Room Library */}
          <div className="flex flex-wrap items-center justify-between gap-gutter-xs z-30">
            <div className="flex flex-wrap items-center gap-gutter-xs">
              {/* A. DRAWING TOOLS */}
              <details
                open={openDrawer === 'tools'}
                className="relative group bg-surface-container border border-outline-variant rounded-md"
              >
                <summary
                  onClick={(e) => {
                    e.preventDefault();
                    setOpenDrawer((prev) => (prev === 'tools' ? null : 'tools'));
                  }}
                  className={`flex items-center gap-1.5 px-gutter-sm py-1.5 cursor-pointer list-none select-none hover:bg-surface-container-high rounded-md ${
                    openDrawer === 'tools' ? 'bg-surface-container-high border-primary' : ''
                  }`}
                >
                  <span className="material-symbols-outlined text-primary text-[15px]" aria-hidden="true">
                    architecture
                  </span>
                  <span className="font-label text-label-sm text-primary uppercase tracking-wider whitespace-nowrap">
                    A. Drawing Tools
                  </span>
                  <span
                    className="material-symbols-outlined text-on-surface-variant text-[16px] transition-transform duration-panel-toggle group-open:rotate-180"
                    aria-hidden="true"
                  >
                    expand_more
                  </span>
                </summary>
                <div className="absolute left-0 top-full mt-1 w-72 z-40 bg-surface-container border border-outline rounded-md shadow-2xl p-gutter-xs flex flex-col gap-2">
                  <div className="grid grid-cols-2 gap-1">
                    {DRAWING_TOOLS.map((tool) => {
                      const isActive = activeTool === tool.id && !pendingPlaceItem;
                      return (
                        <button
                          key={tool.id}
                          type="button"
                          onClick={() => {
                            handleSelectTool(tool.id);
                            setOpenDrawer(null);
                          }}
                          className={`flex items-center gap-1.5 px-2 py-1.5 rounded-sm border text-left transition-colors cursor-pointer ${
                            isActive
                              ? 'bg-primary-container border-primary text-primary'
                              : 'bg-surface-container-low border-outline-variant text-on-surface-variant hover:border-outline hover:text-on-surface'
                          }`}
                        >
                          <span className="material-symbols-outlined text-[15px] shrink-0" aria-hidden="true">
                            {tool.icon}
                          </span>
                          <span className="font-label text-label-sm truncate">{tool.label}</span>
                        </button>
                      );
                    })}
                  </div>
                  <div className="border-t border-outline-variant pt-1.5 flex flex-col gap-1">
                    <div className="flex items-center justify-between px-0.5">
                      <span className="font-mono text-[10px] uppercase text-primary">
                        Cross-Section / Wall Cutaway
                      </span>
                      {hiddenWallCount > 0 && (
                        <span className="font-mono text-[10px] text-secondary">
                          {hiddenWallCount} hidden
                        </span>
                      )}
                    </div>
                    <div className="grid grid-cols-2 gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          handleApplyWallCutawayPreset('front');
                          setOpenDrawer(null);
                        }}
                        className="px-2 py-1 rounded-sm bg-surface-container-low border border-outline-variant hover:border-primary font-label text-[11px] text-on-surface cursor-pointer"
                      >
                        Front Cutaway
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          handleApplyWallCutawayPreset('south-east');
                          setOpenDrawer(null);
                        }}
                        className="px-2 py-1 rounded-sm bg-surface-container-low border border-outline-variant hover:border-primary font-label text-[11px] text-on-surface cursor-pointer"
                      >
                        S + E Corner Cut
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          handleApplyWallCutawayPreset('exterior');
                          setOpenDrawer(null);
                        }}
                        className="px-2 py-1 rounded-sm bg-surface-container-low border border-outline-variant hover:border-primary font-label text-[11px] text-on-surface cursor-pointer"
                      >
                        Hide Exterior Walls
                      </button>
                      <button
                        type="button"
                        disabled={hiddenWallCount === 0}
                        onClick={() => {
                          handleRestoreAllHiddenWalls();
                          setOpenDrawer(null);
                        }}
                        className="px-2 py-1 rounded-sm bg-primary-container/30 border border-primary/60 text-primary hover:bg-primary-container/50 disabled:opacity-40 font-label text-[11px] cursor-pointer"
                      >
                        Restore All ({hiddenWallCount})
                      </button>
                    </div>
                  </div>
                </div>
              </details>

              {/* B. ROOM LIBRARY (15 Architectural Rooms) */}
              <details
                open={openDrawer === 'rooms'}
                className="relative group bg-surface-container border border-outline-variant rounded-md"
              >
                <summary
                  onClick={(e) => {
                    e.preventDefault();
                    setOpenDrawer((prev) => (prev === 'rooms' ? null : 'rooms'));
                  }}
                  className={`flex items-center gap-1.5 px-gutter-sm py-1.5 cursor-pointer list-none select-none hover:bg-surface-container-high rounded-md ${
                    openDrawer === 'rooms' ? 'bg-surface-container-high border-primary' : ''
                  }`}
                >
                  <span className="material-symbols-outlined text-primary text-[15px]" aria-hidden="true">
                    meeting_room
                  </span>
                  <span className="font-label text-label-sm text-primary uppercase tracking-wider whitespace-nowrap">
                    B. Room Library ({ROOM_LIBRARY.length})
                  </span>
                  <span
                    className="material-symbols-outlined text-on-surface-variant text-[16px] transition-transform duration-panel-toggle group-open:rotate-180"
                    aria-hidden="true"
                  >
                    expand_more
                  </span>
                </summary>
                <div className="absolute left-0 top-full mt-1 w-64 max-h-80 overflow-y-auto z-40 bg-surface-container border border-outline rounded-md shadow-2xl p-gutter-xs flex flex-col gap-1">
                  {ROOM_LIBRARY.map((rm) => (
                    <button
                      key={rm.type}
                      type="button"
                      onClick={() => {
                        setOpenDrawer(null);
                        handleOpenRoomLibraryModal(rm.type);
                      }}
                      className="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-sm bg-surface-container-low border border-outline-variant hover:border-primary text-left transition-colors cursor-pointer"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="material-symbols-outlined text-primary text-[16px] shrink-0" aria-hidden="true">
                          {rm.icon}
                        </span>
                        <span className="font-body text-body-sm text-on-surface truncate">
                          {rm.label}
                        </span>
                      </div>
                      <span className="font-mono text-[10px] text-on-surface-variant shrink-0">
                        {units === 'ft'
                          ? `${rm.defaultLengthFt}×${rm.defaultWidthFt}'`
                          : `${rm.defaultW.toFixed(1)}×${rm.defaultH.toFixed(1)}m`}
                      </span>
                    </button>
                  ))}
                </div>
              </details>

              {/* C. SITE PARAMETERS */}
              <details
                open={openDrawer === 'site'}
                className="relative group bg-surface-container border border-outline-variant rounded-md"
              >
                <summary
                  onClick={(e) => {
                    e.preventDefault();
                    setOpenDrawer((prev) => (prev === 'site' ? null : 'site'));
                  }}
                  className={`flex items-center gap-1.5 px-gutter-sm py-1.5 cursor-pointer list-none select-none hover:bg-surface-container-high rounded-md ${
                    openDrawer === 'site' ? 'bg-surface-container-high' : ''
                  }`}
                >
                  <span className="material-symbols-outlined text-on-surface-variant text-[15px]" aria-hidden="true">
                    square_foot
                  </span>
                  <span className="font-label text-label-sm text-on-surface uppercase tracking-wider whitespace-nowrap">
                    C. Site Parameters
                  </span>
                  <span
                    className="material-symbols-outlined text-on-surface-variant text-[16px] transition-transform duration-panel-toggle group-open:rotate-180"
                    aria-hidden="true"
                  >
                    expand_more
                  </span>
                </summary>
                <div className="absolute left-0 top-full mt-1 w-64 z-40 bg-surface-container border border-outline rounded-md shadow-2xl p-gutter-sm grid grid-cols-2 gap-gutter-xs">
                  <label className="flex flex-col gap-0.5">
                    <span className="font-label text-[11px] text-on-surface-variant">Length ({unitShort})</span>
                    <input
                      type="number"
                      step="0.5"
                      min={1}
                      value={project.site.length}
                      onChange={(e) => {
                        const raw = e.target.value.trim();
                        if (!raw) return;
                        const parsed = Number(raw);
                        if (!Number.isFinite(parsed) || parsed < 1) return;
                        handleSiteChange('length', parsed);
                      }}
                      className="w-full bg-surface border border-outline rounded-sm px-2 py-1 font-mono text-mono-sm text-on-surface tabular-nums focus:border-primary focus:outline-none"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5">
                    <span className="font-label text-[11px] text-on-surface-variant">Width ({unitShort})</span>
                    <input
                      type="number"
                      step="0.5"
                      min={1}
                      value={project.site.width}
                      onChange={(e) => {
                        const raw = e.target.value.trim();
                        if (!raw) return;
                        const parsed = Number(raw);
                        if (!Number.isFinite(parsed) || parsed < 1) return;
                        handleSiteChange('width', parsed);
                      }}
                      className="w-full bg-surface border border-outline rounded-sm px-2 py-1 font-mono text-mono-sm text-on-surface tabular-nums focus:border-primary focus:outline-none"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5">
                    <span className="font-label text-[11px] text-on-surface-variant">Ceiling ({unitShort})</span>
                    <input
                      type="number"
                      step="0.5"
                      min={2}
                      value={project.site.ceilingHeight}
                      onChange={(e) => {
                        const raw = e.target.value.trim();
                        if (!raw) return;
                        const parsed = Number(raw);
                        if (!Number.isFinite(parsed) || parsed < 2) return;
                        handleSiteChange('ceilingHeight', parsed);
                      }}
                      className="w-full bg-surface border border-outline rounded-sm px-2 py-1 font-mono text-mono-sm text-on-surface tabular-nums focus:border-primary focus:outline-none"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5">
                    <span className="font-label text-[11px] text-on-surface-variant">
                      Wall ({units === 'ft' ? 'in' : 'm'})
                    </span>
                    <input
                      type="number"
                      step={units === 'ft' ? '1' : '0.02'}
                      min={units === 'ft' ? 2 : 0.05}
                      value={
                        units === 'ft'
                          ? Math.round(project.site.wallThickness * 12)
                          : Number(project.site.wallThickness.toFixed(2))
                      }
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        if (!Number.isFinite(v) || v <= 0) return;
                        handleSiteChange(
                          'wallThickness',
                          units === 'ft' ? Number((v / 12).toFixed(3)) : Number(v.toFixed(3))
                        );
                      }}
                      className="w-full bg-surface border border-outline rounded-sm px-2 py-1 font-mono text-mono-sm text-on-surface tabular-nums focus:border-primary focus:outline-none"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5">
                    <span className="font-label text-[11px] text-on-surface-variant">Units</span>
                    <select
                      value={project.site.units}
                      onChange={(e) => {
                        const nextU = e.target.value as UnitSystem;
                        if (nextU === project.site.units) return;
                        const factor = nextU === 'm' ? FT_TO_M : M_TO_FT;
                        onUpdateProject((prev) => ({
                          ...prev,
                          site: {
                            ...prev.site,
                            units: nextU,
                            length: Number((prev.site.length * factor).toFixed(1)),
                            width: Number((prev.site.width * factor).toFixed(1)),
                            ceilingHeight: Number((prev.site.ceilingHeight * factor).toFixed(1)),
                            wallThickness: Number((prev.site.wallThickness * factor).toFixed(3)),
                          },
                        }));
                      }}
                      className="w-full bg-surface border border-outline rounded-sm px-2 py-1 font-mono text-mono-sm text-on-surface focus:border-primary focus:outline-none"
                    >
                      <option value="ft">Feet (ft)</option>
                      <option value="m">Metres (m)</option>
                    </select>
                  </label>
                  <label className="flex flex-col gap-0.5">
                    <span className="font-label text-[11px] text-on-surface-variant">Floors</span>
                    <input
                      type="number"
                      min={1}
                      max={8}
                      value={projectFloors.length}
                      onChange={(e) => {
                        const raw = e.target.value.trim();
                        if (!raw) return;
                        const parsed = Number(raw);
                        if (!Number.isFinite(parsed) || parsed < 1 || parsed > 8) return;
                        handleSiteChange('floors', parsed);
                      }}
                      className="w-full bg-surface border border-outline rounded-sm px-2 py-1 font-mono text-mono-sm text-on-surface tabular-nums focus:border-primary focus:outline-none"
                    />
                  </label>
                  <label className="col-span-2 flex items-center gap-1.5 pt-1 border-t border-outline-variant cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(project.site.allowFloorExceedSite)}
                      onChange={(e) =>
                        onUpdateProject(
                          (prev) => ({
                            ...prev,
                            site: {
                              ...prev.site,
                              allowFloorExceedSite: e.target.checked,
                            },
                          }),
                          true
                        )
                      }
                      className="accent-primary"
                    />
                    <span className="font-label text-[10px] text-on-surface-variant">
                      Allow floor overhangs beyond site
                    </span>
                  </label>
                  {(() => {
                    const geomBounds = computeActualGeometryBounds(project);
                    if (!geomBounds.exceedsSite) return null;
                    return (
                      <div className="col-span-2 mt-0.5 p-1.5 rounded-sm bg-error/10 border border-error/60 flex flex-col gap-1">
                        <span className="font-mono text-[10px] text-error leading-snug">
                          Geometry ({formatLength(geomBounds.spanXM, units, 1)} × {formatLength(geomBounds.spanYM, units, 1)}) exceeds site ({project.site.length} × {project.site.width} {unitShort}).
                        </span>
                        <button
                          type="button"
                          onClick={handleFitSiteToGeometry}
                          className="w-full inline-flex items-center justify-center gap-1 px-2 py-1 rounded-sm bg-primary text-on-primary font-label text-[10px] font-semibold cursor-pointer hover:brightness-110"
                        >
                          <span className="material-symbols-outlined text-[13px]" aria-hidden="true">fit_screen</span>
                          Fit Site to Geometry
                        </button>
                      </div>
                    );
                  })()}
                </div>
              </details>

              {/* D. ELECTRICAL LIBRARY (10 Categories · 113 Standardized Products) */}
              <details
                open={openDrawer === 'electrical'}
                className="relative group bg-surface-container border border-outline-variant rounded-md"
              >
                <summary
                  onClick={(e) => {
                    e.preventDefault();
                    setOpenDrawer((prev) => (prev === 'electrical' ? null : 'electrical'));
                  }}
                  className={`flex items-center gap-1.5 px-gutter-sm py-1.5 cursor-pointer list-none select-none hover:bg-surface-container-high rounded-md ${
                    openDrawer === 'electrical' ? 'bg-surface-container-high' : ''
                  }`}
                >
                  <span className="material-symbols-outlined text-secondary text-[15px]" aria-hidden="true">
                    bolt
                  </span>
                  <span className="font-label text-label-sm text-secondary uppercase tracking-wider whitespace-nowrap">
                    D. Electrical Library ({ELECTRICAL_LIBRARY_ITEMS.length})
                  </span>
                  <span
                    className="material-symbols-outlined text-on-surface-variant text-[16px] transition-transform duration-panel-toggle group-open:rotate-180"
                    aria-hidden="true"
                  >
                    expand_more
                  </span>
                </summary>
                {openDrawer === 'electrical' && (
                  <ElectricalLibraryMenu
                    catalogueProductCount={catalogueProducts.length}
                    catalogueManufacturerCount={catalogueManufacturers.length}
                    hasDbPoint={hasDbPoint}
                    hasEarthingPoint={hasEarthingPoint}
                    onOpenCentralCatalogue={() => setCatalogueOpen(true)}
                    onAddMissingDbAndEarthing={handleAddMissingDbAndEarthing}
                    onSelectProduct={(item) =>
                      handlePlaceElectrical(item.itemType, item.id)
                    }
                    onClose={() => setOpenDrawer(null)}
                  />
                )}
              </details>

              {/* E. WIRING, CABLE SIZES & VALIDATION */}
              <details
                open={openDrawer === 'wiring'}
                className="relative group bg-surface-container border border-outline-variant rounded-md"
              >
                <summary
                  onClick={(e) => {
                    e.preventDefault();
                    setOpenDrawer((prev) => (prev === 'wiring' ? null : 'wiring'));
                  }}
                  className={`flex items-center gap-1.5 px-gutter-sm py-1.5 cursor-pointer list-none select-none hover:bg-surface-container-high rounded-md ${
                    openDrawer === 'wiring' ? 'bg-surface-container-high' : ''
                  }`}
                >
                  <span className="material-symbols-outlined text-secondary text-[15px]" aria-hidden="true">
                    cable
                  </span>
                  <span className="font-label text-label-sm text-on-surface uppercase tracking-wider whitespace-nowrap">
                    E. Wiring &amp; Cables ({(project.wires ?? []).length})
                  </span>
                  {validationIssues.length > 0 && (
                    <span className="px-1.5 py-0.2 rounded-full bg-secondary-container text-secondary font-mono text-[10px]">
                      {validationIssues.length}
                    </span>
                  )}
                  <span
                    className="material-symbols-outlined text-on-surface-variant text-[16px] transition-transform duration-panel-toggle group-open:rotate-180"
                    aria-hidden="true"
                  >
                    expand_more
                  </span>
                </summary>
                <div
                  onPointerDown={(e) => e.stopPropagation()}
                  className="absolute left-0 top-full mt-1 w-[340px] max-w-[92vw] max-h-[72vh] overflow-y-auto z-40 bg-surface-container border border-outline rounded-md shadow-2xl p-gutter-sm flex flex-col gap-2.5"
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        handleSelectTool('add-wire');
                        setOpenDrawer(null);
                      }}
                      className={`flex-1 inline-flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-sm border font-label text-label-sm cursor-pointer ${
                        activeTool === 'add-wire'
                          ? 'bg-secondary text-on-secondary border-secondary'
                          : 'bg-secondary-container/30 border-secondary text-secondary hover:bg-secondary-container/50'
                      }`}
                    >
                      <span className="material-symbols-outlined text-[15px]">cable</span>
                      <span>Route Cable</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        handleAutoRouteFromDb();
                      }}
                      title="Generate obstacle-aware editable cable runs from Main Distribution Board (DB-1) to unwired circuit points"
                      className="inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-sm bg-primary-container/30 border border-primary text-primary hover:bg-primary-container/50 font-label text-label-sm cursor-pointer whitespace-nowrap"
                    >
                      <span className="material-symbols-outlined text-[14px]">route</span>
                      <span>Auto-Route DB</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setOpenDrawer(null);
                        setCatalogueOpen(true);
                      }}
                      className="px-2 py-1.5 rounded-sm bg-surface-container-high border border-outline text-primary hover:border-primary font-label text-label-sm cursor-pointer whitespace-nowrap"
                    >
                      Catalogue
                    </button>
                  </div>

                  {/* Active wire category & standard */}
                  <div className="grid grid-cols-2 gap-1.5">
                    <label className="flex flex-col gap-0.5">
                      <span className="font-label text-[10px] text-on-surface-variant uppercase">Wire Category</span>
                      <select
                        value={activeWireCategory}
                        onChange={(e) => setActiveWireCategory(e.target.value as WireCategory)}
                        className="bg-surface border border-outline rounded-sm px-2 py-1 font-body text-xs text-on-surface"
                      >
                        {(Object.keys(WIRE_CATEGORY_LABELS) as WireCategory[]).map((cat) => (
                          <option key={cat} value={cat} className="bg-surface-container">
                            {WIRE_CATEGORY_LABELS[cat]}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="flex flex-col gap-0.5">
                      <span className="font-label text-[10px] text-on-surface-variant uppercase">Color Standard</span>
                      <select
                        value={wiringConfig.standard}
                        onChange={(e) =>
                          handleUpdateWiringConfig({ standard: e.target.value as WireStandard })
                        }
                        className="bg-surface border border-outline rounded-sm px-2 py-1 font-body text-xs text-on-surface"
                      >
                        {(Object.keys(WIRE_STANDARD_LABELS) as WireStandard[]).map((std) => (
                          <option key={std} value={std} className="bg-surface-container">
                            {std}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  {/* Layer Toggles */}
                  <div className="grid grid-cols-2 gap-1 text-xs">
                    <label className="flex items-center gap-1.5 cursor-pointer text-on-surface-variant">
                      <input
                        type="checkbox"
                        checked={wiringConfig.showWires}
                        onChange={(e) => handleUpdateWiringConfig({ showWires: e.target.checked })}
                      />
                      <span>2D Wires</span>
                    </label>
                    <label className="flex items-center gap-1.5 cursor-pointer text-on-surface-variant">
                      <input
                        type="checkbox"
                        checked={wiringConfig.showWireLabels}
                        onChange={(e) =>
                          handleUpdateWiringConfig({ showWireLabels: e.target.checked })
                        }
                      />
                      <span>Wire Labels</span>
                    </label>
                    <label className="flex items-center gap-1.5 cursor-pointer text-on-surface-variant">
                      <input
                        type="checkbox"
                        checked={wiringConfig.show3DWires}
                        onChange={(e) => handleUpdateWiringConfig({ show3DWires: e.target.checked })}
                      />
                      <span>3D Conduits</span>
                    </label>
                    <label className="flex items-center gap-1.5 cursor-pointer text-on-surface-variant">
                      <input
                        type="checkbox"
                        checked={allowInterFloorWiring}
                        onChange={(e) => setAllowInterFloorWiring(e.target.checked)}
                      />
                      <span>Inter-Floor Riser</span>
                    </label>
                  </div>

                  {/* Per-Circuit Cable Size Configuration */}
                  <div className="border-t border-outline-variant pt-2 flex flex-col gap-1.5">
                    <span className="font-mono text-[10px] uppercase text-primary">
                      Circuit Cable Size Configuration (sq.mm)
                    </span>
                    <p className="font-body text-[11px] text-on-surface-variant">
                      Lighting: {CIRCUIT_CABLE_RANGES.lighting.minSqMm}–{CIRCUIT_CABLE_RANGES.lighting.maxSqMm} sq.mm · Heating/Power: {CIRCUIT_CABLE_RANGES.power.minSqMm}–{CIRCUIT_CABLE_RANGES.power.maxSqMm} sq.mm
                    </p>
                    {CIRCUITS.map((ckt) => {
                      const cfg = project.circuitCableConfigs?.[ckt];
                      const check = validateCableSizeForCircuit(ckt, cfg?.cableSizeSqMm);
                      return (
                        <div
                          key={ckt}
                          className="p-2 rounded-sm bg-surface-container-low border border-outline-variant flex flex-col gap-1"
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className="font-mono text-[11px] text-on-surface truncate">
                              {ckt}
                            </span>
                            <span className="font-mono text-[10px] text-on-surface-variant shrink-0">
                              {check.range.minSqMm}–{check.range.maxSqMm} mm²
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <select
                              value={cfg?.cableSizeSqMm ?? ''}
                              onChange={(e) => {
                                const val = e.target.value === '' ? null : Number(e.target.value);
                                handleUpdateCircuitCableConfig(ckt, { cableSizeSqMm: val });
                              }}
                              className="w-28 bg-surface border border-outline rounded-sm px-1.5 py-1 font-mono text-[11px] text-on-surface"
                            >
                              <option value="">Not set</option>
                              {[1.0, ...SELECTABLE_WIRE_SIZES_SQ_MM, 10.0].map((sz) => (
                                <option key={sz} value={sz}>
                                  {sz} sq.mm
                                </option>
                              ))}
                            </select>
                            {cableCatalogueProducts.length > 0 && (
                              <select
                                value={cfg?.productId ?? ''}
                                onChange={(e) => {
                                  const prod = cableCatalogueProducts.find(
                                    (p) => p.id === e.target.value
                                  );
                                  if (!prod) return;
                                  handleAssignCableToCircuit(prod, ckt);
                                }}
                                className="flex-1 min-w-0 bg-surface border border-outline rounded-sm px-1.5 py-1 font-body text-[11px] text-on-surface"
                              >
                                <option value="">Link catalogue cable...</option>
                                {cableCatalogueProducts.map((p) => (
                                  <option key={p.id} value={p.id}>
                                    {p.manufacturer} {p.productName}
                                    {p.cableSizeSqMm ? ` (${p.cableSizeSqMm}mm²)` : ''}
                                  </option>
                                ))}
                              </select>
                            )}
                          </div>
                          {cfg?.manufacturer && (
                            <span className="font-mono text-[10px] text-primary truncate">
                              Linked: {cfg.manufacturer} {cfg.modelNumber ?? ''}
                            </span>
                          )}
                          {check.status === 'out-of-range' && (
                            <span className="font-body text-[10px] text-secondary">
                              ⚠ {check.warning}
                            </span>
                          )}
                        </div>
                      );
                    })}
                    <span className="font-body text-[10px] text-on-surface-variant">
                      Note: Configurable design ranges only — verify final conductor size against load current, voltage drop, breaker rating, and local wiring codes.
                    </span>
                  </div>

                  {/* Engineering Validation Diagnostics (ERROR / WARNING / INFO) */}
                  {validationIssues.length > 0 && (
                    <div className="border-t border-outline-variant pt-2 flex flex-col gap-1">
                      <div className="flex items-center justify-between gap-1">
                        <span className="font-mono text-[10px] uppercase text-secondary">
                          Diagnostics ({validationIssues.length})
                        </span>
                        <span className="font-mono text-[10px] text-on-surface-variant">
                          {validationIssues.filter((i) => i.severity === 'error').length} ERR ·{' '}
                          {validationIssues.filter((i) => i.severity === 'warning').length} WARN ·{' '}
                          {validationIssues.filter((i) => i.severity === 'info').length} INFO
                        </span>
                      </div>
                      {(() => {
                        const needsSiteFit = computeActualGeometryBounds(project).exceedsSite;
                        const needsDbOrEp = validationIssues.some(
                          (i) => i.id === 'proj-missing-db' || i.id === 'proj-missing-ep'
                        );
                        const needsAutoRoute = validationIssues.some(
                          (i) => i.id === 'proj-no-routed-cables'
                        );
                        if (!needsSiteFit && !needsDbOrEp && !needsAutoRoute) return null;
                        return (
                          <div className="flex flex-wrap gap-1 py-0.5">
                            {needsSiteFit && (
                              <button
                                type="button"
                                onClick={handleFitSiteToGeometry}
                                className="px-1.5 py-0.5 rounded-sm bg-primary/15 border border-primary/60 text-primary font-label text-[10px] cursor-pointer hover:bg-primary/25"
                              >
                                Fit Site to Geometry
                              </button>
                            )}
                            {needsDbOrEp && (
                              <button
                                type="button"
                                onClick={handleAddMissingDbAndEarthing}
                                className="px-1.5 py-0.5 rounded-sm bg-primary/15 border border-primary/60 text-primary font-label text-[10px] cursor-pointer hover:bg-primary/25"
                              >
                                Add DB-1 &amp; EP-1
                              </button>
                            )}
                            {needsAutoRoute && (
                              <button
                                type="button"
                                onClick={handleAutoRouteFromDb}
                                className="px-1.5 py-0.5 rounded-sm bg-primary/15 border border-primary/60 text-primary font-label text-[10px] cursor-pointer hover:bg-primary/25"
                              >
                                Auto-Route DB
                              </button>
                            )}
                          </div>
                        );
                      })()}
                      <div className="flex flex-col gap-1 max-h-36 overflow-y-auto">
                        {validationIssues.slice(0, 8).map((iss) => (
                          <div
                            key={iss.id}
                            className={`px-2 py-1 rounded-sm border text-[11px] font-body ${
                              iss.severity === 'error'
                                ? 'bg-error/10 border-error text-error'
                                : iss.severity === 'warning'
                                  ? 'bg-secondary-container/25 border-secondary/60 text-on-surface'
                                  : 'bg-surface-container-low border-outline-variant text-on-surface-variant'
                            }`}
                          >
                            <span className="font-mono text-[9px] uppercase font-semibold mr-1">
                              [{iss.severity}]
                            </span>
                            {iss.message}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </details>

              {/* F. FURNITURE & APPLIANCES LIBRARY (8 Categories · 33 Parametric 3D Models) */}
              <details
                open={openDrawer === 'furniture'}
                className="relative group bg-surface-container border border-outline-variant rounded-md"
              >
                <summary
                  onClick={(e) => {
                    e.preventDefault();
                    setOpenDrawer((prev) => (prev === 'furniture' ? null : 'furniture'));
                  }}
                  className={`flex items-center gap-1.5 px-gutter-sm py-1.5 cursor-pointer list-none select-none hover:bg-surface-container-high rounded-md ${
                    openDrawer === 'furniture' ? 'bg-surface-container-high border-primary' : ''
                  }`}
                >
                  <span className="material-symbols-outlined text-primary text-[15px]" aria-hidden="true">
                    chair
                  </span>
                  <span className="font-label text-label-sm text-primary uppercase tracking-wider whitespace-nowrap">
                    F. Furniture &amp; Appliances ({FURNITURE_CATALOG.length})
                  </span>
                  <span
                    className="material-symbols-outlined text-on-surface-variant text-[16px] transition-transform duration-panel-toggle group-open:rotate-180"
                    aria-hidden="true"
                  >
                    expand_more
                  </span>
                </summary>
                {openDrawer === 'furniture' && (
                  <FurnitureApplianceLibraryMenu
                    activeFloorLabel={formatFloorLabel(activeFloor)}
                    viewMode={viewMode}
                    placedCount={floorProject.furniture.length}
                    onSelectPlaceItem={(kind) => {
                      handlePlaceFurnitureFromLibrary(kind);
                    }}
                    onArmClickPlaceItem={(kind) => {
                      setPendingPlaceItem(null);
                      setPendingPlaceLibraryId(null);
                      setPendingPlaceFurniture(kind);
                      setActiveTool('select');
                      setOpenDrawer(null);
                      notify(
                        `Click anywhere in ${viewMode === '3d' ? '3D viewport' : '2D plan'} to place ${FURNITURE_MAP[kind]?.label ?? kind}`
                      );
                    }}
                    onClose={() => setOpenDrawer(null)}
                  />
                )}
              </details>
            </div>
          </div>

          {/* Multi-Floor Level Switcher Strip (Supports Ground, Upper, Basement, Terrace + Complete/Exploded 3D + Manage Floors) */}
          <div className="flex flex-wrap items-center justify-between gap-gutter-xs px-gutter-sm py-1 rounded-md bg-surface-container border border-outline-variant z-20">
            <div className="flex flex-wrap items-center gap-1">
              <span className="inline-flex items-center gap-1 pr-1.5 font-mono text-[11px] text-on-surface-variant uppercase">
                <span className="material-symbols-outlined text-primary text-[15px]" aria-hidden="true">
                  layers
                </span>
                <span>
                  {BUILDING_TYPE_LABELS[inferBuildingType(project)]} ({totalFloors}):
                </span>
              </span>
              {projectFloors.map((fc) => {
                const isMultiViewActive =
                  viewMode === '3d' && (floorView3D === 'all' || floorView3D === 'exploded') && totalFloors > 1;
                const isActive = fc.floor === activeFloor && !isMultiViewActive;
                return (
                  <button
                    key={fc.floor}
                    type="button"
                    onClick={() => handleSwitchFloor(fc.floor)}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-sm border font-label text-label-sm transition-colors cursor-pointer whitespace-nowrap ${
                      isActive
                        ? 'bg-primary text-on-primary border-primary'
                        : 'bg-surface-container-low text-on-surface-variant border-outline-variant hover:border-primary hover:text-on-surface'
                    } ${fc.visible === false ? 'opacity-50 line-through' : ''}`}
                  >
                    <span>{fc.name}</span>
                  </button>
                );
              })}

              {totalFloors > 1 && (
                <>
                  <button
                    type="button"
                    onClick={handleToggleElevatedView}
                    title={`Show all ${totalFloors} floors stacked together in Complete Building 3D view`}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-sm border font-label text-label-sm transition-colors cursor-pointer whitespace-nowrap ${
                      viewMode === '3d' && floorView3D === 'all'
                        ? 'bg-secondary text-on-secondary border-secondary'
                        : 'bg-surface-container-low text-secondary border-secondary/50 hover:border-secondary hover:bg-secondary/10'
                    }`}
                  >
                    <span className="material-symbols-outlined text-[14px]" aria-hidden="true">
                      apartment
                    </span>
                    <span>Elevated</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleToggleExplodedView}
                    title="Exploded 3D View separating storeys vertically"
                    className={`inline-flex items-center gap-1 px-2 py-1 rounded-sm border font-label text-label-sm transition-colors cursor-pointer whitespace-nowrap ${
                      viewMode === '3d' && floorView3D === 'exploded'
                        ? 'bg-secondary text-on-secondary border-secondary'
                        : 'bg-surface-container-low text-on-surface-variant border-outline-variant hover:border-secondary hover:text-secondary'
                    }`}
                  >
                    <span className="material-symbols-outlined text-[14px]" aria-hidden="true">
                      layers
                    </span>
                    <span>Exploded</span>
                  </button>
                </>
              )}

              {/* Manage Floors Popover Trigger */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() =>
                    setOpenDrawer((prev) => (prev === 'floors' ? null : 'floors'))
                  }
                  title="Manage Building Type & Floors (Duplex, Triplex, Basement, Terrace)"
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-sm border font-label text-label-sm cursor-pointer whitespace-nowrap ${
                    openDrawer === 'floors'
                      ? 'bg-primary-container border-primary text-primary'
                      : 'border-dashed border-outline text-on-surface-variant hover:text-primary hover:border-primary'
                  }`}
                >
                  <span className="material-symbols-outlined text-[14px]" aria-hidden="true">
                    add
                  </span>
                  <span>Manage Floors</span>
                </button>

                {openDrawer === 'floors' && (
                  <div
                    onPointerDown={(e) => e.stopPropagation()}
                    className="absolute left-0 top-full mt-1 w-[360px] max-w-[92vw] max-h-[70vh] overflow-y-auto z-40 bg-surface-container border border-outline rounded-md shadow-2xl p-gutter-sm flex flex-col gap-2.5"
                  >
                    <div className="flex items-center justify-between border-b border-outline-variant pb-1.5">
                      <span className="font-mono text-[11px] uppercase text-primary">
                        Multi-Storey Floor Manager
                      </span>
                      <button
                        type="button"
                        onClick={() => setOpenDrawer(null)}
                        className="text-on-surface-variant hover:text-on-surface cursor-pointer"
                      >
                        <span className="material-symbols-outlined text-[16px]">close</span>
                      </button>
                    </div>

                    {/* Building Type Quick Selector */}
                    <label className="flex flex-col gap-1">
                      <span className="font-label text-[11px] text-on-surface-variant">
                        Building Typology (non-destructive)
                      </span>
                      <select
                        value={inferBuildingType(project)}
                        onChange={(e) => {
                          const nextType = e.target.value as BuildingType;
                          onUpdateProject((prev) => applyBuildingTypeSafely(prev, nextType), true);
                          notify(`Updated building type to ${BUILDING_TYPE_LABELS[nextType]}`);
                        }}
                        className="bg-surface border border-outline rounded-sm px-2 py-1 font-body text-xs text-on-surface"
                      >
                        {(Object.keys(BUILDING_TYPE_LABELS) as BuildingType[]).map((bt) => (
                          <option key={bt} value={bt} className="bg-surface-container">
                            {BUILDING_TYPE_LABELS[bt]}
                          </option>
                        ))}
                      </select>
                    </label>

                    {/* Quick Add Floor Actions */}
                    <div className="grid grid-cols-3 gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          const res = addFloorToProject(project, 'upper');
                          onUpdateProject(() => res.project, true);
                          setActiveFloor(res.newFloor);
                          notify(`Added upper floor (${getFloorLabel(res.project, res.newFloor)})`);
                        }}
                        className="px-2 py-1 rounded-sm bg-primary-container/30 border border-primary text-primary font-label text-[11px] cursor-pointer"
                      >
                        + Upper
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const res = addFloorToProject(project, 'basement');
                          onUpdateProject(() => res.project, true);
                          setActiveFloor(res.newFloor);
                          notify(`Added ${getFloorLabel(res.project, res.newFloor)}`);
                        }}
                        className="px-2 py-1 rounded-sm bg-surface-container-high border border-outline text-on-surface hover:border-primary font-label text-[11px] cursor-pointer"
                      >
                        + Basement
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const res = addFloorToProject(project, 'terrace');
                          onUpdateProject(() => res.project, true);
                          setActiveFloor(res.newFloor);
                          notify(`Added ${getFloorLabel(res.project, res.newFloor)}`);
                        }}
                        className="px-2 py-1 rounded-sm bg-surface-container-high border border-outline text-on-surface hover:border-primary font-label text-[11px] cursor-pointer"
                      >
                        + Terrace
                      </button>
                    </div>

                    {/* Per-Floor Editor List */}
                    <div className="flex flex-col gap-1.5">
                      {projectFloors.map((fc) => {
                        const elemCount = countElementsOnFloor(project, fc.floor);
                        const confirmingDelete = pendingDeleteFloor === fc.floor;
                        return (
                          <div
                            key={fc.floor}
                            className="p-2 rounded-sm bg-surface-container-low border border-outline-variant flex flex-col gap-1.5"
                          >
                            <div className="flex items-center justify-between gap-1">
                              <input
                                type="text"
                                value={fc.name}
                                onChange={(e) =>
                                  onUpdateProject(
                                    (prev) =>
                                      updateFloorConfigInProject(prev, fc.floor, {
                                        name: e.target.value,
                                      }),
                                    false
                                  )
                                }
                                className="flex-1 min-w-0 bg-surface border border-outline rounded-sm px-1.5 py-0.5 font-body text-xs text-on-surface"
                              />
                              <button
                                type="button"
                                title={fc.visible === false ? 'Show floor in 3D' : 'Hide floor in 3D'}
                                onClick={() =>
                                  onUpdateProject(
                                    (prev) =>
                                      updateFloorConfigInProject(prev, fc.floor, {
                                        visible: fc.visible === false,
                                      }),
                                    true
                                  )
                                }
                                className="p-1 text-on-surface-variant hover:text-primary cursor-pointer"
                              >
                                <span className="material-symbols-outlined text-[15px]">
                                  {fc.visible === false ? 'visibility_off' : 'visibility'}
                                </span>
                              </button>
                              <button
                                type="button"
                                title="Duplicate floor layout"
                                onClick={() => {
                                  const dup = duplicateFloorInProject(project, fc.floor);
                                  onUpdateProject(() => dup.project, true);
                                  setActiveFloor(dup.newFloor);
                                  notify(`Duplicated ${fc.name}`);
                                }}
                                className="p-1 text-on-surface-variant hover:text-primary cursor-pointer"
                              >
                                <span className="material-symbols-outlined text-[15px]">content_copy</span>
                              </button>
                              {projectFloors.length > 1 && (
                                <button
                                  type="button"
                                  title="Delete floor"
                                  onClick={() => {
                                    if (elemCount > 0 && !confirmingDelete) {
                                      setPendingDeleteFloor(fc.floor);
                                      return;
                                    }
                                    const rem = removeFloorFromProject(project, fc.floor);
                                    if (rem) {
                                      onUpdateProject(() => rem.project, true);
                                      setActiveFloor(rem.fallbackFloor);
                                      setPendingDeleteFloor(null);
                                      notify(`Deleted ${fc.name}`);
                                    }
                                  }}
                                  className="p-1 text-on-surface-variant hover:text-error cursor-pointer"
                                >
                                  <span className="material-symbols-outlined text-[15px]">delete</span>
                                </button>
                              )}
                            </div>

                            {confirmingDelete && (
                              <div className="flex items-center justify-between gap-1 px-2 py-1 rounded-sm bg-error/15 border border-error text-[11px] text-error">
                                <span>Remove {elemCount} items on {fc.name}?</span>
                                <div className="flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const rem = removeFloorFromProject(project, fc.floor);
                                      if (rem) {
                                        onUpdateProject(() => rem.project, true);
                                        setActiveFloor(rem.fallbackFloor);
                                        setPendingDeleteFloor(null);
                                        notify(`Deleted ${fc.name}`);
                                      }
                                    }}
                                    className="px-1.5 py-0.5 bg-error text-on-primary rounded-sm cursor-pointer"
                                  >
                                    Delete
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setPendingDeleteFloor(null)}
                                    className="px-1.5 py-0.5 bg-surface text-on-surface rounded-sm cursor-pointer"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              </div>
                            )}

                            <div className="grid grid-cols-3 gap-1 font-mono text-[10px]">
                              <label className="flex flex-col gap-0.5">
                                <span className="text-on-surface-variant">Elev (m)</span>
                                <input
                                  type="number"
                                  step="0.1"
                                  value={fc.elevationM}
                                  onChange={(e) =>
                                    onUpdateProject(
                                      (prev) =>
                                        updateFloorConfigInProject(prev, fc.floor, {
                                          elevationM: Number(e.target.value) || 0,
                                        }),
                                      true
                                    )
                                  }
                                  className="bg-surface border border-outline rounded-sm px-1 py-0.5 text-on-surface"
                                />
                              </label>
                              <label className="flex flex-col gap-0.5">
                                <span className="text-on-surface-variant">Height (m)</span>
                                <input
                                  type="number"
                                  step="0.1"
                                  min={1}
                                  value={fc.floorHeightM}
                                  onChange={(e) =>
                                    onUpdateProject(
                                      (prev) =>
                                        updateFloorConfigInProject(prev, fc.floor, {
                                          floorHeightM: Math.max(1, Number(e.target.value) || 3),
                                        }),
                                      true
                                    )
                                  }
                                  className="bg-surface border border-outline rounded-sm px-1 py-0.5 text-on-surface"
                                />
                              </label>
                              <label className="flex flex-col gap-0.5">
                                <span className="text-on-surface-variant">Slab (m)</span>
                                <input
                                  type="number"
                                  step="0.02"
                                  min={0.1}
                                  value={fc.slabThicknessM}
                                  onChange={(e) =>
                                    onUpdateProject(
                                      (prev) =>
                                        updateFloorConfigInProject(prev, fc.floor, {
                                          slabThicknessM: Math.max(0.1, Number(e.target.value) || 0.22),
                                        }),
                                      true
                                    )
                                  }
                                  className="bg-surface border border-outline rounded-sm px-1 py-0.5 text-on-surface"
                                />
                              </label>
                            </div>
                            <div className="grid grid-cols-2 gap-1 font-mono text-[10px]">
                              <label className="flex flex-col gap-0.5">
                                <span className="text-on-surface-variant">
                                  Floor Len ({unitShort}){fc.lengthM ? ' *' : ''}
                                </span>
                                <input
                                  type="number"
                                  step={units === 'ft' ? '0.5' : '0.1'}
                                  min={1}
                                  placeholder={`${project.site.length} (site)`}
                                  value={
                                    typeof fc.lengthM === 'number' && fc.lengthM > 0
                                      ? Number(fromMeters(fc.lengthM, units).toFixed(2))
                                      : ''
                                  }
                                  onChange={(e) => {
                                    const raw = e.target.value.trim();
                                    if (!raw) {
                                      onUpdateProject(
                                        (prev) =>
                                          updateFloorConfigInProject(prev, fc.floor, {
                                            lengthM: undefined,
                                          }),
                                        true
                                      );
                                      return;
                                    }
                                    const val = Number(raw);
                                    if (!Number.isFinite(val) || val <= 0) return;
                                    onUpdateProject(
                                      (prev) =>
                                        updateFloorConfigInProject(prev, fc.floor, {
                                          lengthM: Number(toMeters(val, units).toFixed(3)),
                                        }),
                                      true
                                    );
                                  }}
                                  className="bg-surface border border-outline rounded-sm px-1 py-0.5 text-on-surface"
                                />
                              </label>
                              <label className="flex flex-col gap-0.5">
                                <span className="text-on-surface-variant">
                                  Floor Wid ({unitShort}){fc.widthM ? ' *' : ''}
                                </span>
                                <input
                                  type="number"
                                  step={units === 'ft' ? '0.5' : '0.1'}
                                  min={1}
                                  placeholder={`${project.site.width} (site)`}
                                  value={
                                    typeof fc.widthM === 'number' && fc.widthM > 0
                                      ? Number(fromMeters(fc.widthM, units).toFixed(2))
                                      : ''
                                  }
                                  onChange={(e) => {
                                    const raw = e.target.value.trim();
                                    if (!raw) {
                                      onUpdateProject(
                                        (prev) =>
                                          updateFloorConfigInProject(prev, fc.floor, {
                                            widthM: undefined,
                                          }),
                                        true
                                      );
                                      return;
                                    }
                                    const val = Number(raw);
                                    if (!Number.isFinite(val) || val <= 0) return;
                                    onUpdateProject(
                                      (prev) =>
                                        updateFloorConfigInProject(prev, fc.floor, {
                                          widthM: Number(toMeters(val, units).toFixed(3)),
                                        }),
                                      true
                                    );
                                  }}
                                  className="bg-surface border border-outline rounded-sm px-1 py-0.5 text-on-surface"
                                />
                              </label>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="flex items-center gap-gutter-xs">
              {hiddenWallCount > 0 && (
                <button
                  type="button"
                  onClick={handleRestoreAllHiddenWalls}
                  title="Restore all hidden cutaway walls on this floor"
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-sm bg-secondary-container/35 border border-secondary text-secondary hover:bg-secondary-container/55 font-label text-label-sm cursor-pointer whitespace-nowrap"
                >
                  <span className="material-symbols-outlined text-[14px]" aria-hidden="true">visibility</span>
                  <span>Restore Hidden Walls ({hiddenWallCount})</span>
                </button>
              )}
              {floorBelowConfig && !(viewMode === '3d' && (floorView3D === 'all' || floorView3D === 'exploded')) && (
                <button
                  type="button"
                  onClick={handleCopyFloorBelow}
                  title={`Copy layout from ${floorBelowConfig.name} to ${getFloorLabel(project, activeFloor)}`}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-sm bg-surface-container-high border border-outline text-primary hover:border-primary font-label text-label-sm cursor-pointer whitespace-nowrap"
                >
                  <span className="material-symbols-outlined text-[14px]" aria-hidden="true">content_copy</span>
                  <span>Copy {floorBelowConfig.name}</span>
                </button>
              )}
              {/* PROPERTIES INSPECTOR DROPDOWN TRIGGER */}
              <button
                type="button"
                onClick={() => {
                  setOpenToolbarDropdown(null);
                  setOpenDrawer((prev) => (prev === 'properties' ? null : 'properties'));
                }}
                aria-expanded={openDrawer === 'properties'}
                title="Toggle Properties Inspector Dropdown"
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-sm border cursor-pointer select-none transition-colors ${
                  openDrawer === 'properties'
                    ? 'bg-surface-container-high border-primary'
                    : 'bg-surface-container-low border-outline-variant hover:border-primary hover:bg-surface-container-high'
                }`}
              >
                <span className="material-symbols-outlined text-primary text-[15px]" aria-hidden="true">
                  tune
                </span>
                <span className="font-label text-label-sm text-on-surface uppercase tracking-wider whitespace-nowrap">
                  Properties Inspector
                </span>
                <span className="px-1.5 py-0.5 rounded-full bg-primary-container text-primary font-mono text-[10px] uppercase whitespace-nowrap">
                  {inspectorBadgeLabel}
                </span>
                <span
                  className={`material-symbols-outlined text-on-surface-variant text-[16px] transition-transform duration-panel-toggle ${
                    openDrawer === 'properties' ? 'rotate-180' : ''
                  }`}
                  aria-hidden="true"
                >
                  expand_more
                </span>
              </button>
            </div>
          </div>

          {/* Primary Canvas Frame */}
          <div
            className="relative flex-1 flex flex-col min-h-[420px] lg:min-h-0 w-full rounded-lg border border-outline bg-surface-container-low overflow-hidden"
            onPointerDown={(e) => {
              if (openDrawer) setOpenDrawer(null);
              if (openToolbarDropdown) setOpenToolbarDropdown(null);
              if (e.button === 0 && canvasContextMenu) setCanvasContextMenu(null);
            }}
            onContextMenu={(e) => {
              if (viewMode === '2d') {
                e.preventDefault();
                setOpenDrawer(null);
                setCanvasContextMenu({ x: e.clientX, y: e.clientY });
              }
            }}
          >
            {/* Simulink-Style Find Component Floating Search Panel (Ctrl+F) */}
            {findOpen && (
              <FindComponentPanel
                query={findQuery}
                category={findCategory}
                results={findResults}
                activeIndex={findActiveIndex}
                onQueryChange={setFindQuery}
                onCategoryChange={setFindCategory}
                onSelectResult={handleSelectFindResult}
                onNext={() => handleStepFindResult(1)}
                onPrev={() => handleStepFindResult(-1)}
                onClose={() => setFindOpen(false)}
              />
            )}

            {/* Extensible Right-Click Canvas Context Menu (2D Area Navigation + Indian Standard Route Cable + General 2D & 3D) */}
            {canvasContextMenu && (() => {
              const ctxPoint = canvasContextMenu.targetPointId
                ? project.points.find((p) => p.id === canvasContextMenu.targetPointId) ?? null
                : null;
              const hasSelection = selectedEntities.length > 0 || allSelected || Boolean(ctxPoint);
              const build2DItems = (): CanvasContextMenuItem[] => {
                const items: CanvasContextMenuItem[] = [];

                // Area navigation options (only when inside an area or right-clicking an enclosed room/area)
                if (canvasContextMenu.inEnteredArea2D && activeArea2D) {
                  items.push(
                    {
                      id: 'exit-area',
                      label: 'Exit Area',
                      icon: 'close_fullscreen',
                      shortcut: 'Esc',
                      onSelect: handleExitArea2D,
                    },
                    {
                      id: 'fit-area-screen',
                      label: 'Fit Area to Screen',
                      icon: 'fit_screen',
                      onSelect: handleFitActiveArea2D,
                    }
                  );
                } else if (canvasContextMenu.area2D && !ctxPoint) {
                  items.push(
                    {
                      id: 'enter-area',
                      label: 'Enter Area',
                      icon: 'crop_free',
                      onSelect: () => handleEnterArea2D(canvasContextMenu.area2D!),
                    },
                    {
                      id: 'zoom-to-area',
                      label: 'Zoom to Area',
                      icon: 'zoom_in',
                      onSelect: () => handleZoomToArea2D(canvasContextMenu.area2D!),
                    }
                  );
                }

                // Core 2D CAD tools (Route Cable uses the exact same Drawing Tools handler)
                items.push(
                  {
                    id: 'select',
                    label: 'Select',
                    icon: 'arrow_selector_tool',
                    dividerBefore: items.length > 0,
                    onSelect: () => handleSelectTool('select'),
                  },
                  {
                    id: 'route-cable',
                    label: 'Route Cable',
                    icon: 'cable',
                    onSelect: () => {
                      handleSelectTool('add-wire');
                      setOpenDrawer(null);
                    },
                  },
                  {
                    id: 'find',
                    label: 'Find Component',
                    icon: 'search',
                    shortcut: 'Ctrl+F',
                    onSelect: () => {
                      setOpenDrawer(null);
                      setFindOpen(true);
                    },
                  },
                  {
                    id: 'fit-screen',
                    label: 'Fit to Screen',
                    icon: 'fit_screen',
                    onSelect: canvasContextMenu.inEnteredArea2D && activeArea2D
                      ? handleFitActiveArea2D
                      : handleFitToScreen,
                  },
                  {
                    id: 'switch-3d',
                    label: 'Switch to 3D Preview',
                    icon: 'view_in_ar',
                    onSelect: () => requestSwitchTo3D(),
                  }
                );

                // Selection actions (Rotate 90° and Delete Selected)
                if (hasSelection) {
                  items.push(
                    {
                      id: 'rotate',
                      label: 'Rotate 90°',
                      icon: 'rotate_right',
                      dividerBefore: true,
                      onSelect: handleRotateSelection,
                    },
                    {
                      id: 'delete',
                      label: 'Delete Selected',
                      icon: 'delete',
                      shortcut: 'Del',
                      danger: true,
                      onSelect: handleDeleteSelection,
                    }
                  );
                }

                return items;
              };

              return (
              <CanvasContextMenu
                x={canvasContextMenu.x}
                y={canvasContextMenu.y}
                headerLabel={
                  viewMode === '3d'
                    ? `3D Preview · ${formatFloorLabel(activeFloor)}`
                    : ctxPoint
                      ? `Component · ${ctxPoint.code}`
                      : canvasContextMenu.inEnteredArea2D && activeArea2D
                        ? `Area View · ${activeArea2D.name}`
                        : canvasContextMenu.area2D
                          ? `Area · ${canvasContextMenu.area2D.name}`
                          : `2D Canvas · ${formatFloorLabel(activeFloor)}`
                }
                onClose={() => setCanvasContextMenu(null)}
                items={
                  viewMode === '2d'
                    ? build2DItems()
                    : ([
                        {
                          id: 'find',
                          label: 'Find Component',
                          icon: 'search',
                          shortcut: 'Ctrl+F',
                          onSelect: () => {
                            setOpenDrawer(null);
                            setFindOpen(true);
                          },
                        },
                        {
                          id: 'toggle-walk',
                          label: cameraMode === 'fps' ? 'Exit 3D Walk' : 'Enter 3D Walk',
                          icon: cameraMode === 'fps' ? '3d_rotation' : 'directions_walk',
                          shortcut: 'E',
                          onSelect: () => {
                            if (cameraMode === 'fps') {
                              setCameraMode('orbit');
                            } else {
                              setCameraMode('fps');
                              requestFpsPointerLockRef.current?.();
                            }
                          },
                        },
                        {
                          id: 'sky-cycle',
                          label: `Sky: ${
                            lightingMode === 'sunrise'
                              ? 'Sunrise → Sun'
                              : lightingMode === 'daylight'
                                ? 'Sun → Sunset'
                                : lightingMode === 'sunset'
                                  ? 'Sunset → Night'
                                  : 'Night → Sunrise'
                          }`,
                          icon: 'wb_twilight',
                          onSelect: () => {
                            const order: LightingMode[] = ['sunrise', 'daylight', 'sunset', 'evening'];
                            setLightingMode((prev) => order[(order.indexOf(prev) + 1) % order.length]);
                          },
                        },
                        {
                          id: 'switch-2d',
                          label: 'Switch to 2D View',
                          icon: 'grid_on',
                          onSelect: () => setViewMode('2d'),
                        },
                        {
                          id: 'copy',
                          label: 'Copy Selected',
                          icon: 'content_copy',
                          shortcut: 'Ctrl+C',
                          disabled: selectedEntities.length === 0 && !allSelected,
                          dividerBefore: true,
                          onSelect: handleCopySelection,
                        },
                        {
                          id: 'paste',
                          label: 'Paste',
                          icon: 'content_paste',
                          shortcut: 'Ctrl+V',
                          disabled: !clipboard,
                          onSelect: handlePasteClipboard,
                        },
                        {
                          id: 'duplicate',
                          label: 'Duplicate Selected',
                          icon: 'control_point_duplicate',
                          shortcut: 'Ctrl+D',
                          disabled: selectedEntities.length === 0 && !allSelected,
                          onSelect: handleDuplicateSelection,
                        },
                        {
                          id: 'rotate',
                          label: 'Rotate 90°',
                          icon: 'rotate_right',
                          disabled: selectedEntities.length === 0 && !allSelected,
                          onSelect: handleRotateSelection,
                        },
                        {
                          id: 'select-all',
                          label: 'Select All on Floor',
                          icon: 'select_all',
                          shortcut: 'Ctrl+A',
                          onSelect: handleSelectAll,
                        },
                        {
                          id: 'undo',
                          label: 'Undo',
                          icon: 'undo',
                          shortcut: 'Ctrl+Z',
                          disabled: !canUndo,
                          dividerBefore: true,
                          onSelect: onUndo,
                        },
                        {
                          id: 'redo',
                          label: 'Redo',
                          icon: 'redo',
                          shortcut: 'Ctrl+Y',
                          disabled: !canRedo,
                          onSelect: onRedo,
                        },
                        {
                          id: 'save',
                          label: 'Save Project',
                          icon: 'save',
                          shortcut: 'Ctrl+S',
                          onSelect: () => {
                            onSaveProject();
                            notify(`Saved "${project.name}" to workspace`);
                          },
                        },
                        {
                          id: 'delete',
                          label: 'Delete Selected',
                          icon: 'delete',
                          shortcut: 'Del',
                          danger: true,
                          disabled: selectedEntities.length === 0 && !allSelected,
                          dividerBefore: true,
                          onSelect: handleDeleteSelection,
                        },
                      ] satisfies CanvasContextMenuItem[])
                }
              />
              );
            })()}

            {/* 2D ENTER AREA NAVIGATION BAR (Strictly 2D CAD Editor Only) */}
            {viewMode === '2d' && activeArea2D && (
              <div
                onPointerDown={(e) => e.stopPropagation()}
                onContextMenu={(e) => e.stopPropagation()}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 bg-surface-container border-b border-primary/60 z-30"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold text-primary uppercase">
                    <span className="material-symbols-outlined text-[15px]" aria-hidden="true">
                      crop_free
                    </span>
                    <span>Area View: {activeArea2D.name}</span>
                  </span>
                  <span className="font-mono text-[10px] text-on-surface-variant">
                    {formatLength(activeArea2D.bounds.width, units)} ×{' '}
                    {formatLength(activeArea2D.bounds.height, units)} ·{' '}
                    {formatArea(activeArea2D.areaSqM, units)}
                  </span>
                  {floorProject.rooms.length > 0 && (
                    <select
                      aria-label="Switch active 2D area"
                      value={activeArea2D.roomId ?? ''}
                      onChange={(e) => {
                        const target = floorProject.rooms.find((r) => r.id === e.target.value);
                        if (target) handleEnterArea2D(roomToAreaBoundary(target));
                      }}
                      className="bg-surface border border-outline rounded-sm px-2 py-0.5 font-body text-xs text-on-surface focus:border-primary focus:outline-none"
                    >
                      {!activeArea2D.roomId && (
                        <option value="" className="bg-surface-container">
                          {activeArea2D.name} (Custom)
                        </option>
                      )}
                      {floorProject.rooms.map((rm) => (
                        <option key={rm.id} value={rm.id} className="bg-surface-container">
                          {rm.name}
                        </option>
                      ))}
                    </select>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleFitActiveArea2D}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-sm bg-surface-container-low border border-outline hover:border-primary text-on-surface font-label text-[11px] cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-[13px] text-primary" aria-hidden="true">
                      fit_screen
                    </span>
                    <span>Fit Area to Screen</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleExitArea2D}
                    className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-sm bg-primary text-on-primary font-label text-[11px] uppercase cursor-pointer hover:opacity-90"
                  >
                    <span className="material-symbols-outlined text-[13px]" aria-hidden="true">
                      close_fullscreen
                    </span>
                    <span>Exit Area (Esc)</span>
                  </button>
                </div>
              </div>
            )}

            {/* ISOLATED ROOM-LEVEL ELECTRICAL DESIGN BANNER & QUICK DRAG-AND-DROP TRAY */}
            {isolatedRoom && !(viewMode === '2d' && activeArea2D) && (
              <div
                onPointerDown={(e) => e.stopPropagation()}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 bg-surface-container border-b border-primary/60 z-30"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold text-primary uppercase">
                    <span className="material-symbols-outlined text-[15px]" aria-hidden="true">
                      crop_free
                    </span>
                    <span>Room Top View: {isolatedRoom.name}</span>
                  </span>
                  <span className="font-mono text-[10px] text-on-surface-variant">
                    {formatLength(isolatedRoom.width, units)} × {formatLength(isolatedRoom.height, units)}
                  </span>
                  <select
                    aria-label="Switch isolated room"
                    value={isolatedRoom.id}
                    onChange={(e) => handleEnterRoomView(e.target.value)}
                    className="bg-surface border border-outline rounded-sm px-2 py-0.5 font-body text-xs text-on-surface focus:border-primary focus:outline-none"
                  >
                    {project.rooms.map((rm) => (
                      <option key={rm.id} value={rm.id} className="bg-surface-container">
                        {rm.name} ({formatFloorLabel(getItemFloor(rm))})
                      </option>
                    ))}
                  </select>
                </div>

                {/* Quick Draggable Electrical Products Tray for Room Design */}
                <div className="flex flex-wrap items-center gap-1">
                  <span className="font-mono text-[10px] text-on-surface-variant mr-0.5 hidden xl:inline">
                    Drag or click:
                  </span>
                  {(
                    [
                      'switch',
                      'switchboard',
                      'ceiling_fan',
                      'led_light',
                      'split_ac',
                      'refrigerator',
                      'socket_5a',
                      'socket_16a',
                      'geyser',
                    ] as ElectricalItemType[]
                  ).map((itemType) => {
                    const meta = CATALOG_MAP[itemType];
                    if (!meta) return null;
                    return (
                      <button
                        key={itemType}
                        type="button"
                        draggable={true}
                        onDragStart={(e) => {
                          e.dataTransfer.setData('application/x-bluespace-electrical', itemType);
                          e.dataTransfer.effectAllowed = 'copy';
                        }}
                        onClick={() => handlePlaceElectrical(itemType)}
                        title={`Drag into ${isolatedRoom.name} or click to place ${meta.label}`}
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-sm bg-surface-container-low border border-outline-variant hover:border-secondary text-on-surface font-label text-[11px] cursor-grab active:cursor-grabbing"
                      >
                        <span className="material-symbols-outlined text-[13px] text-secondary" aria-hidden="true">
                          {meta.icon}
                        </span>
                        <span>{meta.shortCode}</span>
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => {
                      setIsolatedRoomId(null);
                      notify('Exited Room Top View — restored complete building view');
                    }}
                    className="ml-1 inline-flex items-center gap-1 px-2.5 py-1 rounded-sm bg-primary text-on-primary font-label text-[11px] font-semibold cursor-pointer hover:brightness-110"
                  >
                    <span className="material-symbols-outlined text-[14px]" aria-hidden="true">
                      close_fullscreen
                    </span>
                    <span>Exit Room View (ESC)</span>
                  </button>
                </div>
              </div>
            )}

            {/* CABLE SELECTION & FREE-STYLE ROUTING PANEL (Shown when Route Cable tool is active) */}
            {activeTool === 'add-wire' && (
              <div
                onPointerDown={(e) => e.stopPropagation()}
                className="flex flex-wrap items-center gap-2 px-3 py-1.5 bg-surface-container border-b border-secondary/60 z-30"
              >
                <button
                  type="button"
                  onClick={() => setWireConfigModalOpen(true)}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-sm border font-label text-[11px] font-semibold cursor-pointer ${
                    wireConfigConfirmed
                      ? 'bg-primary-container/30 border-primary text-primary hover:bg-primary-container/50'
                      : 'bg-primary text-on-primary border-primary hover:brightness-110'
                  }`}
                >
                  <span className="material-symbols-outlined text-[14px]" aria-hidden="true">
                    tune
                  </span>
                  <span>{wireConfigConfirmed ? 'Configure Cable...' : 'Select Cable (Click Canvas)'}</span>
                </button>

                {/* Conductor Phase / Neutral / Earth Color Selector */}
                <div className="flex items-center gap-1">
                  <span className="font-mono text-[10px] uppercase text-secondary mr-0.5">
                    Conductor:
                  </span>
                  {(
                    [
                      { id: 'phase', label: 'Phase (L)', color: '#EF4444' },
                      { id: 'neutral', label: 'Neutral (N)', color: '#3B82F6' },
                      { id: 'earth', label: 'Earth (E)', color: '#22C55E' },
                      { id: 'control', label: 'Control', color: '#F59E0B' },
                      { id: 'communication', label: 'Data', color: '#A855F7' },
                    ] as { id: WireCategory; label: string; color: string }[]
                  ).map((c) => {
                    const active = activeWireCategory === c.id;
                    return (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => setActiveWireCategory(c.id)}
                        className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-sm border font-label text-[11px] cursor-pointer ${
                          active
                            ? 'bg-surface-container-high border-primary text-on-surface font-semibold'
                            : 'bg-surface-container-low border-outline-variant text-on-surface-variant hover:border-outline'
                        }`}
                      >
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: c.color }}
                        />
                        <span>{c.label}</span>
                      </button>
                    );
                  })}
                </div>

                {/* Indian Standard Wire Size Quick Selector (IS 694: 1.5, 2.5, 3, 4, 6 sq.mm) */}
                <div className="flex items-center gap-1" role="group" aria-label="Indian Standard wire size sq.mm">
                  <span className="font-mono text-[10px] uppercase text-secondary mr-0.5">
                    IS 694:
                  </span>
                  {INDIAN_STANDARD_WIRE_PRESETS.map((preset) => {
                    const active = activeCableSpec.cableSizeSqMm === preset.sizeSqMm;
                    return (
                      <button
                        key={preset.sizeSqMm}
                        type="button"
                        title={`${preset.label} (${preset.standardCode}) — ${preset.typicalUse} (~${preset.maxCurrentCuA}A Cu)`}
                        onClick={() =>
                          setActiveCableSpec((prev) => ({
                            ...prev,
                            cableSizeSqMm: preset.sizeSqMm,
                            wireType: prev.productId ? prev.wireType : preset.wireType,
                            specification: prev.productId ? prev.specification : preset.specification,
                          }))
                        }
                        className={`px-1.5 py-0.5 rounded-sm border font-mono text-[11px] tabular-nums cursor-pointer ${
                          active
                            ? 'bg-primary text-on-primary border-primary font-bold'
                            : 'bg-surface border-outline-variant text-on-surface hover:border-primary'
                        }`}
                      >
                        {preset.sizeSqMm}mm²
                      </button>
                    );
                  })}
                </div>

                {/* Active Spec Summary Pill */}
                {(activeCableSpec.brand || activeCableSpec.wireType) && (
                  <span className="font-mono text-[10px] text-on-surface-variant truncate max-w-[200px]">
                    {[activeCableSpec.brand, activeCableSpec.wireType, activeCableSpec.specification]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                )}

                {/* Routing Style: Free-Style (Default) / Curved / Orthogonal */}
                <div className="flex items-center gap-0.5 border border-outline rounded-sm overflow-hidden">
                  {(
                    [
                      { id: 'freeform', label: 'Free-Style' },
                      { id: 'curved', label: 'Curved' },
                      { id: 'orthogonal', label: 'Orthogonal' },
                    ] as { id: WireRoutingMode; label: string }[]
                  ).map((mode) => (
                    <button
                      key={mode.id}
                      type="button"
                      onClick={() => setActiveWireRoutingMode(mode.id)}
                      className={`px-1.5 py-0.5 font-label text-[11px] cursor-pointer ${
                        activeWireRoutingMode === mode.id
                          ? 'bg-primary text-on-primary font-semibold'
                          : 'bg-surface text-on-surface-variant hover:text-on-surface'
                      }`}
                    >
                      {mode.label}
                    </button>
                  ))}
                </div>

                {/* Optional Grid Snapping Toggle (OFF by default for smooth free-style paths) */}
                <label className="inline-flex items-center gap-1 font-label text-[11px] text-on-surface-variant cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={wireGridSnap}
                    onChange={(e) => setWireGridSnap(e.target.checked)}
                    className="accent-primary cursor-pointer"
                  />
                  <span>Grid Snap</span>
                </label>

                {/* Optional Default Route Height Z (m) */}
                <label className="inline-flex items-center gap-1 font-mono text-[10px] text-on-surface-variant">
                  <span>Z(m):</span>
                  <input
                    type="number"
                    step="0.1"
                    min={0.05}
                    placeholder="Auto"
                    value={activeCableSpec.routeHeightZ}
                    onChange={(e) =>
                      setActiveCableSpec((prev) => ({ ...prev, routeHeightZ: e.target.value }))
                    }
                    className="w-14 bg-surface border border-outline rounded-sm px-1 py-0.5 font-mono text-[11px] text-on-surface"
                  />
                </label>

                <button
                  type="button"
                  onClick={() => {
                    setActiveTool('select');
                    setPendingStartWirePointId(null);
                    setPendingStartWireCoord(null);
                  }}
                  className="ml-auto px-2 py-0.5 rounded-sm bg-surface-container-high border border-outline text-on-surface-variant hover:text-on-surface font-label text-[11px] cursor-pointer"
                >
                  Done
                </button>
              </div>
            )}

            {viewMode === '2d' ? (
              <FloorPlan2D
                project={project}
                activeFloor={activeFloor}
                selectedEntity={selectedEntity}
                selectedEntities={selectedEntities}
                highlightedIds={highlightedIds}
                activeHighlightId={activeHighlightId}
                focusTarget={focusTarget}
                allSelected={allSelected}
                activeTool={activeTool}
                pendingPlaceItem={pendingPlaceItem}
                pendingPlaceFurniture={pendingPlaceFurniture}
                showGrid={showGrid}
                snapEnabled={snapEnabled}
                zoom={zoom}
                panOffset={panOffset}
                onPanChange={setPanOffset}
                onZoomChange={setZoom}
                onSelectEntity={(ent, additive) => {
                  setSelectedEntity(ent, additive);
                  if (ent) setAllSelected(false);
                  setInspectorWarning(null);
                }}
                onClearAllSelection={() => setAllSelected(false)}
                onMoveAll={handleMoveAll}
                onEmptySiteClick={handleEmptySiteClick}
                onUpdateRoom={handleUpdateRoom}
                onAddCustomWall={handleAddCustomWall}
                onAddOpening={handleAddOpening}
                onAddDimension={handleAddDimension}
                onEraseEntity={handleEraseEntity}
                onRotateEntity={handleRotateEntity}
                onMovePoint={handleMovePoint}
                onMoveOpening={handleMoveOpening}
                onMoveFurniture={handleMoveFurniture}
                onDuplicatePoint={handleDuplicatePoint}
                onDuplicateRoom={handleDuplicateRoomFree}
                onDuplicateOpening={handleDuplicateOpening}
                onDuplicateFurniture={handleDuplicateFurniture}
                onDuplicateWall={handleDuplicateWall}
                onPlacePointAt={handlePlacePointAt}
                onPlaceFurnitureAt={handlePlaceFurnitureAt}
                activeWireCategory={activeWireCategory}
                activeWireRoutingMode={activeWireRoutingMode}
                wireConfigReady={wireConfigConfirmed}
                wireGridSnap={wireGridSnap}
                pendingStartWirePointId={pendingStartWirePointId}
                pendingStartWireCoord={pendingStartWireCoord}
                onRequestCableConfig={(startPtId, startCoord) => {
                  setPendingStartWirePointId(startPtId ?? null);
                  setPendingStartWireCoord(startCoord ?? null);
                  setWireConfigModalOpen(true);
                }}
                onConsumePendingStartWirePoint={() => {
                  setPendingStartWirePointId(null);
                  setPendingStartWireCoord(null);
                }}
                activeWireDefaultZ={
                  activeCableSpec.routeHeightZ.trim() !== '' &&
                  Number.isFinite(Number(activeCableSpec.routeHeightZ))
                    ? Number(activeCableSpec.routeHeightZ)
                    : undefined
                }
                allowInterFloorWiring={allowInterFloorWiring}
                isolatedRoomId={isolatedRoomId}
                onEnterRoomView={handleEnterRoomView}
                onToggleHideWall={handleToggleHideWall}
                onUpdateWallEndpoints={handleUpdateWallEndpoints}
                onMaterializeAndSelectWall={handleMaterializeAndSelectWall}
                selectedArea2D={selectedArea2D}
                activeArea2D={activeArea2D}
                areaCameraCommand={areaCameraCommand}
                onSelectArea2D={setSelectedArea2D}
                onRequestAreaContextMenu={handleRequestAreaContextMenu}
                onAddStaircase={handleAddStaircase}
                onMoveStaircase={handleMoveStaircase}
                onCreateWire={handleCreateWire}
                onUpdateWireWaypoints={handleUpdateWireWaypoints}
                onAutoRouteWires={handleAutoRouteFromDb}
                onRecordHistorySnapshot={onRecordSnapshot}
                onValidationWarning={(msg) => notify(msg, 'warning')}
                onApprove2DFor3D={handleApprove2DFor3D}
                onExportDxf={handleExportValidatedDxf}
              />
            ) : (
              <Viewport3D
                project={project}
                activeFloor={activeFloor}
                floorViewMode={floorView3D}
                selectedPointId={selectedPoint?.id ?? null}
                selectedEntities={selectedEntities}
                highlightedIds={highlightedIds}
                activeHighlightId={activeHighlightId}
                focusTarget={focusTarget}
                cameraMode={cameraMode}
                cameraPreset={cameraPreset}
                savedCameraView={appliedSavedView}
                onCameraCaptureReady={(fn) => {
                  captureCameraRef.current = fn;
                }}
                lightingMode={lightingMode}
                zoom={zoom}
                pendingPlaceItem={pendingPlaceItem}
                pendingPlaceFurniture={pendingPlaceFurniture}
                isolatedRoomId={isolatedRoomId}
                activeTool={activeTool}
                onEnterRoomView={handleEnterRoomView}
                onToggleHideWall={handleToggleHideWall}
                onUpdateWireWaypoint={handleUpdateWireWaypoint}
                onSelectEntity={(ent, additive) => {
                  setSelectedEntity(ent, additive);
                  if (ent) setAllSelected(false);
                  setInspectorWarning(null);
                }}
                onSelectPoint={(pid, additive) => {
                  setSelectedEntity({ kind: 'point', id: pid }, additive);
                  setAllSelected(false);
                }}
                onPlacePointAt={handlePlacePointAt}
                onPlaceFurnitureAt={handlePlaceFurnitureAt}
                onCancelPendingPlaceFurniture={() => setPendingPlaceFurniture(null)}
                onDuplicatePoint={handleDuplicatePoint}
                onMovePoint={handleMovePoint}
                onDuplicateFurniture={handleDuplicateFurniture}
                onMoveFurniture={handleMoveFurniture}
                onUpdateFurniture={handleUpdateFurnitureById}
                onRotateFurniture={handleRotateFurnitureBy}
                onDeleteFurniture={(fid) => handleEraseEntity({ kind: 'furniture', id: fid })}
                onOpenPropertiesInspector={() => setOpenDrawer('properties')}
                onRecordHistorySnapshot={onRecordSnapshot}
                onCanvasContextMenu={(pos) => {
                  setOpenDrawer(null);
                  setCanvasContextMenu(pos);
                }}
                onSwitchTo2D={() => setViewMode('2d')}
                onExitFpsMode={() => {
                  setCameraMode((prev) => {
                    if (prev !== 'fps') return prev;
                    notify('Exited First-Person Navigation back to Orbit view');
                    return 'orbit';
                  });
                }}
                onRegisterFpsPointerLock={(fn) => {
                  requestFpsPointerLockRef.current = fn;
                }}
              />
            )}
          </div>
        </main>

        {/* PROPERTIES INSPECTOR DROPDOWN PANEL */}
        {openDrawer === 'properties' && (
        <aside
          onPointerDown={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.stopPropagation()}
          className="absolute right-2 top-[88px] z-40 w-[308px] max-w-[calc(100%-16px)] max-h-[calc(100%-96px)] bg-surface-container border border-outline rounded-md shadow-2xl p-gutter-md flex flex-col gap-gutter-md overflow-y-auto"
        >
          <div className="flex items-center justify-between gap-2 border-b border-outline-variant pb-gutter-sm">
            <span className="font-label text-label-sm text-on-surface-variant uppercase tracking-wider">
              Properties Inspector
            </span>
            <div className="flex items-center gap-1.5">
              <span className="px-2 py-0.5 rounded-full bg-primary-container text-primary font-mono text-[11px] uppercase">
                {inspectorBadgeLabel}
              </span>
              <button
                type="button"
                onClick={() => setOpenDrawer(null)}
                aria-label="Close Properties Inspector"
                title="Close"
                className="p-0.5 rounded-sm text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high cursor-pointer"
              >
                <span className="material-symbols-outlined text-[16px]" aria-hidden="true">close</span>
              </button>
            </div>
          </div>

          {inspectorWarning && (
            <div
              role="alert"
              className="p-gutter-sm rounded-sm bg-secondary-container/70 border border-secondary text-on-secondary-container font-body text-body-sm flex items-start gap-1.5"
            >
              <span className="material-symbols-outlined text-secondary text-[16px] shrink-0 mt-0.5">warning</span>
              <span>{inspectorWarning}</span>
            </div>
          )}

          {/* 0. ALL SELECTED (Ctrl+A) INSPECTOR */}
          {allSelected && (
            <div className="flex flex-col gap-gutter-sm">
              <div className="p-gutter-sm rounded-md bg-primary-container/25 border border-primary flex flex-col gap-1.5">
                <span className="font-label text-label-md text-primary">
                  All Floor Plan Elements Selected
                </span>
                <span className="font-body text-body-sm text-on-surface-variant">
                  Drag inside the 2D canvas to move all items together, or use Copy (Ctrl+C), Duplicate (Ctrl+D), or Delete.
                </span>
                <div className="grid grid-cols-2 gap-1 pt-1 font-mono text-mono-sm text-on-surface">
                  <span>Rooms: {floorProject.rooms.length}</span>
                  <span>Walls: {floorProject.customWalls.length}</span>
                  <span>Openings: {floorProject.openings.length}</span>
                  <span>Points: {floorProject.points.length}</span>
                  <span>Furniture: {floorProject.furniture.length}</span>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-gutter-xs">
                <button
                  type="button"
                  onClick={handleCopySelection}
                  className="inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-sm bg-surface-container-high border border-outline text-on-surface hover:border-primary font-label text-label-sm cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[15px]">content_copy</span>
                  <span>Copy</span>
                </button>
                <button
                  type="button"
                  onClick={handleDuplicateSelection}
                  className="inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-sm bg-surface-container-high border border-outline text-on-surface hover:border-primary font-label text-label-sm cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[15px]">control_point_duplicate</span>
                  <span>Duplicate</span>
                </button>
              </div>

              <button
                type="button"
                onClick={() => {
                  setAllSelected(false);
                  setSelectedEntities([]);
                }}
                className="w-full inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-sm bg-surface-container-high border border-outline text-on-surface hover:border-primary font-label text-label-sm cursor-pointer"
              >
                <span className="material-symbols-outlined text-[15px]">deselect</span>
                <span>Deselect All (Esc)</span>
              </button>

              <button
                type="button"
                onClick={handleClearAllSelected}
                className="w-full inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-sm bg-surface-container-low border border-error text-error hover:bg-error/15 font-label text-label-sm cursor-pointer"
              >
                <span className="material-symbols-outlined text-[15px]">delete_sweep</span>
                <span>Clear All Selected</span>
              </button>
            </div>
          )}

          {/* 0B. MULTI-SELECTION INSPECTOR (Shift+Click / Paste Multi) */}
          {!allSelected && selectedEntities.length > 1 && (
            <div className="flex flex-col gap-gutter-sm">
              <div className="p-gutter-sm rounded-md bg-primary-container/25 border border-primary flex flex-col gap-1.5">
                <span className="font-label text-label-md text-primary">
                  {selectedEntities.length} Components Selected
                </span>
                <span className="font-body text-body-sm text-on-surface-variant">
                  Use Shift+Click to add or remove items. Perform batch Copy, Duplicate, Rotate, or Delete.
                </span>
                <div className="grid grid-cols-2 gap-1 pt-1 font-mono text-mono-sm text-on-surface">
                  <span>Points: {selectedEntities.filter((s) => s.kind === 'point').length}</span>
                  <span>Rooms: {selectedEntities.filter((s) => s.kind === 'room').length}</span>
                  <span>Furniture: {selectedEntities.filter((s) => s.kind === 'furniture').length}</span>
                  <span>Openings: {selectedEntities.filter((s) => s.kind === 'opening').length}</span>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-gutter-xs">
                <button
                  type="button"
                  onClick={handleCopySelection}
                  className="inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-sm bg-surface-container-high border border-outline text-on-surface hover:border-primary font-label text-label-sm cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[15px]">content_copy</span>
                  <span>Copy</span>
                </button>
                <button
                  type="button"
                  onClick={handleDuplicateSelection}
                  className="inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-sm bg-surface-container-high border border-outline text-on-surface hover:border-primary font-label text-label-sm cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[15px]">control_point_duplicate</span>
                  <span>Duplicate</span>
                </button>
              </div>

              <button
                type="button"
                onClick={handleRotateSelection}
                className="w-full inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-sm bg-surface-container-high border border-outline text-on-surface hover:border-primary font-label text-label-sm cursor-pointer"
              >
                <span className="material-symbols-outlined text-[15px]">rotate_right</span>
                <span>Rotate Selected 90°</span>
              </button>

              <button
                type="button"
                onClick={() => setSelectedEntities([])}
                className="w-full inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-sm bg-surface-container-high border border-outline text-on-surface hover:border-primary font-label text-label-sm cursor-pointer"
              >
                <span className="material-symbols-outlined text-[15px]">deselect</span>
                <span>Clear Selection (Esc)</span>
              </button>

              <button
                type="button"
                onClick={handleDeleteSelection}
                className="w-full inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-sm bg-surface-container-low border border-error text-error hover:bg-error/15 font-label text-label-sm cursor-pointer"
              >
                <span className="material-symbols-outlined text-[15px]">delete</span>
                <span>Delete {selectedEntities.length} Selected</span>
              </button>
            </div>
          )}

          {/* 1. ROOM INSPECTOR (PHASE 5) */}
          {selectedRoom && (
            <div className="flex flex-col gap-gutter-sm">
              <label className="flex flex-col gap-1">
                <span className="font-label text-label-sm text-on-surface-variant">Room Name</span>
                <input
                  type="text"
                  value={selectedRoom.name}
                  onBlur={resetInspectorSnapshotGuard}
                  onChange={(e) => {
                    ensureInspectorSnapshot(`room-name-${selectedRoom.id}`);
                    handleUpdateRoom(selectedRoom.id, { name: e.target.value }, false);
                  }}
                  className="w-full bg-surface-container-low border border-outline rounded-sm px-gutter-sm py-1.5 font-body text-body-md text-on-surface focus:border-primary focus:outline-none"
                />
              </label>

              <label className="flex flex-col gap-1">
                <span className="font-label text-label-sm text-on-surface-variant">Room Type</span>
                <select
                  value={selectedRoom.type}
                  onChange={(e) => {
                    const nextType = e.target.value as RoomType;
                    const tpl = ROOM_LIBRARY.find((r) => r.type === nextType);
                    handleUpdateRoom(
                      selectedRoom.id,
                      { type: nextType, floorFinish: tpl?.finish ?? selectedRoom.floorFinish },
                      true
                    );
                  }}
                  className="w-full bg-surface-container-low border border-outline rounded-sm px-gutter-sm py-1.5 font-body text-body-sm text-on-surface focus:border-primary focus:outline-none"
                >
                  {ROOM_LIBRARY.map((rm) => (
                    <option key={rm.type} value={rm.type} className="bg-surface-container">
                      {rm.label}
                    </option>
                  ))}
                </select>
              </label>

              <div className="grid grid-cols-2 gap-gutter-xs">
                <label className="flex flex-col gap-1">
                  <span className="font-label text-label-sm text-on-surface-variant">
                    Length ({unitShort})
                  </span>
                  <input
                    type="number"
                    step="0.5"
                    min={1}
                    value={Number(fromMeters(selectedRoom.width, units).toFixed(2))}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (!Number.isFinite(v) || v <= 0) return;
                      handleUpdateRoom(
                        selectedRoom.id,
                        { width: Number(toMeters(v, units).toFixed(3)) },
                        true
                      );
                    }}
                    className="w-full bg-surface-container-low border border-outline rounded-sm px-gutter-sm py-1.5 font-mono text-mono-sm text-on-surface tabular-nums focus:border-primary focus:outline-none"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="font-label text-label-sm text-on-surface-variant">
                    Width ({unitShort})
                  </span>
                  <input
                    type="number"
                    step="0.5"
                    min={1}
                    value={Number(fromMeters(selectedRoom.height, units).toFixed(2))}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (!Number.isFinite(v) || v <= 0) return;
                      handleUpdateRoom(
                        selectedRoom.id,
                        { height: Number(toMeters(v, units).toFixed(3)) },
                        true
                      );
                    }}
                    className="w-full bg-surface-container-low border border-outline rounded-sm px-gutter-sm py-1.5 font-mono text-mono-sm text-on-surface tabular-nums focus:border-primary focus:outline-none"
                  />
                </label>
              </div>

              <div className="px-gutter-sm py-gutter-xs rounded-sm bg-surface-container-low border border-outline-variant flex items-center justify-between">
                <span className="font-label text-label-sm text-on-surface-variant">Room Area</span>
                <span className="font-mono text-mono-md text-primary tabular-nums">
                  {selectedRoomArea}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-gutter-xs">
                <label className="flex flex-col gap-1">
                  <span className="font-label text-label-sm text-on-surface-variant">
                    X Position ({unitShort})
                  </span>
                  <input
                    type="number"
                    step="0.5"
                    value={Number(fromMeters(selectedRoom.x, units).toFixed(2))}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (!Number.isFinite(v)) return;
                      handleUpdateRoom(
                        selectedRoom.id,
                        { x: Number(toMeters(v, units).toFixed(3)) },
                        true
                      );
                    }}
                    className="w-full bg-surface-container-low border border-outline rounded-sm px-gutter-sm py-1.5 font-mono text-mono-sm text-on-surface tabular-nums focus:border-primary focus:outline-none"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="font-label text-label-sm text-on-surface-variant">
                    Y Position ({unitShort})
                  </span>
                  <input
                    type="number"
                    step="0.5"
                    value={Number(fromMeters(selectedRoom.y, units).toFixed(2))}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (!Number.isFinite(v)) return;
                      handleUpdateRoom(
                        selectedRoom.id,
                        { y: Number(toMeters(v, units).toFixed(3)) },
                        true
                      );
                    }}
                    className="w-full bg-surface-container-low border border-outline rounded-sm px-gutter-sm py-1.5 font-mono text-mono-sm text-on-surface tabular-nums focus:border-primary focus:outline-none"
                  />
                </label>
              </div>

              <label className="flex flex-col gap-1">
                <span className="font-label text-label-sm text-on-surface-variant">
                  Partition Wall Thickness ({units === 'ft' ? 'inches' : 'cm'})
                </span>
                <input
                  type="number"
                  step={units === 'ft' ? '0.5' : '1'}
                  min={units === 'ft' ? 2 : 5}
                  max={units === 'ft' ? 18 : 45}
                  value={
                    units === 'ft'
                      ? Number(((selectedRoom.wallThickness ?? 0.15) * M_TO_FT * 12).toFixed(1))
                      : Math.round((selectedRoom.wallThickness ?? 0.15) * 100)
                  }
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (!Number.isFinite(v) || v <= 0) return;
                    const meters = units === 'ft' ? (v / 12) * FT_TO_M : v / 100;
                    handleUpdateRoom(selectedRoom.id, { wallThickness: Number(meters.toFixed(3)) }, true);
                  }}
                  className="w-full bg-surface-container-low border border-outline rounded-sm px-gutter-sm py-1.5 font-mono text-mono-sm text-on-surface tabular-nums focus:border-primary focus:outline-none"
                />
              </label>

              <div className="grid grid-cols-2 gap-gutter-xs pt-gutter-xs">
                <button
                  type="button"
                  onClick={() => handleRotateRoom(selectedRoom.id)}
                  className="inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-sm bg-surface-container-high border border-outline text-on-surface hover:border-primary font-label text-label-sm cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[15px]">rotate_right</span>
                  <span>Rotate 90°</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleDuplicateRoom(selectedRoom.id)}
                  className="inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-sm bg-surface-container-high border border-outline text-on-surface hover:border-primary font-label text-label-sm cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[15px]">content_copy</span>
                  <span>Duplicate</span>
                </button>
              </div>

              <button
                type="button"
                onClick={() => {
                  if (isolatedRoomId === selectedRoom.id) {
                    setIsolatedRoomId(null);
                    notify('Exited Room Top View — restored complete building view');
                  } else {
                    handleEnterRoomView(selectedRoom.id);
                  }
                }}
                className="w-full inline-flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-sm bg-primary text-on-primary hover:brightness-110 font-label text-label-sm font-semibold cursor-pointer"
              >
                <span className="material-symbols-outlined text-[15px]">
                  {isolatedRoomId === selectedRoom.id ? 'close_fullscreen' : 'crop_free'}
                </span>
                <span>
                  {isolatedRoomId === selectedRoom.id
                    ? 'Exit Room Top View (ESC)'
                    : 'Enter Room Top View (Electrical Design)'}
                </span>
              </button>

              <button
                type="button"
                onClick={() => handleDismantleRoom(selectedRoom.id)}
                className="w-full inline-flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-sm bg-primary-container/30 border border-primary text-primary hover:bg-primary-container/50 font-label text-label-sm cursor-pointer"
              >
                <span className="material-symbols-outlined text-[15px]">open_with</span>
                <span>Dismantle Section to Canvas</span>
              </button>

              <button
                type="button"
                onClick={() => handleEraseEntity({ kind: 'room', id: selectedRoom.id })}
                className="w-full inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-sm bg-surface-container-low border border-error text-error hover:bg-error/15 font-label text-label-sm cursor-pointer"
              >
                <span className="material-symbols-outlined text-[15px]">delete</span>
                <span>Delete Room</span>
              </button>
            </div>
          )}

          {/* 2. INDIVIDUAL WALL INSPECTOR (Perimeter, Room Partition & Custom Walls) */}
          {selectedWall && (
            <div className="flex flex-col gap-gutter-sm">
              <div className="px-gutter-sm py-1.5 rounded-sm bg-surface-container-low border border-outline-variant flex items-center justify-between font-mono text-[11px]">
                <span className="text-on-surface-variant uppercase">
                  {selectedWall.source} Wall
                </span>
                <span className={selectedWall.isHidden ? 'text-secondary' : 'text-primary'}>
                  {selectedWall.isHidden ? 'HIDDEN (CUTAWAY)' : 'VISIBLE'}
                </span>
              </div>

              <button
                type="button"
                onClick={() => handleToggleHideWall(selectedWall.floor, selectedWall.id)}
                className={`w-full inline-flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-sm border font-label text-label-sm cursor-pointer ${
                  selectedWall.isHidden
                    ? 'bg-primary text-on-primary border-primary'
                    : 'bg-secondary-container/30 border-secondary text-secondary hover:bg-secondary-container/50'
                }`}
              >
                <span className="material-symbols-outlined text-[15px]">
                  {selectedWall.isHidden ? 'visibility' : 'visibility_off'}
                </span>
                <span>
                  {selectedWall.isHidden ? 'Restore Wall' : 'Hide Wall (Cross-Section Cutaway)'}
                </span>
              </button>

              <label className="flex flex-col gap-1">
                <span className="font-label text-label-sm text-on-surface-variant">Wall Classification</span>
                <select
                  value={selectedWall.wallKind ?? 'internal'}
                  onChange={(e) =>
                    handleUpdateWall(selectedWall.id, {
                      wallKind: e.target.value as 'internal' | 'external',
                    })
                  }
                  className="w-full bg-surface-container-low border border-outline rounded-sm px-gutter-sm py-1.5 font-body text-body-sm text-on-surface focus:border-primary focus:outline-none"
                >
                  <option value="internal" className="bg-surface-container">Internal Partition Wall</option>
                  <option value="external" className="bg-surface-container">External Structural Wall</option>
                </select>
              </label>

              <label className="flex flex-col gap-1">
                <span className="font-label text-label-sm text-on-surface-variant">
                  Exact Wall Length ({unitShort})
                </span>
                <input
                  type="number"
                  step="0.5"
                  min={0.5}
                  value={Number(
                    fromMeters(
                      Math.hypot(selectedWall.x2 - selectedWall.x1, selectedWall.y2 - selectedWall.y1),
                      units
                    ).toFixed(2)
                  )}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (!Number.isFinite(v) || v <= 0.2) return;
                    handleUpdateWall(selectedWall.id, { lengthM: toMeters(v, units) });
                  }}
                  className="w-full bg-surface-container-low border border-outline rounded-sm px-gutter-sm py-1.5 font-mono text-mono-sm text-on-surface tabular-nums focus:border-primary focus:outline-none"
                />
              </label>

              <label className="flex flex-col gap-1">
                <span className="font-label text-label-sm text-on-surface-variant">
                  Wall Thickness ({units === 'ft' ? 'inches' : 'cm'})
                </span>
                <input
                  type="number"
                  step={units === 'ft' ? '0.5' : '1'}
                  min={units === 'ft' ? 2 : 5}
                  max={units === 'ft' ? 24 : 60}
                  value={
                    units === 'ft'
                      ? Number(((selectedWall.thickness ?? 0.15) * M_TO_FT * 12).toFixed(1))
                      : Math.round((selectedWall.thickness ?? 0.15) * 100)
                  }
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (!Number.isFinite(v) || v <= 0) return;
                    const meters = units === 'ft' ? (v / 12) * FT_TO_M : v / 100;
                    handleUpdateWall(selectedWall.id, { thickness: Number(meters.toFixed(3)) });
                  }}
                  className="w-full bg-surface-container-low border border-outline rounded-sm px-gutter-sm py-1.5 font-mono text-mono-sm text-on-surface tabular-nums focus:border-primary focus:outline-none"
                />
              </label>

              {/* Editable Start / End Coordinates */}
              <div className="grid grid-cols-2 gap-1.5">
                <label className="flex flex-col gap-0.5">
                  <span className="font-label text-[10px] text-on-surface-variant">Start X ({unitShort})</span>
                  <input
                    type="number"
                    step="0.25"
                    value={Number(fromMeters(selectedWall.x1, units).toFixed(2))}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (!Number.isFinite(v)) return;
                      handleUpdateWall(selectedWall.id, { x1: Number(toMeters(v, units).toFixed(3)) });
                    }}
                    className="w-full bg-surface-container-low border border-outline rounded-sm px-1.5 py-1 font-mono text-xs text-on-surface"
                  />
                </label>
                <label className="flex flex-col gap-0.5">
                  <span className="font-label text-[10px] text-on-surface-variant">Start Y ({unitShort})</span>
                  <input
                    type="number"
                    step="0.25"
                    value={Number(fromMeters(selectedWall.y1, units).toFixed(2))}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (!Number.isFinite(v)) return;
                      handleUpdateWall(selectedWall.id, { y1: Number(toMeters(v, units).toFixed(3)) });
                    }}
                    className="w-full bg-surface-container-low border border-outline rounded-sm px-1.5 py-1 font-mono text-xs text-on-surface"
                  />
                </label>
                <label className="flex flex-col gap-0.5">
                  <span className="font-label text-[10px] text-on-surface-variant">End X ({unitShort})</span>
                  <input
                    type="number"
                    step="0.25"
                    value={Number(fromMeters(selectedWall.x2, units).toFixed(2))}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (!Number.isFinite(v)) return;
                      handleUpdateWall(selectedWall.id, { x2: Number(toMeters(v, units).toFixed(3)) });
                    }}
                    className="w-full bg-surface-container-low border border-outline rounded-sm px-1.5 py-1 font-mono text-xs text-on-surface"
                  />
                </label>
                <label className="flex flex-col gap-0.5">
                  <span className="font-label text-[10px] text-on-surface-variant">End Y ({unitShort})</span>
                  <input
                    type="number"
                    step="0.25"
                    value={Number(fromMeters(selectedWall.y2, units).toFixed(2))}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (!Number.isFinite(v)) return;
                      handleUpdateWall(selectedWall.id, { y2: Number(toMeters(v, units).toFixed(3)) });
                    }}
                    className="w-full bg-surface-container-low border border-outline rounded-sm px-1.5 py-1 font-mono text-xs text-on-surface"
                  />
                </label>
              </div>

              <button
                type="button"
                onClick={() => handleEraseEntity({ kind: 'wall', id: selectedWall.id })}
                className="w-full inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-sm bg-surface-container-low border border-error text-error hover:bg-error/15 font-label text-label-sm cursor-pointer"
              >
                <span className="material-symbols-outlined text-[15px]">delete</span>
                <span>
                  {selectedWall.source === 'custom'
                    ? 'Delete Custom Wall'
                    : 'Remove Wall (Keep Rooms & Wiring)'}
                </span>
              </button>
            </div>
          )}

          {/* 3. DOOR / WINDOW INSPECTOR */}
          {selectedOpening && (
            <div className="flex flex-col gap-gutter-sm">
              <div className="px-gutter-sm py-1.5 rounded-sm bg-surface-container-low border border-outline-variant flex items-center justify-between">
                <span className="font-label text-label-sm text-on-surface-variant">Type</span>
                <span className="font-mono text-mono-sm text-primary uppercase">
                  {selectedOpening.kind}
                </span>
              </div>

              <label className="flex flex-col gap-1">
                <span className="font-label text-label-sm text-on-surface-variant">
                  Opening Width ({unitShort})
                </span>
                <input
                  type="number"
                  step="0.25"
                  min={0.5}
                  value={Number(fromMeters(selectedOpening.width, units).toFixed(2))}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (!Number.isFinite(v) || v <= 0.2) return;
                    handleUpdateOpening(selectedOpening.id, {
                      width: Number(toMeters(v, units).toFixed(3)),
                    });
                  }}
                  className="w-full bg-surface-container-low border border-outline rounded-sm px-gutter-sm py-1.5 font-mono text-mono-sm text-on-surface tabular-nums focus:border-primary focus:outline-none"
                />
              </label>

              <div className="grid grid-cols-2 gap-gutter-xs">
                <label className="flex flex-col gap-1">
                  <span className="font-label text-label-sm text-on-surface-variant">X ({unitShort})</span>
                  <input
                    type="number"
                    step="0.5"
                    value={Number(fromMeters(selectedOpening.x, units).toFixed(2))}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (!Number.isFinite(v)) return;
                      handleUpdateOpening(selectedOpening.id, {
                        x: Number(toMeters(v, units).toFixed(3)),
                      });
                    }}
                    className="w-full bg-surface-container-low border border-outline rounded-sm px-gutter-sm py-1.5 font-mono text-mono-sm text-on-surface tabular-nums focus:border-primary focus:outline-none"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="font-label text-label-sm text-on-surface-variant">Y ({unitShort})</span>
                  <input
                    type="number"
                    step="0.5"
                    value={Number(fromMeters(selectedOpening.y, units).toFixed(2))}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (!Number.isFinite(v)) return;
                      handleUpdateOpening(selectedOpening.id, {
                        y: Number(toMeters(v, units).toFixed(3)),
                      });
                    }}
                    className="w-full bg-surface-container-low border border-outline rounded-sm px-gutter-sm py-1.5 font-mono text-mono-sm text-on-surface tabular-nums focus:border-primary focus:outline-none"
                  />
                </label>
              </div>

              <button
                type="button"
                onClick={() => handleRotateEntity({ kind: 'opening', id: selectedOpening.id })}
                className="w-full inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-sm bg-surface-container-high border border-outline text-on-surface hover:border-primary font-label text-label-sm cursor-pointer"
              >
                <span className="material-symbols-outlined text-[15px]">rotate_right</span>
                <span>Rotate 90° ({selectedOpening.rotation}°)</span>
              </button>

              <button
                type="button"
                onClick={() => handleEraseEntity({ kind: 'opening', id: selectedOpening.id })}
                className="w-full inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-sm bg-surface-container-low border border-error text-error hover:bg-error/15 font-label text-label-sm cursor-pointer"
              >
                <span className="material-symbols-outlined text-[15px]">delete</span>
                <span>Delete {selectedOpening.kind === 'door' ? 'Door' : 'Window'}</span>
              </button>
            </div>
          )}

          {/* 4. ELECTRICAL POINT INSPECTOR (History-Safe & Simulink Actions) */}
          {selectedPoint && (
            <div className="flex flex-col gap-gutter-sm">
              <div className="px-gutter-sm py-1 rounded-sm bg-surface-container-low border border-outline-variant flex items-center justify-between font-mono text-[11px]">
                <span className="text-on-surface-variant">ID / Code</span>
                <span className="text-primary">{selectedPoint.code}</span>
              </div>

              <label className="flex flex-col gap-1">
                <span className="font-label text-label-sm text-on-surface-variant">Component Name</span>
                <input
                  type="text"
                  value={selectedPoint.name}
                  onBlur={resetInspectorSnapshotGuard}
                  onChange={(e) => {
                    ensureInspectorSnapshot(`pt-name-${selectedPoint.id}`);
                    handleUpdateSelectedPoint({ name: e.target.value }, false);
                  }}
                  className="w-full bg-surface-container-low border border-outline rounded-sm px-gutter-sm py-1.5 font-body text-body-sm text-on-surface focus:border-primary focus:outline-none"
                />
              </label>

              {project.rooms.length > 0 && (
                <label className="flex flex-col gap-1">
                  <span className="font-label text-label-sm text-on-surface-variant">Assigned Room</span>
                  <select
                    value={selectedPoint.roomId}
                    onChange={(e) => handleUpdateSelectedPoint({ roomId: e.target.value }, true)}
                    className="w-full bg-surface-container-low border border-outline rounded-sm px-gutter-sm py-1.5 font-body text-body-sm text-on-surface focus:border-primary focus:outline-none"
                  >
                    {project.rooms.map((rm) => (
                      <option key={rm.id} value={rm.id} className="bg-surface-container">
                        {rm.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              <div className="grid grid-cols-3 gap-gutter-xs">
                <label className="flex flex-col gap-1">
                  <span className="font-label text-[11px] text-on-surface-variant">X (m)</span>
                  <input
                    type="number"
                    step="0.1"
                    value={selectedPoint.x}
                    onChange={(e) =>
                      handleUpdateSelectedPoint({ x: Number(e.target.value) || 0 }, true)
                    }
                    className="w-full bg-surface-container-low border border-outline rounded-sm px-1.5 py-1 font-mono text-mono-sm text-on-surface tabular-nums"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="font-label text-[11px] text-on-surface-variant">Y (m)</span>
                  <input
                    type="number"
                    step="0.1"
                    value={selectedPoint.y}
                    onChange={(e) =>
                      handleUpdateSelectedPoint({ y: Number(e.target.value) || 0 }, true)
                    }
                    className="w-full bg-surface-container-low border border-outline rounded-sm px-1.5 py-1 font-mono text-mono-sm text-on-surface tabular-nums"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="font-label text-[11px] text-on-surface-variant">Z (m)</span>
                  <input
                    type="number"
                    step="0.05"
                    value={selectedPoint.z}
                    onChange={(e) =>
                      handleUpdateSelectedPoint({ z: Number(e.target.value) || 0.4 }, true)
                    }
                    className="w-full bg-surface-container-low border border-outline rounded-sm px-1.5 py-1 font-mono text-mono-sm text-on-surface tabular-nums"
                  />
                </label>
              </div>

              <div className="grid grid-cols-2 gap-gutter-xs">
                <label className="flex flex-col gap-1">
                  <span className="font-label text-label-sm text-on-surface-variant">Wattage (W)</span>
                  <input
                    type="number"
                    min={0}
                    value={selectedPoint.wattage}
                    onChange={(e) =>
                      handleUpdateSelectedPoint({ wattage: Math.max(0, Number(e.target.value) || 0) }, true)
                    }
                    className="w-full bg-surface-container-low border border-outline rounded-sm px-gutter-sm py-1.5 font-mono text-mono-sm text-secondary tabular-nums"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="font-label text-label-sm text-on-surface-variant">Circuit</span>
                  <select
                    value={selectedPoint.circuit}
                    onChange={(e) =>
                      handleUpdateSelectedPoint({ circuit: e.target.value as CircuitId }, true)
                    }
                    className="w-full bg-surface-container-low border border-outline rounded-sm px-1.5 py-1.5 font-mono text-[11px] text-on-surface"
                  >
                    {CIRCUITS.map((c) => (
                      <option key={c} value={c} className="bg-surface-container">
                        {c}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {/* Company (Manufacturer), Model & Variant Linker (Supabase Central Catalogue -> Live BOQ Sync) */}
              {(() => {
                const linkedProd = selectedPoint.productId
                  ? catalogueProducts.find((p) => p.id === selectedPoint.productId)
                  : undefined;
                const { matched: matchingProds, companyTotalCount, narrowedByLibraryItem } =
                  filterCatalogueProductsForSelection(catalogueProducts, {
                    manufacturerId: selectedPoint.manufacturerId,
                    manufacturerName: selectedPoint.manufacturer,
                    libraryItemId: selectedPoint.libraryItemId,
                    itemType: selectedPoint.itemType,
                    searchQuery: inspectorCatalogueSearch,
                    includeAllCompanyProducts: inspectorShowAllCompanySkus,
                    limit: 60,
                  });

                const applyCatalogueSelection = (
                  resolved: ProductCatalogueItem,
                  variantId?: string | null,
                  variantLabel?: string
                ) => {
                  const matchedMfr = resolveManufacturerMatch(
                    catalogueManufacturers,
                    resolved.manufacturerId,
                    resolved.manufacturer
                  );
                  handleUpdateSelectedPoint(
                    {
                      name: `${resolved.brand || matchedMfr?.name || resolved.manufacturer} ${resolved.productName}`.trim(),
                      productId: resolved.id,
                      manufacturerId:
                        matchedMfr?.id || resolved.manufacturerId || matchedMfr?.slug || null,
                      manufacturer: matchedMfr?.name || resolved.manufacturer,
                      brand: resolved.brand || matchedMfr?.name || resolved.manufacturer,
                      modelNumber: resolved.modelNumber,
                      specification: resolved.specification,
                      wattage: resolved.wattageW ?? selectedPoint.wattage,
                      unit: resolved.unit || selectedPoint.unit || 'Nos',
                      unitCost: resolved.unitPrice ?? selectedPoint.unitCost,
                      manualPriceOverride: null,
                      mrp: resolved.mrp ?? null,
                      discountPercent: resolved.discountPercent ?? null,
                      gstPercent: resolved.gstPercent ?? undefined,
                      variantId: variantId ?? null,
                      variantSku: resolved.sku || undefined,
                      variantLabel,
                      priceCapturedAt: new Date().toISOString(),
                    },
                    true
                  );
                };

                const thumb = linkedProd
                  ? sanitizeSafeCatalogueImageUrl(linkedProd.imageUrl)
                  : undefined;

                return (
                  <div className="p-2 rounded-sm bg-surface-container-low border border-outline-variant flex flex-col gap-1.5">
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-mono text-[10px] uppercase text-primary">
                        Company &amp; Model (Catalogue)
                      </span>
                      <button
                        type="button"
                        onClick={() => setCatalogueOpen(true)}
                        className="font-mono text-[10px] text-secondary hover:underline cursor-pointer"
                      >
                        Browse All
                      </button>
                    </div>

                    {selectedPoint.libraryCategory && (
                      <div className="font-mono text-[10px] text-on-surface-variant truncate">
                        {selectedPoint.libraryCategory}
                        {selectedPoint.librarySubcategory
                          ? ` · ${selectedPoint.librarySubcategory}`
                          : ''}
                      </div>
                    )}

                    <label className="flex flex-col gap-0.5">
                      <span className="font-label text-[10px] text-on-surface-variant">
                        Company / Manufacturer
                      </span>
                      <SearchableCompanySelect
                        manufacturers={catalogueManufacturers}
                        manufacturerId={selectedPoint.manufacturerId}
                        manufacturer={selectedPoint.manufacturer}
                        ariaLabel="Select component company"
                        placeholder={GENERIC_COMPANY_LABEL}
                        compact
                        onChange={(next) => {
                          setInspectorShowAllCompanySkus(false);
                          const sameCompany =
                            (next.manufacturerId || '') === (selectedPoint.manufacturerId || '') &&
                            (next.manufacturer || '').toLowerCase() ===
                              (selectedPoint.manufacturer || '').toLowerCase();
                          handleUpdateSelectedPoint(
                            {
                              manufacturerId: next.manufacturerId,
                              manufacturer: next.manufacturer || undefined,
                              brand: next.manufacturer || undefined,
                              ...(!sameCompany
                                ? {
                                    productId: undefined,
                                    modelNumber: undefined,
                                    variantId: null,
                                    variantSku: undefined,
                                    variantLabel: undefined,
                                    name:
                                      selectedPoint.librarySubcategory ||
                                      CATALOG_MAP[selectedPoint.itemType]?.productName ||
                                      selectedPoint.name,
                                  }
                                : {}),
                            },
                            true
                          );
                        }}
                      />
                    </label>

                    {catalogueProducts.length > 0 && (
                      <>
                        <input
                          type="text"
                          value={inspectorCatalogueSearch}
                          onChange={(e) => setInspectorCatalogueSearch(e.target.value)}
                          placeholder={
                            selectedPoint.manufacturer
                              ? `Search ${selectedPoint.manufacturer} models...`
                              : 'Filter catalogue SKUs by brand/model...'
                          }
                          className="w-full bg-surface border border-outline rounded-sm px-2 py-1 font-body text-[11px] text-on-surface"
                        />
                        <select
                          aria-label="Link central catalogue product"
                          value={selectedPoint.productId ?? ''}
                          onChange={(e) => {
                            if (!e.target.value) {
                              handleUpdateSelectedPoint(
                                {
                                  productId: undefined,
                                  modelNumber: undefined,
                                  variantId: null,
                                  variantSku: undefined,
                                  variantLabel: undefined,
                                  name:
                                    selectedPoint.librarySubcategory ||
                                    CATALOG_MAP[selectedPoint.itemType]?.productName ||
                                    selectedPoint.name,
                                },
                                true
                              );
                              return;
                            }
                            const chosen = catalogueProducts.find((p) => p.id === e.target.value);
                            if (!chosen) return;
                            const firstVar = chosen.variants?.[0];
                            const resolved = resolveProductWithVariant(chosen, firstVar?.sku);
                            applyCatalogueSelection(resolved, firstVar?.id ?? null, firstVar?.label);
                          }}
                          className="w-full bg-surface border border-outline rounded-sm px-1.5 py-1 font-body text-[11px] text-on-surface"
                        >
                          <option value="">
                            {matchingProds.length > 0
                              ? `Select model (${matchingProds.length} available)...`
                              : selectedPoint.manufacturer
                                ? `No catalogue models found for ${selectedPoint.manufacturer}`
                                : 'Type above to search catalogue SKUs...'}
                          </option>
                          {linkedProd && !matchingProds.some((p) => p.id === linkedProd.id) && (
                            <option value={linkedProd.id}>
                              {linkedProd.manufacturer} — {linkedProd.productName}
                            </option>
                          )}
                          {matchingProds.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.manufacturer} — {p.productName}
                              {p.unitPrice !== null ? ` (₹${p.unitPrice})` : ''}
                            </option>
                          ))}
                        </select>

                        {selectedPoint.manufacturer &&
                          narrowedByLibraryItem &&
                          companyTotalCount > matchingProds.length && (
                            <button
                              type="button"
                              onClick={() => setInspectorShowAllCompanySkus(true)}
                              className="text-left font-mono text-[10px] text-secondary hover:underline cursor-pointer"
                            >
                              Show all {companyTotalCount} {selectedPoint.manufacturer} catalogue
                              models
                            </button>
                          )}

                        {linkedProd && linkedProd.variants && linkedProd.variants.length > 1 && (
                          <select
                            aria-label="Select product variant"
                            value={selectedPoint.variantSku ?? linkedProd.variants[0]?.sku ?? ''}
                            onChange={(e) => {
                              const v = linkedProd.variants?.find((x) => x.sku === e.target.value);
                              const resolved = resolveProductWithVariant(linkedProd, e.target.value);
                              applyCatalogueSelection(resolved, v?.id ?? null, v?.label);
                            }}
                            className="w-full bg-surface border border-outline rounded-sm px-1.5 py-1 font-mono text-[10px] text-on-surface"
                          >
                            {linkedProd.variants.map((v) => (
                              <option key={v.sku} value={v.sku}>
                                {v.label}
                                {v.unitPrice !== null ? ` — ₹${v.unitPrice}` : ''}
                              </option>
                            ))}
                          </select>
                        )}
                      </>
                    )}

                    {(selectedPoint.manufacturer || selectedPoint.modelNumber) && (
                      <div className="flex items-start gap-2 pt-1 border-t border-outline-variant/60 font-mono text-[10px]">
                        {thumb && (
                          <img
                            src={thumb}
                            alt={selectedPoint.name}
                            className="w-9 h-9 object-contain bg-white border border-outline p-0.5 shrink-0"
                          />
                        )}
                        <div className="flex flex-col gap-0.5 min-w-0">
                          <span className="text-primary truncate">
                            {selectedPoint.brand || selectedPoint.manufacturer}
                          </span>
                          {selectedPoint.modelNumber && (
                            <span className="text-on-surface-variant truncate">
                              Model: {selectedPoint.modelNumber}
                            </span>
                          )}
                          <span className="text-on-surface-variant">
                            {selectedPoint.unit || 'Nos'}
                            {selectedPoint.discountPercent
                              ? ` · ${selectedPoint.discountPercent}% off`
                              : ''}
                            {selectedPoint.gstPercent !== undefined &&
                            selectedPoint.gstPercent !== null
                              ? ` · GST ${selectedPoint.gstPercent}%`
                              : ''}
                          </span>
                          {selectedPoint.specification && (
                            <span className="text-on-surface-variant line-clamp-2">
                              {selectedPoint.specification}
                            </span>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })()}

              <label className="flex flex-col gap-1">
                <span className="font-label text-[11px] text-on-surface-variant">
                  Unit Rate Override (₹, 0 = Not configured)
                </span>
                <input
                  type="number"
                  min={0}
                  step={10}
                  value={selectedPoint.unitCost ?? 0}
                  onChange={(e) =>
                    handleUpdateSelectedPoint(
                      { unitCost: Math.max(0, Number(e.target.value) || 0) },
                      true
                    )
                  }
                  className="w-full bg-surface-container-low border border-outline rounded-sm px-2 py-1 font-mono text-mono-sm text-on-surface tabular-nums"
                />
              </label>

              {/* Distribution Board Configuration */}
              {selectedPoint.itemType === 'distribution_board' && (
                <div className="p-2 rounded-sm bg-primary-container/15 border border-primary/50 flex flex-col gap-1.5">
                  <span className="font-mono text-[10px] uppercase text-primary">
                    Distribution Board Specification
                  </span>
                  <div className="grid grid-cols-2 gap-1.5">
                    <label className="flex flex-col gap-0.5">
                      <span className="font-label text-[10px] text-on-surface-variant">Phase</span>
                      <select
                        value={selectedPoint.dbConfig?.phaseType ?? 'Single Phase (1Φ)'}
                        onChange={(e) =>
                          handleUpdateSelectedPoint(
                            {
                              dbConfig: {
                                incomingRatingAmps: selectedPoint.dbConfig?.incomingRatingAmps ?? 63,
                                waysCount: selectedPoint.dbConfig?.waysCount ?? 12,
                                rccbSensitivityMa: selectedPoint.dbConfig?.rccbSensitivityMa ?? 30,
                                associatedCircuits: selectedPoint.dbConfig?.associatedCircuits ?? CIRCUITS,
                                enclosureType: selectedPoint.dbConfig?.enclosureType ?? 'Double Door Flush Metal DB',
                                phaseType: e.target.value as DistributionBoardConfig['phaseType'],
                              },
                            },
                            true
                          )
                        }
                        className="bg-surface border border-outline rounded-sm px-1.5 py-1 font-body text-[11px] text-on-surface"
                      >
                        <option value="Single Phase (1Φ)">Single Phase (1Φ)</option>
                        <option value="Three Phase (3Φ)">Three Phase (3Φ)</option>
                      </select>
                    </label>
                    <label className="flex flex-col gap-0.5">
                      <span className="font-label text-[10px] text-on-surface-variant">Incoming (A)</span>
                      <input
                        type="number"
                        min={16}
                        step={1}
                        value={selectedPoint.dbConfig?.incomingRatingAmps ?? 63}
                        onChange={(e) =>
                          handleUpdateSelectedPoint(
                            {
                              dbConfig: {
                                ...(selectedPoint.dbConfig ?? {
                                  waysCount: 12,
                                  phaseType: 'Single Phase (1Φ)',
                                  rccbSensitivityMa: 30,
                                  associatedCircuits: CIRCUITS,
                                  enclosureType: 'Double Door Flush Metal DB',
                                }),
                                incomingRatingAmps: Math.max(16, Number(e.target.value) || 63),
                              },
                            },
                            true
                          )
                        }
                        className="bg-surface border border-outline rounded-sm px-1.5 py-1 font-mono text-[11px] text-on-surface"
                      />
                    </label>
                    <label className="flex flex-col gap-0.5">
                      <span className="font-label text-[10px] text-on-surface-variant">Ways</span>
                      <input
                        type="number"
                        min={4}
                        step={2}
                        value={selectedPoint.dbConfig?.waysCount ?? 12}
                        onChange={(e) =>
                          handleUpdateSelectedPoint(
                            {
                              dbConfig: {
                                ...(selectedPoint.dbConfig ?? {
                                  incomingRatingAmps: 63,
                                  phaseType: 'Single Phase (1Φ)',
                                  rccbSensitivityMa: 30,
                                  associatedCircuits: CIRCUITS,
                                  enclosureType: 'Double Door Flush Metal DB',
                                }),
                                waysCount: Math.max(4, Number(e.target.value) || 12),
                              },
                            },
                            true
                          )
                        }
                        className="bg-surface border border-outline rounded-sm px-1.5 py-1 font-mono text-[11px] text-on-surface"
                      />
                    </label>
                    <label className="flex flex-col gap-0.5">
                      <span className="font-label text-[10px] text-on-surface-variant">RCCB (mA)</span>
                      <select
                        value={selectedPoint.dbConfig?.rccbSensitivityMa ?? 30}
                        onChange={(e) =>
                          handleUpdateSelectedPoint(
                            {
                              dbConfig: {
                                ...(selectedPoint.dbConfig ?? {
                                  incomingRatingAmps: 63,
                                  waysCount: 12,
                                  phaseType: 'Single Phase (1Φ)',
                                  associatedCircuits: CIRCUITS,
                                  enclosureType: 'Double Door Flush Metal DB',
                                }),
                                rccbSensitivityMa: Number(e.target.value),
                              },
                            },
                            true
                          )
                        }
                        className="bg-surface border border-outline rounded-sm px-1.5 py-1 font-mono text-[11px] text-on-surface"
                      >
                        <option value={30}>30 mA</option>
                        <option value={100}>100 mA</option>
                        <option value={300}>300 mA</option>
                      </select>
                    </label>
                  </div>
                </div>
              )}

              {/* Earthing Point Configuration */}
              {selectedPoint.itemType === 'earthing_point' && (
                <div className="p-2 rounded-sm bg-emerald-500/10 border border-emerald-500/50 flex flex-col gap-1.5">
                  <span className="font-mono text-[10px] uppercase text-emerald-400">
                    Earthing Point Specification
                  </span>
                  <label className="flex flex-col gap-0.5">
                    <span className="font-label text-[10px] text-on-surface-variant">Electrode Type</span>
                    <select
                      value={selectedPoint.earthingConfig?.earthingType ?? 'Copper Plate'}
                      onChange={(e) =>
                        handleUpdateSelectedPoint(
                          {
                            earthingConfig: {
                              ...(selectedPoint.earthingConfig ?? {
                                targetResistanceOhm: 2,
                                earthConductorSizeSqMm: 4,
                              }),
                              earthingType: e.target.value as EarthingPointConfig['earthingType'],
                            },
                          },
                          true
                        )
                      }
                      className="bg-surface border border-outline rounded-sm px-1.5 py-1 font-body text-[11px] text-on-surface"
                    >
                      <option value="Copper Plate">Copper Plate</option>
                      <option value="GI Pipe">GI Pipe</option>
                      <option value="Chemical Maintenance-Free">Chemical Maintenance-Free</option>
                      <option value="Copper Rod">Copper Rod</option>
                    </select>
                  </label>
                  <div className="grid grid-cols-2 gap-1.5">
                    <label className="flex flex-col gap-0.5">
                      <span className="font-label text-[10px] text-on-surface-variant">Target Ω</span>
                      <input
                        type="number"
                        step="0.5"
                        min={0.5}
                        value={selectedPoint.earthingConfig?.targetResistanceOhm ?? 2}
                        onChange={(e) =>
                          handleUpdateSelectedPoint(
                            {
                              earthingConfig: {
                                ...(selectedPoint.earthingConfig ?? {
                                  earthingType: 'Copper Plate',
                                  earthConductorSizeSqMm: 4,
                                }),
                                targetResistanceOhm: Math.max(0.5, Number(e.target.value) || 2),
                              },
                            },
                            true
                          )
                        }
                        className="bg-surface border border-outline rounded-sm px-1.5 py-1 font-mono text-[11px] text-on-surface"
                      />
                    </label>
                    <label className="flex flex-col gap-0.5">
                      <span className="font-label text-[10px] text-on-surface-variant">Earth Cond (mm²)</span>
                      <input
                        type="number"
                        step="0.5"
                        min={1.5}
                        value={selectedPoint.earthingConfig?.earthConductorSizeSqMm ?? 4}
                        onChange={(e) =>
                          handleUpdateSelectedPoint(
                            {
                              earthingConfig: {
                                ...(selectedPoint.earthingConfig ?? {
                                  earthingType: 'Copper Plate',
                                  targetResistanceOhm: 2,
                                }),
                                earthConductorSizeSqMm: Math.max(1.5, Number(e.target.value) || 4),
                              },
                            },
                            true
                          )
                        }
                        className="bg-surface border border-outline rounded-sm px-1.5 py-1 font-mono text-[11px] text-on-surface"
                      />
                    </label>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-gutter-xs">
                <button
                  type="button"
                  onClick={() => handleRotateEntity({ kind: 'point', id: selectedPoint.id })}
                  className="inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-sm bg-surface-container-high border border-outline text-on-surface hover:border-primary font-label text-label-sm cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[15px]">rotate_right</span>
                  <span>Rotate ({selectedPoint.rotation}°)</span>
                </button>
                <button
                  type="button"
                  onClick={handleDuplicateSelection}
                  className="inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-sm bg-surface-container-high border border-outline text-on-surface hover:border-primary font-label text-label-sm cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[15px]">control_point_duplicate</span>
                  <span>Duplicate</span>
                </button>
              </div>

              <button
                type="button"
                onClick={() => handleEraseEntity({ kind: 'point', id: selectedPoint.id })}
                className="w-full inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-sm bg-surface-container-low border border-error text-error hover:bg-error/15 font-label text-label-sm cursor-pointer"
              >
                <span className="material-symbols-outlined text-[15px]">delete</span>
                <span>Delete Electrical Point</span>
              </button>
            </div>
          )}

          {/* 4C. STAIRCASE INSPECTOR */}
          {selectedStaircase && (
            <div className="flex flex-col gap-gutter-sm">
              <label className="flex flex-col gap-1">
                <span className="font-label text-label-sm text-on-surface-variant">Staircase Name</span>
                <input
                  type="text"
                  value={selectedStaircase.name}
                  onChange={(e) =>
                    handleUpdateStaircase(selectedStaircase.id, { name: e.target.value }, false)
                  }
                  className="w-full bg-surface-container-low border border-outline rounded-sm px-gutter-sm py-1.5 font-body text-body-sm text-on-surface"
                />
              </label>

              <label className="flex flex-col gap-1">
                <span className="font-label text-label-sm text-on-surface-variant">Geometry Type</span>
                <select
                  value={selectedStaircase.type}
                  onChange={(e) =>
                    handleUpdateStaircase(
                      selectedStaircase.id,
                      { type: e.target.value as StaircaseType },
                      true
                    )
                  }
                  className="w-full bg-surface-container-low border border-outline rounded-sm px-gutter-sm py-1.5 font-body text-body-sm text-on-surface"
                >
                  <option value="straight">Straight Flight</option>
                  <option value="l-shaped">L-Shaped (Quarter Turn)</option>
                  <option value="u-shaped">U-Shaped (Half Turn)</option>
                  <option value="spiral">Spiral Staircase</option>
                </select>
              </label>

              <div className="grid grid-cols-2 gap-gutter-xs">
                <label className="flex flex-col gap-1">
                  <span className="font-label text-[11px] text-on-surface-variant">From Floor</span>
                  <select
                    value={selectedStaircase.fromFloor}
                    onChange={(e) =>
                      handleUpdateStaircase(
                        selectedStaircase.id,
                        { fromFloor: Number(e.target.value) },
                        true
                      )
                    }
                    className="bg-surface-container-low border border-outline rounded-sm px-1.5 py-1 font-body text-xs text-on-surface"
                  >
                    {projectFloors.map((fc) => (
                      <option key={fc.floor} value={fc.floor}>
                        {fc.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex flex-col gap-1">
                  <span className="font-label text-[11px] text-on-surface-variant">To Floor</span>
                  <select
                    value={selectedStaircase.toFloor}
                    onChange={(e) =>
                      handleUpdateStaircase(
                        selectedStaircase.id,
                        { toFloor: Number(e.target.value) },
                        true
                      )
                    }
                    className="bg-surface-container-low border border-outline rounded-sm px-1.5 py-1 font-body text-xs text-on-surface"
                  >
                    {projectFloors.map((fc) => (
                      <option key={fc.floor} value={fc.floor}>
                        {fc.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="grid grid-cols-3 gap-gutter-xs">
                <label className="flex flex-col gap-1">
                  <span className="font-label text-[11px] text-on-surface-variant">Width (m)</span>
                  <input
                    type="number"
                    step="0.05"
                    min={0.75}
                    value={selectedStaircase.width}
                    onChange={(e) =>
                      handleUpdateStaircase(
                        selectedStaircase.id,
                        { width: Math.max(0.75, Number(e.target.value) || 1.05) },
                        true
                      )
                    }
                    className="bg-surface-container-low border border-outline rounded-sm px-1.5 py-1 font-mono text-xs text-on-surface"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="font-label text-[11px] text-on-surface-variant">Steps</span>
                  <input
                    type="number"
                    min={6}
                    max={30}
                    value={selectedStaircase.steps}
                    onChange={(e) =>
                      handleUpdateStaircase(
                        selectedStaircase.id,
                        { steps: Math.max(6, Math.min(30, Number(e.target.value) || 16)) },
                        true
                      )
                    }
                    className="bg-surface-container-low border border-outline rounded-sm px-1.5 py-1 font-mono text-xs text-on-surface"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="font-label text-[11px] text-on-surface-variant">Tread (m)</span>
                  <input
                    type="number"
                    step="0.01"
                    min={0.2}
                    max={0.4}
                    value={selectedStaircase.treadDepth}
                    onChange={(e) =>
                      handleUpdateStaircase(
                        selectedStaircase.id,
                        { treadDepth: Math.max(0.2, Number(e.target.value) || 0.27) },
                        true
                      )
                    }
                    className="bg-surface-container-low border border-outline rounded-sm px-1.5 py-1 font-mono text-xs text-on-surface"
                  />
                </label>
              </div>

              <button
                type="button"
                onClick={() => handleRotateEntity({ kind: 'staircase', id: selectedStaircase.id })}
                className="w-full inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-sm bg-surface-container-high border border-outline text-on-surface hover:border-primary font-label text-label-sm cursor-pointer"
              >
                <span className="material-symbols-outlined text-[15px]">rotate_right</span>
                <span>Rotate 90° ({selectedStaircase.rotation}°)</span>
              </button>

              <button
                type="button"
                onClick={() => handleEraseEntity({ kind: 'staircase', id: selectedStaircase.id })}
                className="w-full inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-sm bg-surface-container-low border border-error text-error hover:bg-error/15 font-label text-label-sm cursor-pointer"
              >
                <span className="material-symbols-outlined text-[15px]">delete</span>
                <span>Delete Staircase</span>
              </button>
            </div>
          )}

          {/* 4D. ELECTRICAL WIRE / CABLE INSPECTOR */}
          {selectedWire && (() => {
            const fromPt = project.points.find((p) => p.id === selectedWire.fromPointId);
            const toPt = project.points.find((p) => p.id === selectedWire.toPointId);
            const breakdown = computeWireLengthBreakdown(selectedWire, project);
            const routedLen = breakdown.totalM;
            const currentRoutingMode: WireRoutingMode = selectedWire.routingMode ?? 'freeform';
            const connectedLoadW = Math.max(fromPt?.wattage ?? 0, toPt?.wattage ?? 0);
            const engineeringAssessment = evaluateCableSizingEngineering({
              cableSizeSqMm: selectedWire.cableSizeSqMm,
              cableMaterial: selectedWire.cableMaterial,
              category: selectedWire.category,
              circuit: selectedWire.circuit,
              loadWatts: connectedLoadW > 0 ? connectedLoadW : undefined,
              routeLengthM: breakdown.baseRouteM,
              installationCondition: 'concealed-conduit',
            });
            const inspectorSizeOptions: number[] =
              selectedWire.cableSizeSqMm != null &&
              !(SELECTABLE_WIRE_SIZES_SQ_MM as readonly number[]).includes(
                selectedWire.cableSizeSqMm
              )
                ? [...SELECTABLE_WIRE_SIZES_SQ_MM, selectedWire.cableSizeSqMm].sort(
                    (a, b) => a - b
                  )
                : [...SELECTABLE_WIRE_SIZES_SQ_MM];
            return (
              <div className="flex flex-col gap-gutter-sm">
                <div className="px-gutter-sm py-1.5 rounded-sm bg-surface-container-low border border-outline-variant flex flex-col gap-0.5 font-mono text-[11px]">
                  <div className="flex items-center justify-between">
                    <span className="text-on-surface-variant">
                      {selectedWire.code} ({fromPt?.code ?? '?'} → {toPt?.code ?? '?'})
                    </span>
                    <span className="text-secondary font-semibold">{routedLen.toFixed(2)} m</span>
                  </div>
                  <span className="text-[10px] text-on-surface-variant">
                    Base 3D: {breakdown.baseRouteM.toFixed(2)}m (H {breakdown.horizontalM.toFixed(2)}m + V/Z {breakdown.verticalDropsM.toFixed(2)}m)
                  </span>
                  {(selectedWire.brand || selectedWire.wireType || selectedWire.cableSizeSqMm) && (
                    <span className="text-[10px] text-primary truncate">
                      {[
                        selectedWire.cableSizeSqMm ? `${selectedWire.cableSizeSqMm} sq.mm` : null,
                        selectedWire.cableMaterial,
                        selectedWire.brand || selectedWire.manufacturer,
                        selectedWire.wireType,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  )}
                </div>

                {/* Routing Style Selector */}
                <div className="flex flex-col gap-1">
                  <span className="font-label text-[10px] text-on-surface-variant uppercase">
                    Routing Style
                  </span>
                  <div className="grid grid-cols-3 gap-1">
                    {(
                      [
                        { id: 'freeform', label: 'Free-Style' },
                        { id: 'curved', label: 'Curved' },
                        { id: 'orthogonal', label: 'Orthogonal' },
                      ] as { id: WireRoutingMode; label: string }[]
                    ).map((mode) => (
                      <button
                        key={mode.id}
                        type="button"
                        onClick={() =>
                          onUpdateProject(
                            (prev) => updateWireRoutingModeInProject(prev, selectedWire.id, mode.id),
                            true
                          )
                        }
                        className={`px-1.5 py-1 rounded-sm border font-label text-[11px] cursor-pointer ${
                          currentRoutingMode === mode.id
                            ? 'bg-primary text-on-primary border-primary font-semibold'
                            : 'bg-surface-container-low border-outline-variant text-on-surface-variant hover:border-primary'
                        }`}
                      >
                        {mode.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Catalogue Cable Product Preset (Edit Specs Without Redrawing) */}
                {cableCatalogueProducts.length > 0 && (
                  <label className="flex flex-col gap-0.5">
                    <span className="font-label text-[10px] text-on-surface-variant">
                      Catalogue Cable Product
                    </span>
                    <select
                      aria-label="Assign catalogue cable product to wire"
                      value={selectedWire.productId ?? ''}
                      onChange={(e) => {
                        const prod = cableCatalogueProducts.find((p) => p.id === e.target.value);
                        if (!prod) {
                          handleUpdateWire(selectedWire.id, { productId: undefined });
                          return;
                        }
                        handleUpdateWire(selectedWire.id, {
                          productId: prod.id,
                          wireType: prod.productName,
                          brand: prod.brand || prod.manufacturer,
                          manufacturer: prod.manufacturer,
                          productName: prod.productName,
                          modelNumber: prod.modelNumber ?? undefined,
                          specification: prod.specification ?? selectedWire.specification,
                          cableSizeSqMm: prod.cableSizeSqMm ?? selectedWire.cableSizeSqMm,
                          cableMaterial: prod.specification?.toLowerCase().includes('alumin')
                            ? 'Aluminium'
                            : selectedWire.cableMaterial,
                          unit: prod.unit || 'm',
                          unitPricePerM: prod.unitPrice ?? selectedWire.unitPricePerM,
                          mrpPerM: prod.mrp ?? null,
                          discountPercent: prod.discountPercent ?? null,
                          gstPercent: prod.gstPercent ?? selectedWire.gstPercent,
                          variantSku: prod.sku || undefined,
                          priceCapturedAt: new Date().toISOString(),
                        });
                      }}
                      className="bg-surface-container-low border border-outline rounded-sm px-1.5 py-1 font-body text-[11px] text-on-surface"
                    >
                      <option value="">Custom / Manual Spec</option>
                      {cableCatalogueProducts.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.brand || p.manufacturer} — {p.productName}
                          {p.cableSizeSqMm ? ` (${p.cableSizeSqMm} sq.mm)` : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                )}

                {/* Cable Type, Brand & Specification */}
                <div className="grid grid-cols-2 gap-gutter-xs">
                  <label className="flex flex-col gap-0.5">
                    <span className="font-label text-[10px] text-on-surface-variant">Brand</span>
                    <input
                      type="text"
                      value={selectedWire.brand ?? selectedWire.manufacturer ?? ''}
                      placeholder="Polycab / Finolex..."
                      onChange={(e) =>
                        handleUpdateWire(selectedWire.id, {
                          brand: e.target.value,
                          manufacturer: e.target.value,
                        })
                      }
                      className="bg-surface-container-low border border-outline rounded-sm px-1.5 py-1 font-body text-xs text-on-surface"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5">
                    <span className="font-label text-[10px] text-on-surface-variant">Cable Type</span>
                    <input
                      type="text"
                      value={selectedWire.wireType ?? ''}
                      placeholder="FR PVC Copper"
                      onChange={(e) =>
                        handleUpdateWire(selectedWire.id, { wireType: e.target.value })
                      }
                      className="bg-surface-container-low border border-outline rounded-sm px-1.5 py-1 font-body text-xs text-on-surface"
                    />
                  </label>
                </div>

                <label className="flex flex-col gap-0.5">
                  <span className="font-label text-[10px] text-on-surface-variant">Specification</span>
                  <input
                    type="text"
                    value={selectedWire.specification ?? ''}
                    placeholder="IS 694 1100V Multi-strand"
                    onChange={(e) =>
                      handleUpdateWire(selectedWire.id, { specification: e.target.value })
                    }
                    className="bg-surface-container-low border border-outline rounded-sm px-1.5 py-1 font-mono text-[11px] text-on-surface"
                  />
                </label>

                <div className="grid grid-cols-2 gap-gutter-xs">
                  <label className="flex flex-col gap-0.5">
                    <span className="font-label text-[11px] text-on-surface-variant">Category</span>
                    <select
                      value={selectedWire.category}
                      onChange={(e) => {
                        const cat = e.target.value as WireCategory;
                        handleUpdateWire(selectedWire.id, {
                          category: cat,
                          color: WIRE_STANDARD_COLORS[wiringConfig.standard][cat],
                        });
                      }}
                      className="bg-surface-container-low border border-outline rounded-sm px-1.5 py-1 font-body text-xs text-on-surface"
                    >
                      {(Object.keys(WIRE_CATEGORY_LABELS) as WireCategory[]).map((cat) => (
                        <option key={cat} value={cat}>
                          {WIRE_CATEGORY_LABELS[cat]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex flex-col gap-0.5">
                    <span className="font-label text-[11px] text-on-surface-variant">Circuit</span>
                    <select
                      value={selectedWire.circuit}
                      onChange={(e) =>
                        handleUpdateWire(selectedWire.id, {
                          circuit: e.target.value as CircuitId | '',
                        })
                      }
                      className="bg-surface-container-low border border-outline rounded-sm px-1.5 py-1 font-mono text-[11px] text-on-surface"
                    >
                      <option value="">Unassigned</option>
                      {CIRCUITS.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="grid grid-cols-2 gap-gutter-xs">
                  <label className="flex flex-col gap-0.5">
                    <span className="font-label text-[11px] text-on-surface-variant">
                      Cable Size (sq.mm)
                    </span>
                    <select
                      value={selectedWire.cableSizeSqMm ?? ''}
                      onChange={(e) =>
                        handleUpdateWire(selectedWire.id, {
                          cableSizeSqMm: e.target.value === '' ? null : Number(e.target.value),
                        })
                      }
                      className="bg-surface-container-low border border-outline rounded-sm px-1.5 py-1 font-mono text-xs text-on-surface"
                    >
                      <option value="">Not configured</option>
                      {inspectorSizeOptions.map((sz) => (
                        <option key={sz} value={sz}>
                          {sz} sq.mm
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex flex-col gap-0.5">
                    <span className="font-label text-[11px] text-on-surface-variant">Conductor</span>
                    <select
                      value={selectedWire.cableMaterial}
                      onChange={(e) =>
                        handleUpdateWire(selectedWire.id, {
                          cableMaterial: e.target.value as CableMaterial,
                        })
                      }
                      className="bg-surface-container-low border border-outline rounded-sm px-1.5 py-1 font-body text-xs text-on-surface"
                    >
                      <option value="Copper">Copper</option>
                      <option value="Aluminium">Aluminium</option>
                      <option value="Unspecified">Other / Unspecified</option>
                    </select>
                  </label>
                </div>

                {/* Live Engineering Cable-Sizing Advisory */}
                <div className="p-2 rounded-sm bg-surface-container-low border border-outline-variant flex flex-col gap-1.5">
                  <div className="flex items-center justify-between">
                    <span className="font-label text-[10px] uppercase text-secondary font-semibold">
                      Engineering Sizing Advisory
                    </span>
                    {engineeringAssessment.recommendedMaxBreakerA != null && (
                      <span className="font-mono text-[10px] text-primary">
                        Max MCB ≤ {engineeringAssessment.recommendedMaxBreakerA}A
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-3 gap-1 font-mono text-[10px] bg-surface p-1 rounded-sm border border-outline-variant/60">
                    <div>
                      <span className="block text-[9px] text-on-surface-variant">Est. Load</span>
                      <span>
                        {engineeringAssessment.estimatedCurrentA != null
                          ? `${engineeringAssessment.estimatedCurrentA.toFixed(1)}A`
                          : '—'}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[9px] text-on-surface-variant">Derated Iz</span>
                      <span>
                        {engineeringAssessment.deratedAmpacityA != null
                          ? `${engineeringAssessment.deratedAmpacityA.toFixed(1)}A`
                          : '—'}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[9px] text-on-surface-variant">Est. V-Drop</span>
                      <span
                        className={
                          engineeringAssessment.voltageDropPct != null &&
                          engineeringAssessment.voltageDropPct >
                            engineeringAssessment.maxAllowedDropPct
                            ? 'text-error font-semibold'
                            : ''
                        }
                      >
                        {engineeringAssessment.voltageDropPct != null
                          ? `${engineeringAssessment.voltageDropPct.toFixed(2)}%`
                          : '—'}
                      </span>
                    </div>
                  </div>
                  {engineeringAssessment.warnings.map((w, idx) => (
                    <div
                      key={`${w.code}-${idx}`}
                      className={`px-1.5 py-1 rounded-sm border font-body text-[10px] leading-snug ${
                        w.severity === 'error'
                          ? 'bg-error/15 border-error/70 text-on-surface'
                          : w.severity === 'warning'
                            ? 'bg-secondary-container/25 border-secondary/70 text-on-surface'
                            : 'bg-surface border-outline-variant text-on-surface-variant'
                      }`}
                    >
                      <span>
                        {w.severity === 'error' ? '⛔ ' : w.severity === 'warning' ? '⚠ ' : 'ℹ '}
                        {w.message}
                      </span>
                    </div>
                  ))}
                  <p className="font-body text-[9.5px] leading-snug text-on-surface-variant italic">
                    {engineeringAssessment.disclaimer}
                  </p>
                </div>

                <div className="grid grid-cols-3 gap-gutter-xs">
                  <label className="flex flex-col gap-0.5">
                    <span className="font-label text-[10px] text-on-surface-variant">Cores</span>
                    <input
                      type="number"
                      min={1}
                      max={6}
                      value={selectedWire.cores}
                      onChange={(e) =>
                        handleUpdateWire(selectedWire.id, {
                          cores: Math.max(1, Math.min(6, Number(e.target.value) || 2)),
                        })
                      }
                      className="bg-surface-container-low border border-outline rounded-sm px-1.5 py-1 font-mono text-xs text-on-surface"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5">
                    <span className="font-label text-[10px] text-on-surface-variant">Phase</span>
                    <select
                      value={selectedWire.phaseDesignation}
                      onChange={(e) =>
                        handleUpdateWire(selectedWire.id, {
                          phaseDesignation: e.target.value as PhaseDesignation,
                        })
                      }
                      className="bg-surface-container-low border border-outline rounded-sm px-1 py-1 font-mono text-[11px] text-on-surface"
                    >
                      {(['L1', 'L2', 'L3', 'N', 'PE', 'SW', 'DATA'] as PhaseDesignation[]).map(
                        (ph) => (
                          <option key={ph} value={ph}>
                            {ph}
                          </option>
                        )
                      )}
                    </select>
                  </label>
                  <label className="flex flex-col gap-0.5">
                    <span className="font-label text-[10px] text-on-surface-variant">Line Style</span>
                    <select
                      value={selectedWire.lineStyle}
                      onChange={(e) =>
                        handleUpdateWire(selectedWire.id, {
                          lineStyle: e.target.value as WireLineStyle,
                        })
                      }
                      className="bg-surface-container-low border border-outline rounded-sm px-1 py-1 font-body text-[11px] text-on-surface"
                    >
                      <option value="solid">Solid</option>
                      <option value="dashed">Dashed</option>
                      <option value="dotted">Dotted</option>
                    </select>
                  </label>
                </div>

                {/* Route Shaping Actions */}
                <div className="flex flex-col gap-1">
                  <span className="font-label text-[10px] text-on-surface-variant uppercase">
                    Route Presets (Drag control handles in 2D or 3D; Shift+drag in 3D for Z)
                  </span>
                  <div className="grid grid-cols-3 gap-1">
                    <button
                      type="button"
                      disabled={!fromPt || !toPt}
                      onClick={() => {
                        if (!fromPt || !toPt) return;
                        handleUpdateWire(selectedWire.id, {
                          waypoints: generateAutoRouteWaypoints(fromPt, toPt, 'horizontal-first'),
                        });
                      }}
                      className="px-1.5 py-1 rounded-sm bg-surface-container-high border border-outline text-on-surface hover:border-primary font-label text-[11px] cursor-pointer"
                    >
                      90° Route
                    </button>
                    <button
                      type="button"
                      disabled={!fromPt || !toPt}
                      onClick={() => {
                        if (!fromPt || !toPt) return;
                        const { lengthM, widthM } = siteToMeters(project.site);
                        handleUpdateWire(selectedWire.id, {
                          waypoints: generateWallAlignedWaypoints(
                            fromPt,
                            toPt,
                            floorProject.rooms,
                            lengthM,
                            widthM
                          ),
                        });
                      }}
                      className="px-1.5 py-1 rounded-sm bg-surface-container-high border border-outline text-on-surface hover:border-primary font-label text-[11px] cursor-pointer"
                    >
                      Wall-Align
                    </button>
                    <button
                      type="button"
                      onClick={() => handleUpdateWire(selectedWire.id, { waypoints: [] })}
                      className="px-1.5 py-1 rounded-sm bg-surface-container-high border border-outline text-on-surface-variant hover:border-outline font-label text-[11px] cursor-pointer"
                    >
                      Direct
                    </button>
                  </div>
                </div>

                {/* Interactive 3D Waypoints Editor (X, Y, Z) */}
                <div className="flex flex-col gap-1 border-t border-outline-variant pt-1.5">
                  <div className="flex items-center justify-between">
                    <span className="font-label text-[10px] text-on-surface-variant uppercase">
                      Waypoints ({selectedWire.waypoints.length}) · X / Y / Z (m)
                    </span>
                    <button
                      type="button"
                      onClick={() => handleAddWireWaypoint(selectedWire.id)}
                      className="px-1.5 py-0.5 rounded-sm bg-primary-container/30 border border-primary/60 text-primary font-label text-[10px] cursor-pointer hover:bg-primary-container/50"
                    >
                      + Add Point
                    </button>
                  </div>
                  {selectedWire.waypoints.length > 0 && (
                    <div className="flex flex-col gap-1 max-h-36 overflow-y-auto pr-0.5">
                      {selectedWire.waypoints.map((wp, idx) => (
                        <div
                          key={idx}
                          className="grid grid-cols-[20px_1fr_1fr_1fr_22px] items-center gap-1"
                        >
                          <span className="font-mono text-[10px] text-on-surface-variant">
                            #{idx + 1}
                          </span>
                          <input
                            type="number"
                            step="0.1"
                            aria-label={`Waypoint ${idx + 1} X`}
                            value={wp.x}
                            onChange={(e) => {
                              const v = Number(e.target.value);
                              if (!Number.isFinite(v)) return;
                              handleUpdateWireWaypoint(selectedWire.id, idx, { x: v }, true);
                            }}
                            className="w-full bg-surface-container-low border border-outline rounded-sm px-1 py-0.5 font-mono text-[10px] text-on-surface"
                          />
                          <input
                            type="number"
                            step="0.1"
                            aria-label={`Waypoint ${idx + 1} Y`}
                            value={wp.y}
                            onChange={(e) => {
                              const v = Number(e.target.value);
                              if (!Number.isFinite(v)) return;
                              handleUpdateWireWaypoint(selectedWire.id, idx, { y: v }, true);
                            }}
                            className="w-full bg-surface-container-low border border-outline rounded-sm px-1 py-0.5 font-mono text-[10px] text-on-surface"
                          />
                          <input
                            type="number"
                            step="0.1"
                            min={0.05}
                            placeholder="Z"
                            aria-label={`Waypoint ${idx + 1} Z`}
                            value={typeof wp.z === 'number' ? wp.z : ''}
                            onChange={(e) => {
                              const raw = e.target.value.trim();
                              if (!raw) {
                                handleUpdateWireWaypoint(
                                  selectedWire.id,
                                  idx,
                                  { z: undefined },
                                  true
                                );
                                return;
                              }
                              const v = Number(raw);
                              if (!Number.isFinite(v) || v <= 0) return;
                              handleUpdateWireWaypoint(selectedWire.id, idx, { z: v }, true);
                            }}
                            className="w-full bg-surface-container-low border border-outline rounded-sm px-1 py-0.5 font-mono text-[10px] text-on-surface"
                          />
                          <button
                            type="button"
                            title="Delete waypoint"
                            onClick={() => handleDeleteWireWaypoint(selectedWire.id, idx)}
                            className="h-5 flex items-center justify-center rounded-sm bg-surface-container-low border border-outline-variant hover:border-error text-error font-mono text-[11px] cursor-pointer"
                          >
                            ×
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => handleEraseEntity({ kind: 'wire', id: selectedWire.id })}
                  className="w-full inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-sm bg-surface-container-low border border-error text-error hover:bg-error/15 font-label text-label-sm cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[15px]">delete</span>
                  <span>Delete Wire (Keep Endpoints)</span>
                </button>
              </div>
            );
          })()}

          {/* 4B. FURNITURE & APPLIANCE INSPECTOR */}
          {selectedFurniture && (() => {
            const furnMeta = FURNITURE_MAP[selectedFurniture.kind];
            const furnFloor = getItemFloor(selectedFurniture);
            const floorRoomsList = project.rooms.filter((r) => getItemFloor(r) === furnFloor);
            const effectiveH = getFurnitureEffectiveHeight(selectedFurniture);
            const effectiveZ = getFurnitureEffectiveElevationZ(selectedFurniture);
            const { ceilingM } = siteToMeters(project.site);
            const colorPresets = [
              furnMeta?.defaultColor ?? '#94A3B8',
              '#F1F5F9',
              '#CBD5E1',
              '#64748B',
              '#1E293B',
              '#8C6239',
              '#6D4C41',
              '#475569',
            ];
            return (
              <div className="flex flex-col gap-gutter-sm">
                <div className="px-gutter-sm py-1.5 rounded-sm bg-surface-container-low border border-outline-variant flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="material-symbols-outlined text-primary text-[16px] shrink-0" aria-hidden="true">
                      {furnMeta?.icon ?? 'chair'}
                    </span>
                    <span className="font-label text-label-sm text-on-surface-variant truncate">
                      {furnMeta?.label ?? selectedFurniture.kind}
                    </span>
                  </div>
                  <span className="font-mono text-[10px] text-primary uppercase shrink-0">
                    {furnMeta?.mountType ?? 'floor'}
                  </span>
                </div>

                {/* Custom Label */}
                <label className="flex flex-col gap-1">
                  <span className="font-label text-[11px] text-on-surface-variant">Object Label</span>
                  <input
                    type="text"
                    value={selectedFurniture.label ?? furnMeta?.label ?? ''}
                    onChange={(e) =>
                      handleUpdateSelectedFurniture({ label: e.target.value }, false)
                    }
                    className="w-full bg-surface-container-low border border-outline rounded-sm px-2 py-1 font-body text-body-sm text-on-surface focus:outline-none focus:border-primary"
                  />
                </label>

                {/* Floor-Wise Placement & Room Assignment */}
                <div className="grid grid-cols-2 gap-gutter-xs">
                  <label className="flex flex-col gap-1">
                    <span className="font-label text-[11px] text-on-surface-variant">Floor Level</span>
                    <select
                      value={furnFloor}
                      onChange={(e) => {
                        const targetFloor = Number(e.target.value);
                        const roomsOnTarget = project.rooms.filter(
                          (r) => getItemFloor(r) === targetFloor
                        );
                        const nextRoom =
                          roomsOnTarget.find(
                            (r) =>
                              selectedFurniture.x >= r.x &&
                              selectedFurniture.x <= r.x + r.width &&
                              selectedFurniture.y >= r.y &&
                              selectedFurniture.y <= r.y + r.height
                          ) ?? roomsOnTarget[0];
                        handleUpdateSelectedFurniture(
                          {
                            floor: targetFloor,
                            roomId: nextRoom?.id ?? '',
                          },
                          true
                        );
                        if (targetFloor !== activeFloor) {
                          setActiveFloor(targetFloor);
                        }
                        notify(
                          `Moved ${selectedFurniture.label || furnMeta?.label || selectedFurniture.kind} to ${formatFloorLabel(targetFloor)}`
                        );
                      }}
                      className="w-full bg-surface-container-low border border-outline rounded-sm px-1.5 py-1 font-body text-body-sm text-on-surface focus:outline-none focus:border-primary"
                    >
                      {projectFloors.map((fc) => (
                        <option key={fc.floor} value={fc.floor}>
                          {fc.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="font-label text-[11px] text-on-surface-variant">Room</span>
                    <select
                      value={selectedFurniture.roomId || ''}
                      onChange={(e) => {
                        const nextRoomId = e.target.value;
                        const room = floorRoomsList.find((r) => r.id === nextRoomId);
                        handleUpdateSelectedFurniture(
                          room
                            ? {
                                roomId: room.id,
                                x: Number((room.x + room.width / 2).toFixed(2)),
                                y: Number((room.y + room.height / 2).toFixed(2)),
                              }
                            : { roomId: nextRoomId },
                          true
                        );
                      }}
                      className="w-full bg-surface-container-low border border-outline rounded-sm px-1.5 py-1 font-body text-body-sm text-on-surface focus:outline-none focus:border-primary"
                    >
                      <option value="">Unassigned</option>
                      {floorRoomsList.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                {/* Real-World Dimensions (Width × Depth × Height) */}
                <div className="flex flex-col gap-1">
                  <div className="flex items-center justify-between">
                    <span className="font-label text-[10px] uppercase tracking-wider text-on-surface-variant">
                      Dimensions (meters)
                    </span>
                    {furnMeta && (
                      <button
                        type="button"
                        onClick={() =>
                          handleUpdateSelectedFurniture(
                            {
                              width: furnMeta.defaultWidth,
                              depth: furnMeta.defaultDepth,
                              height: furnMeta.defaultHeight,
                              elevationZ: furnMeta.defaultElevationZ,
                            },
                            true
                          )
                        }
                        className="font-mono text-[10px] text-primary hover:underline cursor-pointer"
                      >
                        Reset Default
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-3 gap-gutter-xs">
                    <label className="flex flex-col gap-0.5">
                      <span className="font-label text-[10px] text-on-surface-variant">Width (m)</span>
                      <input
                        type="number"
                        step="0.05"
                        min={0.15}
                        max={8}
                        value={selectedFurniture.width}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          if (!Number.isFinite(v) || v < 0.15) return;
                          handleUpdateSelectedFurniture({ width: Number(v.toFixed(2)) }, true);
                        }}
                        className="w-full bg-surface-container-low border border-outline rounded-sm px-1.5 py-1 font-mono text-mono-sm text-on-surface tabular-nums"
                      />
                    </label>
                    <label className="flex flex-col gap-0.5">
                      <span className="font-label text-[10px] text-on-surface-variant">Depth (m)</span>
                      <input
                        type="number"
                        step="0.05"
                        min={0.1}
                        max={6}
                        value={selectedFurniture.depth}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          if (!Number.isFinite(v) || v < 0.1) return;
                          handleUpdateSelectedFurniture({ depth: Number(v.toFixed(2)) }, true);
                        }}
                        className="w-full bg-surface-container-low border border-outline rounded-sm px-1.5 py-1 font-mono text-mono-sm text-on-surface tabular-nums"
                      />
                    </label>
                    <label className="flex flex-col gap-0.5">
                      <span className="font-label text-[10px] text-on-surface-variant">Height (m)</span>
                      <input
                        type="number"
                        step="0.05"
                        min={0.1}
                        max={4}
                        value={effectiveH}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          if (!Number.isFinite(v) || v < 0.1) return;
                          handleUpdateSelectedFurniture({ height: Number(v.toFixed(2)) }, true);
                        }}
                        className="w-full bg-surface-container-low border border-outline rounded-sm px-1.5 py-1 font-mono text-mono-sm text-on-surface tabular-nums"
                      />
                    </label>
                  </div>
                </div>

                {/* XYZ Positioning */}
                <div className="flex flex-col gap-1">
                  <span className="font-label text-[10px] uppercase tracking-wider text-on-surface-variant">
                    XYZ Position (meters)
                  </span>
                  <div className="grid grid-cols-3 gap-gutter-xs">
                    <label className="flex flex-col gap-0.5">
                      <span className="font-label text-[10px] text-on-surface-variant">X (m)</span>
                      <input
                        type="number"
                        step="0.1"
                        value={selectedFurniture.x}
                        onChange={(e) =>
                          handleUpdateSelectedFurniture(
                            { x: Number((Number(e.target.value) || 0).toFixed(2)) },
                            true
                          )
                        }
                        className="w-full bg-surface-container-low border border-outline rounded-sm px-1.5 py-1 font-mono text-mono-sm text-on-surface tabular-nums"
                      />
                    </label>
                    <label className="flex flex-col gap-0.5">
                      <span className="font-label text-[10px] text-on-surface-variant">Y (m)</span>
                      <input
                        type="number"
                        step="0.1"
                        value={selectedFurniture.y}
                        onChange={(e) =>
                          handleUpdateSelectedFurniture(
                            { y: Number((Number(e.target.value) || 0).toFixed(2)) },
                            true
                          )
                        }
                        className="w-full bg-surface-container-low border border-outline rounded-sm px-1.5 py-1 font-mono text-mono-sm text-on-surface tabular-nums"
                      />
                    </label>
                    <label className="flex flex-col gap-0.5">
                      <span className="font-label text-[10px] text-on-surface-variant">Z Elev (m)</span>
                      <input
                        type="number"
                        step="0.05"
                        min={0}
                        max={Number(Math.max(0.2, ceilingM - 0.1).toFixed(2))}
                        value={effectiveZ}
                        onChange={(e) => {
                          const raw = Number(e.target.value);
                          if (!Number.isFinite(raw)) return;
                          const clamped = Math.max(0, Math.min(Math.max(0.2, ceilingM - 0.1), raw));
                          handleUpdateSelectedFurniture(
                            { elevationZ: Number(clamped.toFixed(2)) },
                            true
                          );
                        }}
                        className="w-full bg-surface-container-low border border-outline rounded-sm px-1.5 py-1 font-mono text-mono-sm text-on-surface tabular-nums"
                      />
                    </label>
                  </div>
                </div>

                {/* Rotation Controls */}
                <div className="flex flex-col gap-1">
                  <div className="flex items-center justify-between">
                    <span className="font-label text-[10px] uppercase tracking-wider text-on-surface-variant">
                      Rotation (°)
                    </span>
                    <input
                      type="number"
                      step={15}
                      min={0}
                      max={359}
                      value={selectedFurniture.rotation}
                      onChange={(e) => {
                        const raw = Number(e.target.value);
                        if (!Number.isFinite(raw)) return;
                        const norm = ((Math.round(raw) % 360) + 360) % 360;
                        handleUpdateSelectedFurniture({ rotation: norm }, true);
                      }}
                      className="w-16 bg-surface-container-low border border-outline rounded-sm px-1.5 py-0.5 font-mono text-[11px] text-on-surface text-right tabular-nums"
                    />
                  </div>
                  <div className="grid grid-cols-3 gap-gutter-xs">
                    <button
                      type="button"
                      onClick={() => handleRotateFurnitureBy(selectedFurniture.id, -15)}
                      className="px-2 py-1 rounded-sm bg-surface-container-high border border-outline text-on-surface hover:border-primary font-mono text-[11px] cursor-pointer"
                    >
                      -15°
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRotateFurnitureBy(selectedFurniture.id, 15)}
                      className="px-2 py-1 rounded-sm bg-surface-container-high border border-outline text-on-surface hover:border-primary font-mono text-[11px] cursor-pointer"
                    >
                      +15°
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRotateFurnitureBy(selectedFurniture.id, 90)}
                      className="inline-flex items-center justify-center gap-0.5 px-2 py-1 rounded-sm bg-surface-container-high border border-outline text-on-surface hover:border-primary font-mono text-[11px] cursor-pointer"
                    >
                      <span className="material-symbols-outlined text-[13px]" aria-hidden="true">
                        rotate_right
                      </span>
                      <span>+90°</span>
                    </button>
                  </div>
                </div>

                {/* Finish Color */}
                <div className="flex items-center justify-between gap-2">
                  <span className="font-label text-[11px] text-on-surface-variant">Finish Color</span>
                  <div className="flex items-center gap-1">
                    {Array.from(new Set(colorPresets)).slice(0, 6).map((hex) => (
                      <button
                        key={hex}
                        type="button"
                        title={hex}
                        onClick={() => handleUpdateSelectedFurniture({ color: hex }, true)}
                        className={`w-4 h-4 rounded-sm border cursor-pointer ${
                          (selectedFurniture.color ?? furnMeta?.defaultColor) === hex
                            ? 'border-primary ring-1 ring-primary'
                            : 'border-outline'
                        }`}
                        style={{ backgroundColor: hex }}
                      />
                    ))}
                    <input
                      type="color"
                      aria-label="Custom finish color"
                      value={selectedFurniture.color ?? furnMeta?.defaultColor ?? '#94A3B8'}
                      onChange={(e) =>
                        handleUpdateSelectedFurniture({ color: e.target.value }, true)
                      }
                      className="w-5 h-5 p-0 bg-transparent border border-outline rounded-sm cursor-pointer"
                    />
                  </div>
                </div>

                {/* Duplicate & Delete */}
                <div className="grid grid-cols-2 gap-gutter-xs pt-1 border-t border-outline-variant">
                  <button
                    type="button"
                    onClick={handleDuplicateSelection}
                    className="inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-sm bg-surface-container-high border border-outline text-on-surface hover:border-primary font-label text-label-sm cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-[15px]">control_point_duplicate</span>
                    <span>Duplicate</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleEraseEntity({ kind: 'furniture', id: selectedFurniture.id })}
                    className="inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-sm bg-surface-container-low border border-error text-error hover:bg-error/15 font-label text-label-sm cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-[15px]">delete</span>
                    <span>Delete</span>
                  </button>
                </div>
              </div>
            );
          })()}

          {/* 5. DEFAULT SITE OVERVIEW WHEN NOTHING IS SELECTED */}
          {!allSelected &&
            selectedEntities.length === 0 &&
            !selectedRoom &&
            !selectedWall &&
            !selectedOpening &&
            !selectedStaircase &&
            !selectedWire &&
            !selectedPoint &&
            !selectedFurniture && (
            <div className="flex flex-col gap-gutter-md">
              <div className="p-gutter-sm rounded-md bg-surface-container-low border border-outline-variant flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <span className="font-label text-label-sm text-on-surface-variant">Site Boundary</span>
                  <span className="font-mono text-mono-sm text-on-surface tabular-nums">
                    {project.site.length} {unitShort} × {project.site.width} {unitShort}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="font-label text-label-sm text-on-surface-variant">Total Site Area</span>
                  <span className="font-mono text-mono-sm text-on-surface tabular-nums">
                    {formatArea(metrics.siteAreaSqM, units)}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="font-label text-label-sm text-on-surface-variant">Built-up Area</span>
                  <span className="font-mono text-mono-sm text-primary tabular-nums">
                    {formatArea(metrics.builtUpAreaSqM, units)}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="font-label text-label-sm text-on-surface-variant">Remaining Area</span>
                  <span className="font-mono text-mono-sm text-secondary tabular-nums">
                    {formatArea(metrics.remainingAreaSqM, units)}
                  </span>
                </div>
              </div>

              {/* Placed Rooms Quick Index */}
              <div className="flex flex-col gap-gutter-xs">
                <span className="font-label text-label-sm text-on-surface-variant uppercase tracking-wider">
                  Rooms on {formatFloorLabel(activeFloor)} ({floorProject.rooms.length})
                </span>
                {floorProject.rooms.length === 0 ? (
                  <p className="font-body text-body-sm text-on-surface-variant bg-surface-container-low border border-dashed border-outline-variant rounded-md p-gutter-sm">
                    No rooms created on {formatFloorLabel(activeFloor)} yet. Click anywhere inside the site boundary on the 2D canvas, or choose a room from B. Room Library.
                  </p>
                ) : (
                  <div className="flex flex-col gap-1 max-h-56 overflow-y-auto">
                    {floorProject.rooms.map((rm) => (
                      <button
                        key={rm.id}
                        type="button"
                        onClick={() => setSelectedEntity({ kind: 'room', id: rm.id })}
                        className="w-full flex items-center justify-between px-gutter-sm py-1.5 rounded-sm bg-surface-container-low border border-outline-variant hover:border-primary text-left cursor-pointer"
                      >
                        <span className="font-body text-body-sm text-on-surface truncate">
                          {rm.name}
                        </span>
                        <span className="font-mono text-[11px] text-primary shrink-0">
                          {formatLength(rm.width, units, 1)} × {formatLength(rm.height, units, 1)}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </aside>
        )}
      </div>

      {/* PHASE 3 BOTTOM STATUS BAR */}
      <footer className="px-gutter-md py-gutter-xs bg-surface-container border-t border-outline-variant flex flex-wrap items-center justify-between gap-gutter-md font-mono text-mono-sm">
        <div className="flex flex-wrap items-center gap-gutter-lg">
          <div className="flex items-center gap-1.5">
            <span className="text-on-surface-variant">SITE:</span>
            <span className="text-on-surface tabular-nums">
              {project.site.length} {unitShort} × {project.site.width} {unitShort}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <span className="text-on-surface-variant">FLOOR:</span>
            <span className="text-primary">
              {formatFloorLabel(activeFloor)} / {totalFloors}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <span className="text-on-surface-variant">SELECTED ROOM:</span>
            <span className="text-primary">
              {selectedRoom ? selectedRoom.name : 'None'}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <span className="text-on-surface-variant">ROOM AREA:</span>
            <span className="text-on-surface tabular-nums">{selectedRoomArea}</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-gutter-lg">
          <div className="flex items-center gap-1.5">
            <span className="text-on-surface-variant">BUILT-UP AREA:</span>
            <span className="text-primary tabular-nums">
              {formatArea(metrics.builtUpAreaSqM, units)}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <span className="text-on-surface-variant">REMAINING AREA:</span>
            <span className="text-secondary tabular-nums">
              {formatArea(metrics.remainingAreaSqM, units)}
            </span>
          </div>
        </div>
      </footer>

      {/* PHASE 4 CLICK-TO-CREATE ROOM MODAL */}
      {pendingRoomModal && (
        <CreateRoomModal
          project={project}
          activeFloor={activeFloor}
          initialX={pendingRoomModal.x}
          initialY={pendingRoomModal.y}
          initialRoomType={pendingRoomModal.roomType}
          onCancel={() => setPendingRoomModal(null)}
          onPlaceRoom={handlePlaceRoomFromModal}
        />
      )}

      {/* DRAWING INSTRUCTIONS MODAL */}
      {showGuideModal && (
        <DrawingInstructionsModal onClose={() => setShowGuideModal(false)} />
      )}

      {/* SAVE AS INLINE MODAL (zero window.prompt) */}
      {showSaveAsModal && (
        <div
          className="fixed inset-0 z-50 bg-deep-navy/85 flex items-center justify-center p-gutter-lg"
          role="dialog"
          aria-modal="true"
          aria-labelledby="save-as-title"
        >
          <form
            onSubmit={handleSaveAsSubmit}
            className="w-full max-w-md bg-surface-container border border-outline rounded-lg overflow-hidden"
          >
            <div className="px-gutter-xl py-gutter-md border-b border-outline-variant bg-surface-container-high flex items-center justify-between">
              <h3 id="save-as-title" className="font-headline text-headline-sm text-on-surface">
                Save Project As
              </h3>
              <button
                type="button"
                onClick={() => setShowSaveAsModal(false)}
                className="text-on-surface-variant hover:text-on-surface cursor-pointer"
              >
                <span className="material-symbols-outlined text-[20px]">close</span>
              </button>
            </div>
            <div className="p-gutter-xl flex flex-col gap-gutter-sm">
              <label className="flex flex-col gap-1">
                <span className="font-label text-label-sm text-on-surface-variant">New Project Name</span>
                <input
                  type="text"
                  autoFocus
                  required
                  value={saveAsName}
                  onChange={(e) => setSaveAsName(e.target.value)}
                  className="w-full bg-surface border border-outline rounded-sm px-gutter-md py-gutter-sm font-body text-body-md text-on-surface focus:border-primary focus:outline-none"
                />
              </label>
              {saveAsError && (
                <span className="font-mono text-mono-sm text-error">{saveAsError}</span>
              )}
            </div>
            <div className="px-gutter-xl py-gutter-md border-t border-outline-variant bg-surface-container-low flex items-center justify-end gap-gutter-sm">
              <button
                type="button"
                onClick={() => setShowSaveAsModal(false)}
                className="px-gutter-lg py-gutter-xs rounded-sm border border-outline text-on-surface-variant hover:text-on-surface font-label text-label-md cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-gutter-lg py-gutter-xs rounded-sm bg-primary text-on-primary font-label text-label-md hover:bg-on-primary-container cursor-pointer"
              >
                Save Copy
              </button>
            </div>
          </form>
        </div>
      )}
      {/* MULTI-BRAND ELECTRICAL PRODUCT CATALOGUE MODAL */}
      <ProductCatalogueModal
        open={catalogueOpen}
        onClose={() => {
          setCatalogueOpen(false);
          setCatalogueVersion((v) => v + 1);
        }}
        isAdmin={isAdmin}
        activeCircuit={(selectedPoint?.circuit ?? selectedWire?.circuit) || CIRCUITS[0]}
        onAddProductToProject={handleAddCatalogueProductToProject}
        onAssignCableToCircuit={handleAssignCableToCircuit}
      />

      {/* MULTI-PAGE ARCHITECTURAL & ELECTRICAL PDF PACKAGE MODAL */}
      <PdfExportModal
        open={pdfModalOpen}
        project={project}
        onClose={() => setPdfModalOpen(false)}
        onExported={(count) =>
          notify(`Exported ${count}-page Architectural & Electrical PDF Drawing Package`)
        }
      />

      {/* CABLE CONFIGURATION POPUP (Opens on first canvas click with Route Cable tool) */}
      {(() => {
        const pendingStartPt = pendingStartWirePointId
          ? project.points.find((p) => p.id === pendingStartWirePointId)
          : undefined;
        return (
          <CableConfigModal
            open={wireConfigModalOpen}
            category={activeWireCategory}
            routingMode={activeWireRoutingMode}
            gridSnap={wireGridSnap}
            cableSpec={activeCableSpec}
            cableCatalogueProducts={cableCatalogueProducts}
            startPointLabel={pendingStartPt ? `${pendingStartPt.code} (${pendingStartPt.name})` : null}
            startPointCircuit={pendingStartPt?.circuit ?? ''}
            startPointLoadW={pendingStartPt?.wattage}
            onConfirm={({ category, routingMode, gridSnap, cableSpec }) => {
              setActiveWireCategory(category);
              setActiveWireRoutingMode(routingMode);
              setWireGridSnap(gridSnap);
              setActiveCableSpec(cableSpec);
              setWireConfigConfirmed(true);
              setWireConfigModalOpen(false);
              notify(
                `Cable configured (${cableSpec.cableSizeSqMm ?? 'Custom'} sq.mm ${WIRE_CATEGORY_LABELS[category]} · ${
                  routingMode === 'freeform'
                    ? 'Polyline Free-Style'
                    : routingMode === 'curved'
                      ? 'Curved'
                      : 'Orthogonal'
                }). Click intermediate points freely, press Enter or double-click to finish, Esc to cancel.`
              );
            }}
            onCancel={() => {
              setWireConfigModalOpen(false);
              setPendingStartWirePointId(null);
              setPendingStartWireCoord(null);
              if (!wireConfigConfirmed) {
                setActiveTool('select');
              }
            }}
          />
        );
      })()}

      {/* SAFE PROJECT IMPORT PREVIEW MODAL (.bluespace / .json) */}
      <ImportProjectPreviewModal
        preview={importPreview}
        onCancel={() => setImportPreview(null)}
        onConfirmImport={handleConfirmSafeImport}
      />

      {/* AI DRAWING TO 2D IMPORTER MODAL (PDF / PNG / JPG) */}
      <AiDrawingImporterModal
        isOpen={aiDrawingModalOpen}
        onClose={() => setAiDrawingModalOpen(false)}
        activeProject={project}
        activeFloor={activeFloor}
        onNotify={(type, msg) => notify(msg, type)}
        onImportComplete={(result: ConvertTo2DResult) => {
          const { summary, isNewProject, project: nextProj } = result;
          if (isNewProject) {
            const res = onImportProject(projectStorage.exportNativeBluespace(nextProj));
            if (!res.ok) {
              notify(res.error || 'Could not load imported 2D project.', 'error');
              return;
            }
          } else {
            onUpdateProject(() => nextProj, true);
          }
          setViewMode('2d');
          notify(
            `Generated editable 2D CAD model: ${summary.walls} walls, ${summary.rooms} rooms, ${summary.openings} openings, ${summary.electricalPoints} electrical points. Review layers & click "Approve 2D & Open 3D" when ready for 3D.${
              nextProj.aiDrawingImport?.calibrated
                ? ''
                : ' Note: Drawing scale is uncalibrated — review dimensions.'
            }`,
            nextProj.aiDrawingImport?.calibrated ? 'success' : 'warning'
          );
        }}
      />

      {/* DESIGN STUDIO NOTIFICATION TOAST (INFO / SUCCESS / WARNING / ERROR) */}
      {statusMessage && (
        <div
          key={statusMessage.id}
          role={statusMessage.tone === 'error' || statusMessage.tone === 'warning' ? 'alert' : 'status'}
          aria-live={statusMessage.tone === 'error' ? 'assertive' : 'polite'}
          className={`fixed bottom-4 right-4 z-50 max-w-md px-3.5 py-2.5 rounded-md border shadow-xl flex items-start gap-2.5 text-xs font-label ${
            statusMessage.tone === 'error'
              ? 'bg-surface-container border-error text-on-surface'
              : statusMessage.tone === 'warning'
                ? 'bg-surface-container border-secondary text-on-surface'
                : statusMessage.tone === 'success'
                  ? 'bg-surface-container border-success text-on-surface'
                  : 'bg-surface-container border-primary text-on-surface'
          }`}
        >
          <span
            className={`material-symbols-outlined text-[17px] shrink-0 mt-0.5 ${
              statusMessage.tone === 'error'
                ? 'text-error'
                : statusMessage.tone === 'warning'
                  ? 'text-secondary'
                  : statusMessage.tone === 'success'
                    ? 'text-success'
                    : 'text-primary'
            }`}
            aria-hidden="true"
          >
            {statusMessage.tone === 'error'
              ? 'error'
              : statusMessage.tone === 'warning'
                ? 'warning'
                : statusMessage.tone === 'success'
                  ? 'check_circle'
                  : 'info'}
          </span>
          <span className="flex-1 leading-snug">{statusMessage.text}</span>
          <button
            type="button"
            onClick={dismissNotification}
            aria-label="Dismiss notification"
            className="text-on-surface-variant hover:text-on-surface cursor-pointer p-0.5 -mr-1"
          >
            <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
              close
            </span>
          </button>
        </div>
      )}
    </div>
  );
};
