import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  FURNITURE_MAP,
  getFurnitureEffectiveElevationZ,
} from '../data/furnitureApplianceLibrary';
import { CATALOG_MAP, findRoomAtPoint, siteToMeters } from '../data/presets';
import {
  applyElectricalVisibilityToScene,
  buildArchitecturalScene,
  BuiltSceneHandles,
  DEFAULT_ELECTRICAL_VISIBILITY,
  ElectricalVisibilityState,
  ElectricalVisibilityToggleGroup,
  EXPLODED_FLOOR_GAP_M,
  isElectricalPointVisible,
  STORY_SLAB_THICKNESS,
  toggleElectricalVisibilityGroup,
  toggleMasterElectricalVisibility,
} from '../three/architecturalBuilder';
import {
  buildFloorCollisionObstacles,
  computeInitialFpsSpawn,
  FPS_EYE_HEIGHT_M,
  FPS_PLAYER_RADIUS_M,
  FpsObstacleBox,
  normalizeHorizontalMoveInput,
  resolveFpsMovementWithCollisions,
} from '../three/fpsCollision';
import { ArchitecturalTextureSet, createArchitecturalTextures } from '../three/proceduralTextures';
import { createSkyAtmosphere, SkyAtmosphereHandles } from '../three/skyAtmosphere';
import {
  CameraMode,
  CameraPreset,
  CanvasTool,
  ElectricalItemType,
  ElectricalPoint,
  FloorView3DMode,
  FurnitureItem,
  FurnitureKind,
  LightingMode,
  ProjectData,
  SavedCameraView,
  SelectedEntity,
  StudioEntityRef,
  StudioFocusTarget,
} from '../types/design';
import { getFloorElevationM, getProjectFloors } from '../utils/buildingWiring';
import { getItemFloor } from '../utils/geometry';
import {
  isEditableEventTarget,
  resolve3DWalkDirection,
  resolve3DWalkDirectionFromCode,
  WalkDirection,
} from '../utils/studioEditor';
import { FloorPlan2D } from './FloorPlan2D';
import { FURNITURE_DRAG_MIME } from './FurnitureApplianceLibraryMenu';

interface Viewport3DProps {
  project: ProjectData;
  activeFloor?: number;
  floorViewMode?: FloorView3DMode;
  selectedPointId?: string | null;
  selectedEntities?: StudioEntityRef[];
  highlightedIds?: Set<string>;
  activeHighlightId?: string | null;
  focusTarget?: StudioFocusTarget | null;
  cameraMode?: CameraMode;
  cameraPreset?: CameraPreset;
  savedCameraView?: SavedCameraView | null;
  onCameraCaptureReady?: (captureFn: () => SavedCameraView | null) => void;
  lightingMode?: LightingMode;
  zoom?: number;
  pendingPlaceItem?: ElectricalItemType | null;
  pendingPlaceFurniture?: FurnitureKind | null;
  previewOnly?: boolean;
  showPins?: boolean;
  onSelectEntity?: (entity: SelectedEntity, additive?: boolean) => void;
  onSelectPoint?: (pointId: string, additive?: boolean) => void;
  onPlacePointAt?: (
    itemType: ElectricalItemType,
    x: number,
    y: number,
    roomId: string,
    libraryItemId?: string
  ) => void;
  onPlaceFurnitureAt?: (kind: FurnitureKind, x: number, y: number, roomId: string) => void;
  onCancelPendingPlaceFurniture?: () => void;
  onDuplicatePoint?: (pointId: string) => ElectricalPoint | null;
  onMovePoint?: (pointId: string, x: number, y: number, roomId: string) => void;
  onDuplicateFurniture?: (furnitureId: string) => FurnitureItem | null;
  onMoveFurniture?: (furnitureId: string, x: number, y: number, roomId: string) => void;
  onUpdateFurniture?: (
    furnitureId: string,
    patch: Partial<FurnitureItem>,
    recordHistory?: boolean
  ) => void;
  onRotateFurniture?: (furnitureId: string, deltaDeg: number) => void;
  onDeleteFurniture?: (furnitureId: string) => void;
  onOpenPropertiesInspector?: () => void;
  onRecordHistorySnapshot?: () => void;
  onCanvasContextMenu?: (pos: { x: number; y: number }) => void;
  onSwitchTo2D?: () => void;
  onExitFpsMode?: () => void;
  onRegisterFpsPointerLock?: (requestLockFn: (() => void) | null) => void;
  isolatedRoomId?: string | null;
  activeTool?: CanvasTool;
  onEnterRoomView?: (roomId: string) => void;
  onToggleHideWall?: (floor: number, wallId: string) => void;
  onUpdateWireWaypoint?: (
    wireId: string,
    index: number,
    patch: { x?: number; y?: number; z?: number },
    recordHistory?: boolean
  ) => void;
}

interface Viewport3DFailure {
  stage: string;
  message: string;
  recoverable: boolean;
}

interface ProjectedPin {
  id: string;
  code: string;
  icon: string;
  isSelected: boolean;
  isHighlighted: boolean;
  isActiveHighlight: boolean;
  isHighPower: boolean;
  x: number;
  y: number;
  visible: boolean;
}

// Reusable math objects (zero GC in loop)
const _projVec = new THREE.Vector3();
const _targetCamPos = new THREE.Vector3();
const _targetLook = new THREE.Vector3();
const _rayMouse = new THREE.Vector2();
const _groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const _planeHit = new THREE.Vector3();
const _fpsForward = new THREE.Vector3();
const _fpsRight = new THREE.Vector3();
const _sceneBox = new THREE.Box3();
const _sceneCenter = new THREE.Vector3();
const _sceneSize = new THREE.Vector3();

// 1:3 architectural preview enlargement ratio (1 unit drawn in 2D = 3 units in interactive 3D Preview)
export const PREVIEW_3D_SCALE = 3;

function formatViewportError(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === 'string' && err.trim()) return err;
  return 'Unexpected WebGL or Three.js error.';
}

function detectSoftwareGl(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

function isOrthographicPreset(preset: CameraPreset): boolean {
  return (
    preset === 'top' ||
    preset === 'front' ||
    preset === 'rear' ||
    preset === 'left' ||
    preset === 'right' ||
    preset === 'isometric'
  );
}

function isObjectVisibleInScene(obj: THREE.Object3D | null): boolean {
  let curr: THREE.Object3D | null = obj;
  while (curr) {
    if (!curr.visible) return false;
    curr = curr.parent;
  }
  return true;
}

const Viewport3DInner: React.FC<Viewport3DProps> = ({
  project,
  activeFloor = 1,
  floorViewMode = 'active-only',
  selectedPointId = null,
  selectedEntities = [],
  highlightedIds,
  activeHighlightId = null,
  focusTarget = null,
  cameraMode = 'orbit',
  cameraPreset = 'perspective',
  savedCameraView = null,
  onCameraCaptureReady,
  lightingMode = 'daylight',
  zoom = 100,
  pendingPlaceItem = null,
  pendingPlaceFurniture = null,
  previewOnly = false,
  showPins = true,
  onSelectEntity,
  onSelectPoint,
  onPlacePointAt,
  onPlaceFurnitureAt,
  onCancelPendingPlaceFurniture,
  onDuplicatePoint,
  onMovePoint,
  onDuplicateFurniture,
  onMoveFurniture,
  onUpdateFurniture,
  onRotateFurniture,
  onDeleteFurniture,
  onOpenPropertiesInspector,
  onRecordHistorySnapshot,
  onCanvasContextMenu,
  onSwitchTo2D,
  onExitFpsMode,
  onRegisterFpsPointerLock,
  isolatedRoomId = null,
  activeTool = 'select',
  onEnterRoomView,
  onToggleHideWall,
  onUpdateWireWaypoint,
}) => {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [viewportFailure, setViewportFailure] = useState<Viewport3DFailure | null>(null);
  const [initAttempt, setInitAttempt] = useState(0);
  const [pins, setPins] = useState<ProjectedPin[]>([]);
  const [electricalVisibility, setElectricalVisibility] = useState<ElectricalVisibilityState>(
    DEFAULT_ELECTRICAL_VISIBILITY
  );
  const [visibilityPanelOpen, setVisibilityPanelOpen] = useState(false);
  const [isPointerLocked, setIsPointerLocked] = useState(false);
  const skipFirstRebuildRef = useRef(true);
  const skipFirstCameraRef = useRef(true);

  const selectedIds = useMemo(() => {
    const set = new Set<string>();
    if (selectedPointId) set.add(selectedPointId);
    selectedEntities.forEach((e) => set.add(e.id));
    return set;
  }, [selectedPointId, selectedEntities]);

  const singleSelectedFurniture = useMemo<FurnitureItem | null>(() => {
    if (previewOnly) return null;
    if (selectedEntities.length !== 1 || selectedEntities[0].kind !== 'furniture') return null;
    return project.furniture.find((f) => f.id === selectedEntities[0].id) ?? null;
  }, [previewOnly, selectedEntities, project.furniture]);

  // Mutable refs so scene callbacks never recreate WebGL context
  const onSelectEntityRef = useRef(onSelectEntity);
  const onSelectRef = useRef(onSelectPoint);
  const onPlaceRef = useRef(onPlacePointAt);
  const onPlaceFurnitureRef = useRef(onPlaceFurnitureAt);
  const onDuplicatePointRef = useRef(onDuplicatePoint);
  const onMovePointRef = useRef(onMovePoint);
  const onDuplicateFurnitureRef = useRef(onDuplicateFurniture);
  const onMoveFurnitureRef = useRef(onMoveFurniture);
  const onUpdateFurnitureRef = useRef(onUpdateFurniture);
  const onRecordHistorySnapshotRef = useRef(onRecordHistorySnapshot);
  const onCanvasContextMenuRef = useRef(onCanvasContextMenu);
  const onCameraCaptureReadyRef = useRef(onCameraCaptureReady);
  const onExitFpsModeRef = useRef(onExitFpsMode);
  const onRegisterFpsPointerLockRef = useRef(onRegisterFpsPointerLock);
  const onEnterRoomViewRef = useRef(onEnterRoomView);
  const onToggleHideWallRef = useRef(onToggleHideWall);
  const onUpdateWireWaypointRef = useRef(onUpdateWireWaypoint);
  const isolatedRoomIdRef = useRef<string | null>(isolatedRoomId);
  const activeToolRef = useRef<CanvasTool>(activeTool);
  const pendingPlaceRef = useRef(pendingPlaceItem);
  const pendingPlaceFurnitureRef = useRef(pendingPlaceFurniture);
  const projectRef = useRef(project);
  const activeFloorRef = useRef(activeFloor);
  const floorViewModeRef = useRef<FloorView3DMode>(floorViewMode);
  const selectedIdRef = useRef(selectedPointId);
  const selectedIdsRef = useRef(selectedIds);
  const highlightedIdsRef = useRef(highlightedIds);
  const activeHighlightIdRef = useRef(activeHighlightId);
  const cameraModeRef = useRef(cameraMode);
  const cameraPresetRef = useRef<CameraPreset>(cameraPreset);
  const lightingModeRef = useRef(lightingMode);
  const showPinsRef = useRef(showPins && !previewOnly);
  const electricalVisibilityRef = useRef<ElectricalVisibilityState>(electricalVisibility);

  onSelectEntityRef.current = onSelectEntity;
  onSelectRef.current = onSelectPoint;
  onPlaceRef.current = onPlacePointAt;
  onPlaceFurnitureRef.current = onPlaceFurnitureAt;
  onDuplicatePointRef.current = onDuplicatePoint;
  onMovePointRef.current = onMovePoint;
  onDuplicateFurnitureRef.current = onDuplicateFurniture;
  onMoveFurnitureRef.current = onMoveFurniture;
  onUpdateFurnitureRef.current = onUpdateFurniture;
  onRecordHistorySnapshotRef.current = onRecordHistorySnapshot;
  onCanvasContextMenuRef.current = onCanvasContextMenu;
  onCameraCaptureReadyRef.current = onCameraCaptureReady;
  onExitFpsModeRef.current = onExitFpsMode;
  onRegisterFpsPointerLockRef.current = onRegisterFpsPointerLock;
  onEnterRoomViewRef.current = onEnterRoomView;
  onToggleHideWallRef.current = onToggleHideWall;
  onUpdateWireWaypointRef.current = onUpdateWireWaypoint;
  isolatedRoomIdRef.current = isolatedRoomId;
  activeToolRef.current = activeTool;
  pendingPlaceRef.current = pendingPlaceItem;
  pendingPlaceFurnitureRef.current = pendingPlaceFurniture;
  projectRef.current = project;
  activeFloorRef.current = activeFloor;
  floorViewModeRef.current = floorViewMode;
  selectedIdRef.current = selectedPointId;
  selectedIdsRef.current = selectedIds;
  highlightedIdsRef.current = highlightedIds;
  activeHighlightIdRef.current = activeHighlightId;
  cameraModeRef.current = cameraMode;
  cameraPresetRef.current = cameraPreset;
  lightingModeRef.current = lightingMode;
  showPinsRef.current = showPins && !previewOnly;
  electricalVisibilityRef.current = electricalVisibility;

  // Visible interactive 3D pins strictly scoped to visible floors (or isolated room)
  const featuredPoints = useMemo<ElectricalPoint[]>(() => {
    if (previewOnly || !showPins) return [];
    const basePool =
      floorViewMode === 'active-only'
        ? project.points.filter((p) => getItemFloor(p) === activeFloor)
        : floorViewMode === 'up-to-active'
          ? project.points.filter((p) => getItemFloor(p) <= activeFloor)
          : project.points;
    const isolatedRoom = isolatedRoomId
      ? project.rooms.find((r) => r.id === isolatedRoomId) ?? null
      : null;
    const pool = isolatedRoom
      ? project.points.filter(
          (p) =>
            p.roomId === isolatedRoom.id ||
            (getItemFloor(p) === getItemFloor(isolatedRoom) &&
              p.x >= isolatedRoom.x - 0.15 &&
              p.x <= isolatedRoom.x + isolatedRoom.width + 0.15 &&
              p.y >= isolatedRoom.y - 0.15 &&
              p.y <= isolatedRoom.y + isolatedRoom.height + 0.15)
        )
      : basePool;

    const byPriority: ElectricalPoint[] = [];
    const addIf = (p?: ElectricalPoint) => {
      if (p && !byPriority.some((x) => x.id === p.id)) byPriority.push(p);
    };
    // Always show active search match, highlighted search results, and selected points first
    if (activeHighlightId) {
      addIf(pool.find((p) => p.id === activeHighlightId));
    }
    if (highlightedIds && highlightedIds.size > 0) {
      pool.filter((p) => highlightedIds.has(p.id)).forEach(addIf);
    }
    pool.filter((p) => selectedIds.has(p.id)).forEach(addIf);
    // Include fans, ACs, switchboards, panels, sockets, geysers, refrigerators, and other visible fixtures
    pool.filter((p) => p.itemType === 'ceiling_fan' || p.itemType === 'exhaust_fan').forEach(addIf);
    pool.filter((p) => p.itemType === 'split_ac').forEach(addIf);
    pool.filter((p) => p.itemType === 'switchboard' || p.itemType === 'switch').forEach(addIf);
    pool
      .filter((p) => p.itemType === 'panel_light' || p.itemType === 'distribution_board')
      .forEach(addIf);
    pool
      .filter(
        (p) =>
          p.itemType === 'socket_5a' || p.itemType === 'socket_16a' || p.itemType === 'usb_outlet'
      )
      .forEach(addIf);
    pool.filter((p) => p.itemType === 'geyser' || p.itemType === 'refrigerator').forEach(addIf);
    pool.forEach(addIf);
    return byPriority.slice(0, 60);
  }, [
    project.points,
    project.rooms,
    activeFloor,
    floorViewMode,
    isolatedRoomId,
    selectedIds,
    highlightedIds,
    activeHighlightId,
    previewOnly,
    showPins,
  ]);

  const featuredRef = useRef(featuredPoints);
  featuredRef.current = featuredPoints;

  // Store Three.js engine handles across prop updates
  const engineRef = useRef<{
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    orthoCamera: THREE.OrthographicCamera;
    getActiveCamera: () => THREE.PerspectiveCamera | THREE.OrthographicCamera;
    renderer: THREE.WebGLRenderer;
    controls: OrbitControls;
    textures: ArchitecturalTextureSet;
    built: BuiltSceneHandles | null;
    keyLight: THREE.DirectionalLight;
    hemiLight: THREE.HemisphereLight;
    rimLight: THREE.DirectionalLight;
    eveningFill: THREE.PointLight;
    isSoftwareGl: boolean;
    requestRender: () => void;
    transitionCamera: (
      mode: CameraMode,
      zoomPct: number,
      immediate?: boolean,
      preset?: CameraPreset
    ) => void;
    applySavedCameraView: (view: SavedCameraView) => void;
    captureCurrentCameraView: () => SavedCameraView | null;
    focusOnTarget: (target: StudioFocusTarget) => void;
    rebuildScene: () => void;
    applyElectricalVisibility: (visibility: ElectricalVisibilityState) => void;
    requestFpsPointerLock: () => void;
    exitFpsPointerLock: () => void;
    beginDragFromPin: (pointId: string, floorNum: number, clientX: number, clientY: number) => void;
    dropElectricalAtClient: (
      itemType: ElectricalItemType,
      clientX: number,
      clientY: number,
      libraryItemId?: string
    ) => void;
    dropFurnitureAtClient: (kind: FurnitureKind, clientX: number, clientY: number) => void;
  } | null>(null);

  // Initialize Three.js WebGLRenderer once per initAttempt with full lifecycle protection
  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    setViewportFailure(null);

    const isSoftwareGl = detectSoftwareGl();
    const sceneScale = previewOnly ? 1 : PREVIEW_3D_SCALE;

    // Track every resource so partial initialization failures & unmounts dispose cleanly
    let disposed = false;
    let contextLost = false;
    let frameId = 0;
    let initialSizeRaf = 0;
    let spinTimer = 0;
    let renderBusy = false;
    let renderDirty = false;
    let lastPinSync = 0;
    let lastViewportW = 0;
    let lastViewportH = 0;
    let currentStage = 'WebGLRenderer initialization';

    let renderer: THREE.WebGLRenderer | null = null;
    let scene: THREE.Scene | null = null;
    let camera: THREE.PerspectiveCamera | null = null;
    let controls: OrbitControls | null = null;
    let envRenderTarget: THREE.WebGLRenderTarget | null = null;
    let grid: THREE.GridHelper | null = null;
    let skyAtmosphere: SkyAtmosphereHandles | null = null;
    let textures: ArchitecturalTextureSet | null = null;
    let resizeObserver: ResizeObserver | null = null;
    let listenersAttached = false;
    let contextListenersAttached = false;
    let windowResizeAttached = false;

    // Listener references initialized before attach so cleanup can always remove them safely
    let onContextLost: ((e: Event) => void) | null = null;
    let onContextRestored: (() => void) | null = null;
    let onPointerDown: ((e: PointerEvent) => void) | null = null;
    let onPointerMove: ((e: PointerEvent) => void) | null = null;
    let onWindowPointerUp: (() => void) | null = null;
    let onPointerUp: ((e: PointerEvent) => void) | null = null;
    let onDoubleClick: ((e: MouseEvent) => void) | null = null;
    let onContextMenu: ((e: MouseEvent) => void) | null = null;
    let onKeyDown: ((e: KeyboardEvent) => void) | null = null;
    let onKeyUp: ((e: KeyboardEvent) => void) | null = null;
    let onWindowBlur: (() => void) | null = null;
    let onWindowResize: (() => void) | null = null;
    let onDocumentMouseMove: ((e: MouseEvent) => void) | null = null;
    let onPointerLockChange: (() => void) | null = null;

    const stopLoopsAndTimers = () => {
      if (spinTimer) {
        clearInterval(spinTimer);
        spinTimer = 0;
      }
      if (initialSizeRaf) {
        cancelAnimationFrame(initialSizeRaf);
        initialSizeRaf = 0;
      }
      if (frameId) {
        cancelAnimationFrame(frameId);
        clearTimeout(frameId);
        frameId = 0;
      }
      renderBusy = false;
      renderDirty = false;
    };

    const disposeAllResources = () => {
      if (disposed) return;
      disposed = true;
      stopLoopsAndTimers();
      onRegisterFpsPointerLockRef.current?.(null);

      try {
        if (renderer && document.pointerLockElement === renderer.domElement) {
          document.exitPointerLock?.();
        }
      } catch {
        // Ignore pointer lock exit errors during teardown
      }
      setIsPointerLocked(false);

      if (resizeObserver) {
        try {
          resizeObserver.disconnect();
        } catch {
          // Ignore disconnect errors during teardown
        }
        resizeObserver = null;
      }

      if (windowResizeAttached && onWindowResize) {
        window.removeEventListener('resize', onWindowResize);
        windowResizeAttached = false;
      }

      if (listenersAttached && renderer) {
        if (onPointerDown) renderer.domElement.removeEventListener('pointerdown', onPointerDown, true);
        if (onContextMenu) renderer.domElement.removeEventListener('contextmenu', onContextMenu);
        if (onPointerUp) renderer.domElement.removeEventListener('pointerup', onPointerUp);
        if (onDoubleClick) renderer.domElement.removeEventListener('dblclick', onDoubleClick);
        if (onPointerMove) window.removeEventListener('pointermove', onPointerMove);
        if (onWindowPointerUp) window.removeEventListener('pointerup', onWindowPointerUp);
        if (onKeyDown) window.removeEventListener('keydown', onKeyDown);
        if (onKeyUp) window.removeEventListener('keyup', onKeyUp);
        if (onWindowBlur) window.removeEventListener('blur', onWindowBlur);
        if (onDocumentMouseMove) document.removeEventListener('mousemove', onDocumentMouseMove);
        if (onPointerLockChange) document.removeEventListener('pointerlockchange', onPointerLockChange);
        listenersAttached = false;
      }

      if (contextListenersAttached && renderer) {
        if (onContextLost) renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
        if (onContextRestored) {
          renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored);
        }
        contextListenersAttached = false;
      }

      if (controls) {
        try {
          controls.dispose();
        } catch {
          // Ignore
        }
        controls = null;
      }

      if (engineRef.current?.built) {
        try {
          scene?.remove(engineRef.current.built.root);
          engineRef.current.built.dispose();
        } catch {
          // Ignore
        }
        engineRef.current.built = null;
      }

      if (grid) {
        try {
          scene?.remove(grid);
          grid.geometry?.dispose();
          if (Array.isArray(grid.material)) {
            grid.material.forEach((m) => m.dispose());
          } else {
            grid.material?.dispose();
          }
        } catch {
          // Ignore
        }
        grid = null;
      }

      if (skyAtmosphere) {
        try {
          scene?.remove(skyAtmosphere.root);
          skyAtmosphere.dispose();
        } catch {
          // Ignore
        }
        skyAtmosphere = null;
      }

      if (textures) {
        try {
          textures.dispose();
        } catch {
          // Ignore
        }
        textures = null;
      }

      if (envRenderTarget) {
        try {
          if (scene) scene.environment = null;
          envRenderTarget.dispose();
        } catch {
          // Ignore
        }
        envRenderTarget = null;
      }

      if (renderer) {
        try {
          const domEl = renderer.domElement;
          renderer.dispose();
          if (domEl.parentNode === container) {
            container.removeChild(domEl);
          }
        } catch {
          // Ignore
        }
        renderer = null;
      }

      engineRef.current = null;
      setPins([]);
    };

    const failViewport = (stage: string, err: unknown, keepForContextRestore = false) => {
      const detail = formatViewportError(err);
      console.error(
        `[Viewport3D] 3D viewport failed during "${stage}": ${detail}`,
        err instanceof Error ? { error: err, stack: err.stack } : err
      );

      if (keepForContextRestore) {
        stopLoopsAndTimers();
        setPins([]);
      } else {
        disposeAllResources();
      }

      setViewportFailure({
        stage,
        message: detail,
        recoverable: keepForContextRestore,
      });
    };

    const createEnvironmentMap = (
      activeRenderer: THREE.WebGLRenderer,
      activeScene: THREE.Scene
    ): THREE.WebGLRenderTarget | null => {
      let pmrem: THREE.PMREMGenerator | null = null;
      let roomEnv: RoomEnvironment | null = null;
      try {
        pmrem = new THREE.PMREMGenerator(activeRenderer);
        roomEnv = new RoomEnvironment();
        const rt = pmrem.fromScene(roomEnv, 0.04);
        activeScene.environment = rt.texture;
        return rt;
      } catch (err) {
        console.error(
          '[Viewport3D] PMREMGenerator / RoomEnvironment initialization failed; continuing with 3-point studio lighting:',
          err instanceof Error ? { error: err, stack: err.stack } : err
        );
        const gl = activeRenderer.getContext();
        if (!gl || gl.isContextLost()) {
          throw err;
        }
        activeScene.environment = null;
        return null;
      } finally {
        try {
          roomEnv?.dispose();
        } catch {
          // Ignore
        }
        try {
          pmrem?.dispose();
        } catch {
          // Ignore
        }
      }
    };

    try {
      // 1. WebGLRenderer creation & context verification
      currentStage = 'WebGLRenderer initialization';
      const createdRenderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl,
        powerPreference: 'high-performance',
        alpha: false,
      });
      renderer = createdRenderer;

      const initialGl = createdRenderer.getContext();
      if (!initialGl || initialGl.isContextLost()) {
        throw new Error('WebGL rendering context could not be created or was immediately lost.');
      }

      const width = Math.max(container.clientWidth || 0, 320);
      const height = Math.max(container.clientHeight || 0, 220);
      lastViewportW = width;
      lastViewportH = height;

      createdRenderer.setSize(width, height, false);
      createdRenderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
      createdRenderer.outputColorSpace = THREE.SRGBColorSpace;
      createdRenderer.toneMapping = THREE.ACESFilmicToneMapping;
      createdRenderer.toneMappingExposure = 1.12;
      createdRenderer.shadowMap.enabled = !isSoftwareGl;
      createdRenderer.shadowMap.type = THREE.PCFShadowMap;
      createdRenderer.domElement.style.display = 'block';
      createdRenderer.domElement.style.width = '100%';
      createdRenderer.domElement.style.height = '100%';
      container.appendChild(createdRenderer.domElement);

      // 2. Scene + Fog + RoomEnvironment Studio Reflections
      currentStage = 'PMREMGenerator & RoomEnvironment';
      const createdScene = new THREE.Scene();
      scene = createdScene;
      createdScene.background = new THREE.Color(0x080f20);
      createdScene.fog = new THREE.FogExp2(0x080f20, 0.012 / sceneScale);
      envRenderTarget = createEnvironmentMap(createdRenderer, createdScene);

      // 3. Dual Perspective + Orthographic Cameras & OrbitControls
      currentStage = 'Camera & OrbitControls initialization';
      const aspect = width / height;
      const createdCamera = new THREE.PerspectiveCamera(
        previewOnly ? 38 : 48,
        aspect,
        0.15,
        280 * sceneScale
      );
      camera = createdCamera;
      createdCamera.position.set(11.5 * sceneScale, 11.2 * sceneScale, 13.0 * sceneScale);

      let orthoHalfHeight = 11 * sceneScale;
      const createdOrthoCamera = new THREE.OrthographicCamera(
        -orthoHalfHeight * aspect,
        orthoHalfHeight * aspect,
        orthoHalfHeight,
        -orthoHalfHeight,
        0.1,
        360 * sceneScale
      );
      createdOrthoCamera.position.copy(createdCamera.position);

      let activeCamera: THREE.PerspectiveCamera | THREE.OrthographicCamera = createdCamera;

      const updateOrthoFrustum = (w: number, h: number) => {
        const a = w / Math.max(1, h);
        createdOrthoCamera.left = -orthoHalfHeight * a;
        createdOrthoCamera.right = orthoHalfHeight * a;
        createdOrthoCamera.top = orthoHalfHeight;
        createdOrthoCamera.bottom = -orthoHalfHeight;
        createdOrthoCamera.updateProjectionMatrix();
      };

      const createdControls = new OrbitControls(createdCamera, createdRenderer.domElement);
      controls = createdControls;
      createdControls.enableDamping = !isSoftwareGl;
      createdControls.dampingFactor = 0.07;
      createdControls.maxPolarAngle = Math.PI / 2 - 0.02;
      createdControls.minDistance = previewOnly ? 4 : 3.2;
      createdControls.maxDistance = 42 * sceneScale;
      createdControls.enablePan = !previewOnly;
      createdControls.target.set(0, 0.6 * sceneScale, 0);
      createdControls.update();

      // CAD Ground Grid scaled 1:3 so each cell equals 1m of the 2D drawing
      const createdGrid = new THREE.GridHelper(44 * sceneScale, 44, 0x00a8ff, 0x1d2b44);
      grid = createdGrid;
      createdGrid.position.y = -0.25 * sceneScale;
      if (Array.isArray(createdGrid.material)) {
        createdGrid.material.forEach((m) => {
          m.transparent = true;
          m.opacity = 0.35;
        });
      } else {
        createdGrid.material.transparent = true;
        createdGrid.material.opacity = 0.35;
      }
      createdScene.add(createdGrid);

      // 3-Point Warm/Cool Studio Architectural Lighting Rig scaled to match 1:3 scene bounds
      const hemiLight = new THREE.HemisphereLight(0xcbe8ff, 0x1e293b, 0.95);
      createdScene.add(hemiLight);

      const keyLight = new THREE.DirectionalLight(0xfff4e0, 1.85);
      keyLight.position.set(14 * sceneScale, 22 * sceneScale, 12 * sceneScale);
      if (!isSoftwareGl) {
        keyLight.castShadow = true;
        keyLight.shadow.mapSize.set(1024, 1024);
        keyLight.shadow.camera.left = -14 * sceneScale;
        keyLight.shadow.camera.right = 14 * sceneScale;
        keyLight.shadow.camera.top = 14 * sceneScale;
        keyLight.shadow.camera.bottom = -14 * sceneScale;
        keyLight.shadow.camera.near = 0.5;
        keyLight.shadow.camera.far = 90 * sceneScale;
        keyLight.shadow.bias = -0.0005;
        keyLight.shadow.normalBias = 0.02 * sceneScale;
      }
      createdScene.add(keyLight);

      const rimLight = new THREE.DirectionalLight(0x60a5fa, 0.65);
      rimLight.position.set(-14 * sceneScale, 10 * sceneScale, -12 * sceneScale);
      createdScene.add(rimLight);

      // Warm interior ambiance light for Evening / Sunset / Sunrise mode
      const eveningFill = new THREE.PointLight(0xffb454, 0, 22 * sceneScale, 1.4);
      eveningFill.position.set(0, 3.2 * sceneScale, 0);
      createdScene.add(eveningFill);

      // 4. Procedural Sky Atmosphere (Sun, Sunrise, Sunset, Night + Drifting Clouds + Soaring Birds)
      currentStage = 'createSkyAtmosphere()';
      const createdSky = createSkyAtmosphere(sceneScale);
      skyAtmosphere = createdSky;
      createdScene.add(createdSky.root);

      // 5. Procedural Architectural PBR Textures
      currentStage = 'createArchitecturalTextures()';
      const maxAniso = Math.max(1, createdRenderer.capabilities?.getMaxAnisotropy?.() || 1);
      const createdTextures = createArchitecturalTextures(maxAniso);
      textures = createdTextures;

      // Camera transition & FPS eye-level walk state
      let transitionActive = false;
      const walkKeys: Record<WalkDirection, boolean> = {
        forward: false,
        backward: false,
        left: false,
        right: false,
      };
      const clearWalkKeys = () => {
        walkKeys.forward = false;
        walkKeys.backward = false;
        walkKeys.left = false;
        walkKeys.right = false;
      };
      let fpsYaw = 0;
      let fpsPitch = 0;
      let fpsObstacles: FpsObstacleBox[] = [];
      let isFpsDragging = false;
      let lastPointerX = 0;
      let lastPointerY = 0;
      let wasPointerLocked = false;
      let suppressNextUnlockExit = false;

      const requestFpsPointerLock = () => {
        if (disposed || previewOnly) return;
        try {
          if (document.activeElement instanceof HTMLElement) {
            document.activeElement.blur();
          }
          const canvas = createdRenderer.domElement;
          if (
            document.pointerLockElement !== canvas &&
            typeof canvas.requestPointerLock === 'function'
          ) {
            const maybePromise = canvas.requestPointerLock() as unknown as
              | Promise<void>
              | undefined;
            if (maybePromise && typeof maybePromise.catch === 'function') {
              maybePromise.catch(() => {
                // Ignore browser rejection in restricted contexts; click-to-lock remains available
              });
            }
          }
        } catch {
          // Ignore SecurityError / NotSupportedError
        }
      };

      const exitFpsPointerLock = () => {
        try {
          if (document.pointerLockElement === createdRenderer.domElement) {
            suppressNextUnlockExit = true;
            document.exitPointerLock?.();
          }
        } catch {
          // Ignore
        }
      };

      const afterDraw = (cb: () => void) => {
        try {
          const gl = createdRenderer.getContext() as WebGL2RenderingContext;
          if (gl && !gl.isContextLost() && typeof gl.fenceSync === 'function') {
            const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
            gl.flush();
            const poll = () => {
              if (disposed || contextLost) return;
              const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
              if (state === gl.UNSIGNALED) {
                frameId = window.setTimeout(poll, 5);
              } else {
                if (sync) gl.deleteSync(sync);
                frameId = window.setTimeout(cb, 70);
              }
            };
            frameId = window.setTimeout(poll, 5);
            return;
          }
        } catch {
          // Fallback below
        }
        frameId = window.setTimeout(cb, 80);
      };

      const syncProjectedPins = (force = false) => {
        if (!showPinsRef.current || !engineRef.current?.built) {
          return;
        }
        const now = performance.now();
        if (!force && now - lastPinSync < 45) return;
        lastPinSync = now;

        const vis = electricalVisibilityRef.current;
        if (!vis.all) {
          setPins([]);
          return;
        }

        const anchors = engineRef.current.built.pointAnchors;
        const w = createdRenderer.domElement.clientWidth;
        const h = createdRenderer.domElement.clientHeight;
        if (w <= 0 || h <= 0) return;

        const next: ProjectedPin[] = featuredRef.current.map((pt) => {
          const worldPos = anchors.get(pt.id);
          const isSel = selectedIdsRef.current.has(pt.id) || pt.id === selectedIdRef.current;
          const isHl = !!highlightedIdsRef.current?.has(pt.id);
          const isActHl = activeHighlightIdRef.current === pt.id;
          const isVisByGroup = isElectricalPointVisible(pt.itemType, vis);
          if (!worldPos || !isVisByGroup) {
            return {
              id: pt.id,
              code: pt.code,
              icon: CATALOG_MAP[pt.itemType]?.icon ?? 'bolt',
              isSelected: isSel,
              isHighlighted: isHl,
              isActiveHighlight: isActHl,
              isHighPower: pt.category === 'Appliances' || pt.itemType === 'socket_16a',
              x: 0,
              y: 0,
              visible: false,
            };
          }
          _projVec.copy(worldPos).multiplyScalar(sceneScale).project(activeCamera);
          const sx = ((_projVec.x + 1) / 2) * w;
          const sy = ((-_projVec.y + 1) / 2) * h;
          const inView = _projVec.z < 1 && sx > 28 && sx < w - 28 && sy > 24 && sy < h - 24;
          return {
            id: pt.id,
            code: pt.code,
            icon: CATALOG_MAP[pt.itemType]?.icon ?? 'bolt',
            isSelected: isSel,
            isHighlighted: isHl,
            isActiveHighlight: isActHl,
            isHighPower: pt.category === 'Appliances' || pt.itemType === 'socket_16a',
            x: Math.round(sx),
            y: Math.round(sy),
            visible: inView,
          };
        });
        setPins(next);
      };

      const clock = new THREE.Clock();
      let elapsedTime = 0;

      const requestRender = () => {
        if (disposed || contextLost) return;
        if (renderBusy) {
          renderDirty = true;
          return;
        }
        renderBusy = true;
        frameId = requestAnimationFrame(() => {
          if (disposed || contextLost) {
            renderBusy = false;
            return;
          }
          renderDirty = false;

          try {
            const gl = createdRenderer.getContext();
            if (!gl || gl.isContextLost()) {
              renderBusy = false;
              return;
            }

            const dt = Math.min(0.05, clock.getDelta());

            // Smooth camera transitions
            if (transitionActive) {
              const factor = isSoftwareGl ? 1 : 1 - Math.exp(-7 * dt);
              activeCamera.position.lerp(_targetCamPos, factor);
              createdControls.target.lerp(_targetLook, factor);
              if (
                activeCamera.position.distanceTo(_targetCamPos) < 0.05 &&
                createdControls.target.distanceTo(_targetLook) < 0.05
              ) {
                activeCamera.position.copy(_targetCamPos);
                createdControls.target.copy(_targetLook);
                transitionActive = false;
              } else {
                renderDirty = true;
              }
            }

            // First-person human eye-level (1.65m) W/A/S/D movement with normalized diagonal speed & wall/obstacle collision
            if (cameraModeRef.current === 'fps' && !previewOnly) {
              const floorBaseY = getFloorElevationM(projectRef.current, activeFloorRef.current);
              const move = normalizeHorizontalMoveInput(walkKeys);
              if (move.moving) {
                const { lengthM, widthM } = siteToMeters(projectRef.current.site);
                const safeL = Number.isFinite(lengthM) && lengthM > 0.5 ? lengthM : 10;
                const safeW = Number.isFinite(widthM) && widthM > 0.5 ? widthM : 8;
                const walkSpeedMps = 2.6;
                _fpsForward.set(-Math.sin(fpsYaw), 0, -Math.cos(fpsYaw));
                _fpsRight.set(Math.cos(fpsYaw), 0, -Math.sin(fpsYaw));

                const deltaPlanX =
                  (_fpsForward.x * move.forward + _fpsRight.x * move.right) * walkSpeedMps * dt;
                const deltaPlanY =
                  (_fpsForward.z * move.forward + _fpsRight.z * move.right) * walkSpeedMps * dt;

                const curPlanX = createdCamera.position.x / sceneScale + safeL / 2;
                const curPlanY = createdCamera.position.z / sceneScale + safeW / 2;
                const nextPos = resolveFpsMovementWithCollisions(
                  curPlanX,
                  curPlanY,
                  deltaPlanX,
                  deltaPlanY,
                  fpsObstacles,
                  FPS_PLAYER_RADIUS_M
                );
                createdCamera.position.x = (nextPos.x - safeL / 2) * sceneScale;
                createdCamera.position.z = (nextPos.y - safeW / 2) * sceneScale;
                transitionActive = false;
                renderDirty = true;
              }
              createdCamera.position.y = (floorBaseY + FPS_EYE_HEIGHT_M) * sceneScale;
              createdCamera.rotation.order = 'YXZ';
              createdCamera.rotation.y = fpsYaw;
              createdCamera.rotation.x = fpsPitch;
              createdCamera.rotation.z = 0;
            } else {
              createdControls.update();
            }

            // Advance drifting clouds, flapping birds, and gentle fan spin
            elapsedTime += dt;
            createdSky.update(dt, elapsedTime);
            if (!isSoftwareGl && engineRef.current?.built) {
              engineRef.current.built.fanRotors.forEach((r) => {
                r.rotation.y += dt * 1.4;
              });
            }

            createdRenderer.render(createdScene, activeCamera);
            syncProjectedPins();

            const done = () => {
              renderBusy = false;
              if (renderDirty && !disposed && !contextLost) requestRender();
            };

            if (isSoftwareGl) afterDraw(done);
            else done();
          } catch (renderErr) {
            renderBusy = false;
            failViewport('renderer.render(scene, camera)', renderErr);
          }
        });
      };

      const transitionCamera = (
        mode: CameraMode,
        zoomPct: number,
        immediate = false,
        presetOverride?: CameraPreset
      ) => {
        if (disposed) return;
        const preset: CameraPreset =
          mode === 'fps' ? 'perspective' : presetOverride ?? cameraPresetRef.current ?? 'perspective';
        const { lengthM, widthM, ceilingM } = siteToMeters(projectRef.current.site);
        const safeLengthM = Number.isFinite(lengthM) && lengthM > 0.5 ? lengthM : 10;
        const safeWidthM = Number.isFinite(widthM) && widthM > 0.5 ? widthM : 8;
        const safeCeilingM = Number.isFinite(ceilingM) && ceilingM > 1.5 ? ceilingM : 3;

        const floors = getProjectFloors(projectRef.current);
        const activeCfg = floors.find((f) => f.floor === activeFloorRef.current) ?? floors[0];
        const floorBaseY = activeCfg ? activeCfg.elevationM : 0;

        const isMultiView = floorViewModeRef.current === 'all' || floorViewModeRef.current === 'exploded';
        const visible = isMultiView
          ? floors.filter((f) => f.visible !== false)
          : floorViewModeRef.current === 'up-to-active'
            ? floors.filter((f) => f.elevationM <= floorBaseY + 0.05)
            : [activeCfg];
        const list = visible.length > 0 ? visible : [activeCfg];
        const explodedExtra =
          floorViewModeRef.current === 'exploded'
            ? Math.max(0, list.length - 1) * EXPLODED_FLOOR_GAP_M
            : 0;
        const minY = list[0]?.elevationM ?? 0;
        const topCfg = list[list.length - 1];
        const maxY = (topCfg?.elevationM ?? 0) + (topCfg?.floorHeightM ?? safeCeilingM) + explodedExtra;
        const totalStackH = Math.max(safeCeilingM + STORY_SLAB_THICKNESS, maxY - minY);
        let lookX = 0;
        let lookY = (minY + totalStackH * 0.45) * sceneScale;
        let lookZ = 0;
        let spanWorld = Math.max(safeLengthM, safeWidthM, totalStackH * 1.18) * sceneScale;

        // Frame against actual built architectural geometry bounding box when available
        const builtRoot = engineRef.current?.built?.root;
        if (builtRoot && mode !== 'fps') {
          builtRoot.updateMatrixWorld(true);
          _sceneBox.setFromObject(builtRoot);
          if (!_sceneBox.isEmpty()) {
            _sceneBox.getCenter(_sceneCenter);
            _sceneBox.getSize(_sceneSize);
            if (
              Number.isFinite(_sceneCenter.x) &&
              Number.isFinite(_sceneCenter.y) &&
              Number.isFinite(_sceneCenter.z) &&
              Number.isFinite(_sceneSize.x) &&
              Number.isFinite(_sceneSize.y) &&
              Number.isFinite(_sceneSize.z)
            ) {
              lookX = _sceneCenter.x;
              lookY = _sceneCenter.y;
              lookZ = _sceneCenter.z;
              const geomSpan = Math.max(_sceneSize.x, _sceneSize.z, _sceneSize.y * 1.25);
              if (geomSpan > 0.5) {
                spanWorld = geomSpan;
              }
            }
          }
        }

        const isolatedRoom =
          !previewOnly && mode !== 'fps' && isolatedRoomIdRef.current
            ? projectRef.current.rooms.find((r) => r.id === isolatedRoomIdRef.current) ?? null
            : null;

        const zoomScale = 100 / Math.max(55, Math.min(160, zoomPct));
        const useOrtho =
          !previewOnly && mode !== 'fps' && (Boolean(isolatedRoom) || isOrthographicPreset(preset));

        // Switch active camera cleanly without recreating renderer or controls
        const targetCam = useOrtho ? createdOrthoCamera : createdCamera;
        if (activeCamera !== targetCam) {
          targetCam.position.copy(activeCamera.position);
          activeCamera = targetCam;
          (createdControls as unknown as { object: THREE.Camera }).object = activeCamera;
        }

        if (isolatedRoom) {
          const roomFloorY = getFloorElevationM(projectRef.current, getItemFloor(isolatedRoom));
          const roomCenterX = (isolatedRoom.x + isolatedRoom.width / 2 - safeLengthM / 2) * sceneScale;
          const roomCenterZ = (isolatedRoom.y + isolatedRoom.height / 2 - safeWidthM / 2) * sceneScale;
          const roomLookY = (roomFloorY + 0.5) * sceneScale;
          const roomSpan = Math.max(isolatedRoom.width, isolatedRoom.height) * sceneScale;
          orthoHalfHeight = Math.max(2.1 * sceneScale, roomSpan * 0.65 * zoomScale);
          createdOrthoCamera.zoom = 1;
          updateOrthoFrustum(lastViewportW || width, lastViewportH || height);
          createdControls.maxPolarAngle = Math.PI / 2 - 0.02;
          exitFpsPointerLock();
          clearWalkKeys();
          createdControls.enabled = true;
          const orthoDist = Math.max(10 * sceneScale, roomSpan * 2.2);
          _targetCamPos.set(roomCenterX, roomLookY + orthoDist, roomCenterZ + 0.001);
          _targetLook.set(roomCenterX, roomLookY, roomCenterZ);
          createdControls.maxDistance = Math.max(30 * sceneScale, roomSpan * 5);
        } else {
          if (useOrtho) {
            orthoHalfHeight = Math.max(4 * sceneScale, spanWorld * 0.62 * zoomScale);
            createdOrthoCamera.zoom = 1;
            updateOrthoFrustum(lastViewportW || width, lastViewportH || height);
            createdControls.maxPolarAngle = Math.PI - 0.02;
          } else {
            createdControls.maxPolarAngle = Math.PI / 2 - 0.02;
          }

          if (mode === 'fps' && !previewOnly) {
            clearWalkKeys();
            createdControls.enabled = false;
            fpsObstacles = buildFloorCollisionObstacles(projectRef.current, activeFloorRef.current);
            const spawn = computeInitialFpsSpawn(
              projectRef.current,
              activeFloorRef.current,
              fpsObstacles
            );
            const eyeY = (floorBaseY + FPS_EYE_HEIGHT_M) * sceneScale;
            const spawnWx = (spawn.x - safeLengthM / 2) * sceneScale;
            const spawnWz = (spawn.y - safeWidthM / 2) * sceneScale;
            fpsYaw = spawn.yaw;
            fpsPitch = 0; // Straight ahead level gaze, never downward or bird's-eye
            _targetCamPos.set(spawnWx, eyeY, spawnWz);
            _targetLook.set(
              spawnWx - Math.sin(fpsYaw) * 2 * sceneScale,
              eyeY,
              spawnWz - Math.cos(fpsYaw) * 2 * sceneScale
            );
          } else {
            exitFpsPointerLock();
            clearWalkKeys();
            createdControls.enabled = true;
            const distFactor = previewOnly
              ? 0.94
              : floorViewModeRef.current === 'exploded'
                ? 0.78
                : 0.68;
            const dist = Math.max(4.5 * sceneScale, spanWorld * distFactor * zoomScale);
            const orthoDist = Math.max(12 * sceneScale, spanWorld * 1.8);

            if (preset === 'top') {
              _targetCamPos.set(lookX, lookY + orthoDist, lookZ + 0.001);
            } else if (preset === 'front') {
              _targetCamPos.set(lookX, lookY, lookZ + orthoDist);
            } else if (preset === 'rear') {
              _targetCamPos.set(lookX, lookY, lookZ - orthoDist);
            } else if (preset === 'left') {
              _targetCamPos.set(lookX - orthoDist, lookY, lookZ);
            } else if (preset === 'right') {
              _targetCamPos.set(lookX + orthoDist, lookY, lookZ);
            } else if (preset === 'isometric') {
              const iso = orthoDist * 0.62;
              _targetCamPos.set(lookX + iso, lookY + iso, lookZ + iso);
            } else {
              _targetCamPos.set(lookX + dist * 0.72, lookY + dist * 0.68, lookZ + dist * 0.86);
            }
            _targetLook.set(lookX, lookY, lookZ);
            createdControls.maxDistance = Math.max(42 * sceneScale, spanWorld * 3.5);
          }
        }

        if (immediate || useOrtho || mode === 'fps') {
          activeCamera.position.copy(_targetCamPos);
          createdControls.target.copy(_targetLook);
          if (mode === 'fps' && !previewOnly) {
            createdCamera.rotation.order = 'YXZ';
            createdCamera.rotation.set(fpsPitch, fpsYaw, 0);
          } else {
            activeCamera.lookAt(_targetLook);
            createdControls.update();
          }
          transitionActive = false;
          requestRender();
        } else {
          transitionActive = true;
          requestRender();
        }
      };

      const applySavedCameraView = (view: SavedCameraView) => {
        if (disposed || previewOnly) return;
        const useOrtho = isOrthographicPreset(view.preset);
        const targetCam = useOrtho ? createdOrthoCamera : createdCamera;
        if (activeCamera !== targetCam) {
          activeCamera = targetCam;
          (createdControls as unknown as { object: THREE.Camera }).object = activeCamera;
        }
        if (useOrtho) {
          if (view.zoom && Number.isFinite(view.zoom)) {
            createdOrthoCamera.zoom = Math.max(0.25, Math.min(8, view.zoom));
          }
          updateOrthoFrustum(lastViewportW || width, lastViewportH || height);
        }
        createdControls.enabled = true;
        _targetCamPos.set(view.position[0], view.position[1], view.position[2]);
        _targetLook.set(view.target[0], view.target[1], view.target[2]);
        activeCamera.position.copy(_targetCamPos);
        createdControls.target.copy(_targetLook);
        activeCamera.lookAt(_targetLook);
        createdControls.update();
        transitionActive = false;
        requestRender();
      };

      const captureCurrentCameraView = (): SavedCameraView | null => {
        if (disposed) return null;
        return {
          id: `cam-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          name: `Saved View`,
          preset: cameraPresetRef.current,
          position: [
            Number(activeCamera.position.x.toFixed(2)),
            Number(activeCamera.position.y.toFixed(2)),
            Number(activeCamera.position.z.toFixed(2)),
          ],
          target: [
            Number(createdControls.target.x.toFixed(2)),
            Number(createdControls.target.y.toFixed(2)),
            Number(createdControls.target.z.toFixed(2)),
          ],
          zoom: activeCamera instanceof THREE.OrthographicCamera ? activeCamera.zoom : undefined,
          createdAt: new Date().toISOString(),
        };
      };

      const focusOnTarget = (target: StudioFocusTarget) => {
        if (disposed || previewOnly || cameraModeRef.current === 'fps') return;
        const { lengthM, widthM, ceilingM } = siteToMeters(projectRef.current.site);
        const floorBaseY = getFloorElevationM(projectRef.current, target.floor);
        const wx = (target.x - lengthM / 2) * sceneScale;
        const wz = (target.y - widthM / 2) * sceneScale;
        const wy = (floorBaseY + Math.min(ceilingM - 0.2, Math.max(0.5, target.z ?? 1.1))) * sceneScale;
        createdControls.enabled = true;
        _targetLook.set(wx, wy, wz);
        _targetCamPos.set(wx + 3.2 * sceneScale, wy + 3.4 * sceneScale, wz + 3.6 * sceneScale);
        transitionActive = true;
        requestRender();
      };

      const applyLighting = (mode: LightingMode) => {
        const preset = createdSky.applyMode(mode);
        createdScene.background = new THREE.Color(preset.fogColor);
        createdScene.fog = new THREE.FogExp2(preset.fogColor, preset.fogDensity / sceneScale);

        // Align directional sunlight with the visible Sun / Sunrise / Sunset position in the sky
        const [sx, sy, sz] = preset.sunDirection;
        const sunDist = 30 * sceneScale;
        keyLight.position.set(sx * sunDist, Math.max(8 * sceneScale, sy * sunDist), sz * sunDist);
        keyLight.color.setHex(preset.keyLightColor);
        keyLight.intensity = preset.keyLightIntensity;

        hemiLight.color.setHex(preset.hemiSkyColor);
        hemiLight.groundColor.setHex(preset.hemiGroundColor);
        hemiLight.intensity = preset.hemiIntensity;

        rimLight.color.setHex(preset.rimLightColor);
        rimLight.intensity = preset.rimLightIntensity;

        eveningFill.intensity = preset.eveningFillIntensity;
        createdRenderer.toneMappingExposure = preset.exposure;
      };

      const rebuildScene = () => {
        if (disposed || contextLost || !engineRef.current) return;
        try {
          if (engineRef.current.built) {
            createdScene.remove(engineRef.current.built.root);
            engineRef.current.built.dispose();
            engineRef.current.built = null;
          }
          applyLighting(lightingModeRef.current);

          // Align ground CAD grid directly under the lowest visible floor (scaled 1:3)
          const allFloors = getProjectFloors(projectRef.current);
          const activeCfg =
            allFloors.find((f) => f.floor === activeFloorRef.current) ?? allFloors[0];
          const lowestBaseY =
            floorViewModeRef.current === 'active-only'
              ? activeCfg?.elevationM ?? 0
              : Math.min(...allFloors.filter((f) => f.visible !== false).map((f) => f.elevationM), activeCfg?.elevationM ?? 0);
          createdGrid.position.y = (lowestBaseY - 0.25) * sceneScale;

          const built = buildArchitecturalScene(
            projectRef.current,
            createdTextures,
            selectedIdRef.current,
            lightingModeRef.current,
            cameraModeRef.current !== 'fps',
            isSoftwareGl,
            activeFloorRef.current,
            floorViewModeRef.current,
            {
              selectedIds: selectedIdsRef.current,
              highlightedIds: highlightedIdsRef.current,
              activeHighlightId: activeHighlightIdRef.current,
              isolatedRoomId: isolatedRoomIdRef.current,
            }
          );
          built.root.scale.setScalar(sceneScale);
          applyElectricalVisibilityToScene(built, electricalVisibilityRef.current);
          fpsObstacles = buildFloorCollisionObstacles(projectRef.current, activeFloorRef.current);
          createdScene.add(built.root);
          engineRef.current.built = built;
          syncProjectedPins(true);
          requestRender();
        } catch (rebuildErr) {
          failViewport('rebuildScene() / buildArchitecturalScene()', rebuildErr);
        }
      };

      const applyElectricalVisibility = (visibility: ElectricalVisibilityState) => {
        if (disposed || contextLost) return;
        applyElectricalVisibilityToScene(engineRef.current?.built, visibility);
        syncProjectedPins(true);
        requestRender();
      };

      createdControls.addEventListener('start', () => {
        transitionActive = false;
      });
      createdControls.addEventListener('change', () => {
        requestRender();
      });

      // Pointer interaction: Raycast click selection, Ctrl+Click duplicate, free 3D drag, placement & FPS look
      const raycaster = new THREE.Raycaster();
      let pointerDownPos = { x: 0, y: 0 };
      let rightDownPos: { x: number; y: number } | null = null;
      let active3DDrag: {
        kind: 'point' | 'furniture' | 'wireWaypoint';
        id: string;
        floorNum: number;
        wpIndex?: number;
        origZ?: number;
        startX: number;
        startY: number;
        moved: boolean;
        snapshotRecorded: boolean;
        lastMoveTs: number;
      } | null = null;

      const projectClientToFloorMeters = (
        clientX: number,
        clientY: number,
        floorNum: number,
        elevationOffsetM = 0
      ) => {
        const rect = createdRenderer.domElement.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return null;
        _rayMouse.x = ((clientX - rect.left) / rect.width) * 2 - 1;
        _rayMouse.y = -((clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(_rayMouse, activeCamera);
        const { lengthM, widthM } = siteToMeters(projectRef.current.site);
        const floorBaseY = getFloorElevationM(projectRef.current, floorNum) + elevationOffsetM;
        _groundPlane.constant = -(floorBaseY * sceneScale);
        if (!raycaster.ray.intersectPlane(_groundPlane, _planeHit)) return null;
        let px = THREE.MathUtils.clamp(_planeHit.x / sceneScale + lengthM / 2, 0.15, lengthM - 0.15);
        let py = THREE.MathUtils.clamp(_planeHit.z / sceneScale + widthM / 2, 0.15, widthM - 0.15);

        const isolatedRoom = isolatedRoomIdRef.current
          ? projectRef.current.rooms.find((r) => r.id === isolatedRoomIdRef.current) ?? null
          : null;
        if (isolatedRoom && getItemFloor(isolatedRoom) === floorNum) {
          const pad = 0.12;
          px = THREE.MathUtils.clamp(
            px,
            isolatedRoom.x + pad,
            isolatedRoom.x + Math.max(pad * 2, isolatedRoom.width - pad)
          );
          py = THREE.MathUtils.clamp(
            py,
            isolatedRoom.y + pad,
            isolatedRoom.y + Math.max(pad * 2, isolatedRoom.height - pad)
          );
          return {
            x: Math.round(px * 20) / 20,
            y: Math.round(py * 20) / 20,
            roomId: isolatedRoom.id,
          };
        }

        const floorRooms = projectRef.current.rooms.filter((r) => getItemFloor(r) === floorNum);
        const room = findRoomAtPoint(floorRooms, px, py) ?? floorRooms[0];
        return {
          x: Math.round(px * 20) / 20,
          y: Math.round(py * 20) / 20,
          roomId: room?.id ?? '',
        };
      };

      const dropElectricalAtClient = (
        itemType: ElectricalItemType,
        clientX: number,
        clientY: number,
        libraryItemId?: string
      ) => {
        if (previewOnly || !onPlaceRef.current) return;
        const isolatedRoom = isolatedRoomIdRef.current
          ? projectRef.current.rooms.find((r) => r.id === isolatedRoomIdRef.current) ?? null
          : null;
        const targetFloor = isolatedRoom ? getItemFloor(isolatedRoom) : activeFloorRef.current;
        const target = projectClientToFloorMeters(clientX, clientY, targetFloor);
        if (!target) return;
        onPlaceRef.current(itemType, target.x, target.y, target.roomId, libraryItemId);
      };

      const dropFurnitureAtClient = (kind: FurnitureKind, clientX: number, clientY: number) => {
        if (previewOnly || !onPlaceFurnitureRef.current) return;
        const isolatedRoom = isolatedRoomIdRef.current
          ? projectRef.current.rooms.find((r) => r.id === isolatedRoomIdRef.current) ?? null
          : null;
        const targetFloor = isolatedRoom ? getItemFloor(isolatedRoom) : activeFloorRef.current;
        const target = projectClientToFloorMeters(clientX, clientY, targetFloor);
        if (!target) return;
        onPlaceFurnitureRef.current(kind, target.x, target.y, target.roomId);
      };

      const beginDragFromPin = (pointId: string, floorNum: number, clientX: number, clientY: number) => {
        if (previewOnly || cameraModeRef.current === 'fps') return;
        active3DDrag = {
          kind: 'point',
          id: pointId,
          floorNum,
          startX: clientX,
          startY: clientY,
          moved: false,
          snapshotRecorded: false,
          lastMoveTs: 0,
        };
        createdControls.enabled = false;
      };

      onPointerDown = (e: PointerEvent) => {
        pointerDownPos = { x: e.clientX, y: e.clientY };
        if (e.button === 2) {
          rightDownPos = { x: e.clientX, y: e.clientY };
          return;
        }
        if (cameraModeRef.current === 'fps' && !previewOnly) {
          if (e.button === 0) {
            if (document.pointerLockElement !== createdRenderer.domElement) {
              requestFpsPointerLock();
              isFpsDragging = true;
              lastPointerX = e.clientX;
              lastPointerY = e.clientY;
            }
          }
          return;
        }

        if (previewOnly || e.button !== 0 || pendingPlaceRef.current || pendingPlaceFurnitureRef.current) {
          return;
        }

        const rect = createdRenderer.domElement.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        _rayMouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        _rayMouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(_rayMouse, activeCamera);

        const clickables = engineRef.current?.built?.clickables ?? [];
        const hits = raycaster
          .intersectObjects(clickables, true)
          .filter((h) => isObjectVisibleInScene(h.object));
        if (hits.length === 0) return;

        // Priority 1: Draggable 3D wire waypoint control handle (normal drag = X/Y, Shift+drag = Z height)
        const wpHit = hits.find((h) => h.object.userData?.wireWaypoint);
        if (wpHit && onUpdateWireWaypointRef.current) {
          const wpMeta = wpHit.object.userData.wireWaypoint as {
            wireId: string;
            index: number;
            floor: number;
            baseY: number;
          };
          const wire = (projectRef.current.wires ?? []).find((w) => w.id === wpMeta.wireId);
          const { ceilingM } = siteToMeters(projectRef.current.site);
          const defaultZ = Math.max(0.2, ceilingM - 0.14);
          const origZ = wire?.waypoints[wpMeta.index]?.z ?? defaultZ;
          e.stopPropagation();
          active3DDrag = {
            kind: 'wireWaypoint',
            id: wpMeta.wireId,
            floorNum: wpMeta.floor,
            wpIndex: wpMeta.index,
            origZ,
            startX: e.clientX,
            startY: e.clientY,
            moved: false,
            snapshotRecorded: false,
            lastMoveTs: 0,
          };
          createdControls.enabled = false;
          return;
        }

        const hitObj = hits[0].object;
        const pid = hitObj.userData?.pointId as string | undefined;
        const fid = hitObj.userData?.furnitureId as string | undefined;

        if ((e.ctrlKey || e.metaKey) && pid && onDuplicatePointRef.current) {
          e.stopPropagation();
          e.preventDefault();
          const dup = onDuplicatePointRef.current(pid);
          if (dup) {
            active3DDrag = {
              kind: 'point',
              id: dup.id,
              floorNum: getItemFloor(dup),
              startX: e.clientX,
              startY: e.clientY,
              moved: false,
              snapshotRecorded: true,
              lastMoveTs: 0,
            };
            createdControls.enabled = false;
          }
          return;
        }

        if ((e.ctrlKey || e.metaKey) && fid && onDuplicateFurnitureRef.current) {
          e.stopPropagation();
          e.preventDefault();
          const dup = onDuplicateFurnitureRef.current(fid);
          if (dup) {
            active3DDrag = {
              kind: 'furniture',
              id: dup.id,
              floorNum: getItemFloor(dup),
              origZ: getFurnitureEffectiveElevationZ(dup),
              startX: e.clientX,
              startY: e.clientY,
              moved: false,
              snapshotRecorded: true,
              lastMoveTs: 0,
            };
            createdControls.enabled = false;
          }
          return;
        }

        if (
          !e.ctrlKey &&
          !e.metaKey &&
          !e.shiftKey &&
          pid &&
          selectedIdsRef.current.has(pid) &&
          onMovePointRef.current
        ) {
          const pt = projectRef.current.points.find((p) => p.id === pid);
          if (pt) {
            e.stopPropagation();
            active3DDrag = {
              kind: 'point',
              id: pt.id,
              floorNum: getItemFloor(pt),
              startX: e.clientX,
              startY: e.clientY,
              moved: false,
              snapshotRecorded: false,
              lastMoveTs: 0,
            };
            createdControls.enabled = false;
          }
          return;
        }

        if (
          !e.ctrlKey &&
          !e.metaKey &&
          fid &&
          onMoveFurnitureRef.current &&
          (activeToolRef.current === 'select' || activeToolRef.current === 'move') &&
          (!e.shiftKey || selectedIdsRef.current.has(fid))
        ) {
          const fn = projectRef.current.furniture.find((f) => f.id === fid);
          if (fn) {
            if (!selectedIdsRef.current.has(fid) && !e.shiftKey) {
              onSelectEntityRef.current?.({ kind: 'furniture', id: fn.id }, false);
            }
            e.stopPropagation();
            active3DDrag = {
              kind: 'furniture',
              id: fn.id,
              floorNum: getItemFloor(fn),
              origZ: getFurnitureEffectiveElevationZ(fn),
              startX: e.clientX,
              startY: e.clientY,
              moved: false,
              snapshotRecorded: false,
              lastMoveTs: 0,
            };
            createdControls.enabled = false;
          }
        }
      };

      onPointerMove = (e: PointerEvent) => {
        if (active3DDrag) {
          const dist = Math.hypot(e.clientX - active3DDrag.startX, e.clientY - active3DDrag.startY);
          if (!active3DDrag.moved && dist < 5) return;
          if (!active3DDrag.snapshotRecorded) {
            active3DDrag.snapshotRecorded = true;
            onRecordHistorySnapshotRef.current?.();
          }
          active3DDrag.moved = true;
          const now = performance.now();
          if (now - active3DDrag.lastMoveTs < 28) return;
          active3DDrag.lastMoveTs = now;

          if (active3DDrag.kind === 'wireWaypoint' && active3DDrag.wpIndex !== undefined) {
            const { ceilingM } = siteToMeters(projectRef.current.site);
            const origZ = active3DDrag.origZ ?? Math.max(0.2, ceilingM - 0.14);
            if (e.shiftKey) {
              const deltaZ = -(e.clientY - active3DDrag.startY) * 0.012;
              const nextZ = Number(
                THREE.MathUtils.clamp(origZ + deltaZ, 0.1, Math.max(0.5, ceilingM - 0.04)).toFixed(2)
              );
              onUpdateWireWaypointRef.current?.(
                active3DDrag.id,
                active3DDrag.wpIndex,
                { z: nextZ },
                false
              );
            } else {
              const target = projectClientToFloorMeters(
                e.clientX,
                e.clientY,
                active3DDrag.floorNum,
                origZ
              );
              if (target) {
                onUpdateWireWaypointRef.current?.(
                  active3DDrag.id,
                  active3DDrag.wpIndex,
                  { x: target.x, y: target.y },
                  false
                );
              }
            }
            return;
          }

          if (active3DDrag.kind === 'furniture') {
            if (e.shiftKey && onUpdateFurnitureRef.current) {
              const { ceilingM } = siteToMeters(projectRef.current.site);
              const origZ = active3DDrag.origZ ?? 0;
              const deltaZ = -(e.clientY - active3DDrag.startY) * 0.01;
              const nextZ = Number(
                THREE.MathUtils.clamp(origZ + deltaZ, 0, Math.max(0.2, ceilingM - 0.15)).toFixed(2)
              );
              onUpdateFurnitureRef.current(active3DDrag.id, { elevationZ: nextZ }, false);
              return;
            }
            const target = projectClientToFloorMeters(
              e.clientX,
              e.clientY,
              active3DDrag.floorNum,
              active3DDrag.origZ ?? 0
            );
            if (!target) return;
            onMoveFurnitureRef.current?.(active3DDrag.id, target.x, target.y, target.roomId);
            return;
          }

          const target = projectClientToFloorMeters(e.clientX, e.clientY, active3DDrag.floorNum);
          if (!target) return;
          onMovePointRef.current?.(active3DDrag.id, target.x, target.y, target.roomId);
          return;
        }

        if (
          isFpsDragging &&
          cameraModeRef.current === 'fps' &&
          !previewOnly &&
          document.pointerLockElement !== createdRenderer.domElement
        ) {
          const dx = e.clientX - lastPointerX;
          const dy = e.clientY - lastPointerY;
          lastPointerX = e.clientX;
          lastPointerY = e.clientY;
          fpsYaw -= dx * 0.004;
          fpsPitch = THREE.MathUtils.clamp(
            fpsPitch - dy * 0.003,
            -Math.PI / 2 + 0.08,
            Math.PI / 2 - 0.08
          );
          requestRender();
        }
      };

      onWindowPointerUp = () => {
        if (active3DDrag) {
          active3DDrag = null;
          if (cameraModeRef.current !== 'fps') {
            createdControls.enabled = true;
          }
        }
        isFpsDragging = false;
      };

      onPointerUp = (e: PointerEvent) => {
        isFpsDragging = false;
        if (active3DDrag) {
          active3DDrag = null;
          if (cameraModeRef.current !== 'fps') {
            createdControls.enabled = true;
          }
          return;
        }
        if (previewOnly) return;
        const moveDist = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);
        if (moveDist > 6) return;

        const rect = createdRenderer.domElement.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        _rayMouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        _rayMouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(_rayMouse, activeCamera);

        if (pendingPlaceRef.current && onPlaceRef.current) {
          const isolatedRoom = isolatedRoomIdRef.current
            ? projectRef.current.rooms.find((r) => r.id === isolatedRoomIdRef.current) ?? null
            : null;
          const targetFloor = isolatedRoom ? getItemFloor(isolatedRoom) : activeFloorRef.current;
          const target = projectClientToFloorMeters(e.clientX, e.clientY, targetFloor);
          if (target) {
            onPlaceRef.current(pendingPlaceRef.current, target.x, target.y, target.roomId);
          }
          return;
        }

        if (pendingPlaceFurnitureRef.current && onPlaceFurnitureRef.current) {
          const isolatedRoom = isolatedRoomIdRef.current
            ? projectRef.current.rooms.find((r) => r.id === isolatedRoomIdRef.current) ?? null
            : null;
          const targetFloor = isolatedRoom ? getItemFloor(isolatedRoom) : activeFloorRef.current;
          const target = projectClientToFloorMeters(e.clientX, e.clientY, targetFloor);
          if (target) {
            onPlaceFurnitureRef.current(
              pendingPlaceFurnitureRef.current,
              target.x,
              target.y,
              target.roomId
            );
          }
          return;
        }

        const clickables = engineRef.current?.built?.clickables ?? [];
        const hits = raycaster
          .intersectObjects(clickables, true)
          .filter((h) => isObjectVisibleInScene(h.object));
        if (hits.length > 0) {
          // If Hide/Cutaway Wall tool is active, clicking any wall toggles its visibility immediately
          if (activeToolRef.current === 'hide-wall') {
            const wallHit = hits.find((h) => h.object.userData?.wallId);
            if (wallHit && onToggleHideWallRef.current) {
              const wId = wallHit.object.userData.wallId as string;
              const wFloor =
                (wallHit.object.userData.wallFloor as number | undefined) ?? activeFloorRef.current;
              onToggleHideWallRef.current(wFloor, wId);
              return;
            }
          }

          const pid = hits.find((h) => h.object.userData?.pointId)?.object.userData?.pointId as
            | string
            | undefined;
          const wpMeta = hits.find((h) => h.object.userData?.wireWaypoint)?.object.userData
            ?.wireWaypoint as { wireId: string } | undefined;
          const wid = hits.find((h) => h.object.userData?.wireId)?.object.userData?.wireId as
            | string
            | undefined;
          const fid = hits.find((h) => h.object.userData?.furnitureId)?.object.userData
            ?.furnitureId as string | undefined;
          const sid = hits.find((h) => h.object.userData?.staircaseId)?.object.userData
            ?.staircaseId as string | undefined;
          const wallHit = hits.find((h) => h.object.userData?.wallId);
          const roomId = hits.find((h) => h.object.userData?.roomId)?.object.userData?.roomId as
            | string
            | undefined;

          if (pid) {
            if (onSelectEntityRef.current) {
              onSelectEntityRef.current({ kind: 'point', id: pid }, e.shiftKey);
            } else {
              onSelectRef.current?.(pid, e.shiftKey);
            }
            return;
          }
          if (wpMeta && onSelectEntityRef.current) {
            onSelectEntityRef.current({ kind: 'wire', id: wpMeta.wireId }, e.shiftKey);
            return;
          }
          if (wid && onSelectEntityRef.current) {
            onSelectEntityRef.current({ kind: 'wire', id: wid }, e.shiftKey);
            return;
          }
          if (fid && onSelectEntityRef.current) {
            onSelectEntityRef.current({ kind: 'furniture', id: fid }, e.shiftKey);
            return;
          }
          if (sid && onSelectEntityRef.current) {
            onSelectEntityRef.current({ kind: 'staircase', id: sid }, e.shiftKey);
            return;
          }
          if (wallHit && onSelectEntityRef.current) {
            const wId = wallHit.object.userData.wallId as string;
            onSelectEntityRef.current({ kind: 'wall', id: wId }, e.shiftKey);
            return;
          }
          if (roomId && onSelectEntityRef.current) {
            onSelectEntityRef.current({ kind: 'room', id: roomId }, e.shiftKey);
            return;
          }
        } else if (!e.shiftKey && onSelectEntityRef.current) {
          onSelectEntityRef.current(null);
        }
      };

      onDoubleClick = (e: MouseEvent) => {
        if (previewOnly || cameraModeRef.current === 'fps' || !onEnterRoomViewRef.current) return;
        const rect = createdRenderer.domElement.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        _rayMouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        _rayMouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(_rayMouse, activeCamera);
        const clickables = engineRef.current?.built?.clickables ?? [];
        const hits = raycaster
          .intersectObjects(clickables, true)
          .filter((h) => isObjectVisibleInScene(h.object));
        const roomHit = hits.find((h) => h.object.userData?.roomId);
        if (roomHit) {
          const rid = roomHit.object.userData.roomId as string;
          onEnterRoomViewRef.current(rid);
        }
      };

      onContextMenu = (e: MouseEvent) => {
        if (previewOnly) return;
        e.preventDefault();
        e.stopPropagation();
        const moveDist = rightDownPos
          ? Math.hypot(e.clientX - rightDownPos.x, e.clientY - rightDownPos.y)
          : 0;
        rightDownPos = null;
        if (moveDist < 6) {
          onCanvasContextMenuRef.current?.({ x: e.clientX, y: e.clientY });
        }
      };

      onKeyDown = (e: KeyboardEvent) => {
        if (cameraModeRef.current !== 'fps' || previewOnly) return;
        if (isEditableEventTarget(e.target)) return;
        const dir = resolve3DWalkDirection(e) ?? resolve3DWalkDirectionFromCode(e.code);
        if (dir) {
          e.preventDefault();
          walkKeys[dir] = true;
          requestRender();
        }
      };

      onKeyUp = (e: KeyboardEvent) => {
        const dir = resolve3DWalkDirectionFromCode(e.code);
        if (dir) {
          walkKeys[dir] = false;
        }
      };

      onDocumentMouseMove = (e: MouseEvent) => {
        if (cameraModeRef.current !== 'fps' || previewOnly) return;
        if (document.pointerLockElement !== createdRenderer.domElement) return;
        const dx = e.movementX || 0;
        const dy = e.movementY || 0;
        if (Math.abs(dx) > 300 || Math.abs(dy) > 300) return;
        transitionActive = false;
        const sensitivity = 0.0022;
        fpsYaw -= dx * sensitivity;
        fpsPitch = THREE.MathUtils.clamp(
          fpsPitch - dy * sensitivity,
          -Math.PI / 2 + 0.08,
          Math.PI / 2 - 0.08
        );
        requestRender();
      };

      onPointerLockChange = () => {
        const locked = document.pointerLockElement === createdRenderer.domElement;
        setIsPointerLocked(locked);
        if (locked) {
          wasPointerLocked = true;
          suppressNextUnlockExit = false;
          isFpsDragging = false;
          clearWalkKeys();
          requestRender();
        } else {
          const shouldExit = wasPointerLocked && !suppressNextUnlockExit;
          wasPointerLocked = false;
          suppressNextUnlockExit = false;
          clearWalkKeys();
          if (shouldExit && cameraModeRef.current === 'fps') {
            onExitFpsModeRef.current?.();
          }
        }
      };

      onWindowBlur = () => {
        clearWalkKeys();
        isFpsDragging = false;
      };

      // WebGL context loss & automatic recovery handlers
      onContextLost = (e: Event) => {
        e.preventDefault();
        contextLost = true;
        failViewport(
          'WebGL context lost',
          new Error('The browser GPU context was lost. Showing 2D fallback until context recovers or 3D is retried.'),
          true
        );
      };

      onContextRestored = () => {
        if (disposed) return;
        try {
          contextLost = false;
          if (envRenderTarget) {
            envRenderTarget.dispose();
            envRenderTarget = null;
          }
          envRenderTarget = createEnvironmentMap(createdRenderer, createdScene);
          createdTextures.wood.needsUpdate = true;
          createdTextures.tile.needsUpdate = true;
          createdTextures.terrazzo.needsUpdate = true;
          createdTextures.stone.needsUpdate = true;
          setViewportFailure(null);
          rebuildScene();
          if (!disposed) {
            createdRenderer.render(createdScene, activeCamera);
            if (!isSoftwareGl) {
              if (spinTimer) {
                clearInterval(spinTimer);
                spinTimer = 0;
              }
              spinTimer = window.setInterval(() => {
                if (!disposed && !contextLost && !document.hidden) requestRender();
              }, 33);
            }
          }
        } catch (restoreErr) {
          failViewport('WebGL context restore', restoreErr);
        }
      };

      createdRenderer.domElement.addEventListener('webglcontextlost', onContextLost);
      createdRenderer.domElement.addEventListener('webglcontextrestored', onContextRestored);
      contextListenersAttached = true;

      // Capture phase so Ctrl+Click duplicate / selected-item drag takes priority over OrbitControls
      createdRenderer.domElement.addEventListener('pointerdown', onPointerDown, true);
      createdRenderer.domElement.addEventListener('contextmenu', onContextMenu);
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onWindowPointerUp);
      createdRenderer.domElement.addEventListener('pointerup', onPointerUp);
      createdRenderer.domElement.addEventListener('dblclick', onDoubleClick);
      window.addEventListener('keydown', onKeyDown);
      window.addEventListener('keyup', onKeyUp);
      window.addEventListener('blur', onWindowBlur);
      document.addEventListener('mousemove', onDocumentMouseMove);
      document.addEventListener('pointerlockchange', onPointerLockChange);
      listenersAttached = true;

      // ResizeObserver with zero-size & redundant-resize guards
      const syncRendererSize = (rawW: number, rawH: number) => {
        if (disposed || contextLost) return;
        if (!Number.isFinite(rawW) || !Number.isFinite(rawH) || rawW < 2 || rawH < 2) return;
        const w = Math.max(100, Math.floor(rawW));
        const h = Math.max(100, Math.floor(rawH));
        if (w === lastViewportW && h === lastViewportH) return;
        lastViewportW = w;
        lastViewportH = h;
        createdCamera.aspect = w / h;
        createdCamera.updateProjectionMatrix();
        updateOrthoFrustum(w, h);
        createdRenderer.setSize(w, h, false);
        requestRender();
      };

      if (typeof ResizeObserver !== 'undefined') {
        resizeObserver = new ResizeObserver((entries) => {
          for (const entry of entries) {
            syncRendererSize(entry.contentRect.width, entry.contentRect.height);
          }
        });
        resizeObserver.observe(container);
      } else {
        onWindowResize = () => {
          syncRendererSize(container.clientWidth, container.clientHeight);
        };
        window.addEventListener('resize', onWindowResize);
        windowResizeAttached = true;
      }

      initialSizeRaf = requestAnimationFrame(() => {
        initialSizeRaf = 0;
        if (!disposed && !contextLost && container.clientWidth >= 2 && container.clientHeight >= 2) {
          syncRendererSize(container.clientWidth, container.clientHeight);
        }
      });

      engineRef.current = {
        scene: createdScene,
        camera: createdCamera,
        orthoCamera: createdOrthoCamera,
        getActiveCamera: () => activeCamera,
        renderer: createdRenderer,
        controls: createdControls,
        textures: createdTextures,
        built: null,
        keyLight,
        hemiLight,
        rimLight,
        eveningFill,
        isSoftwareGl,
        requestRender,
        transitionCamera,
        applySavedCameraView,
        captureCurrentCameraView,
        focusOnTarget,
        rebuildScene,
        applyElectricalVisibility,
        requestFpsPointerLock,
        exitFpsPointerLock,
        beginDragFromPin,
        dropElectricalAtClient,
        dropFurnitureAtClient,
      };
      onCameraCaptureReadyRef.current?.(captureCurrentCameraView);
      onRegisterFpsPointerLockRef.current?.(requestFpsPointerLock);

      // 6. Initial architectural scene construction
      currentStage = 'rebuildScene() / buildArchitecturalScene()';
      rebuildScene();
      if (disposed) return;

      // 7. Immediate camera framing onto actual built building geometry
      currentStage = 'Initial camera framing';
      transitionCamera(cameraModeRef.current, zoom, true, cameraPresetRef.current);

      // 8. Pre-warm shaders on GPU (protected)
      if (!isSoftwareGl) {
        currentStage = 'renderer.compile(scene, camera)';
        createdRenderer.compile(createdScene, activeCamera);
      }

      // 9. Verify synchronous initial scene render before declaring 3D ready
      currentStage = 'initial renderer.render(scene, camera)';
      const postInitGl = createdRenderer.getContext();
      if (!postInitGl || postInitGl.isContextLost()) {
        throw new Error('WebGL context was lost before initial frame render.');
      }
      createdRenderer.render(createdScene, activeCamera);
      syncProjectedPins();

      // Gentle continuous fan & sky animation on GPU when interactive and tab visible
      if (!isSoftwareGl) {
        if (spinTimer) {
          clearInterval(spinTimer);
          spinTimer = 0;
        }
        spinTimer = window.setInterval(() => {
          if (!disposed && !contextLost && !document.hidden) requestRender();
        }, 33);
      }
    } catch (initErr) {
      failViewport(currentStage, initErr);
      return;
    }

    return () => {
      disposeAllResources();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initAttempt]);

  // Rebuild 3D geometry whenever project, selection, highlights, lighting, floor, or cutaway mode changes
  useEffect(() => {
    if (skipFirstRebuildRef.current) {
      skipFirstRebuildRef.current = false;
      return;
    }
    engineRef.current?.rebuildScene();
  }, [
    project,
    selectedPointId,
    selectedIds,
    highlightedIds,
    activeHighlightId,
    lightingMode,
    cameraMode,
    activeFloor,
    floorViewMode,
    isolatedRoomId,
  ]);

  // Smoothly update camera when cameraMode, cameraPreset, zoom, site dimensions, floors count, active floor view, or isolated room changes
  useEffect(() => {
    if (skipFirstCameraRef.current) {
      skipFirstCameraRef.current = false;
      return;
    }
    engineRef.current?.transitionCamera(cameraMode, zoom, false, cameraPreset);
  }, [
    cameraMode,
    cameraPreset,
    zoom,
    project.id,
    project.site.floors,
    project.site.length,
    project.site.width,
    project.floorConfigs,
    activeFloor,
    floorViewMode,
    isolatedRoomId,
  ]);

  // Apply user-selected saved camera angle
  useEffect(() => {
    if (!savedCameraView) return;
    engineRef.current?.applySavedCameraView(savedCameraView);
  }, [savedCameraView]);

  // Smoothly frame camera onto searched/navigated component from Find Component (Ctrl+F)
  useEffect(() => {
    if (!focusTarget) return;
    engineRef.current?.focusOnTarget(focusTarget);
  }, [focusTarget]);

  // Apply group-based electrical visibility instantaneously without rebuilding the 3D scene
  useEffect(() => {
    engineRef.current?.applyElectricalVisibility(electricalVisibility);
  }, [electricalVisibility]);

  const handleToggleMasterVisibility = () => {
    setElectricalVisibility((prev) => toggleMasterElectricalVisibility(prev));
  };

  const handleToggleGroupVisibility = (group: ElectricalVisibilityToggleGroup) => {
    setElectricalVisibility((prev) => toggleElectricalVisibilityGroup(prev, group));
  };

  const handle3DDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (previewOnly) return;
    if (
      e.dataTransfer.types.includes('application/x-bluespace-electrical') ||
      e.dataTransfer.types.includes('application/x-bluespace-library-item') ||
      e.dataTransfer.types.includes(FURNITURE_DRAG_MIME)
    ) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    }
  };

  const handle3DDrop = (e: React.DragEvent<HTMLDivElement>) => {
    if (previewOnly) return;
    const furnitureKind = e.dataTransfer.getData(FURNITURE_DRAG_MIME) as FurnitureKind | '';
    if (furnitureKind) {
      e.preventDefault();
      engineRef.current?.dropFurnitureAtClient(furnitureKind, e.clientX, e.clientY);
      return;
    }
    const libraryItemId =
      e.dataTransfer.getData('application/x-bluespace-library-item') || undefined;
    const itemType = e.dataTransfer.getData('application/x-bluespace-electrical') as
      | ElectricalItemType
      | '';
    if (!itemType) return;
    e.preventDefault();
    engineRef.current?.dropElectricalAtClient(itemType, e.clientX, e.clientY, libraryItemId);
  };

  return (
    <div
      onDragOver={handle3DDragOver}
      onDrop={handle3DDrop}
      className="relative w-full h-full flex-1 min-h-0 overflow-hidden bg-surface"
    >
      {/* Dedicated empty mount node for WebGL canvas (kept mounted for context recovery & clean Retry 3D) */}
      <div
        ref={mountRef}
        className={`absolute inset-0 w-full h-full ${
          viewportFailure ? 'pointer-events-none opacity-0' : ''
        } ${pendingPlaceItem || pendingPlaceFurniture || activeTool === 'hide-wall' ? 'cursor-crosshair' : 'cursor-grab active:cursor-grabbing'}`}
      />

      {/* Safe 2D Fallback + Diagnostic Banner when 3D initialization or rendering fails */}
      {viewportFailure && (
        <div className="absolute inset-0 z-30 flex flex-col bg-surface">
          {!previewOnly && (
            <div
              role="alert"
              className="shrink-0 flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-surface-container-high border-b border-outline text-on-surface"
            >
              <div className="flex items-center gap-2 min-w-0">
                <span className="material-symbols-outlined text-secondary text-[18px] shrink-0" aria-hidden="true">
                  warning
                </span>
                <div className="min-w-0">
                  <div className="font-label text-label-sm uppercase tracking-wider text-secondary">
                    3D Viewport Fallback — Failed at {viewportFailure.stage}
                  </div>
                  <p className="font-mono text-mono-sm text-on-surface-variant truncate">
                    {viewportFailure.message}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setInitAttempt((n) => n + 1)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-sm bg-primary text-on-primary font-label text-label-sm uppercase cursor-pointer hover:opacity-90"
                >
                  <span className="material-symbols-outlined text-[14px]" aria-hidden="true">
                    refresh
                  </span>
                  <span>Retry 3D</span>
                </button>
                {onSwitchTo2D && (
                  <button
                    type="button"
                    onClick={onSwitchTo2D}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-sm bg-surface-container border border-outline text-on-surface font-label text-label-sm uppercase cursor-pointer hover:border-primary hover:text-primary"
                  >
                    <span className="material-symbols-outlined text-[14px]" aria-hidden="true">
                      grid_on
                    </span>
                    <span>Switch to 2D</span>
                  </button>
                )}
              </div>
            </div>
          )}
          <div className="relative flex-1 min-h-0 w-full">
            <FloorPlan2D
              project={project}
              activeFloor={activeFloor}
              selectedPointId={selectedPointId}
              selectedEntities={selectedEntities}
              previewOnly={previewOnly}
              onSelectEntity={onSelectEntity}
              onSelectPoint={onSelectPoint}
            />
          </div>
        </div>
      )}

      {/* Interactive 3D-projected pin markers (solid dark slate/blue surfaces, zero backdrop-blur) */}
      {showPins && !previewOnly && !viewportFailure && (
        <div className="pointer-events-none absolute inset-0 overflow-hidden">
          {pins.map((pin) =>
            pin.visible ? (
              <button
                key={pin.id}
                type="button"
                title="Click to select · Drag to move · Ctrl + Click to duplicate"
                onPointerDown={(e) => {
                  if (e.button !== 0) return;
                  e.stopPropagation();
                  if (e.ctrlKey || e.metaKey) {
                    e.preventDefault();
                    const dup = onDuplicatePoint?.(pin.id);
                    if (dup) {
                      engineRef.current?.beginDragFromPin(
                        dup.id,
                        getItemFloor(dup),
                        e.clientX,
                        e.clientY
                      );
                    }
                    return;
                  }
                  if (onSelectEntity) {
                    onSelectEntity({ kind: 'point', id: pin.id }, e.shiftKey);
                  } else {
                    onSelectPoint?.(pin.id, e.shiftKey);
                  }
                  if (!e.shiftKey) {
                    const pt = project.points.find((p) => p.id === pin.id);
                    if (pt) {
                      engineRef.current?.beginDragFromPin(
                        pt.id,
                        getItemFloor(pt),
                        e.clientX,
                        e.clientY
                      );
                    }
                  }
                }}
                onClick={(e) => {
                  e.stopPropagation();
                }}
                style={{
                  transform: `translate(${pin.x}px, ${pin.y}px) translate(-50%, -100%)`,
                }}
                className={`pointer-events-auto absolute top-0 left-0 inline-flex items-center gap-gutter-xs px-gutter-sm py-gutter-xs rounded-full font-mono text-mono-sm cursor-pointer transition-colors duration-state-change whitespace-nowrap select-none ${
                  pin.isActiveHighlight
                    ? 'bg-secondary text-on-secondary border-2 border-studio-white z-30 shadow-lg'
                    : pin.isSelected
                      ? 'bg-primary text-on-primary border-2 border-studio-white z-20'
                      : pin.isHighlighted
                        ? 'bg-surface-container text-secondary border-2 border-secondary z-20'
                        : pin.isHighPower
                          ? 'bg-surface-container text-secondary border border-secondary hover:bg-secondary hover:text-on-secondary z-10'
                          : 'bg-surface-container text-primary border border-primary hover:bg-primary hover:text-on-primary z-10'
                }`}
              >
                <span className="material-symbols-outlined text-[14px]" aria-hidden="true">
                  {pin.icon}
                </span>
                <span>{pin.code}</span>
              </button>
            ) : null
          )}
        </div>
      )}

      {/* Group-Based Electrical Visibility Control Panel (instant overlay toggles, zero scene reload) */}
      {!previewOnly && !viewportFailure && !(cameraMode === 'fps' && isPointerLocked) && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.stopPropagation()}
          className="absolute top-3 left-3 z-20 select-none"
        >
          {visibilityPanelOpen ? (
            <div className="w-[244px] bg-surface-container border border-outline rounded-md shadow-xl overflow-hidden">
              <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-outline-variant bg-surface-container-high">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span
                    className="material-symbols-outlined text-primary text-[16px] shrink-0"
                    aria-hidden="true"
                  >
                    bolt
                  </span>
                  <span className="font-label text-label-sm uppercase tracking-wider text-on-surface truncate">
                    Electrical Visibility
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setVisibilityPanelOpen(false)}
                  aria-label="Collapse Electrical Visibility panel"
                  title="Collapse"
                  className="inline-flex items-center justify-center w-6 h-6 rounded-sm text-on-surface-variant hover:text-on-surface hover:bg-surface-container cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
                    expand_less
                  </span>
                </button>
              </div>

              <div className="p-2 flex flex-col gap-1">
                {/* Electrical Wiring — Top & Always ON */}
                <div
                  role="switch"
                  aria-checked={true}
                  aria-disabled={true}
                  title="Electrical Wiring is always ON in 3D view"
                  className="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-sm bg-surface-container-high border border-primary/40 text-left select-none"
                >
                  <span className="inline-flex items-center gap-2 min-w-0">
                    <span
                      className="material-symbols-outlined text-[16px] shrink-0 text-primary"
                      aria-hidden="true"
                    >
                      cable
                    </span>
                    <span className="font-label text-label-sm text-on-surface truncate">
                      Electrical Wiring
                    </span>
                  </span>
                  <span className="shrink-0 inline-flex items-center w-9 h-5 rounded-full p-0.5 bg-primary justify-end">
                    <span className="w-4 h-4 rounded-full bg-studio-white shadow-sm" />
                  </span>
                </div>

                <div className="my-0.5 border-t border-outline-variant" />

                {/* Master Toggle for Electrical Symbols */}
                <button
                  type="button"
                  role="switch"
                  aria-checked={electricalVisibility.all}
                  onClick={handleToggleMasterVisibility}
                  className="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-sm bg-surface-container-high border border-outline-variant hover:border-primary text-left cursor-pointer transition-colors"
                >
                  <span className="inline-flex items-center gap-2 min-w-0">
                    <span
                      className={`material-symbols-outlined text-[16px] shrink-0 ${
                        electricalVisibility.all ? 'text-primary' : 'text-on-surface-variant'
                      }`}
                      aria-hidden="true"
                    >
                      visibility
                    </span>
                    <span className="font-label text-label-sm text-on-surface truncate">
                      All Electrical Symbols
                    </span>
                  </span>
                  <span
                    className={`shrink-0 inline-flex items-center w-9 h-5 rounded-full p-0.5 transition-colors ${
                      electricalVisibility.all ? 'bg-primary justify-end' : 'bg-outline justify-start'
                    }`}
                  >
                    <span className="w-4 h-4 rounded-full bg-studio-white shadow-sm" />
                  </span>
                </button>

                <div className="my-0.5 border-t border-outline-variant" />

                {(
                  [
                    { key: 'fans', label: 'Fan Symbols', icon: 'mode_fan' },
                    { key: 'acs', label: 'AC Symbols', icon: 'ac_unit' },
                    { key: 'switchboards', label: 'Switchboard Symbols', icon: 'switches' },
                    { key: 'panels', label: 'Panel Symbols', icon: 'crop_square' },
                    { key: 'sockets', label: 'Socket Symbols', icon: 'power' },
                    { key: 'geysers', label: 'Geyser Symbols', icon: 'water_heater' },
                    { key: 'other', label: 'Other Electrical Symbols', icon: 'lightbulb' },
                  ] as const
                ).map((item) => {
                  const groupOn = electricalVisibility[item.key];
                  const masterOn = electricalVisibility.all;
                  const effectivelyVisible = masterOn && groupOn;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      role="switch"
                      aria-checked={effectivelyVisible}
                      title={`Toggle ${item.label} overlay`}
                      onClick={() => handleToggleGroupVisibility(item.key)}
                      className="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-sm hover:bg-surface-container-high text-left cursor-pointer transition-colors"
                    >
                      <span className="inline-flex items-center gap-2 min-w-0">
                        <span
                          className={`material-symbols-outlined text-[16px] shrink-0 ${
                            effectivelyVisible ? 'text-primary' : 'text-on-surface-variant'
                          }`}
                          aria-hidden="true"
                        >
                          {item.icon}
                        </span>
                        <span
                          className={`font-body text-body-sm truncate ${
                            effectivelyVisible ? 'text-on-surface' : 'text-on-surface-variant'
                          }`}
                        >
                          {item.label}
                        </span>
                      </span>
                      <span
                        className={`shrink-0 inline-flex items-center w-8 h-4 rounded-full p-0.5 transition-colors ${
                          effectivelyVisible
                            ? 'bg-primary justify-end'
                            : 'bg-outline justify-start'
                        }`}
                      >
                        <span className="w-3 h-3 rounded-full bg-studio-white shadow-sm" />
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setVisibilityPanelOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-surface-container border border-outline text-on-surface hover:border-primary font-label text-label-sm uppercase tracking-wider shadow-lg cursor-pointer"
            >
              <span className="material-symbols-outlined text-primary text-[16px]" aria-hidden="true">
                bolt
              </span>
              <span>Electrical Visibility</span>
              <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
                expand_more
              </span>
            </button>
          )}
        </div>
      )}

      {/* Compact First-Person Navigation HUD strip */}
      {!previewOnly && !viewportFailure && cameraMode === 'fps' && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          className="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 z-20 px-3 py-1.5 rounded-md bg-surface-container border border-primary text-on-surface font-mono text-[11px] shadow-xl flex items-center gap-2 whitespace-nowrap select-none"
        >
          <span className="material-symbols-outlined text-primary text-[15px]" aria-hidden="true">
            directions_walk
          </span>
          {isPointerLocked ? (
            <span>First-Person Active · Mouse Look · WASD Move · ESC Exit</span>
          ) : (
            <span>
              First-Person Mode · Click viewport to lock mouse · WASD Move · ESC Exit
            </span>
          )}
        </div>
      )}

      {/* Compact Click-to-Place Furniture Banner */}
      {!previewOnly && !viewportFailure && pendingPlaceFurniture && cameraMode !== 'fps' && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          className="absolute top-3 left-1/2 -translate-x-1/2 z-20 px-3 py-1.5 rounded-md bg-surface-container border border-primary text-on-surface font-mono text-[11px] shadow-xl flex items-center gap-2 whitespace-nowrap select-none"
        >
          <span className="material-symbols-outlined text-primary text-[15px]" aria-hidden="true">
            chair
          </span>
          <span>
            Click anywhere in 3D to place{' '}
            <strong className="text-primary">
              {FURNITURE_MAP[pendingPlaceFurniture]?.label ?? pendingPlaceFurniture}
            </strong>
          </span>
          {onCancelPendingPlaceFurniture && (
            <button
              type="button"
              onClick={onCancelPendingPlaceFurniture}
              className="px-2 py-0.5 rounded-sm bg-surface-container-high border border-outline text-on-surface hover:border-error hover:text-error font-label text-[10px] uppercase cursor-pointer"
            >
              Cancel
            </button>
          )}
        </div>
      )}

      {/* Compact Solid 3D Furniture & Appliance Transform Bar (zero backdrop-blur) */}
      {!previewOnly && !viewportFailure && singleSelectedFurniture && cameraMode !== 'fps' && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.stopPropagation()}
          className="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 max-w-[calc(100%-24px)] px-2.5 py-1.5 rounded-md bg-surface-container border border-outline shadow-xl flex flex-wrap items-center gap-1.5 select-none"
        >
          <div className="flex items-center gap-1.5 pr-2 border-r border-outline-variant">
            <span className="material-symbols-outlined text-primary text-[16px]" aria-hidden="true">
              {FURNITURE_MAP[singleSelectedFurniture.kind]?.icon ?? 'chair'}
            </span>
            <span className="font-label text-label-sm text-on-surface whitespace-nowrap">
              {singleSelectedFurniture.label?.trim() ||
                FURNITURE_MAP[singleSelectedFurniture.kind]?.label ||
                singleSelectedFurniture.kind}
            </span>
            <span className="font-mono text-[10px] text-on-surface-variant tabular-nums whitespace-nowrap">
              X:{singleSelectedFurniture.x.toFixed(2)} Y:{singleSelectedFurniture.y.toFixed(2)} Z:
              {getFurnitureEffectiveElevationZ(singleSelectedFurniture).toFixed(2)}m ·{' '}
              {singleSelectedFurniture.rotation}°
            </span>
          </div>

          {onRotateFurniture && (
            <div className="flex items-center gap-1">
              <button
                type="button"
                title="Rotate -15°"
                onClick={() => onRotateFurniture(singleSelectedFurniture.id, -15)}
                className="px-1.5 py-1 rounded-sm bg-surface-container-high border border-outline text-on-surface hover:border-primary hover:text-primary font-mono text-[10px] cursor-pointer"
              >
                -15°
              </button>
              <button
                type="button"
                title="Rotate +15°"
                onClick={() => onRotateFurniture(singleSelectedFurniture.id, 15)}
                className="px-1.5 py-1 rounded-sm bg-surface-container-high border border-outline text-on-surface hover:border-primary hover:text-primary font-mono text-[10px] cursor-pointer"
              >
                +15°
              </button>
              <button
                type="button"
                title="Rotate +90°"
                onClick={() => onRotateFurniture(singleSelectedFurniture.id, 90)}
                className="inline-flex items-center gap-0.5 px-1.5 py-1 rounded-sm bg-surface-container-high border border-outline text-on-surface hover:border-primary hover:text-primary font-mono text-[10px] cursor-pointer"
              >
                <span className="material-symbols-outlined text-[13px]" aria-hidden="true">
                  rotate_right
                </span>
                <span>90°</span>
              </button>
            </div>
          )}

          {onUpdateFurniture && (
            <div className="flex items-center gap-1">
              <button
                type="button"
                title="Lower elevation Z by 0.1m"
                onClick={() => {
                  const curZ = getFurnitureEffectiveElevationZ(singleSelectedFurniture);
                  const nextZ = Number(Math.max(0, curZ - 0.1).toFixed(2));
                  onUpdateFurniture(singleSelectedFurniture.id, { elevationZ: nextZ }, true);
                }}
                className="px-1.5 py-1 rounded-sm bg-surface-container-high border border-outline text-on-surface hover:border-primary hover:text-primary font-mono text-[10px] cursor-pointer"
              >
                Z-
              </button>
              <button
                type="button"
                title="Raise elevation Z by 0.1m"
                onClick={() => {
                  const { ceilingM } = siteToMeters(project.site);
                  const curZ = getFurnitureEffectiveElevationZ(singleSelectedFurniture);
                  const nextZ = Number(
                    Math.min(Math.max(0.2, ceilingM - 0.15), curZ + 0.1).toFixed(2)
                  );
                  onUpdateFurniture(singleSelectedFurniture.id, { elevationZ: nextZ }, true);
                }}
                className="px-1.5 py-1 rounded-sm bg-surface-container-high border border-outline text-on-surface hover:border-primary hover:text-primary font-mono text-[10px] cursor-pointer"
              >
                Z+
              </button>
            </div>
          )}

          {onDuplicateFurniture && (
            <button
              type="button"
              title="Duplicate item"
              onClick={() => onDuplicateFurniture(singleSelectedFurniture.id)}
              className="inline-flex items-center gap-0.5 px-1.5 py-1 rounded-sm bg-surface-container-high border border-outline text-on-surface hover:border-primary hover:text-primary font-label text-[10px] cursor-pointer"
            >
              <span className="material-symbols-outlined text-[13px]" aria-hidden="true">
                control_point_duplicate
              </span>
              <span>Copy</span>
            </button>
          )}

          {onOpenPropertiesInspector && (
            <button
              type="button"
              title="Edit dimensions, XYZ, floor & finish"
              onClick={onOpenPropertiesInspector}
              className="inline-flex items-center gap-0.5 px-2 py-1 rounded-sm bg-primary/15 border border-primary/60 text-primary hover:bg-primary/25 font-label text-[10px] uppercase cursor-pointer"
            >
              <span className="material-symbols-outlined text-[13px]" aria-hidden="true">
                tune
              </span>
              <span>Dimensions &amp; XYZ</span>
            </button>
          )}

          {onDeleteFurniture && (
            <button
              type="button"
              title="Delete item"
              onClick={() => onDeleteFurniture(singleSelectedFurniture.id)}
              className="inline-flex items-center justify-center w-6 h-6 rounded-sm bg-surface-container-high border border-outline text-on-surface-variant hover:border-error hover:text-error cursor-pointer"
            >
              <span className="material-symbols-outlined text-[14px]" aria-hidden="true">
                delete
              </span>
            </button>
          )}

          <span className="hidden lg:inline font-mono text-[10px] text-on-surface-variant pl-1 border-l border-outline-variant">
            Drag to move · Shift+Drag for Z
          </span>
        </div>
      )}

    </div>
  );
};

interface Viewport3DErrorBoundaryState {
  error: Error | null;
  retryKey: number;
}

class Viewport3DErrorBoundary extends React.Component<
  Viewport3DProps,
  Viewport3DErrorBoundaryState
> {
  state: Viewport3DErrorBoundaryState = { error: null, retryKey: 0 };

  static getDerivedStateFromError(error: Error): Partial<Viewport3DErrorBoundaryState> {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('[Viewport3DErrorBoundary] Caught React rendering error in 3D viewport:', {
      error,
      componentStack: info.componentStack,
    });
  }

  render() {
    if (this.state.error) {
      return (
        <div className="relative w-full h-full flex-1 min-h-0 flex flex-col bg-surface">
          {!this.props.previewOnly && (
            <div
              role="alert"
              className="shrink-0 flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-surface-container-high border-b border-outline text-on-surface"
            >
              <div className="flex items-center gap-2 min-w-0">
                <span className="material-symbols-outlined text-secondary text-[18px] shrink-0">
                  warning
                </span>
                <div className="min-w-0">
                  <div className="font-label text-label-sm uppercase tracking-wider text-secondary">
                    3D Viewport Recovered — 2D Fallback Active
                  </div>
                  <p className="font-mono text-mono-sm text-on-surface-variant truncate">
                    {this.state.error.message || 'Unexpected error while rendering 3D viewport.'}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() =>
                    this.setState((prev) => ({ error: null, retryKey: prev.retryKey + 1 }))
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-sm bg-primary text-on-primary font-label text-label-sm uppercase cursor-pointer"
                >
                  Retry 3D
                </button>
                {this.props.onSwitchTo2D && (
                  <button
                    type="button"
                    onClick={this.props.onSwitchTo2D}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-sm bg-surface-container border border-outline text-on-surface font-label text-label-sm uppercase cursor-pointer"
                  >
                    Switch to 2D
                  </button>
                )}
              </div>
            </div>
          )}
          <div className="relative flex-1 min-h-0 w-full">
            <FloorPlan2D
              project={this.props.project}
              activeFloor={this.props.activeFloor}
              selectedPointId={this.props.selectedPointId}
              selectedEntities={this.props.selectedEntities}
              previewOnly={this.props.previewOnly}
              onSelectEntity={this.props.onSelectEntity}
              onSelectPoint={this.props.onSelectPoint}
            />
          </div>
        </div>
      );
    }

    return <Viewport3DInner key={this.state.retryKey} {...this.props} />;
  }
}

export const Viewport3D: React.FC<Viewport3DProps> = (props) => (
  <Viewport3DErrorBoundary {...props} />
);

