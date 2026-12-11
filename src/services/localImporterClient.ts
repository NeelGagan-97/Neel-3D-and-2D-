import {
  DrawingMeasurementUnit,
  IntermediateDrawingModel,
  OverallBuildingDimensions,
  UnsupportedDrawingElement,
  UploadedFormatCategory,
} from '../types/aiDrawing';
import { buildAuthenticatedHeaders } from './apiAuthHeaders';

export interface LocalImporterCapabilities {
  ok: boolean;
  apiFree: boolean;
  engines: {
    opencv: boolean;
    tesseractOcr: boolean;
    pymupdf: boolean;
    shapely: boolean;
    ezdxf: boolean;
    pillow: boolean;
    pillowHeif: boolean;
    ghostscript: boolean;
    hp2xx: boolean;
    gdalOgr2Ogr: boolean;
    dwgConverter: boolean;
    nativeSvgParser: boolean;
    nativeIfcParser: boolean;
    nativeHpglParser: boolean;
  };
  formats: {
    images: string[];
    documents: string[];
    cadNative: string[];
    cadExternalRequired: string[];
    bimNative: string[];
    bimExternalRequired: string[];
  };
}

export interface LocalImporterInspectResult {
  ok: true;
  detectedFormat: string;
  formatCategory: UploadedFormatCategory;
  previewDataUrl: string;
  widthPx: number;
  heightPx: number;
  pageCount: number;
  pageNumber: number;
  isVectorNative: boolean;
  nativeUnit?: DrawingMeasurementUnit | null;
  nativeSpanMeters?: { widthMeters: number; heightMeters: number; unit: DrawingMeasurementUnit } | null;
  unsupportedElements?: UnsupportedDrawingElement[];
}

export interface LocalImporterConvertResult extends LocalImporterInspectResult {
  model: Omit<IntermediateDrawingModel, 'version' | 'analyzedAt' | 'providerModel'> & {
    overallBuildingDimensions?: OverallBuildingDimensions | null;
    unsupportedElements?: UnsupportedDrawingElement[];
  };
}

export interface LocalImporterErrorResult {
  ok: false;
  code: string;
  detectedFormat?: string;
  formatCategory?: UploadedFormatCategory;
  error: string;
  suggestions?: string[];
}

export const SUPPORTED_UPLOAD_ACCEPT_ATTR =
  '.jpg,.jpeg,.png,.bmp,.tif,.tiff,.webp,.gif,.heic,.heif,.pdf,.svg,.eps,.ps,.dwg,.dxf,.dwf,.dwfx,.dgn,.plt,.hpgl,.hpg,.ifc,.rvt';

export const MAX_LOCAL_IMPORTER_BYTES = 25 * 1024 * 1024;

export async function fileToBase64(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export async function fetchLocalImporterCapabilities(
  signal?: AbortSignal
): Promise<LocalImporterCapabilities | null> {
  try {
    const headers = await buildAuthenticatedHeaders({ Accept: 'application/json' });
    const res = await fetch('/api/local-importer/capabilities', {
      method: 'GET',
      headers,
      signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as LocalImporterCapabilities;
    return data && data.ok ? data : null;
  } catch {
    return null;
  }
}

export async function inspectUploadedDrawingLocal(params: {
  file: File;
  pageNumber?: number;
  defaultUnit?: DrawingMeasurementUnit;
  signal?: AbortSignal;
}): Promise<LocalImporterInspectResult | LocalImporterErrorResult> {
  if (params.file.size <= 0) {
    return {
      ok: false,
      code: 'EMPTY_FILE',
      error: 'The selected file is empty.',
      suggestions: ['DXF (.dxf)', 'PDF (.pdf)', 'PNG (.png)', 'JPG (.jpg)', 'SVG (.svg)', 'IFC (.ifc)'],
    };
  }
  if (params.file.size > MAX_LOCAL_IMPORTER_BYTES) {
    return {
      ok: false,
      code: 'FILE_TOO_LARGE',
      error: `File exceeds the 25 MB limit (${(params.file.size / (1024 * 1024)).toFixed(1)} MB).`,
      suggestions: ['Compress or export a single floor plan sheet as PDF, DXF, or PNG under 25 MB'],
    };
  }

  const fileBase64 = await fileToBase64(params.file);
  const headers = await buildAuthenticatedHeaders({
    'Content-Type': 'application/json',
    Accept: 'application/json',
  });
  const res = await fetch('/api/local-importer/inspect', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      fileName: params.file.name,
      fileBase64,
      pageNumber: params.pageNumber ?? 1,
      defaultUnit: params.defaultUnit ?? 'm',
    }),
    signal: params.signal,
  });

  const payload = (await res.json().catch(() => null)) as
    | LocalImporterInspectResult
    | LocalImporterErrorResult
    | null;

  if (!payload) {
    return {
      ok: false,
      code: 'SERVER_ERROR',
      error: `Local importer returned HTTP ${res.status} with an unreadable response.`,
      suggestions: ['DXF (.dxf)', 'PDF (.pdf)', 'PNG (.png)', 'JPG (.jpg)'],
    };
  }
  return payload;
}

export async function runLocalArchitecturalConversion(params: {
  file?: File | null;
  preparedImageDataUrl?: string;
  fileName: string;
  pageNumber?: number;
  defaultUnit?: DrawingMeasurementUnit;
  signal?: AbortSignal;
}): Promise<LocalImporterConvertResult | LocalImporterErrorResult> {
  let fileBase64: string;
  let effectiveName = params.fileName;

  if (params.file) {
    fileBase64 = await fileToBase64(params.file);
  } else if (params.preparedImageDataUrl) {
    fileBase64 = params.preparedImageDataUrl;
    if (!/\.(png|jpe?g)$/i.test(effectiveName)) {
      effectiveName = `${effectiveName}.png`;
    }
  } else {
    return {
      ok: false,
      code: 'MISSING_FILE',
      error: 'No uploaded drawing file is available to convert.',
    };
  }

  const headers = await buildAuthenticatedHeaders({
    'Content-Type': 'application/json',
    Accept: 'application/json',
  });
  const res = await fetch('/api/local-importer/convert', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      fileName: effectiveName,
      fileBase64,
      pageNumber: params.pageNumber ?? 1,
      defaultUnit: params.defaultUnit ?? 'm',
    }),
    signal: params.signal,
  });

  const payload = (await res.json().catch(() => null)) as
    | LocalImporterConvertResult
    | LocalImporterErrorResult
    | null;

  if (!payload) {
    return {
      ok: false,
      code: 'SERVER_ERROR',
      error: `Local conversion engine returned HTTP ${res.status}.`,
    };
  }
  return payload;
}
