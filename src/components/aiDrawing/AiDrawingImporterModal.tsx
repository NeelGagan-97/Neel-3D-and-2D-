import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Cpu,
  FileText,
  Layers,
  Loader2,
  RotateCw,
  Ruler,
  ShieldCheck,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import { buildAuthenticatedHeaders } from '../../services/apiAuthHeaders';
import {
  AiDrawingProviderStatus,
  AiDrawingType,
  CadCapabilitiesResponse,
  CalibrationConfig,
  DrawingLayerState,
  DrawingMeasurementUnit,
  DrawingProjectMetadata,
  IntermediateDrawingModel,
  NormalizedPoint,
  NormalizedRect,
  PdfVectorExtractionResult,
  SymbolMappingDefinition,
  SymbolTemplate,
  UploadedDrawingSource,
} from '../../types/aiDrawing';
import { ProjectData } from '../../types/design';
import {
  createDefaultDrawingLayers,
  deleteSymbolTemplate,
  loadSymbolMappings,
  loadSymbolTemplates,
  saveSymbolMappings,
  saveSymbolTemplate,
} from '../../services/symbolMappingStorage';
import {
  AiDrawingApiError,
  analyzeDrawingWithAi,
  fetchAiDrawingStatus,
} from '../../services/aiDrawingClient';
import {
  fetchLocalImporterCapabilities,
  inspectUploadedDrawingLocal,
  LocalImporterCapabilities,
  runLocalArchitecturalConversion,
  SUPPORTED_UPLOAD_ACCEPT_ATTR,
} from '../../services/localImporterClient';
import {
  createCompactReferenceOverlayDataUrl,
  cropLegendSymbolDataUrl,
  extractBase64FromDataUrl,
  optimizeDrawingForAiAnalysis,
  renderPreprocessedDrawing,
} from '../../utils/pdfImageRenderer';
import {
  buildModelFromLocalConversion,
  buildVectorSeedModel,
  computeBuildingFootprintBounds,
  computeDualAxisSiteCalibration,
  computeTwoPointCalibration,
  ConvertTo2DResult,
  createConfirmedNativeUnitCalibration,
  createEmptyIntermediateModel,
  createUncalibratedConfig,
  deduplicateAndClassifyWallCandidates,
  evaluateReconstructionCompleteness,
  generateEditable2DProjectFromModel,
  mergeVectorAndAiModels,
  normalizeAiAnalysisResponse,
  recalculateRoomBoundariesFromWalls,
  regularizeWallGeometry,
} from '../../utils/aiDrawingConverter';
import {
  buildAiVectorContext,
  extractPdfVectorData,
} from '../../utils/pdfVectorExtractor';
import { detectRasterWallsFromDataUrl } from '../../utils/rasterWallDetector';
import { downloadValidatedProjectDxf } from '../../utils/dxfExporter';
import { SymbolMappingManager } from './SymbolMappingManager';
import { DrawingReviewCanvas, ReviewCanvasMode } from './DrawingReviewCanvas';

interface AiDrawingImporterModalProps {
  isOpen: boolean;
  onClose: () => void;
  activeProject?: ProjectData | null;
  activeFloor?: number;
  initialStep?: number;
  onImportComplete: (result: ConvertTo2DResult) => void;
  onNotify?: (type: 'success' | 'warning' | 'error' | 'info', message: string) => void;
}

const STEPS = [
  { id: 1, title: '1. Project Info' },
  { id: 2, title: '2. Upload & Convert' },
  { id: 3, title: '3. Symbol Mapping' },
  { id: 4, title: '4. Conversion & Scale' },
  { id: 5, title: '5. Preview, Edit & 2D CAD' },
] as const;

const DRAWING_TYPES: AiDrawingType[] = [
  'Architectural Floor Plan',
  'Electrical Layout',
  'Lighting Layout',
  'Combined Architectural & Electrical',
  'Technical Drawing',
];

const UNIT_OPTIONS: Array<{ value: DrawingMeasurementUnit; label: string }> = [
  { value: 'm', label: 'Meters (m)' },
  { value: 'mm', label: 'Millimeters (mm)' },
  { value: 'cm', label: 'Centimeters (cm)' },
  { value: 'ft', label: 'Feet (ft)' },
  { value: 'in', label: 'Inches (in)' },
];

export const AiDrawingImporterModal: React.FC<AiDrawingImporterModalProps> = ({
  isOpen,
  onClose,
  activeProject,
  activeFloor = 1,
  initialStep,
  onImportComplete,
  onNotify,
}) => {
  const [step, setStep] = useState<number>(initialStep ?? 1);
  const wasOpenRef = useRef(false);
  const [metadata, setMetadata] = useState<DrawingProjectMetadata>(() => ({
    projectName: activeProject ? `${activeProject.name} (2D Import)` : 'Imported 2D Floor Plan',
    drawingType: 'Combined Architectural & Electrical',
    measurementUnit: activeProject?.site.units === 'ft' ? 'ft' : 'm',
    scaleLabel: '',
    defaultCeilingHeightM: 3.0,
    defaultWallThicknessM: 0.15,
    targetFloor: activeFloor,
    importTarget: activeProject ? 'merge-active-floor' : 'new-project',
    notes: '',
  }));

  // Original uploaded File reference (preserved unmodified)
  const originalFileRef = useRef<File | null>(null);
  const [source, setSource] = useState<UploadedDrawingSource | null>(null);
  const [vectorExtraction, setVectorExtraction] = useState<PdfVectorExtractionResult | null>(null);
  const [isLoadingFile, setIsLoadingFile] = useState(false);
  const [isConvertingLocal, setIsConvertingLocal] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [uploadError, setUploadError] = useState<{
    message: string;
    detectedFormat?: string;
    code?: string;
    suggestions?: string[];
  } | null>(null);

  // Symbol definitions & reusable templates
  const [symbolMappings, setSymbolMappings] = useState<SymbolMappingDefinition[]>(() =>
    loadSymbolMappings()
  );
  const [symbolTemplates, setSymbolTemplates] = useState<SymbolTemplate[]>(() =>
    loadSymbolTemplates()
  );
  const [isCroppingLegend, setIsCroppingLegend] = useState(false);
  const [pendingCroppedSample, setPendingCroppedSample] = useState<string | null>(null);

  // Local API-free engine + optional external Vision AI & CAD export capabilities
  const [localCapabilities, setLocalCapabilities] = useState<LocalImporterCapabilities | null>(null);
  const [providerStatus, setProviderStatus] = useState<AiDrawingProviderStatus | null>(null);
  const [isCheckingProvider, setIsCheckingProvider] = useState(false);
  const [cadCapabilities, setCadCapabilities] = useState<CadCapabilitiesResponse | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [analysisErrorCode, setAnalysisErrorCode] = useState<string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  // Calibration, intermediate model, undo/redo history, layers, and review canvas state
  const [calibration, setCalibration] = useState<CalibrationConfig>(() =>
    createUncalibratedConfig(1000, 750, 'm')
  );
  const [pendingCalPoints, setPendingCalPoints] = useState<{
    pointA: NormalizedPoint;
    pointB: NormalizedPoint;
  } | null>(null);
  const [calDistanceInput, setCalDistanceInput] = useState('');
  const [calUnitInput, setCalUnitInput] = useState<DrawingMeasurementUnit>('ft');
  const [calError, setCalError] = useState<string | null>(null);
  const [showSiteCalForm, setShowSiteCalForm] = useState(false);
  const [siteWidthInput, setSiteWidthInput] = useState('30');
  const [siteHeightInput, setSiteHeightInput] = useState('60');
  const [siteCalUnitInput, setSiteCalUnitInput] = useState<DrawingMeasurementUnit>('ft');

  const [model, setModel] = useState<IntermediateDrawingModel>(() => createEmptyIntermediateModel(1));
  const [historyPast, setHistoryPast] = useState<IntermediateDrawingModel[]>([]);
  const [historyFuture, setHistoryFuture] = useState<IntermediateDrawingModel[]>([]);
  const [layers, setLayers] = useState<DrawingLayerState[]>(() => createDefaultDrawingLayers());
  const [reviewMode, setReviewMode] = useState<ReviewCanvasMode>('select');

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const resetModelWithHistory = (next: IntermediateDrawingModel) => {
    setModel(next);
    setHistoryPast([]);
    setHistoryFuture([]);
  };

  const handleModelChange = (
    next: IntermediateDrawingModel,
    options?: { recordHistory?: boolean }
  ) => {
    const shouldRecord = options?.recordHistory !== false;
    if (shouldRecord) {
      setHistoryPast((prev) => [...prev.slice(-39), model]);
      setHistoryFuture([]);
    }
    setModel(next);
  };

  const handleUndo = () => {
    if (historyPast.length === 0) return;
    const previous = historyPast[historyPast.length - 1];
    setHistoryPast((prev) => prev.slice(0, -1));
    setHistoryFuture((prev) => [model, ...prev.slice(0, 39)]);
    setModel(previous);
  };

  const handleRedo = () => {
    if (historyFuture.length === 0) return;
    const next = historyFuture[0];
    setHistoryFuture((prev) => prev.slice(1));
    setHistoryPast((prev) => [...prev.slice(-39), model]);
    setModel(next);
  };

  const handleRecheckProvider = async () => {
    setIsCheckingProvider(true);
    try {
      const status = await fetchAiDrawingStatus(undefined, { verify: true });
      setProviderStatus(status);
      onNotify?.(
        status.configured ? 'success' : 'warning',
        status.message
      );
    } finally {
      setIsCheckingProvider(false);
    }
  };

  // Keyboard shortcuts for Undo (Ctrl/Cmd+Z) and Redo (Ctrl+Y / Cmd+Shift+Z) in Step 5
  useEffect(() => {
    if (!isOpen || step !== 5) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
        return;
      }
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      if (e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        handleUndo();
      } else if (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey)) {
        e.preventDefault();
        handleRedo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  // Fetch local API-free engine + backend capabilities when modal opens
  useEffect(() => {
    if (isOpen && !wasOpenRef.current) {
      setStep(initialStep ?? 1);
    }
    wasOpenRef.current = isOpen;
    if (!isOpen) return;
    const ctrl = new AbortController();
    fetchLocalImporterCapabilities(ctrl.signal)
      .then((caps) => setLocalCapabilities(caps))
      .catch(() => {});
    fetchAiDrawingStatus(ctrl.signal)
      .then((status) => setProviderStatus(status))
      .catch(() => {});
    void buildAuthenticatedHeaders({ Accept: 'application/json' })
      .then((headers) => fetch('/api/cad/capabilities', { headers, signal: ctrl.signal }))
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data && typeof data.dxfReady === 'boolean') {
          setCadCapabilities(data as CadCapabilitiesResponse);
        }
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, [isOpen, initialStep]);

  // Keep target floor synced if modal re-opens on a different floor
  useEffect(() => {
    if (isOpen) {
      setMetadata((prev) => ({
        ...prev,
        targetFloor: activeFloor,
        importTarget: activeProject ? prev.importTarget : 'new-project',
      }));
    }
  }, [isOpen, activeFloor, activeProject]);

  // Keep calibration unit synced with metadata unit initially
  useEffect(() => {
    setCalUnitInput(metadata.measurementUnit);
  }, [metadata.measurementUnit]);

  const stats = useMemo(() => {
    const items = [
      ...model.walls,
      ...model.rooms,
      ...model.openings,
      ...model.columns,
      ...model.staircases,
      ...(model.furniture ?? []),
      ...model.symbols,
      ...model.wiringPaths,
      ...model.dimensions,
      ...model.textLabels,
    ];
    return {
      total: items.length,
      approved: items.filter((i) => i.status === 'approved').length,
      uncertain: items.filter((i) => i.status === 'uncertain').length,
      rejected: items.filter((i) => i.status === 'rejected').length,
    };
  }, [model]);

  const qualityReport = useMemo(
    () => evaluateReconstructionCompleteness(model, calibration, metadata.drawingType),
    [model, calibration, metadata.drawingType]
  );

  if (!isOpen) return null;

  const handleUpdateMappings = (next: SymbolMappingDefinition[]) => {
    const saved = saveSymbolMappings(next);
    setSymbolMappings(saved);
  };

  const handleSaveTemplate = (name: string, description: string) => {
    const nextTemplates = saveSymbolTemplate({
      name,
      description,
      drawingType: metadata.drawingType,
      symbols: symbolMappings,
    });
    setSymbolTemplates(nextTemplates);
    onNotify?.('success', `Saved symbol template "${name}".`);
  };

  const handleLoadTemplate = (template: SymbolTemplate, mode: 'replace' | 'merge') => {
    if (mode === 'replace') {
      handleUpdateMappings(template.symbols);
      onNotify?.('success', `Loaded symbol template "${template.name}".`);
      return;
    }
    const existingCodes = new Set(symbolMappings.map((s) => s.code.toLowerCase()));
    const toAppend = template.symbols
      .filter((s) => !existingCodes.has(s.code.toLowerCase()))
      .map((s) => ({
        ...s,
        id: `sym-map-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      }));
    handleUpdateMappings([...symbolMappings, ...toAppend]);
    onNotify?.('success', `Appended ${toAppend.length} symbols from "${template.name}".`);
  };

  const handleDeleteTemplate = (templateId: string) => {
    setSymbolTemplates(deleteSymbolTemplate(templateId));
    onNotify?.('info', 'Deleted symbol template.');
  };

  const handleSelectFile = async (file: File) => {
    setUploadError(null);
    setAnalysisError(null);
    setIsLoadingFile(true);
    try {
      const inspectRes = await inspectUploadedDrawingLocal({
        file,
        pageNumber: 1,
        defaultUnit: metadata.measurementUnit,
      });

      if (!inspectRes.ok) {
        setUploadError({
          message: inspectRes.error,
          detectedFormat: inspectRes.detectedFormat,
          code: inspectRes.code,
          suggestions: inspectRes.suggestions,
        });
        onNotify?.('error', inspectRes.error);
        return;
      }

      // Preserve original File reference untouched
      originalFileRef.current = file;

      // For PDFs, optionally keep client-side vector pre-extraction synced for hybrid fallback
      let extractedVectors: PdfVectorExtractionResult | null = null;
      if (inspectRes.detectedFormat === 'PDF') {
        try {
          extractedVectors = await extractPdfVectorData(file, inspectRes.pageNumber, {
            rotationDeg: 0,
            cropRect: null,
            defaultUnit: metadata.measurementUnit,
          });
        } catch {
          extractedVectors = null;
        }
      }
      setVectorExtraction(extractedVectors);

      const newSource: UploadedDrawingSource = {
        id: `src-${Date.now()}`,
        originalFileName: file.name,
        mimeType: file.type || (inspectRes.detectedFormat === 'PDF' ? 'application/pdf' : 'image/png'),
        fileSizeBytes: file.size,
        detectedFormat: inspectRes.detectedFormat,
        formatCategory: inspectRes.formatCategory,
        isVectorNative: inspectRes.isVectorNative,
        nativeUnit: inspectRes.nativeUnit ?? null,
        nativeSpanMeters: inspectRes.nativeSpanMeters ?? null,
        unsupportedElements: inspectRes.unsupportedElements,
        pageCount: inspectRes.pageCount,
        selectedPage: inspectRes.pageNumber,
        imageWidthPx: inspectRes.widthPx,
        imageHeightPx: inspectRes.heightPx,
        originalPageDataUrl: inspectRes.previewDataUrl,
        preparedImageDataUrl: inspectRes.previewDataUrl,
        rotationDeg: 0,
        brightness: 100,
        contrast: 100,
        cropRect: null,
        uploadedAt: new Date().toISOString(),
      };

      setSource(newSource);
      // Never silently assume scale — always start explicitly uncalibrated until user confirms
      setCalibration(
        createUncalibratedConfig(inspectRes.widthPx, inspectRes.heightPx, metadata.measurementUnit)
      );
      resetModelWithHistory(createEmptyIntermediateModel(inspectRes.pageNumber));
      setAnalysisError(null);

      // Update default project name if untouched
      setMetadata((prev) => ({
        ...prev,
        projectName:
          prev.projectName === 'Imported 2D Floor Plan'
            ? file.name.replace(/\.[^.]+$/i, '')
            : prev.projectName,
        measurementUnit: inspectRes.nativeUnit || prev.measurementUnit,
        scaleLabel: prev.scaleLabel || extractedVectors?.titleBlock.scaleText || '',
      }));

      const modeLabel = inspectRes.isVectorNative ? 'Native Vector / CAD' : 'Raster Image / Scan';
      onNotify?.(
        'success',
        `Detected ${inspectRes.detectedFormat} (${modeLabel}, ${inspectRes.pageCount} page${inspectRes.pageCount > 1 ? 's' : ''}). Click "Intelligent Architectural Conversion" to reconstruct editable 2D CAD.`
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to load drawing file.';
      setUploadError({
        message: msg,
        suggestions: ['DXF (.dxf)', 'PDF (.pdf)', 'SVG (.svg)', 'PNG (.png)', 'JPG (.jpg)', 'IFC (.ifc)'],
      });
      onNotify?.('error', msg);
    } finally {
      setIsLoadingFile(false);
    }
  };

  const handleChangePdfPage = async (targetPage: number) => {
    const file = originalFileRef.current;
    if (!file || !source || source.pageCount <= 1) return;
    const clamped = Math.max(1, Math.min(source.pageCount, targetPage));
    if (clamped === source.selectedPage) return;

    setIsLoadingFile(true);
    try {
      const inspectRes = await inspectUploadedDrawingLocal({
        file,
        pageNumber: clamped,
        defaultUnit: metadata.measurementUnit,
      });
      if (!inspectRes.ok) {
        onNotify?.('error', inspectRes.error);
        return;
      }
      let extractedVectors: PdfVectorExtractionResult | null = null;
      if (inspectRes.detectedFormat === 'PDF') {
        try {
          extractedVectors = await extractPdfVectorData(file, inspectRes.pageNumber, {
            rotationDeg: 0,
            cropRect: null,
            defaultUnit: metadata.measurementUnit,
          });
        } catch {
          extractedVectors = null;
        }
      }
      setVectorExtraction(extractedVectors);
      setSource({
        ...source,
        selectedPage: inspectRes.pageNumber,
        pageCount: inspectRes.pageCount,
        imageWidthPx: inspectRes.widthPx,
        imageHeightPx: inspectRes.heightPx,
        originalPageDataUrl: inspectRes.previewDataUrl,
        preparedImageDataUrl: inspectRes.previewDataUrl,
        isVectorNative: inspectRes.isVectorNative,
        unsupportedElements: inspectRes.unsupportedElements,
        rotationDeg: 0,
        brightness: 100,
        contrast: 100,
        cropRect: null,
      });
      setCalibration(
        createUncalibratedConfig(inspectRes.widthPx, inspectRes.heightPx, metadata.measurementUnit)
      );
      resetModelWithHistory(createEmptyIntermediateModel(inspectRes.pageNumber));
    } catch {
      onNotify?.('error', 'Could not render the selected drawing page.');
    } finally {
      setIsLoadingFile(false);
    }
  };

  const handleRunLocalConversion = async () => {
    if (!source) return;
    abortControllerRef.current?.abort();
    const ctrl = new AbortController();
    abortControllerRef.current = ctrl;

    setIsConvertingLocal(true);
    setAnalysisError(null);
    setAnalysisErrorCode(null);

    try {
      const hasRasterAdjustment =
        source.rotationDeg !== 0 ||
        source.brightness !== 100 ||
        source.contrast !== 100 ||
        Boolean(source.cropRect);

      // Preserve original vector/CAD/BIM file directly unless the user rotated/adjusted raster brightness/contrast
      const res = await runLocalArchitecturalConversion({
        file: !hasRasterAdjustment ? originalFileRef.current : null,
        preparedImageDataUrl: hasRasterAdjustment || !originalFileRef.current ? source.preparedImageDataUrl : undefined,
        fileName: source.originalFileName,
        pageNumber: source.selectedPage,
        defaultUnit: metadata.measurementUnit,
        signal: ctrl.signal,
      });

      if (!res.ok) {
        setAnalysisError(res.error);
        setAnalysisErrorCode(res.code);
        onNotify?.('error', res.error);
        return;
      }

      const converted = buildModelFromLocalConversion({
        detectedFormat: res.detectedFormat,
        pageNumber: res.pageNumber,
        isVectorNative: res.isVectorNative,
        unsupportedElements: res.unsupportedElements,
        rawModel: res.model,
      });

      setSource((prev) =>
        prev
          ? {
              ...prev,
              detectedFormat: res.detectedFormat,
              formatCategory: res.formatCategory,
              isVectorNative: res.isVectorNative,
              nativeUnit: res.nativeUnit ?? prev.nativeUnit,
              nativeSpanMeters: res.nativeSpanMeters ?? prev.nativeSpanMeters,
              unsupportedElements: converted.unsupportedElements ?? res.unsupportedElements,
              imageWidthPx: res.widthPx || prev.imageWidthPx,
              imageHeightPx: res.heightPx || prev.imageHeightPx,
              preparedImageDataUrl: hasRasterAdjustment ? prev.preparedImageDataUrl : res.previewDataUrl || prev.preparedImageDataUrl,
            }
          : prev
      );

      resetModelWithHistory(converted);

      if (converted.titleBlock.scaleText && !metadata.scaleLabel) {
        setMetadata((prev) => ({ ...prev, scaleLabel: converted.titleBlock.scaleText || '' }));
      }

      onNotify?.(
        'success',
        `Intelligent Architectural Conversion complete (${res.detectedFormat}, local API-free): ${converted.walls.length} walls, ${converted.rooms.length} rooms, ${converted.openings.length} doors/windows, ${converted.staircases.length} staircases, ${converted.dimensions.length} dimensions. Please confirm scale before converting to 2D CAD.`
      );
      setStep(5);
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setAnalysisError('Conversion was cancelled.');
        setAnalysisErrorCode('CANCELLED');
        return;
      }
      const msg = err instanceof Error ? err.message : 'Local architectural conversion failed.';
      setAnalysisError(msg);
      setAnalysisErrorCode('LOCAL_CONVERSION_ERROR');
      onNotify?.('error', msg);
    } finally {
      setIsConvertingLocal(false);
    }
  };

  const handleConfirmNativeScale = () => {
    if (!source || !source.nativeSpanMeters) return;
    const res = createConfirmedNativeUnitCalibration({
      widthMeters: source.nativeSpanMeters.widthMeters,
      heightMeters: source.nativeSpanMeters.heightMeters,
      unit: source.nativeSpanMeters.unit,
      imageWidthPx: source.imageWidthPx,
      imageHeightPx: source.imageHeightPx,
      sourceLabel: source.detectedFormat || 'CAD/BIM',
    });
    if (!res.ok) {
      setCalError(res.error);
      onNotify?.('warning', res.error);
      return;
    }
    setCalibration(res.calibration);
    setCalError(null);
    setPendingCalPoints(null);
    setReviewMode('select');
    onNotify?.('success', res.calibration.note);
  };

  const applyImagePreprocessing = async (next: {
    rotationDeg: 0 | 90 | 180 | 270;
    brightness: number;
    contrast: number;
    cropRect: NormalizedRect | null;
  }) => {
    if (!source) return;
    setIsLoadingFile(true);
    try {
      const processed = await renderPreprocessedDrawing(source.originalPageDataUrl, next);
      setSource({
        ...source,
        ...next,
        preparedImageDataUrl: processed.dataUrl,
        imageWidthPx: processed.widthPx,
        imageHeightPx: processed.heightPx,
      });
      // Re-align vector PDF or raster CV extraction whenever rotation, crop, or contrast changes
      const file = originalFileRef.current;
      let updatedExtraction: PdfVectorExtractionResult | null = null;
      if (file && source.mimeType === 'application/pdf') {
        try {
          updatedExtraction = await extractPdfVectorData(file, source.selectedPage, {
            rotationDeg: next.rotationDeg,
            cropRect: next.cropRect,
            defaultUnit: metadata.measurementUnit,
          });
        } catch {
          updatedExtraction = null;
        }
      }
      if (!updatedExtraction || updatedExtraction.sourceKind !== 'vector-pdf') {
        try {
          updatedExtraction = await detectRasterWallsFromDataUrl(
            processed.dataUrl,
            source.mimeType === 'application/pdf' ? 'scanned-pdf' : 'raster-image',
            source.selectedPage
          );
        } catch {
          updatedExtraction = null;
        }
      }
      if (updatedExtraction) {
        setVectorExtraction(updatedExtraction);
        if (updatedExtraction.wallSegments.length > 0) {
          resetModelWithHistory(buildVectorSeedModel(updatedExtraction, symbolMappings));
        }
      }
    } catch {
      onNotify?.('error', 'Failed to apply drawing adjustments.');
    } finally {
      setIsLoadingFile(false);
    }
  };

  const handleLegendCropRect = async (rect: NormalizedRect) => {
    if (!source) return;
    try {
      const croppedUrl = await cropLegendSymbolDataUrl(source.preparedImageDataUrl, rect);
      setPendingCroppedSample(croppedUrl);
      setIsCroppingLegend(false);
      setReviewMode('select');
      onNotify?.('success', 'Symbol cropped from drawing legend. Fill in name & category to save.');
    } catch {
      onNotify?.('error', 'Could not crop symbol from drawing.');
    }
  };

  const handleExtractVectorPdfDirectly = () => {
    if (!vectorExtraction || vectorExtraction.sourceKind !== 'vector-pdf') {
      onNotify?.('warning', 'This file does not contain extractable vector PDF paths. Use Hybrid Vision AI analysis instead.');
      return;
    }
    const seed = buildVectorSeedModel(vectorExtraction, symbolMappings);
    setModel(seed);
    onNotify?.(
      'success',
      `Direct PDF vector extraction ready: ${seed.walls.length} wall segments (${vectorExtraction.angledSegmentCount} angled, ${vectorExtraction.curvedSegmentCount} curved), ${seed.textLabels.length} labels, ${seed.symbols.length} tagged symbols.`
    );
    setStep(5);
  };

  const handleRunAiAnalysis = async () => {
    if (!source) return;

    abortControllerRef.current?.abort();
    const ctrl = new AbortController();
    abortControllerRef.current = ctrl;

    setIsAnalyzing(true);
    setAnalysisError(null);
    setAnalysisErrorCode(null);

    try {
      const optimized = await optimizeDrawingForAiAnalysis(source.preparedImageDataUrl, 2400);
      const enabledSymbols = symbolMappings.filter((s) => s.enabled);
      const vectorContext = buildAiVectorContext(vectorExtraction);
      const response = await analyzeDrawingWithAi(
        {
          imageBase64: optimized.base64,
          mimeType: optimized.mimeType,
          imageWidthPx: optimized.widthPx,
          imageHeightPx: optimized.heightPx,
          pageNumber: source.selectedPage,
          metadata: {
            projectName: metadata.projectName,
            drawingType: metadata.drawingType,
            measurementUnit: metadata.measurementUnit,
            scaleLabel: metadata.scaleLabel,
            notes: metadata.notes,
          },
          vectorContext,
          symbolDefinitions: enabledSymbols.map((s) => {
            const sample = s.sampleImageDataUrl
              ? extractBase64FromDataUrl(s.sampleImageDataUrl)
              : null;
            return {
              id: s.id,
              name: s.name,
              code: s.code,
              domain: s.domain,
              electricalItemType: s.electricalItemType,
              description: s.description,
              visualNotes: s.visualNotes,
              sampleImageBase64: sample?.base64,
              sampleMimeType: sample?.mimeType,
            };
          }),
        },
        ctrl.signal
      );

      const normalized = normalizeAiAnalysisResponse(
        response.rawAnalysis,
        symbolMappings,
        source.selectedPage,
        response.model,
        response.analyzedAt
      );
      const fused = mergeVectorAndAiModels(vectorExtraction, normalized, symbolMappings);
      resetModelWithHistory(fused);

      if (fused.titleBlock.scaleText && !metadata.scaleLabel) {
        setMetadata((prev) => ({ ...prev, scaleLabel: fused.titleBlock.scaleText || '' }));
      }

      onNotify?.(
        'success',
        `Reconstruction complete (${response.model}): ${fused.walls.length} walls, ${fused.rooms.length} rooms, ${fused.openings.length} openings, ${(fused.furniture ?? []).length} furniture, ${fused.symbols.length} symbols detected.`
      );
      setStep(5);
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setAnalysisError('AI analysis was cancelled.');
        setAnalysisErrorCode('CANCELLED');
        return;
      }
      const code = err instanceof AiDrawingApiError ? err.code : 'AI_ANALYSIS_FAILED';
      const message =
        err instanceof AiDrawingApiError
          ? err.message
          : err instanceof Error
          ? err.message
          : 'AI drawing analysis failed.';
      setAnalysisErrorCode(code);
      setAnalysisError(message);
      onNotify?.('error', message);
    } finally {
      setIsAnalyzing(false);
    }
  };

  const handleDeduplicateWalls = () => {
    const { walls: deduped, removedDuplicatesCount } = deduplicateAndClassifyWallCandidates(model.walls);
    const { walls: regularized, floatingWallsCount } = regularizeWallGeometry(deduped);
    handleModelChange({
      ...model,
      walls: regularized,
    });
    onNotify?.(
      'success',
      `Regularized wall network: straightened orthogonal walls, snapped corners/T-junctions, removed ${removedDuplicatesCount} duplicate(s)${floatingWallsCount > 0 ? ` (${floatingWallsCount} disconnected segment(s) flagged for review)` : ''}.`
    );
  };

  const handleRecalculateRooms = () => {
    const recalculated = recalculateRoomBoundariesFromWalls(model.walls, model.rooms, model.textLabels);
    if (recalculated === model.rooms) {
      onNotify?.('warning', 'Approve at least 4 enclosing wall segments to recalculate room boundaries.');
      return;
    }
    handleModelChange({
      ...model,
      rooms: recalculated,
    });
    onNotify?.('success', `Recalculated ${recalculated.length} room zone(s) from approved walls.`);
  };

  const handleCancelAiAnalysis = () => {
    abortControllerRef.current?.abort();
    setIsAnalyzing(false);
  };

  const handleApplyCalibration = (e: React.FormEvent) => {
    e.preventDefault();
    if (!source || !pendingCalPoints) return;
    setCalError(null);
    const val = Number(calDistanceInput);
    const buildingBoundsNorm = computeBuildingFootprintBounds(model.walls, model.rooms);
    const result = computeTwoPointCalibration({
      pointA: pendingCalPoints.pointA,
      pointB: pendingCalPoints.pointB,
      knownDistanceValue: val,
      unit: calUnitInput,
      imageWidthPx: source.imageWidthPx,
      imageHeightPx: source.imageHeightPx,
      buildingBoundsNorm,
    });
    if (!result.ok) {
      setCalError(result.error);
      return;
    }
    setCalibration(result.calibration);
    setPendingCalPoints(null);
    setCalDistanceInput('');
    setReviewMode('select');
    onNotify?.('success', result.calibration.note);
  };

  const handleApplyDualAxisSiteCalibration = (e: React.FormEvent) => {
    e.preventDefault();
    if (!source) return;
    setCalError(null);
    const bounds = computeBuildingFootprintBounds(model.walls, model.rooms);
    if (!bounds) {
      setCalError('Detect or trace exterior building walls first so overall site dimensions can lock to the building footprint.');
      return;
    }
    const result = computeDualAxisSiteCalibration({
      knownWidthValue: Number(siteWidthInput),
      knownHeightValue: Number(siteHeightInput),
      unit: siteCalUnitInput,
      imageWidthPx: source.imageWidthPx,
      imageHeightPx: source.imageHeightPx,
      buildingBoundsNorm: bounds,
    });
    if (!result.ok) {
      setCalError(result.error);
      return;
    }
    setCalibration(result.calibration);
    setMetadata((prev) => ({
      ...prev,
      measurementUnit: siteCalUnitInput,
    }));
    setShowSiteCalForm(false);
    setPendingCalPoints(null);
    setReviewMode('select');
    onNotify?.('success', result.calibration.note);
  };

  const handleBulkStatusForUncertain = (targetStatus: 'approved' | 'rejected') => {
    const update = <T extends { status: 'approved' | 'uncertain' | 'rejected' }>(arr: T[]): T[] =>
      arr.map((item) => (item.status === 'uncertain' ? { ...item, status: targetStatus } : item));
    handleModelChange({
      ...model,
      walls: update(model.walls),
      rooms: update(model.rooms),
      openings: update(model.openings),
      columns: update(model.columns),
      staircases: update(model.staircases),
      furniture: update(model.furniture ?? []),
      symbols: update(model.symbols),
      wiringPaths: update(model.wiringPaths),
      dimensions: update(model.dimensions),
      textLabels: update(model.textLabels),
    });
  };

  const handleExportPreviewDxf = () => {
    if (!source) return;
    if (qualityReport.status !== 'ready') {
      onNotify?.(
        'warning',
        qualityReport.blockers[0] ||
          'Approve or trace complete wall geometry before exporting DXF.'
      );
      return;
    }
    if (!calibration.calibrated) {
      onNotify?.(
        'warning',
        'Complete 2-point scale calibration before exporting DXF so dimensions are accurate.'
      );
      setReviewMode('calibrate');
      return;
    }
    const built = generateEditable2DProjectFromModel({
      model,
      calibration,
      metadata,
      source: {
        originalFileName: source.originalFileName,
        mimeType: source.mimeType,
        selectedPage: source.selectedPage,
      },
      symbolMappings,
      layers,
      existingProject: activeProject ?? undefined,
    });
    const res = downloadValidatedProjectDxf(built.project, metadata.targetFloor);
    if (!res.ok) {
      onNotify?.('error', res.error);
      return;
    }
    onNotify?.(
      'success',
      `Exported validated AutoCAD DXF (${res.bundle.validation.entityCount} CAD entities across ${res.bundle.validation.layerNames.length} layers).`
    );
  };

  const handleGenerate2DModel = async () => {
    if (!source || isGenerating) return;
    if (qualityReport.status !== 'ready') {
      onNotify?.(
        'warning',
        qualityReport.blockers[0] ||
          'Reconstruction is incomplete. Trace or extract the full building outline and internal walls before generating the 2D CAD model.'
      );
      return;
    }
    if (!calibration.calibrated) {
      onNotify?.(
        'warning',
        'Complete 2-point scale calibration before generating editable 2D CAD geometry.'
      );
      setReviewMode('calibrate');
      return;
    }

    setIsGenerating(true);
    try {
      const compactOverlay = await createCompactReferenceOverlayDataUrl(source.preparedImageDataUrl, 1400);
      const result = generateEditable2DProjectFromModel({
        model,
        calibration,
        metadata,
        source: {
          originalFileName: source.originalFileName,
          mimeType: source.mimeType,
          selectedPage: source.selectedPage,
        },
        symbolMappings,
        layers,
        existingProject: activeProject ?? undefined,
        referenceOverlay: {
          dataUrl: compactOverlay.dataUrl,
          widthPx: compactOverlay.widthPx,
          heightPx: compactOverlay.heightPx,
          opacity: 0.45,
          visible: true,
        },
      });

      onImportComplete(result);
      onClose();
    } finally {
      setIsGenerating(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-label="AI Drawing to 2D Importer"
    >
      <div className="bg-[#0d1117] border border-slate-700/80 rounded-2xl w-full max-w-6xl max-h-[92vh] flex flex-col shadow-2xl overflow-hidden">
        {/* Modal Header */}
        <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between gap-3 bg-[#11161f]">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-sky-500/15 border border-sky-500/30 flex items-center justify-center shrink-0">
              <Sparkles className="w-4 h-4 text-sky-400" />
            </div>
            <div className="min-w-0">
              <h2 className="font-headline text-sm sm:text-base font-bold text-white truncate">
                Upload Drawing &amp; Intelligent Architectural Conversion
              </h2>
              <p className="text-[11px] text-slate-400 truncate">
                100% Local, API-Free Conversion (OpenCV · Tesseract OCR · PyMuPDF · Shapely · ezdxf · IFC) into Editable Blue Space 2D CAD
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              abortControllerRef.current?.abort();
              onClose();
            }}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
            aria-label="Close AI Drawing Importer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Step Indicator */}
        <div className="px-5 py-2.5 border-b border-slate-800 bg-[#0b0f16] flex items-center gap-1.5 overflow-x-auto">
          {STEPS.map((s) => {
            const isActive = step === s.id;
            const isCompleted = step > s.id;
            const isLockedStep = s.id > 2 && !source;
            return (
              <button
                key={s.id}
                type="button"
                disabled={isLockedStep}
                onClick={() => setStep(s.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition flex items-center gap-1.5 ${
                  isActive
                    ? 'bg-sky-600 text-white'
                    : isCompleted
                    ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                    : 'bg-slate-900 text-slate-400 border border-slate-800 hover:text-slate-200 disabled:opacity-40'
                }`}
              >
                {isCompleted && <CheckCircle2 className="w-3.5 h-3.5" />}
                {s.title}
              </button>
            );
          })}
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* STEP 1: PROJECT & DRAWING METADATA */}
          {step === 1 && (
            <div className="max-w-3xl mx-auto space-y-4">
              <div className="bg-[#11161f] border border-slate-800 rounded-xl p-5 space-y-4">
                <div>
                  <h3 className="font-headline text-sm font-semibold text-white">Drawing & Target Project Info</h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Define the project name, drawing type, measurement units, and whether to create a new Blue Space project or merge into the active floor.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">Project Name *</label>
                    <input
                      type="text"
                      value={metadata.projectName}
                      onChange={(e) => setMetadata({ ...metadata, projectName: e.target.value })}
                      maxLength={120}
                      className="w-full px-3 py-2 text-xs rounded-lg bg-[#0d1117] border border-slate-700 text-white focus:border-sky-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">Drawing Type</label>
                    <select
                      value={metadata.drawingType}
                      onChange={(e) =>
                        setMetadata({ ...metadata, drawingType: e.target.value as AiDrawingType })
                      }
                      className="w-full px-3 py-2 text-xs rounded-lg bg-[#0d1117] border border-slate-700 text-white focus:border-sky-500 focus:outline-none"
                    >
                      {DRAWING_TYPES.map((dt) => (
                        <option key={dt} value={dt}>
                          {dt}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs text-slate-300 mb-1">Measurement Unit</label>
                    <select
                      value={metadata.measurementUnit}
                      onChange={(e) =>
                        setMetadata({
                          ...metadata,
                          measurementUnit: e.target.value as DrawingMeasurementUnit,
                        })
                      }
                      className="w-full px-3 py-2 text-xs rounded-lg bg-[#0d1117] border border-slate-700 text-white focus:border-sky-500 focus:outline-none"
                    >
                      {UNIT_OPTIONS.map((u) => (
                        <option key={u.value} value={u.value}>
                          {u.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs text-slate-300 mb-1">
                      Declared Drawing Scale (Optional)
                    </label>
                    <input
                      type="text"
                      value={metadata.scaleLabel}
                      onChange={(e) => setMetadata({ ...metadata, scaleLabel: e.target.value })}
                      placeholder='e.g. 1:100 or 1/4" = 1&apos;-0"'
                      maxLength={40}
                      className="w-full px-3 py-2 text-xs rounded-lg bg-[#0d1117] border border-slate-700 text-white focus:border-sky-500 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="block text-xs text-slate-300 mb-1">
                      Default Wall Thickness (m)
                    </label>
                    <input
                      type="number"
                      step={0.01}
                      min={0.1}
                      max={0.5}
                      value={metadata.defaultWallThicknessM}
                      onChange={(e) =>
                        setMetadata({
                          ...metadata,
                          defaultWallThicknessM: Number(e.target.value) || 0.15,
                        })
                      }
                      className="w-full px-3 py-2 text-xs rounded-lg bg-[#0d1117] border border-slate-700 text-white focus:border-sky-500 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="block text-xs text-slate-300 mb-1">
                      Target Destination
                    </label>
                    <select
                      value={metadata.importTarget}
                      onChange={(e) =>
                        setMetadata({
                          ...metadata,
                          importTarget: e.target.value as DrawingProjectMetadata['importTarget'],
                        })
                      }
                      className="w-full px-3 py-2 text-xs rounded-lg bg-[#0d1117] border border-slate-700 text-white focus:border-sky-500 focus:outline-none"
                    >
                      <option value="new-project">Create New Blue Space Project</option>
                      {activeProject && (
                        <option value="merge-active-floor">
                          Merge into Active Project ({activeProject.name} — Floor {metadata.targetFloor})
                        </option>
                      )}
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-xs text-slate-300 mb-1">
                    Drawing Notes / Hints for AI (Optional)
                  </label>
                  <textarea
                    rows={2}
                    value={metadata.notes}
                    onChange={(e) => setMetadata({ ...metadata, notes: e.target.value })}
                    placeholder="Optional notes about title block, consultant conventions, or areas to focus on"
                    maxLength={500}
                    className="w-full px-3 py-2 text-xs rounded-lg bg-[#0d1117] border border-slate-700 text-white focus:border-sky-500 focus:outline-none"
                  />
                </div>
              </div>
            </div>
          )}

          {/* STEP 2: UPLOAD & PREPARE DRAWING */}
          {step === 2 && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                <div className="lg:col-span-4 space-y-3">
                  {/* Dropzone */}
                  <div
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      const file = e.dataTransfer.files?.[0];
                      if (file) void handleSelectFile(file);
                    }}
                    className="bg-[#11161f] border-2 border-dashed border-slate-700 hover:border-sky-500/70 rounded-xl p-4 text-center space-y-2 transition"
                  >
                    <Upload className="w-7 h-7 text-sky-400 mx-auto" />
                    <div className="text-xs font-semibold text-white">
                      Upload Floor Plan, PDF, CAD, or BIM File
                    </div>
                    <p className="text-[11px] text-slate-400 leading-relaxed">
                      <span className="text-slate-300">Images:</span> JPG, PNG, BMP, TIFF, WEBP, GIF, HEIC
                      <br />
                      <span className="text-slate-300">Docs/Vector:</span> PDF, SVG, EPS, PS ·{' '}
                      <span className="text-slate-300">CAD/BIM:</span> DXF, PLT/HPGL, DGN, DWF, IFC
                    </p>
                    <p className="text-[10px] text-slate-500">
                      Auto-detects format · Max 25 MB · DWG/RVT checked honestly with conversion guidance
                    </p>
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="px-4 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium"
                    >
                      Choose Drawing File
                    </button>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept={SUPPORTED_UPLOAD_ACCEPT_ATTR}
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        if (file) void handleSelectFile(file);
                      }}
                      className="hidden"
                    />
                  </div>

                  {localCapabilities?.ok && (
                    <div className="px-3 py-2 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-[11px] text-emerald-200 flex items-center gap-2">
                      <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
                      <span>
                        <strong>Local API-Free Engine Ready</strong> — OpenCV, Tesseract OCR, PyMuPDF, Shapely, ezdxf &amp; IFC active
                      </span>
                    </div>
                  )}

                  {uploadError && (
                    <div className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/35 text-xs text-rose-200 space-y-2">
                      <div className="flex items-start gap-2">
                        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
                        <div className="space-y-1 min-w-0">
                          <div className="font-semibold flex flex-wrap items-center gap-1.5">
                            <span>Incompatible or Unsupported File</span>
                            {uploadError.detectedFormat && (
                              <span className="px-1.5 py-0.5 rounded bg-rose-950/70 border border-rose-500/40 text-[10px]">
                                {uploadError.detectedFormat}
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-rose-200/90 leading-relaxed">
                            {uploadError.message}
                          </p>
                        </div>
                      </div>
                      {uploadError.suggestions && uploadError.suggestions.length > 0 && (
                        <div className="pl-6 pt-1 border-t border-rose-500/20">
                          <div className="text-[10px] font-semibold uppercase tracking-wide text-rose-300 mb-1">
                            Recommended Supported Alternatives:
                          </div>
                          <ul className="list-disc list-inside text-[11px] text-rose-100/90 space-y-0.5">
                            {uploadError.suggestions.map((sug, idx) => (
                              <li key={idx}>{sug}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  )}

                  {source && (
                    <div className="bg-[#11161f] border border-slate-800 rounded-xl p-4 space-y-3">
                      <div className="flex items-start gap-2">
                        <FileText className="w-4 h-4 text-sky-400 shrink-0 mt-0.5" />
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-semibold text-white truncate">
                            {source.originalFileName}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            {(source.fileSizeBytes / 1024).toFixed(0)} KB · {source.imageWidthPx} ×{' '}
                            {source.imageHeightPx} px
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                            {source.detectedFormat && (
                              <span className="px-2 py-0.5 rounded bg-sky-500/15 border border-sky-500/30 text-[10px] font-semibold text-sky-300">
                                {source.detectedFormat}
                              </span>
                            )}
                            <span
                              className={`px-2 py-0.5 rounded border text-[10px] font-medium ${
                                source.isVectorNative
                                  ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                                  : 'bg-slate-800 border-slate-700 text-slate-300'
                              }`}
                            >
                              {source.isVectorNative ? 'Vector / CAD Preserved' : 'Raster CV + OCR'}
                            </span>
                            {source.nativeSpanMeters && (
                              <span className="px-2 py-0.5 rounded bg-indigo-500/15 border border-indigo-500/30 text-[10px] text-indigo-200">
                                Native Units: {source.nativeSpanMeters.unit}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Primary Local Intelligent Architectural Conversion CTA */}
                      <div className="pt-2 border-t border-slate-800 space-y-2">
                        <button
                          type="button"
                          disabled={isConvertingLocal || isLoadingFile}
                          onClick={() => void handleRunLocalConversion()}
                          className="w-full py-2.5 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center justify-center gap-2 shadow-lg shadow-emerald-950/40"
                        >
                          {isConvertingLocal ? (
                            <>
                              <Loader2 className="w-4 h-4 animate-spin" />
                              Running Intelligent Architectural Conversion...
                            </>
                          ) : (
                            <>
                              <Sparkles className="w-4 h-4" />
                              Intelligent Architectural Conversion
                            </>
                          )}
                        </button>
                        {isConvertingLocal && (
                          <button
                            type="button"
                            onClick={() => {
                              abortControllerRef.current?.abort();
                              setIsConvertingLocal(false);
                            }}
                            className="w-full py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-medium"
                          >
                            Cancel Conversion
                          </button>
                        )}
                        <p className="text-[10px] text-slate-400 leading-relaxed">
                          Detects walls &amp; thickness, doors &amp; swing directions, windows, rooms, staircases, and dimensions locally — no external AI API required.
                        </p>
                      </div>

                      {analysisError && (
                        <div className="p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-[11px] text-rose-200 flex items-start gap-2">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-rose-400" />
                          <span>{analysisError}</span>
                        </div>
                      )}

                      {source.unsupportedElements && source.unsupportedElements.length > 0 && (
                        <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-200 space-y-1">
                          <div className="font-semibold flex items-center gap-1.5">
                            <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                            Non-2D / Unsupported Entities Noted
                          </div>
                          {source.unsupportedElements.map((u, idx) => (
                            <div key={idx} className="text-[10px] text-amber-100/90">
                              • {u.entityType} (×{u.count}): {u.reason}
                            </div>
                          ))}
                        </div>
                      )}

                      {/* Multi-page selector (PDF & Multi-page TIFF) */}
                      {source.pageCount > 1 && (
                        <div className="pt-2 border-t border-slate-800 space-y-1.5">
                          <label className="block text-[11px] font-medium text-slate-300">
                            {source.detectedFormat || 'Document'} Page Selection ({source.selectedPage} of {source.pageCount})
                          </label>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              disabled={source.selectedPage <= 1 || isLoadingFile}
                              onClick={() => void handleChangePdfPage(source.selectedPage - 1)}
                              className="p-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 disabled:opacity-40"
                            >
                              <ChevronLeft className="w-4 h-4" />
                            </button>
                            <input
                              type="number"
                              min={1}
                              max={source.pageCount}
                              value={source.selectedPage}
                              onChange={(e) =>
                                void handleChangePdfPage(Number(e.target.value) || 1)
                              }
                              className="w-16 text-center px-2 py-1 text-xs rounded bg-[#0d1117] border border-slate-700 text-white"
                            />
                            <button
                              type="button"
                              disabled={source.selectedPage >= source.pageCount || isLoadingFile}
                              onClick={() => void handleChangePdfPage(source.selectedPage + 1)}
                              className="p-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 disabled:opacity-40"
                            >
                              <ChevronRight className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                      )}

                      {/* Drawing preparation controls */}
                      <div className="pt-2 border-t border-slate-800 space-y-2.5">
                        <div className="text-[11px] font-medium text-slate-300">
                          Prepare Drawing (Non-Destructive)
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={isLoadingFile}
                            onClick={() =>
                              void applyImagePreprocessing({
                                rotationDeg: (((source.rotationDeg + 90) % 360) as 0 | 90 | 180 | 270),
                                brightness: source.brightness,
                                contrast: source.contrast,
                                cropRect: source.cropRect,
                              })
                            }
                            className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 flex items-center gap-1.5"
                          >
                            <RotateCw className="w-3.5 h-3.5" /> Rotate 90° ({source.rotationDeg}°)
                          </button>
                          <button
                            type="button"
                            disabled={isLoadingFile}
                            onClick={() =>
                              void applyImagePreprocessing({
                                rotationDeg: 0,
                                brightness: 100,
                                contrast: 100,
                                cropRect: null,
                              })
                            }
                            className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-300"
                          >
                            Reset
                          </button>
                        </div>

                        <label className="block text-[11px] text-slate-400">
                          Brightness: {source.brightness}%
                          <input
                            type="range"
                            min={60}
                            max={140}
                            value={source.brightness}
                            onChange={(e) =>
                              void applyImagePreprocessing({
                                rotationDeg: source.rotationDeg,
                                brightness: Number(e.target.value),
                                contrast: source.contrast,
                                cropRect: source.cropRect,
                              })
                            }
                            className="w-full accent-sky-500 mt-1"
                          />
                        </label>

                        <label className="block text-[11px] text-slate-400">
                          Contrast: {source.contrast}%
                          <input
                            type="range"
                            min={60}
                            max={150}
                            value={source.contrast}
                            onChange={(e) =>
                              void applyImagePreprocessing({
                                rotationDeg: source.rotationDeg,
                                brightness: source.brightness,
                                contrast: Number(e.target.value),
                                cropRect: source.cropRect,
                              })
                            }
                            className="w-full accent-sky-500 mt-1"
                          />
                        </label>
                      </div>
                    </div>
                  )}
                </div>

                {/* Live Drawing Preview */}
                <div className="lg:col-span-8 bg-[#090d14] border border-slate-800 rounded-xl p-3 flex items-center justify-center min-h-[380px] max-h-[540px] overflow-auto">
                  {isLoadingFile ? (
                    <div className="flex flex-col items-center gap-2 text-slate-300 text-xs">
                      <Loader2 className="w-6 h-6 animate-spin text-sky-400" />
                      Detecting format &amp; rendering preview...
                    </div>
                  ) : source ? (
                    <img
                      src={source.preparedImageDataUrl}
                      alt={source.originalFileName}
                      className="max-w-full max-h-[500px] object-contain rounded border border-slate-700 bg-white"
                    />
                  ) : (
                    <div className="text-center text-slate-500 text-xs space-y-1.5 max-w-md">
                      <p className="font-semibold text-slate-300">Drawing Preview &amp; Auto-Detection</p>
                      <p>
                        Upload any supported architectural image, PDF, vector drawing, CAD (DXF, PLT/HPGL, DGN, DWF), or BIM (IFC) file to inspect its preview and run local, API-free Intelligent Architectural Conversion.
                      </p>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* STEP 3: SYMBOL DEFINITION & LEGEND MAPPING */}
          {step === 3 && (
            <div className="space-y-3">
              {isCroppingLegend && source ? (
                <div className="space-y-2">
                  <div className="flex items-center justify-between bg-sky-500/10 border border-sky-500/30 rounded-lg px-3 py-2 text-xs text-sky-200">
                    <span>
                      Drag a rectangle directly over a symbol in your uploaded drawing legend to capture it.
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setIsCroppingLegend(false);
                        setReviewMode('select');
                      }}
                      className="px-2.5 py-1 rounded bg-slate-800 text-white text-xs"
                    >
                      Back to Symbol Form
                    </button>
                  </div>
                  <DrawingReviewCanvas
                    source={source}
                    model={model}
                    calibration={calibration}
                    symbolMappings={symbolMappings}
                    layers={layers}
                    mode="crop-legend"
                    onChangeMode={() => {}}
                    onChangeModel={setModel}
                    onChangeLayers={setLayers}
                    onLegendCropRectPicked={(rect) => void handleLegendCropRect(rect)}
                    showInspector={false}
                  />
                </div>
              ) : (
                <SymbolMappingManager
                  mappings={symbolMappings}
                  templates={symbolTemplates}
                  drawingType={metadata.drawingType}
                  hasUploadedDrawing={Boolean(source)}
                  pendingCroppedSampleDataUrl={pendingCroppedSample}
                  onClearPendingCroppedSample={() => setPendingCroppedSample(null)}
                  onRequestLegendCrop={() => {
                    setIsCroppingLegend(true);
                    setReviewMode('crop-legend');
                  }}
                  onChangeMappings={handleUpdateMappings}
                  onSaveTemplate={handleSaveTemplate}
                  onLoadTemplate={handleLoadTemplate}
                  onDeleteTemplate={handleDeleteTemplate}
                  onNotify={onNotify}
                />
              )}
            </div>
          )}

          {/* STEP 4: LOCAL INTELLIGENT ARCHITECTURAL CONVERSION & SCALE */}
          {step === 4 && source && (
            <div className="max-w-4xl mx-auto space-y-4">
              {/* Primary 100% Local API-Free Conversion Card */}
              <div className="bg-[#11161f] border border-emerald-500/35 rounded-xl p-5 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h3 className="font-headline text-sm font-semibold text-white flex items-center gap-2">
                      <ShieldCheck className="w-4 h-4 text-emerald-400" />
                      Intelligent Architectural Conversion (100% Local &amp; API-Free)
                    </h3>
                    <p className="text-xs text-slate-400 mt-0.5">
                      {source.isVectorNative
                        ? `Preserves native ${source.detectedFormat || 'vector'} geometry directly without rasterizing — extracting walls, thicknesses, door swings, windows, rooms, staircases, and CAD dimensions locally.`
                        : 'Uses OpenCV line/wall detection, Tesseract OCR for room names & dimensions, Shapely polygon room reconstruction, and PyMuPDF/Pillow locally — no cloud or paid AI API needed.'}
                    </p>
                  </div>
                  <span className="px-2.5 py-1 rounded-md text-[11px] font-medium bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 shrink-0">
                    {source.detectedFormat || 'Drawing'} · {source.isVectorNative ? 'Native Vector' : 'Local CV/OCR'}
                  </span>
                </div>

                {analysisError && (
                  <div className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200 flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
                    <div>
                      {analysisErrorCode && (
                        <code className="mr-2 px-1.5 py-0.5 rounded bg-rose-950/60 border border-rose-500/30 text-[10px]">
                          {analysisErrorCode}
                        </code>
                      )}
                      <span>{analysisError}</span>
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2.5 pt-1">
                  <button
                    type="button"
                    disabled={isConvertingLocal || isAnalyzing}
                    onClick={() => void handleRunLocalConversion()}
                    className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-2"
                  >
                    {isConvertingLocal ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        Running Local Conversion Engine...
                      </>
                    ) : (
                      <>
                        <Sparkles className="w-4 h-4" />
                        Run Intelligent Architectural Conversion
                      </>
                    )}
                  </button>

                  {isConvertingLocal && (
                    <button
                      type="button"
                      onClick={() => {
                        abortControllerRef.current?.abort();
                        setIsConvertingLocal(false);
                      }}
                      className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium"
                    >
                      Cancel
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={isConvertingLocal || isAnalyzing}
                    onClick={() => setStep(5)}
                    className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-medium"
                  >
                    Open Preview, Edit &amp; Scale Calibration
                  </button>
                </div>
              </div>

              {/* Scale Calibration Summary Card */}
              <div
                className={`rounded-xl p-5 border space-y-3 ${
                  calibration.calibrated
                    ? 'bg-emerald-500/10 border-emerald-500/30'
                    : 'bg-amber-500/10 border-amber-500/30'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="font-headline text-sm font-semibold text-white flex items-center gap-2">
                      <Ruler className={`w-4 h-4 ${calibration.calibrated ? 'text-emerald-400' : 'text-amber-400'}`} />
                      {calibration.calibrated
                        ? `Scale Calibrated — ${calibration.drawingWidthMeters} m × ${calibration.drawingHeightMeters} m`
                        : 'Scale Calibration Required (Feet, Inches, Millimetres, cm, or m)'}
                    </h3>
                    <p className={`text-xs text-slate-300 mt-0.5 ${calibration.calibrated ? 'font-mono' : ''}`}>
                      {calibration.calibrated && calibration.pixelsPerMeter
                        ? `${calibration.knownDistanceValue} ${calibration.unit} reference · Scale factor: ${calibration.pixelsPerMeter} px/m (${(1000 / calibration.pixelsPerMeter).toFixed(2)} mm/px)`
                        : 'Never guessed automatically — confirm a known drawing dimension (ft, in, mm) or confirm native CAD/BIM units before converting to 2D CAD.'}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {!calibration.calibrated && source.nativeSpanMeters && (
                      <button
                        type="button"
                        onClick={handleConfirmNativeScale}
                        className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold"
                      >
                        Confirm Native {source.detectedFormat} Units ({source.nativeSpanMeters.widthMeters}m × {source.nativeSpanMeters.heightMeters}m)
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setReviewMode('calibrate');
                        setStep(5);
                      }}
                      className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
                    >
                      {calibration.calibrated ? 'Recalibrate Scale' : 'Open 2-Point Calibration Tool'}
                    </button>
                  </div>
                </div>
              </div>

              {/* Optional External Vision AI (Secondary / Collapsible — Not Required) */}
              <details className="bg-[#11161f] border border-slate-800 rounded-xl p-4 group">
                <summary className="list-none cursor-pointer flex items-center justify-between text-xs font-semibold text-slate-300">
                  <span className="flex items-center gap-2">
                    <Cpu className="w-4 h-4 text-slate-400" />
                    Optional: External Vision AI Supplement (Not Required for Local Conversion)
                  </span>
                  <ChevronDown className="w-4 h-4 text-slate-400 transition group-open:rotate-180" />
                </summary>
                <div className="pt-3 mt-3 border-t border-slate-800 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-[11px] text-slate-400">
                      Optionally supplement local OpenCV/Tesseract output with server-side Vision AI for custom electrical symbol legends ({symbolMappings.filter((s) => s.enabled).length} mapped).
                    </p>
                    <div className="flex items-center gap-2">
                      {providerStatus && (
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-medium ${
                            providerStatus.configured
                              ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                              : 'bg-slate-800 text-slate-400 border border-slate-700'
                          }`}
                        >
                          {providerStatus.configured
                            ? `${providerStatus.provider === 'kimi' ? 'Kimi' : 'Vision AI'} (${providerStatus.model})`
                            : 'External AI Optional / Offline'}
                        </span>
                      )}
                      <button
                        type="button"
                        disabled={isCheckingProvider}
                        onClick={() => void handleRecheckProvider()}
                        className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-[11px]"
                      >
                        {isCheckingProvider ? 'Checking...' : 'Check'}
                      </button>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={isAnalyzing || isConvertingLocal}
                      onClick={() => void handleRunAiAnalysis()}
                      className="px-3.5 py-1.5 rounded-lg bg-sky-700 hover:bg-sky-600 disabled:opacity-50 text-white text-xs font-medium flex items-center gap-1.5"
                    >
                      {isAnalyzing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                      Run Optional Vision AI
                    </button>
                    {vectorExtraction?.sourceKind === 'vector-pdf' && (
                      <button
                        type="button"
                        onClick={handleExtractVectorPdfDirectly}
                        className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs"
                      >
                        Direct Client PDF Vector Seed
                      </button>
                    )}
                    {isAnalyzing && (
                      <button
                        type="button"
                        onClick={handleCancelAiAnalysis}
                        className="px-3 py-1.5 rounded-lg bg-slate-800 text-slate-200 text-xs"
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                </div>
              </details>
            </div>
          )}

          {/* STEP 5: INTERACTIVE REVIEW, CALIBRATION & GENERATE 2D */}
          {step === 5 && source && (
            <div className="space-y-3">
              {/* Top Status & Calibration Bar */}
              <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
                <div className="md:col-span-7 bg-[#11161f] border border-slate-800 rounded-xl p-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-3 text-xs">
                    <span className="text-emerald-400 font-semibold">
                      Confirmed: {stats.approved}
                    </span>
                    <span className="text-amber-400 font-semibold">
                      Uncertain: {stats.uncertain}
                    </span>
                    <span className="text-rose-400/90">Rejected: {stats.rejected}</span>
                  </div>
                  {stats.uncertain > 0 && (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleBulkStatusForUncertain('approved')}
                        className="px-2.5 py-1 rounded bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/30 text-emerald-300 text-[11px] font-medium"
                      >
                        Approve Uncertain ({stats.uncertain})
                      </button>
                      <button
                        type="button"
                        onClick={() => handleBulkStatusForUncertain('rejected')}
                        className="px-2.5 py-1 rounded bg-rose-600/15 hover:bg-rose-600/25 border border-rose-500/30 text-rose-300 text-[11px] font-medium"
                      >
                        Reject Uncertain
                      </button>
                    </div>
                  )}
                </div>

                <div
                  className={`md:col-span-5 rounded-xl p-3 border text-xs flex flex-wrap items-center justify-between gap-2 ${
                    calibration.calibrated
                      ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                      : 'bg-amber-500/10 border-amber-500/40 text-amber-200'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="font-semibold">
                      {calibration.calibrated
                        ? (() => {
                            const wM =
                              qualityReport.metrics.calibratedSiteWidthMeters ??
                              calibration.calibratedSiteWidthMeters ??
                              calibration.drawingWidthMeters;
                            const hM =
                              qualityReport.metrics.calibratedSiteHeightMeters ??
                              calibration.calibratedSiteHeightMeters ??
                              calibration.drawingHeightMeters;
                            return `Calibrated Site: ${(wM * 3.28084).toFixed(1)} ft × ${(hM * 3.28084).toFixed(1)} ft (${wM.toFixed(2)} m × ${hM.toFixed(2)} m)`;
                          })()
                        : 'Scale NOT Calibrated'}
                    </div>
                    <div className="text-[11px] opacity-85 truncate">
                      {calibration.calibrated && calibration.pixelsPerMeter
                        ? calibration.method === 'dual-axis'
                          ? `Dual-Axis H×V (${calibration.knownWidthValue} ${calibration.unit} × ${calibration.knownHeightValue} ${calibration.unit}) · ${calibration.pixelsPerMeter} px/m`
                          : `${calibration.knownDistanceValue} ${calibration.unit} · ${calibration.pixelsPerMeter} px/m`
                        : 'Set Overall Site H×V (e.g. 30 ft × 60 ft) or pick 2 reference points'}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    {!calibration.calibrated && source.nativeSpanMeters && (
                      <button
                        type="button"
                        onClick={handleConfirmNativeScale}
                        className="px-2 py-1 rounded text-[11px] font-semibold bg-indigo-600 hover:bg-indigo-500 text-white"
                        title={`Confirm native ${source.detectedFormat} unit dimensions`}
                      >
                        Confirm {source.detectedFormat} Units
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setShowSiteCalForm((prev) => !prev);
                        setCalError(null);
                      }}
                      className="px-2.5 py-1 rounded text-[11px] font-semibold bg-sky-600 hover:bg-sky-500 text-white shrink-0"
                      title="Calibrate horizontal width and vertical length (e.g. 30 ft × 60 ft) directly to the building footprint"
                    >
                      Site H × V
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShowSiteCalForm(false);
                        setReviewMode('calibrate');
                      }}
                      className={`px-2.5 py-1 rounded text-[11px] font-semibold shrink-0 ${
                        calibration.calibrated
                          ? 'bg-[#0d1117] border border-slate-700 text-white hover:border-slate-500'
                          : 'bg-amber-500 hover:bg-amber-400 text-slate-950'
                      }`}
                    >
                      {calibration.calibrated ? '2-Point' : '2-Point Scale'}
                    </button>
                  </div>
                </div>
              </div>

              {/* Dual-Axis Overall Site Calibration Strip (Horizontal × Vertical e.g. 30 ft × 60 ft) */}
              {showSiteCalForm && (
                <form
                  onSubmit={handleApplyDualAxisSiteCalibration}
                  className="bg-sky-500/10 border border-sky-500/40 rounded-xl p-3 flex flex-wrap items-center justify-between gap-2"
                >
                  <div className="space-y-0.5">
                    <div className="text-xs text-sky-200 font-semibold">
                      Overall Building / Site Scale Calibration (Horizontal Width × Vertical Length)
                    </div>
                    <div className="text-[11px] text-slate-300">
                      Locks horizontal and vertical axes directly to the exterior building footprint (e.g. 30 ft × 60 ft) and keeps the original drawing aligned underneath.
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="flex items-center gap-1 text-[11px] text-slate-300">
                      <span>H:</span>
                      <input
                        type="number"
                        step="any"
                        min="1"
                        required
                        value={siteWidthInput}
                        onChange={(e) => setSiteWidthInput(e.target.value)}
                        className="w-20 px-2 py-1 text-xs rounded bg-[#0d1117] border border-slate-600 text-white"
                        placeholder="30"
                      />
                    </label>
                    <span className="text-slate-400 text-xs">×</span>
                    <label className="flex items-center gap-1 text-[11px] text-slate-300">
                      <span>V:</span>
                      <input
                        type="number"
                        step="any"
                        min="1"
                        required
                        value={siteHeightInput}
                        onChange={(e) => setSiteHeightInput(e.target.value)}
                        className="w-20 px-2 py-1 text-xs rounded bg-[#0d1117] border border-slate-600 text-white"
                        placeholder="60"
                      />
                    </label>
                    <select
                      value={siteCalUnitInput}
                      onChange={(e) => setSiteCalUnitInput(e.target.value as DrawingMeasurementUnit)}
                      className="px-2 py-1 text-xs rounded bg-[#0d1117] border border-slate-600 text-white"
                    >
                      {UNIT_OPTIONS.map((u) => (
                        <option key={u.value} value={u.value}>
                          {u.value}
                        </option>
                      ))}
                    </select>
                    <button
                      type="submit"
                      className="px-3 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
                    >
                      Apply Site Scale
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShowSiteCalForm(false);
                        setCalError(null);
                      }}
                      className="px-2 py-1 rounded bg-slate-800 text-slate-300 text-xs"
                    >
                      Cancel
                    </button>
                  </div>
                  {calError && (
                    <div className="w-full text-[11px] text-rose-300 mt-1">{calError}</div>
                  )}
                </form>
              )}

              {/* Inline 2-Point Calibration Distance Input Modal Strip */}
              {pendingCalPoints && (
                <form
                  onSubmit={handleApplyCalibration}
                  className="bg-emerald-500/10 border border-emerald-500/40 rounded-xl p-3 flex flex-wrap items-center justify-between gap-2"
                >
                  <div className="space-y-1">
                    <div className="text-xs text-emerald-200 font-medium">
                      2 reference points selected! Enter the known drawing dimension between Point A and Point B (supports ft, in, mm, cm, m):
                    </div>
                    {model.dimensions.filter((d) => typeof d.parsedMeters === 'number' && d.parsedMeters > 0).length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-300">
                        <span className="text-slate-400">Detected drawing dimensions:</span>
                        {model.dimensions
                          .filter((d) => typeof d.parsedMeters === 'number' && d.parsedMeters > 0)
                          .slice(0, 6)
                          .map((d) => (
                            <button
                              key={d.id}
                              type="button"
                              onClick={() => {
                                const u = d.unitDetected || 'm';
                                setCalUnitInput(u);
                                const val =
                                  u === 'mm'
                                    ? Math.round((d.parsedMeters || 0) * 1000)
                                    : u === 'cm'
                                      ? Math.round((d.parsedMeters || 0) * 100)
                                      : u === 'ft'
                                        ? Number(((d.parsedMeters || 0) * 3.28084).toFixed(2))
                                        : u === 'in'
                                          ? Number(((d.parsedMeters || 0) / 0.0254).toFixed(1))
                                          : Number((d.parsedMeters || 0).toFixed(2));
                                setCalDistanceInput(String(val));
                              }}
                              className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-emerald-300"
                              title="Click to populate this detected drawing dimension"
                            >
                              {d.labelText}
                            </button>
                          ))}
                      </div>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="number"
                      step="any"
                      min="0.01"
                      required
                      value={calDistanceInput}
                      onChange={(e) => setCalDistanceInput(e.target.value)}
                      placeholder="e.g. 30 or 60"
                      className="w-32 px-2.5 py-1 text-xs rounded bg-[#0d1117] border border-slate-600 text-white"
                    />
                    <select
                      value={calUnitInput}
                      onChange={(e) => setCalUnitInput(e.target.value as DrawingMeasurementUnit)}
                      className="px-2 py-1 text-xs rounded bg-[#0d1117] border border-slate-600 text-white"
                    >
                      {UNIT_OPTIONS.map((u) => (
                        <option key={u.value} value={u.value}>
                          {u.value}
                        </option>
                      ))}
                    </select>
                    <button
                      type="submit"
                      className="px-3 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
                    >
                      Apply Scale
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setPendingCalPoints(null);
                        setCalError(null);
                      }}
                      className="px-2 py-1 rounded bg-slate-800 text-slate-300 text-xs"
                    >
                      Cancel
                    </button>
                  </div>
                  {calError && (
                    <div className="w-full text-[11px] text-rose-300 mt-1">{calError}</div>
                  )}
                </form>
              )}

              {/* Reconstruction Fidelity, Overall Site & Room Dimension Accuracy Gate */}
              <div
                className={`rounded-xl p-3 border text-xs space-y-2 ${
                  qualityReport.status === 'ready'
                    ? 'bg-[#11161f] border-slate-800 text-slate-200'
                    : 'bg-rose-500/10 border-rose-500/40 text-rose-200'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-semibold flex items-center gap-2">
                    <span>
                      Validated Accuracy Score: {qualityReport.score}% (
                      {qualityReport.status === 'ready'
                        ? 'Ready for 2D CAD'
                        : qualityReport.status === 'incomplete'
                        ? 'Validation Failed — Correction Required'
                        : 'No Geometry Yet'}
                      )
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2.5 text-[11px] text-slate-300">
                    <span>
                      Walls: <strong>{qualityReport.metrics.approvedWalls}</strong> (
                      {qualityReport.metrics.externalWalls} ext / {qualityReport.metrics.internalWalls} int
                      {qualityReport.metrics.angledOrCurvedWalls > 0
                        ? ` / ${qualityReport.metrics.angledOrCurvedWalls} angled-curved`
                        : ''}
                      )
                    </span>
                    <span>
                      Rooms: <strong>{qualityReport.metrics.approvedRooms}</strong>
                      {(qualityReport.metrics.validatedRoomsCount ?? 0) > 0 && (
                        <span className="text-emerald-400"> · {qualityReport.metrics.validatedRoomsCount} matched</span>
                      )}
                      {(qualityReport.metrics.mismatchedRoomsCount ?? 0) > 0 && (
                        <span className="text-amber-400"> · {qualityReport.metrics.mismatchedRoomsCount} mismatch</span>
                      )}
                    </span>
                    <span>Openings: <strong>{qualityReport.metrics.approvedOpenings}</strong></span>
                    <span>Cols: <strong>{qualityReport.metrics.approvedColumns}</strong></span>
                    <span>Stairs: <strong>{model.staircases.filter((s) => s.status === 'approved').length}</strong></span>
                    <span>Dims: <strong>{model.dimensions.filter((d) => d.status === 'approved').length}</strong></span>
                  </div>
                </div>
                {qualityReport.blockers.length > 0 && (
                  <div className="space-y-1">
                    {qualityReport.blockers.map((b, i) => (
                      <div key={i} className="flex items-start gap-1.5 text-[11px] text-rose-200 font-medium">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-rose-400" />
                        <span>{b}</span>
                      </div>
                    ))}
                  </div>
                )}
                {qualityReport.warnings.length > 0 && (
                  <div className="space-y-0.5 pt-1 border-t border-slate-800/80">
                    {qualityReport.warnings.slice(0, 5).map((w, i) => (
                      <div key={i} className="flex items-start gap-1.5 text-[11px] text-amber-200/95">
                        <AlertTriangle className="w-3 h-3 shrink-0 mt-0.5 text-amber-400" />
                        <span>{w}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Unsupported Drawing Elements Notice (Never Silently Discarded) */}
              {((model.unsupportedElements && model.unsupportedElements.length > 0) ||
                (source.unsupportedElements && source.unsupportedElements.length > 0)) && (
                <div className="bg-amber-500/10 border border-amber-500/35 rounded-lg px-3 py-2 text-[11px] text-amber-200 space-y-1">
                  <div className="font-semibold flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-400" />
                    <span>Unsupported Drawing Elements Reported (Not Silently Discarded)</span>
                  </div>
                  {(model.unsupportedElements ?? source.unsupportedElements ?? []).map((el, idx) => (
                    <div key={idx} className="pl-5 text-[11px] text-amber-100/90">
                      • <strong>{el.entityType}</strong> (×{el.count}): {el.reason}
                    </div>
                  ))}
                </div>
              )}

              {/* Warnings from Conversion */}
              {model.warnings.length > 0 && (
                <div className="bg-amber-500/10 border border-amber-500/25 rounded-lg px-3 py-2 text-[11px] text-amber-200 space-y-0.5">
                  {model.warnings.map((w, idx) => (
                    <div key={idx} className="flex items-start gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-400" />
                      <span>{w}</span>
                    </div>
                  ))}
                </div>
              )}

              <DrawingReviewCanvas
                source={source}
                model={model}
                calibration={calibration}
                symbolMappings={symbolMappings}
                layers={layers}
                mode={reviewMode}
                onChangeMode={setReviewMode}
                onChangeModel={handleModelChange}
                onChangeLayers={setLayers}
                canUndo={historyPast.length > 0}
                canRedo={historyFuture.length > 0}
                onUndo={handleUndo}
                onRedo={handleRedo}
                onDeduplicateWalls={handleDeduplicateWalls}
                onRecalculateRooms={handleRecalculateRooms}
                onCalibrationPairPicked={(pointA, pointB) => {
                  setPendingCalPoints({ pointA, pointB });
                  setCalError(null);
                }}
              />
            </div>
          )}
        </div>

        {/* Modal Footer */}
        <div className="px-5 py-3 border-t border-slate-800 bg-[#11161f] flex items-center justify-between gap-3">
          <div className="text-[11px] text-slate-400 hidden sm:block">
            {qualityReport.status === 'ready' && calibration.calibrated ? (
              <>
                Scale calibrated ({calibration.drawingWidthMeters} m × {calibration.drawingHeightMeters} m). Only <span className="text-emerald-400 font-medium">Confirmed</span> geometry converts to editable 2D Blue Space CAD.
              </>
            ) : qualityReport.status === 'ready' && !calibration.calibrated ? (
              <span className="text-amber-300 font-medium">
                Scale calibration required before generating 2D CAD — click &ldquo;Calibrate Scale&rdquo; to set a real reference dimension.
              </span>
            ) : (
              <span className="text-rose-300 font-medium">
                Incomplete detection blocked from generating — run AI/vector extraction or trace &amp; confirm walls first.
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 ml-auto">
            {step > 1 && (
              <button
                type="button"
                onClick={() => setStep((s) => Math.max(1, s - 1))}
                className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium flex items-center gap-1"
              >
                <ArrowLeft className="w-3.5 h-3.5" /> Back
              </button>
            )}

            {step < 5 ? (
              <button
                type="button"
                disabled={
                  (step === 1 && !metadata.projectName.trim()) ||
                  (step === 2 && !source) ||
                  (step === 4 && (!source || isAnalyzing))
                }
                onClick={() => setStep((s) => Math.min(5, s + 1))}
                className="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-40 text-white text-xs font-semibold flex items-center gap-1"
              >
                Continue <ArrowRight className="w-3.5 h-3.5" />
              </button>
            ) : (
              <>
                <button
                  type="button"
                  disabled={qualityReport.status !== 'ready' || !calibration.calibrated || isGenerating}
                  onClick={handleExportPreviewDxf}
                  className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 border border-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5"
                  title={
                    !calibration.calibrated
                      ? 'Complete 2-point scale calibration before exporting DXF'
                      : cadCapabilities?.dwgReady
                        ? 'Export validated editable AutoCAD DXF (native DWG also available from Studio Export menu)'
                        : 'Export validated editable AutoCAD DXF (opens in AutoCAD, LibreCAD, QCAD; DXF is never renamed as DWG)'
                  }
                >
                  <FileText className="w-3.5 h-3.5 text-sky-400" />
                  Export DXF (.dxf)
                </button>
                <button
                  type="button"
                  disabled={qualityReport.status !== 'ready' || !calibration.calibrated || isGenerating}
                  onClick={() => void handleGenerate2DModel()}
                  className="px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-semibold flex items-center gap-1.5 shadow-lg shadow-emerald-900/30"
                  title={
                    qualityReport.status !== 'ready'
                      ? qualityReport.blockers[0]
                      : !calibration.calibrated
                        ? 'Complete 2-point scale calibration before generating editable 2D CAD'
                        : 'Generate editable 2D Blue Space CAD model (3D opens after your 2D approval)'
                  }
                >
                  {isGenerating ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Layers className="w-4 h-4" />
                  )}
                  Convert to 2D CAD ({stats.approved})
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
