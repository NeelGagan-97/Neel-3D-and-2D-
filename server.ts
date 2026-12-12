import dotenv from 'dotenv';
dotenv.config();
dotenv.config({ path: '.env.local', override: false });
import express, { Request, Response } from 'express';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { GoogleGenAI, ThinkingLevel, Type, type Part } from '@google/genai';
import { generateValidatedProjectDxf } from './src/utils/dxfExporter';
import type { ProjectData } from './src/types/design';
import type { CatalogueCategory, ProductCatalogueItem } from './src/types/catalogue';
import {
  batchUpsertCentralProducts,
  deleteCentralManufacturer,
  deleteCentralProduct,
  ensureCatalogueMigratedToSupabaseOnStartup,
  getCatalogueMigrationStatus,
  getCatalogueSupabaseDiagnostics,
  getCauveryImportStatus,
  getCentralCatalogueData,
  isServerSupabaseConfigured,
  migrateLocalCatalogueToSupabase,
  requestPauseCauveryImport,
  resolveLocalCatalogueImagePath,
  runCauveryCatalogueImport,
  saveUploadedProductImage,
  upsertCentralManufacturer,
  upsertCentralProduct,
} from './src/server/cauveryCatalogueImporter';
import { verifyCatalogueApiRequest } from './src/server/cataloguePermissions';
import {
  ensureCloudProjectStorageProvisioned,
  getCloudProjectStorageStatus,
} from './src/server/supabaseProjectProvisioner';
import {
  handleAdminDeleteEmployee,
  handleAdminUpdateEmployee,
  handleSuperAdminSetEmployeeRole,
  verifyStrictSupabaseAdminRequest,
} from './src/server/adminEmployeeManagement';

const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const AI_DRAWING_MODEL = 'gemini-4-hydrogen';
const AI_FALLBACK_MODEL = 'gemini-3.1-flash-lite';
const DEFAULT_KIMI_VISION_MODEL = 'moonshot-v1-32k-vision-preview';
const DEFAULT_KIMI_API_BASE_URL = 'https://api.moonshot.ai/v1';
const AI_PROVIDER_TIMEOUT_MS = 90_000;
const MAX_IMAGE_BYTES = 15 * 1024 * 1024; // 15 MB decoded raster limit
const MAX_SAMPLE_IMAGE_BYTES = 2 * 1024 * 1024; // 2 MB per symbol sample
const MAX_SYMBOLS_PER_REQUEST = 80;
const MAX_SAMPLE_IMAGES_TO_SEND = 12;

function extractProviderErrorStatus(err: unknown): number {
  if (err && typeof err === 'object') {
    const maybeStatus = (err as { status?: unknown }).status;
    if (typeof maybeStatus === 'number' && Number.isFinite(maybeStatus)) {
      return maybeStatus;
    }
    const maybeCode = (err as { code?: unknown }).code;
    if (typeof maybeCode === 'number' && Number.isFinite(maybeCode)) {
      return maybeCode;
    }
    const msg = typeof (err as { message?: unknown }).message === 'string'
      ? (err as { message: string }).message
      : '';
    if (/\b504\b|TIMEOUT|timed out|AbortError/i.test(msg)) return 504;
    if (/\b503\b|UNAVAILABLE|overloaded|high demand/i.test(msg)) return 503;
    if (/\b429\b|RESOURCE_EXHAUSTED|rate limit/i.test(msg)) return 429;
    if (/\b401\b|UNAUTHENTICATED|invalid_api_key|incorrect api key/i.test(msg)) return 401;
    if (/\b403\b|PERMISSION_DENIED/i.test(msg)) return 403;
    if (/\b400\b|INVALID_ARGUMENT|API_KEY_INVALID/i.test(msg)) return 400;
  }
  return 502;
}

function isRetryableProviderStatus(status: number): boolean {
  return status === 503 || status === 500 || status === 502 || status === 504 || status === 429;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          const timeoutErr = new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)}s`);
          (timeoutErr as Error & { status?: number; code?: string }).status = 504;
          (timeoutErr as Error & { status?: number; code?: string }).code = 'AI_TIMEOUT';
          reject(timeoutErr);
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function runWithTransientRetry<T>(
  attempts: Array<{ label: string; run: () => Promise<T> }>,
  baseDelayMs = 900
): Promise<{ result: T; label: string }> {
  let lastError: unknown;
  for (let i = 0; i < attempts.length; i += 1) {
    const attempt = attempts[i];
    try {
      const result = await attempt.run();
      return { result, label: attempt.label };
    } catch (err) {
      lastError = err;
      const status = extractProviderErrorStatus(err);
      const isLast = i === attempts.length - 1;
      if (isLast || !isRetryableProviderStatus(status)) {
        throw err;
      }
      const jitter = Math.floor(Math.random() * 250);
      const delay = baseDelayMs * Math.pow(2, Math.min(i, 2)) + jitter;
      await sleep(delay);
    }
  }
  throw lastError;
}

function getConfiguredGeminiApiKey(): string | null {
  const raw = process.env.GEMINI_API_KEY?.trim();
  if (!raw || raw === 'MY_GEMINI_API_KEY' || raw.length < 10) {
    return null;
  }
  return raw;
}

function isSafeHttpsExternalUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
      /^169\.254\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

interface KimiProviderConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
}

function getConfiguredKimiConfig(): KimiProviderConfig | null {
  const raw = (process.env.KIMI_API_KEY || process.env.MOONSHOT_API_KEY || '').trim();
  if (!raw || raw === 'MY_KIMI_API_KEY' || raw.length < 10) {
    return null;
  }
  const rawBase = (process.env.KIMI_API_BASE_URL || DEFAULT_KIMI_API_BASE_URL).trim().replace(/\/+$/, '');
  const baseUrl = isSafeHttpsExternalUrl(rawBase) ? rawBase : DEFAULT_KIMI_API_BASE_URL;
  const model = (process.env.KIMI_VISION_MODEL || DEFAULT_KIMI_VISION_MODEL).trim() || DEFAULT_KIMI_VISION_MODEL;
  return { apiKey: raw, baseUrl, model };
}

export interface ResolvedAiDrawingProvider {
  configured: boolean;
  provider: 'gemini' | 'kimi' | 'none';
  availableProviders: Array<'gemini' | 'kimi'>;
  model: string;
  geminiApiKey: string | null;
  kimiConfig: KimiProviderConfig | null;
}

export function resolveAiDrawingProvider(): ResolvedAiDrawingProvider {
  const geminiApiKey = getConfiguredGeminiApiKey();
  const kimiConfig = getConfiguredKimiConfig();
  const availableProviders: Array<'gemini' | 'kimi'> = [];
  if (geminiApiKey) availableProviders.push('gemini');
  if (kimiConfig) availableProviders.push('kimi');

  const preferred = (process.env.AI_DRAWING_PROVIDER || 'auto').trim().toLowerCase();

  if (preferred === 'kimi') {
    if (kimiConfig) {
      return {
        configured: true,
        provider: 'kimi',
        availableProviders,
        model: kimiConfig.model,
        geminiApiKey,
        kimiConfig,
      };
    }
    return {
      configured: false,
      provider: 'none',
      availableProviders,
      model: (process.env.KIMI_VISION_MODEL || DEFAULT_KIMI_VISION_MODEL).trim() || DEFAULT_KIMI_VISION_MODEL,
      geminiApiKey,
      kimiConfig,
    };
  }

  if (preferred === 'gemini') {
    if (geminiApiKey) {
      return {
        configured: true,
        provider: 'gemini',
        availableProviders,
        model: AI_DRAWING_MODEL,
        geminiApiKey,
        kimiConfig,
      };
    }
    return {
      configured: false,
      provider: 'none',
      availableProviders,
      model: AI_DRAWING_MODEL,
      geminiApiKey,
      kimiConfig,
    };
  }

  // auto mode: prefer Gemini when configured, or Kimi when Kimi is the configured provider
  if (geminiApiKey) {
    return {
      configured: true,
      provider: 'gemini',
      availableProviders,
      model: AI_DRAWING_MODEL,
      geminiApiKey,
      kimiConfig,
    };
  }
  if (kimiConfig) {
    return {
      configured: true,
      provider: 'kimi',
      availableProviders,
      model: kimiConfig.model,
      geminiApiKey,
      kimiConfig,
    };
  }

  return {
    configured: false,
    provider: 'none',
    availableProviders,
    model: AI_DRAWING_MODEL,
    geminiApiKey: null,
    kimiConfig: null,
  };
}

function extractJsonObjectFromText(rawText: string): unknown {
  const trimmed = rawText.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced && fenced[1]) {
      return JSON.parse(fenced[1].trim());
    }
    const firstBrace = trimmed.indexOf('{');
    const lastBrace = trimmed.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
    }
    throw new Error('Malformed JSON output from vision model.');
  }
}

async function invokeKimiVisionAnalysis(
  kimi: KimiProviderConfig,
  promptText: string,
  mimeType: 'image/png' | 'image/jpeg',
  cleanBase64: string,
  sampleImages: Array<{ id: string; code: string; name: string; base64: string; mime: 'image/png' | 'image/jpeg' }>
): Promise<string> {
  const contentParts: Array<Record<string, unknown>> = [
    {
      type: 'text',
      text:
        promptText +
        '\n\nRETURN ONLY VALID RAW JSON matching keys: summary, warnings, titleBlock, legendEntries, walls, rooms, openings, columns, staircases, furniture, symbols, wiringPaths, dimensions, textLabels. Do not wrap in prose.',
    },
    {
      type: 'image_url',
      image_url: {
        url: `data:${mimeType};base64,${cleanBase64}`,
      },
    },
  ];

  for (const sym of sampleImages) {
    contentParts.push({
      type: 'text',
      text: `Reference symbol image for id="${sym.id}", code="${sym.code}", name="${sym.name}":`,
    });
    contentParts.push({
      type: 'image_url',
      image_url: {
        url: `data:${sym.mime};base64,${sym.base64}`,
      },
    });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), AI_PROVIDER_TIMEOUT_MS);
  try {
    const res = await fetch(`${kimi.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${kimi.apiKey}`,
      },
      body: JSON.stringify({
        model: kimi.model,
        temperature: 0.1,
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content:
              'You are a precision CAD and MEP architectural drawing extractor. Return strictly valid JSON with normalized coordinates in [0, 1].',
          },
          {
            role: 'user',
            content: contentParts,
          },
        ],
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const err = new Error(`Kimi Vision API returned HTTP ${res.status}`);
      (err as Error & { status?: number }).status = res.status;
      throw err;
    }

    const payload = (await res.json()) as {
      choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }>;
    };
    const msgContent = payload.choices?.[0]?.message?.content;
    if (typeof msgContent === 'string') return msgContent;
    if (Array.isArray(msgContent)) {
      return msgContent.map((part) => (typeof part?.text === 'string' ? part.text : '')).join('\n');
    }
    return '';
  } finally {
    clearTimeout(timer);
  }
}

async function verifyProviderLiveConnection(
  resolved: ResolvedAiDrawingProvider
): Promise<{ ok: boolean; statusCode: string; httpStatus: number; message: string }> {
  if (!resolved.configured || resolved.provider === 'none') {
    return {
      ok: false,
      statusCode: 'AI_NOT_CONFIGURED',
      httpStatus: 503,
      message:
        'No server Vision AI API key is configured. Configure GEMINI_API_KEY or KIMI_API_KEY on the server environment to enable automatic AI drawing analysis.',
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    if (resolved.provider === 'kimi' && resolved.kimiConfig) {
      const res = await fetch(`${resolved.kimiConfig.baseUrl}/models`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${resolved.kimiConfig.apiKey}`,
          Accept: 'application/json',
        },
        signal: controller.signal,
      });
      if (res.ok) {
        return {
          ok: true,
          statusCode: 'READY',
          httpStatus: 200,
          message: `Kimi Vision AI (${resolved.model}) connection verified and ready.`,
        };
      }
      if (res.status === 401) {
        return {
          ok: false,
          statusCode: 'AI_AUTH_FAILED',
          httpStatus: 401,
          message: 'Kimi API key authentication failed (HTTP 401). Check KIMI_API_KEY on the server.',
        };
      }
      if (res.status === 403) {
        return {
          ok: false,
          statusCode: 'AI_PERMISSION_DENIED',
          httpStatus: 403,
          message: 'Kimi API key lacks required model permissions (HTTP 403).',
        };
      }
      return {
        ok: false,
        statusCode: 'AI_PROVIDER_ERROR',
        httpStatus: 502,
        message: `Kimi Vision API returned HTTP ${res.status} during connection verification.`,
      };
    }

    if (resolved.provider === 'gemini' && resolved.geminiApiKey) {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(AI_DRAWING_MODEL)}`,
        {
          method: 'GET',
          headers: {
            'x-goog-api-key': resolved.geminiApiKey,
            'User-Agent': 'aistudio-build',
            Accept: 'application/json',
          },
          signal: controller.signal,
        }
      );
      if (res.ok) {
        return {
          ok: true,
          statusCode: 'READY',
          httpStatus: 200,
          message: `Vision AI (${resolved.model}) connection verified and ready.`,
        };
      }
      if (res.status === 400 || res.status === 401) {
        return {
          ok: false,
          statusCode: 'AI_AUTH_FAILED',
          httpStatus: 401,
          message: 'Gemini API key authentication failed. Verify GEMINI_API_KEY in server secrets.',
        };
      }
      if (res.status === 403) {
        return {
          ok: false,
          statusCode: 'AI_PERMISSION_DENIED',
          httpStatus: 403,
          message: 'Gemini API key permission denied (HTTP 403). Verify key access and billing.',
        };
      }
      return {
        ok: false,
        statusCode: 'AI_PROVIDER_ERROR',
        httpStatus: 502,
        message: `Gemini API returned HTTP ${res.status} during connection verification.`,
      };
    }

    return {
      ok: false,
      statusCode: 'AI_NOT_CONFIGURED',
      httpStatus: 503,
      message: 'Vision AI provider is not configured on the server.',
    };
  } catch {
    return {
      ok: false,
      statusCode: 'AI_PROVIDER_ERROR',
      httpStatus: 502,
      message: 'Timed out or could not reach the upstream Vision AI provider during verification.',
    };
  } finally {
    clearTimeout(timer);
  }
}

function applyAiDrawingCorsHeaders(req: Request, res: Response): void {
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
  const allowListRaw = (process.env.ALLOWED_CORS_ORIGINS || '').trim();
  const appUrlOrigin = (() => {
    try {
      return process.env.APP_URL ? new URL(process.env.APP_URL).origin : '';
    } catch {
      return '';
    }
  })();

  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, Authorization');
  res.setHeader('Access-Control-Max-Age', '86400');

  if (!origin) return;

  if (allowListRaw === '*') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    return;
  }

  const allowedOrigins = new Set(
    allowListRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );
  if (appUrlOrigin) allowedOrigins.add(appUrlOrigin);

  const reqHost = req.headers.host || '';
  const sameOriginHttp = reqHost ? `http://${reqHost}` : '';
  const sameOriginHttps = reqHost ? `https://${reqHost}` : '';
  if (sameOriginHttp) allowedOrigins.add(sameOriginHttp);
  if (sameOriginHttps) allowedOrigins.add(sameOriginHttps);

  if (allowedOrigins.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
}

function isAllowedRasterMime(mime: unknown): mime is 'image/png' | 'image/jpeg' {
  return mime === 'image/png' || mime === 'image/jpeg';
}

function validateBase64Raster(
  base64: unknown,
  mimeType: 'image/png' | 'image/jpeg',
  maxBytes: number
): { valid: true; cleanBase64: string; bytes: number } | { valid: false; error: string } {
  if (typeof base64 !== 'string' || base64.length < 32) {
    return { valid: false, error: 'Missing or invalid base64 image payload.' };
  }
  const clean = base64.replace(/^data:image\/(?:png|jpeg);base64,/i, '').replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/=]+$/.test(clean)) {
    return { valid: false, error: 'Image payload contains invalid base64 characters.' };
  }
  const approxBytes = Math.floor((clean.length * 3) / 4);
  if (approxBytes > maxBytes) {
    return {
      valid: false,
      error: `Image payload exceeds maximum allowed size of ${Math.round(maxBytes / (1024 * 1024))} MB.`,
    };
  }
  const headerBuf = Buffer.from(clean.slice(0, 24), 'base64');
  if (mimeType === 'image/png') {
    const isPng =
      headerBuf.length >= 8 &&
      headerBuf[0] === 0x89 &&
      headerBuf[1] === 0x50 &&
      headerBuf[2] === 0x4e &&
      headerBuf[3] === 0x47;
    if (!isPng) {
      return { valid: false, error: 'Uploaded PNG image header does not match PNG signature.' };
    }
  } else {
    const isJpeg =
      headerBuf.length >= 3 &&
      headerBuf[0] === 0xff &&
      headerBuf[1] === 0xd8 &&
      headerBuf[2] === 0xff;
    if (!isJpeg) {
      return { valid: false, error: 'Uploaded JPEG image header does not match JPEG signature.' };
    }
  }
  return { valid: true, cleanBase64: clean, bytes: approxBytes };
}

function sanitizeText(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').trim().slice(0, maxLen);
}

const ANALYSIS_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    summary: { type: Type.STRING },
    warnings: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
    titleBlock: {
      type: Type.OBJECT,
      properties: {
        drawingTitle: { type: Type.STRING },
        drawingNumber: { type: Type.STRING },
        scaleText: { type: Type.STRING },
        unitText: { type: Type.STRING },
        revision: { type: Type.STRING },
        projectTitle: { type: Type.STRING },
      },
    },
    legendEntries: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          code: { type: Type.STRING },
          label: { type: Type.STRING },
          description: { type: Type.STRING },
          confidence: { type: Type.NUMBER },
        },
        required: ['code', 'label', 'confidence'],
      },
    },
    walls: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          x1: { type: Type.NUMBER },
          y1: { type: Type.NUMBER },
          x2: { type: Type.NUMBER },
          y2: { type: Type.NUMBER },
          wallKind: { type: Type.STRING },
          isCurvedSegment: { type: Type.BOOLEAN },
          confidence: { type: Type.NUMBER },
          note: { type: Type.STRING },
        },
        required: ['x1', 'y1', 'x2', 'y2', 'wallKind', 'confidence'],
      },
    },
    rooms: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          name: { type: Type.STRING },
          roomType: { type: Type.STRING },
          x: { type: Type.NUMBER },
          y: { type: Type.NUMBER },
          width: { type: Type.NUMBER },
          height: { type: Type.NUMBER },
          polygon: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                x: { type: Type.NUMBER },
                y: { type: Type.NUMBER },
              },
              required: ['x', 'y'],
            },
          },
          confidence: { type: Type.NUMBER },
          note: { type: Type.STRING },
        },
        required: ['name', 'roomType', 'x', 'y', 'width', 'height', 'confidence'],
      },
    },
    openings: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          kind: { type: Type.STRING },
          x: { type: Type.NUMBER },
          y: { type: Type.NUMBER },
          widthNorm: { type: Type.NUMBER },
          rotationDeg: { type: Type.NUMBER },
          confidence: { type: Type.NUMBER },
          note: { type: Type.STRING },
        },
        required: ['kind', 'x', 'y', 'widthNorm', 'rotationDeg', 'confidence'],
      },
    },
    columns: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          label: { type: Type.STRING },
          x: { type: Type.NUMBER },
          y: { type: Type.NUMBER },
          widthNorm: { type: Type.NUMBER },
          heightNorm: { type: Type.NUMBER },
          confidence: { type: Type.NUMBER },
        },
        required: ['label', 'x', 'y', 'widthNorm', 'heightNorm', 'confidence'],
      },
    },
    staircases: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          label: { type: Type.STRING },
          x: { type: Type.NUMBER },
          y: { type: Type.NUMBER },
          widthNorm: { type: Type.NUMBER },
          heightNorm: { type: Type.NUMBER },
          rotationDeg: { type: Type.NUMBER },
          steps: { type: Type.NUMBER },
          confidence: { type: Type.NUMBER },
        },
        required: ['label', 'x', 'y', 'widthNorm', 'heightNorm', 'rotationDeg', 'confidence'],
      },
    },
    furniture: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          kind: { type: Type.STRING },
          label: { type: Type.STRING },
          x: { type: Type.NUMBER },
          y: { type: Type.NUMBER },
          widthNorm: { type: Type.NUMBER },
          heightNorm: { type: Type.NUMBER },
          rotationDeg: { type: Type.NUMBER },
          confidence: { type: Type.NUMBER },
          note: { type: Type.STRING },
        },
        required: ['kind', 'label', 'x', 'y', 'widthNorm', 'heightNorm', 'rotationDeg', 'confidence'],
      },
    },
    symbols: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          symbolMappingId: { type: Type.STRING },
          symbolName: { type: Type.STRING },
          symbolCode: { type: Type.STRING },
          domain: { type: Type.STRING },
          x: { type: Type.NUMBER },
          y: { type: Type.NUMBER },
          rotationDeg: { type: Type.NUMBER },
          confidence: { type: Type.NUMBER },
          note: { type: Type.STRING },
        },
        required: ['symbolName', 'symbolCode', 'domain', 'x', 'y', 'rotationDeg', 'confidence'],
      },
    },
    wiringPaths: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          label: { type: Type.STRING },
          circuitHint: { type: Type.STRING },
          confidence: { type: Type.NUMBER },
          points: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                x: { type: Type.NUMBER },
                y: { type: Type.NUMBER },
              },
              required: ['x', 'y'],
            },
          },
        },
        required: ['label', 'points', 'confidence'],
      },
    },
    dimensions: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          x1: { type: Type.NUMBER },
          y1: { type: Type.NUMBER },
          x2: { type: Type.NUMBER },
          y2: { type: Type.NUMBER },
          labelText: { type: Type.STRING },
          confidence: { type: Type.NUMBER },
        },
        required: ['x1', 'y1', 'x2', 'y2', 'labelText', 'confidence'],
      },
    },
    textLabels: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          text: { type: Type.STRING },
          x: { type: Type.NUMBER },
          y: { type: Type.NUMBER },
          kind: { type: Type.STRING },
          confidence: { type: Type.NUMBER },
        },
        required: ['text', 'x', 'y', 'kind', 'confidence'],
      },
    },
  },
  required: [
    'summary',
    'warnings',
    'titleBlock',
    'legendEntries',
    'walls',
    'rooms',
    'openings',
    'columns',
    'staircases',
    'furniture',
    'symbols',
    'wiringPaths',
    'dimensions',
    'textLabels',
  ],
};

interface SanitizedVectorContext {
  sourceKind: string;
  totalVectorSegments: number;
  curvedSegmentCount: number;
  angledSegmentCount: number;
  wallAnchors: Array<{
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    wallKind: string;
    isCurved?: boolean;
  }>;
  textLabels: Array<{ text: string; x: number; y: number; kind: string }>;
  dimensions: Array<{ text: string; x: number; y: number; meters: number }>;
  legendEntries: Array<{ code: string; label: string; description: string }>;
}

function sanitizeVectorContext(raw: unknown): SanitizedVectorContext | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const clampNum = (v: unknown) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(0, Math.min(1, Math.round(n * 10000) / 10000)) : 0;
  };
  const wallAnchors = Array.isArray(obj.wallAnchors)
    ? obj.wallAnchors
        .slice(0, 220)
        .filter((w): w is Record<string, unknown> => Boolean(w && typeof w === 'object'))
        .map((w) => ({
          x1: clampNum(w.x1),
          y1: clampNum(w.y1),
          x2: clampNum(w.x2),
          y2: clampNum(w.y2),
          wallKind: w.wallKind === 'external' ? 'external' : 'internal',
          isCurved: Boolean(w.isCurved),
        }))
    : [];
  const textLabels = Array.isArray(obj.textLabels)
    ? obj.textLabels
        .slice(0, 160)
        .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
        .map((t) => ({
          text: sanitizeText(t.text, 100),
          x: clampNum(t.x),
          y: clampNum(t.y),
          kind: sanitizeText(t.kind, 24) || 'annotation',
        }))
        .filter((t) => Boolean(t.text))
    : [];
  const dimensions = Array.isArray(obj.dimensions)
    ? obj.dimensions
        .slice(0, 60)
        .filter((d): d is Record<string, unknown> => Boolean(d && typeof d === 'object'))
        .map((d) => ({
          text: sanitizeText(d.text, 32),
          x: clampNum(d.x),
          y: clampNum(d.y),
          meters: Number.isFinite(Number(d.meters)) ? Math.round(Number(d.meters) * 1000) / 1000 : 0,
        }))
        .filter((d) => Boolean(d.text) && d.meters > 0)
    : [];
  const legendEntries = Array.isArray(obj.legendEntries)
    ? obj.legendEntries
        .slice(0, 40)
        .filter((l): l is Record<string, unknown> => Boolean(l && typeof l === 'object'))
        .map((l) => ({
          code: sanitizeText(l.code, 20),
          label: sanitizeText(l.label, 60),
          description: sanitizeText(l.description, 120),
        }))
        .filter((l) => Boolean(l.code || l.label))
    : [];

  return {
    sourceKind: sanitizeText(obj.sourceKind, 24) || 'vector-pdf',
    totalVectorSegments: Math.max(0, Math.min(20000, Number(obj.totalVectorSegments) || 0)),
    curvedSegmentCount: Math.max(0, Math.min(10000, Number(obj.curvedSegmentCount) || 0)),
    angledSegmentCount: Math.max(0, Math.min(10000, Number(obj.angledSegmentCount) || 0)),
    wallAnchors,
    textLabels,
    dimensions,
    legendEntries,
  };
}

function buildAnalysisPrompt(
  metadata: {
    projectName: string;
    drawingType: string;
    measurementUnit: string;
    scaleLabel: string;
    notes: string;
  },
  symbolDefinitions: Array<{
    id: string;
    name: string;
    code: string;
    domain: string;
    electricalItemType?: string;
    description: string;
    visualNotes: string;
    hasSampleImage: boolean;
  }>,
  vectorContext: SanitizedVectorContext | null
): string {
  const symbolCatalogText =
    symbolDefinitions.length > 0
      ? symbolDefinitions
          .map(
            (s, idx) =>
              `${idx + 1}. id="${s.id}" | code="${s.code}" | name="${s.name}" | domain="${s.domain}"` +
              (s.electricalItemType ? ` | blueSpaceType="${s.electricalItemType}"` : '') +
              ` | description="${s.description}"` +
              (s.visualNotes ? ` | visualNotes="${s.visualNotes}"` : '') +
              (s.hasSampleImage ? ' | [sample image attached below]' : '')
          )
          .join('\n')
      : 'No user-defined symbols were provided. Read the drawing legend carefully and report EVERY visible electrical/lighting symbol with its legend code, exact coordinates, and realistic confidence (< 0.68 if unmapped).';

  const vectorContextBlock =
    vectorContext && (vectorContext.wallAnchors.length > 0 || vectorContext.textLabels.length > 0)
      ? [
          '',
          `DIRECT PDF VECTOR & TEXT EXTRACTION GROUND TRUTH (${vectorContext.sourceKind}):`,
          `- Total native PDF wall-candidate segments: ${vectorContext.totalVectorSegments} (${vectorContext.angledSegmentCount} angled, ${vectorContext.curvedSegmentCount} curved chords).`,
          vectorContext.textLabels.length > 0
            ? `- Extracted PDF Text Coordinates (exact normalized [x,y]): ${vectorContext.textLabels
                .slice(0, 80)
                .map((t) => `"${t.text}"@(${t.x},${t.y})`)
                .join('; ')}`
            : '',
          vectorContext.dimensions.length > 0
            ? `- Extracted PDF Dimensions: ${vectorContext.dimensions
                .slice(0, 35)
                .map((d) => `"${d.text}"=${d.meters}m@(${d.x},${d.y})`)
                .join('; ')}`
            : '',
          vectorContext.legendEntries.length > 0
            ? `- Extracted PDF Legend Entries: ${vectorContext.legendEntries
                .map((l) => `${l.code}: ${l.label}`)
                .join('; ')}`
            : '',
          vectorContext.wallAnchors.length > 0
            ? `- Reference Vector Wall Anchors (sample of ${Math.min(90, vectorContext.wallAnchors.length)}): ${vectorContext.wallAnchors
                .slice(0, 90)
                .map(
                  (w) =>
                    `[${w.wallKind}${w.isCurved ? ',curved' : ''}:(${w.x1},${w.y1})->(${w.x2},${w.y2})]`
                )
                .join(' ')}`
            : '',
          'USE THESE EXACT PDF COORDINATES AS YOUR SPATIAL ANCHOR. Do NOT shift, square off, or replace irregular/angled/curved walls with rectangular bounding boxes.',
        ]
          .filter(Boolean)
          .join('\n')
      : '';

  return [
    'You are a precision architectural & MEP CAD-to-2D digitization engine for Blue Space.',
    'YOUR CORE MISSION: Reproduce the uploaded architectural/electrical/lighting PDF drawing as FAITHFULLY as possible in editable 2D CAD geometry in STRICT normalized coordinates [0.0, 1.0] where (0,0) is top-left and (1,1) is bottom-right.',
    'CRITICAL ANTI-SIMPLIFICATION MANDATE: NEVER invent a simplified schematic floor plan and NEVER replace angled, chamfered, L-shaped, curved, or irregular building outlines/rooms with crude bounding rectangles!',
    '',
    'PROJECT CONTEXT:',
    `- Project Name: ${metadata.projectName || 'Untitled Drawing'}`,
    `- Drawing Type: ${metadata.drawingType}`,
    `- Declared Measurement Unit: ${metadata.measurementUnit}`,
    `- Declared Scale: ${metadata.scaleLabel || 'Not specified'}`,
    metadata.notes ? `- User Notes: ${metadata.notes}` : '',
    '',
    'USER-DEFINED SYMBOL LIBRARY (PRIMARY SOURCE OF TRUTH):',
    symbolCatalogText,
    vectorContextBlock,
    '',
    'STRICT CAD RECONSTRUCTION & HONESTY RULES:',
    '1. COMPLETE BUILDING OUTLINE & WALLS: Trace the COMPLETE exterior building envelope (every straight, angled, diagonal, chamfered, and curved wall segment) AND all internal partition walls, corridors, shafts, and room boundaries as wall segments (x1, y1)->(x2, y2). For curved walls/arcs, emit a sequence of connected short segments along the curve with isCurvedSegment=true so the arc shape is faithfully preserved. Exclude sheet border frames, title block borders, and dimension extension lines.',
    '2. FAITHFUL ROOM GEOMETRY (POLYGONS): For EVERY enclosed room, corridor, lobby, office, bay, or zone, provide BOTH its bounding box (x, y, width, height) AND an accurate ordered polygon[] of normalized vertices tracing its real shape (especially for L-shaped, angled, trapezoidal, or curved rooms). Match exact room names from the drawing labels.',
    '3. OPENINGS, STRUCTURAL & FURNITURE: Detect every identifiable door ("door") and window/glazing ("window") along walls with accurate center (x, y), widthNorm, and rotationDeg (matching wall angle). Detect structural columns in columns[], staircases in staircases[], and identifiable architectural furniture (desks, conference/dining tables, sofas, beds, counters, vanities, tv-units) in furniture[] using kind from: sofa, bed, dining-table, kitchen-counter, vanity, tv-unit, desk.',
    '4. EXHAUSTIVE ELECTRICAL & LIGHTING SYMBOL DETECTION: Inspect EVERY room, corridor, and ceiling grid systematically. Detect EVERY visible lighting fixture, downlight, linear/tube/panel light, emergency light, exit sign, fan, AC, switch, switchboard, socket, and distribution board. Match against the USER-DEFINED SYMBOL LIBRARY and the drawing legend, preserving exact (x, y) positions and rotationDeg. Copy the exact symbolMappingId when matched; if visible on the drawing/legend but unmapped, omit symbolMappingId and set confidence <= 0.65.',
    '5. WIRING / CIRCUIT PATHS: Where circuit lines, home-runs, or switch-to-fixture links are drawn, trace their polyline vertices in wiringPaths[].',
    '6. DIMENSIONS, LEGEND & ANNOTATIONS: Extract ALL visible dimension lines with exact endpoints (x1,y1)->(x2,y2) and verbatim labelText in dimensions[], ALL legend entries in legendEntries[], ALL room names/annotations/title-block text in textLabels[], and title-block fields in titleBlock.',
    '7. ZERO HALLUCINATION & HONEST CONFIDENCE: Never invent missing dimensions, rooms, or symbols. Assign realistic confidence in [0.0, 1.0] (< 0.70 for faint, occluded, ambiguous, or unmapped items) and report any incomplete, cropped, or illegible areas in warnings[].',
  ]
    .filter(Boolean)
    .join('\n');
}

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  // Apply the configured origin allow-list to every API route, including admin endpoints.
  app.use((req: Request, res: Response, next) => {
    applyAiDrawingCorsHeaders(req, res);
    if (req.path.startsWith('/api/') && req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });
  app.use(express.json({ limit: '38mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.status(200).json({ ok: true, service: 'bluespace-api' });
  });

  app.use('/api/ai-drawing', (req: Request, res: Response, next) => {
    applyAiDrawingCorsHeaders(req, res);
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.get('/api/ai-drawing/status', async (req: Request, res: Response) => {
    const resolved = resolveAiDrawingProvider();
    const shouldVerify = req.query.verify === 'true' || req.query.verify === '1';

    if (shouldVerify) {
      const check = await verifyProviderLiveConnection(resolved);
      res.status(check.ok ? 200 : check.httpStatus).json({
        configured: resolved.configured && check.ok,
        provider: resolved.provider,
        availableProviders: resolved.availableProviders,
        model: resolved.model,
        statusCode: check.statusCode,
        verified: true,
        message: check.message,
      });
      return;
    }

    res.json({
      configured: resolved.configured,
      provider: resolved.provider,
      availableProviders: resolved.availableProviders,
      model: resolved.model,
      statusCode: resolved.configured ? 'READY' : 'AI_NOT_CONFIGURED',
      message: resolved.configured
        ? resolved.provider === 'kimi'
          ? `Kimi Vision AI (${resolved.model}) is configured and ready.`
          : 'Vision AI analysis is configured and ready.'
        : 'Server Vision AI key (GEMINI_API_KEY or KIMI_API_KEY) is not configured. Upload, PDF preview, symbol mapping, manual review, and calibration remain available; configure GEMINI_API_KEY or KIMI_API_KEY on the server to run automatic AI drawing analysis.',
    });
  });

  app.all('/api/ai-drawing/status', (req: Request, res: Response) => {
    res.setHeader('Allow', 'GET, OPTIONS');
    res.status(405).json({
      ok: false,
      code: 'AI_METHOD_NOT_ALLOWED',
      error: `HTTP ${req.method} is not allowed on /api/ai-drawing/status. Use GET.`,
    });
  });

  app.post('/api/ai-drawing/analyze', async (req: Request, res: Response) => {
    try {
      const body = req.body as Record<string, unknown> | undefined;
      if (!body || typeof body !== 'object') {
        res.status(400).json({ ok: false, code: 'INVALID_REQUEST', error: 'Request body must be a JSON object.' });
        return;
      }

      const mimeType = body.mimeType;
      if (!isAllowedRasterMime(mimeType)) {
        res.status(400).json({
          ok: false,
          code: 'UNSUPPORTED_IMAGE_TYPE',
          error: 'Only PNG and JPEG prepared drawing images are supported for vision analysis.',
        });
        return;
      }

      const mainImgCheck = validateBase64Raster(body.imageBase64, mimeType, MAX_IMAGE_BYTES);
      if (!mainImgCheck.valid) {
        res.status(400).json({
          ok: false,
          code: 'INVALID_IMAGE_PAYLOAD',
          error: mainImgCheck.error,
        });
        return;
      }

      const rawMeta = (body.metadata && typeof body.metadata === 'object'
        ? body.metadata
        : {}) as Record<string, unknown>;
      const metadata = {
        projectName: sanitizeText(rawMeta.projectName, 120),
        drawingType: sanitizeText(rawMeta.drawingType, 60) || 'Architectural Floor Plan',
        measurementUnit: sanitizeText(rawMeta.measurementUnit, 12) || 'm',
        scaleLabel: sanitizeText(rawMeta.scaleLabel, 40),
        notes: sanitizeText(rawMeta.notes, 500),
      };

      const rawSymbols = Array.isArray(body.symbolDefinitions) ? body.symbolDefinitions : [];
      if (rawSymbols.length > MAX_SYMBOLS_PER_REQUEST) {
        res.status(400).json({
          ok: false,
          code: 'TOO_MANY_SYMBOLS',
          error: `At most ${MAX_SYMBOLS_PER_REQUEST} symbol definitions may be sent in a single analysis request.`,
        });
        return;
      }

      const sanitizedSymbols: Array<{
        id: string;
        name: string;
        code: string;
        domain: string;
        electricalItemType?: string;
        description: string;
        visualNotes: string;
        hasSampleImage: boolean;
        sampleBase64?: string;
        sampleMime?: 'image/png' | 'image/jpeg';
      }> = [];

      let sampleImageCount = 0;
      for (const item of rawSymbols) {
        if (!item || typeof item !== 'object') continue;
        const sym = item as Record<string, unknown>;
        const id = sanitizeText(sym.id, 80);
        const name = sanitizeText(sym.name, 80);
        const code = sanitizeText(sym.code, 24);
        if (!id || !name) continue;

        let sampleBase64: string | undefined;
        let sampleMime: 'image/png' | 'image/jpeg' | undefined;
        if (
          sampleImageCount < MAX_SAMPLE_IMAGES_TO_SEND &&
          typeof sym.sampleImageBase64 === 'string' &&
          isAllowedRasterMime(sym.sampleMimeType)
        ) {
          const sampleCheck = validateBase64Raster(
            sym.sampleImageBase64,
            sym.sampleMimeType,
            MAX_SAMPLE_IMAGE_BYTES
          );
          if (sampleCheck.valid) {
            sampleBase64 = sampleCheck.cleanBase64;
            sampleMime = sym.sampleMimeType;
            sampleImageCount += 1;
          }
        }

        sanitizedSymbols.push({
          id,
          name,
          code: code || name.slice(0, 6).toUpperCase(),
          domain: sanitizeText(sym.domain, 30) || 'custom',
          electricalItemType: sanitizeText(sym.electricalItemType, 40) || undefined,
          description: sanitizeText(sym.description, 240),
          visualNotes: sanitizeText(sym.visualNotes, 240),
          hasSampleImage: Boolean(sampleBase64),
          sampleBase64,
          sampleMime,
        });
      }

      // Check API key ONLY after validating inputs so bad payloads return 400 cleanly
      // and missing server configuration returns a truthful 503 (never fake AI data).
      const resolved = resolveAiDrawingProvider();
      if (!resolved.configured || resolved.provider === 'none') {
        res.status(503).json({
          ok: false,
          code: 'AI_NOT_CONFIGURED',
          error:
            'Automatic AI drawing analysis requires GEMINI_API_KEY or KIMI_API_KEY to be configured on the server environment. You can still calibrate scale and trace or place objects manually in the review editor.',
        });
        return;
      }

      const sanitizedVectorContext = sanitizeVectorContext(body.vectorContext);
      const promptText = buildAnalysisPrompt(metadata, sanitizedSymbols, sanitizedVectorContext);
      const sampleImageRefs = sanitizedSymbols
        .filter((s): s is typeof s & { sampleBase64: string; sampleMime: 'image/png' | 'image/jpeg' } =>
          Boolean(s.sampleBase64 && s.sampleMime)
        )
        .map((s) => ({
          id: s.id,
          code: s.code,
          name: s.name,
          base64: s.sampleBase64,
          mime: s.sampleMime,
        }));

      const buildGeminiAttempts = () => {
        if (!resolved.geminiApiKey) return [];
        const ai = new GoogleGenAI({
          apiKey: resolved.geminiApiKey,
          httpOptions: {
            headers: { 'User-Agent': 'aistudio-build' },
          },
        });
        const parts: Part[] = [
          { text: promptText },
          {
            inlineData: {
              mimeType,
              data: mainImgCheck.cleanBase64,
            },
          },
        ];
        for (const sym of sampleImageRefs) {
          parts.push({
            text: `Reference symbol image for id="${sym.id}", code="${sym.code}", name="${sym.name}":`,
          });
          parts.push({
            inlineData: {
              mimeType: sym.mime,
              data: sym.base64,
            },
          });
        }
        const invokeGemini = (modelName: string, thinkingLevel?: ThinkingLevel) =>
          withTimeout(
            ai.models
              .generateContent({
                model: modelName,
                contents: [{ role: 'user', parts }],
                config: {
                  responseMimeType: 'application/json',
                  responseSchema: ANALYSIS_RESPONSE_SCHEMA,
                  ...(thinkingLevel ? { thinkingConfig: { thinkingLevel } } : {}),
                },
              })
              .then((r) => ({ text: r.text || '', provider: 'gemini' as const })),
            AI_PROVIDER_TIMEOUT_MS,
            modelName
          );
        return [
          { label: AI_DRAWING_MODEL, run: () => invokeGemini(AI_DRAWING_MODEL, ThinkingLevel.HIGH) },
          { label: AI_DRAWING_MODEL, run: () => invokeGemini(AI_DRAWING_MODEL, ThinkingLevel.MEDIUM) },
          { label: AI_FALLBACK_MODEL, run: () => invokeGemini(AI_FALLBACK_MODEL) },
        ];
      };

      const buildKimiAttempts = () => {
        if (!resolved.kimiConfig) return [];
        const kimiCfg = resolved.kimiConfig;
        return [
          {
            label: kimiCfg.model,
            run: async () => ({
              text: await invokeKimiVisionAnalysis(
                kimiCfg,
                promptText,
                mimeType,
                mainImgCheck.cleanBase64,
                sampleImageRefs
              ),
              provider: 'kimi' as const,
            }),
          },
          {
            label: kimiCfg.model,
            run: async () => ({
              text: await invokeKimiVisionAnalysis(
                kimiCfg,
                promptText,
                mimeType,
                mainImgCheck.cleanBase64,
                sampleImageRefs
              ),
              provider: 'kimi' as const,
            }),
          },
        ];
      };

      const attempts: Array<{
        label: string;
        run: () => Promise<{ text: string; provider: 'gemini' | 'kimi' }>;
      }> =
        resolved.provider === 'kimi'
          ? [...buildKimiAttempts(), ...buildGeminiAttempts()]
          : [...buildGeminiAttempts(), ...buildKimiAttempts()];

      const { result: providerOutcome, label: usedModel } = await runWithTransientRetry(attempts);

      const rawText = providerOutcome.text;
      if (!rawText || !rawText.trim()) {
        res.status(502).json({
          ok: false,
          code: 'AI_EMPTY_RESPONSE',
          error: 'The vision model returned an empty response. Please retry or crop the drawing region more tightly.',
        });
        return;
      }

      let parsed: unknown;
      try {
        parsed = extractJsonObjectFromText(rawText);
      } catch {
        res.status(502).json({
          ok: false,
          code: 'AI_INVALID_JSON',
          error: 'The vision model returned malformed JSON. Please retry the analysis.',
        });
        return;
      }

      res.json({
        ok: true,
        provider: providerOutcome.provider,
        model: usedModel,
        analyzedAt: new Date().toISOString(),
        rawAnalysis: parsed,
      });
    } catch (err: unknown) {
      const status = extractProviderErrorStatus(err);
      const safeStatus =
        status === 504
          ? 504
          : status === 503
            ? 503
            : status === 429
              ? 429
              : status === 401
                ? 401
                : status === 403
                  ? 403
                  : status >= 400 && status < 500
                    ? 400
                    : 502;
      const code =
        safeStatus === 504
          ? 'AI_TIMEOUT'
          : safeStatus === 503
            ? 'AI_SERVICE_UNAVAILABLE'
            : safeStatus === 429
              ? 'AI_RATE_LIMITED'
              : safeStatus === 401
                ? 'AI_AUTH_FAILED'
                : safeStatus === 403
                  ? 'AI_PERMISSION_DENIED'
                  : 'AI_PROVIDER_ERROR';
      const errMessage =
        safeStatus === 504
          ? 'The AI vision request timed out (504). Try cropping the drawing more tightly or retry.'
          : safeStatus === 503
            ? 'The AI vision service is temporarily experiencing high demand (503). Automatic retries were attempted — please wait a few seconds and try again, or proceed to manual calibration and tracing.'
            : safeStatus === 429
              ? 'AI vision provider rate limit reached (429). Please wait a moment and try again.'
              : safeStatus === 401
                ? 'AI vision API key authentication failed (401). Verify GEMINI_API_KEY or KIMI_API_KEY on the server.'
                : safeStatus === 403
                  ? 'AI vision API key permission denied (403). Verify your server API key permissions.'
                  : 'AI drawing analysis failed while contacting the vision provider. Please retry or crop the drawing region and try again.';
      console.error('[ai-drawing/analyze] provider error status:', status);
      res.status(safeStatus).json({
        ok: false,
        code,
        error: errMessage,
      });
    }
  });

  app.all('/api/ai-drawing/analyze', (req: Request, res: Response) => {
    res.setHeader('Allow', 'POST, OPTIONS');
    res.status(405).json({
      ok: false,
      code: 'AI_METHOD_NOT_ALLOWED',
      error: `HTTP ${req.method} is not allowed on /api/ai-drawing/analyze. Use POST with Content-Type: application/json.`,
    });
  });

  // ─── Local, API-Free Intelligent Architectural Conversion Endpoints ───────────────────
  const LOCAL_CONVERTER_SCRIPT = path.resolve(__dirname, 'scripts', 'local_architectural_converter.py');
  const MAX_LOCAL_UPLOAD_BYTES = 25 * 1024 * 1024;
  const ALLOWED_LOCAL_EXT_RE = /^\.(jpe?g|png|bmp|tiff?|webp|gif|heic|heif|pdf|svg|eps|ps|dwg|dxf|dwfx?|dgn|plt|hpgl|hpg|ifc|rvt)$/i;
  const ALLOWED_LOCAL_UNITS = new Set(['mm', 'cm', 'm', 'in', 'ft']);

  app.use('/api/local-importer', (req: Request, res: Response, next) => {
    applyAiDrawingCorsHeaders(req, res);
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.get('/api/local-importer/capabilities', async (_req: Request, res: Response) => {
    try {
      const { stdout } = await execFileAsync('python3', [LOCAL_CONVERTER_SCRIPT, 'capabilities'], {
        timeout: 10_000,
        maxBuffer: 2 * 1024 * 1024,
      });
      const parsed = JSON.parse(stdout.trim());
      res.json(parsed);
    } catch (err: unknown) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Local architectural conversion engine is unavailable.',
      });
    }
  });

  async function handleLocalImporterRequest(
    mode: 'inspect' | 'convert',
    req: Request,
    res: Response
  ): Promise<void> {
    let tempDir: string | null = null;
    try {
      const body = req.body as Record<string, unknown> | undefined;
      if (!body || typeof body !== 'object') {
        res.status(400).json({ ok: false, code: 'INVALID_REQUEST', error: 'Request body must be JSON.' });
        return;
      }

      const rawName = sanitizeText(body.fileName, 180);
      const safeOriginalName = path.basename(rawName || 'drawing.bin');
      const ext = path.extname(safeOriginalName).toLowerCase();
      const rawBase64 = typeof body.fileBase64 === 'string' ? body.fileBase64.trim() : '';
      if (!rawBase64) {
        res.status(400).json({ ok: false, code: 'MISSING_FILE', error: 'Uploaded file data is missing.' });
        return;
      }

      const cleanedB64 = rawBase64.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
      const approxBytes = Math.floor((cleanedB64.length * 3) / 4);
      if (approxBytes <= 0 || approxBytes > MAX_LOCAL_UPLOAD_BYTES) {
        res.status(400).json({
          ok: false,
          code: 'FILE_TOO_LARGE',
          error: `Uploaded file must be between 1 byte and ${Math.round(MAX_LOCAL_UPLOAD_BYTES / (1024 * 1024))} MB.`,
        });
        return;
      }

      const fileBuffer = Buffer.from(cleanedB64, 'base64');
      if (fileBuffer.byteLength <= 0 || fileBuffer.byteLength > MAX_LOCAL_UPLOAD_BYTES) {
        res.status(400).json({ ok: false, code: 'INVALID_FILE', error: 'Uploaded file payload is empty or oversized.' });
        return;
      }

      const pageNumber = Math.max(1, Math.min(200, Math.floor(Number(body.pageNumber) || 1)));
      const rawUnit = typeof body.defaultUnit === 'string' ? body.defaultUnit.trim().toLowerCase() : 'm';
      const defaultUnit = ALLOWED_LOCAL_UNITS.has(rawUnit) ? rawUnit : 'm';

      // Safe isolated temp file using fixed name + validated extension (zero user path interpolation)
      tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bs-local-imp-'));
      const safeExt = ALLOWED_LOCAL_EXT_RE.test(ext) ? ext : '.bin';
      const inputPath = path.resolve(tempDir, `input${safeExt}`);
      if (!inputPath.startsWith(tempDir + path.sep)) {
        res.status(400).json({ ok: false, code: 'INVALID_PATH', error: 'Invalid upload filename.' });
        return;
      }
      await fs.writeFile(inputPath, fileBuffer);

      const { stdout } = await execFileAsync(
        'python3',
        [LOCAL_CONVERTER_SCRIPT, mode, inputPath, safeOriginalName, String(pageNumber), defaultUnit],
        {
          timeout: mode === 'convert' ? 50_000 : 25_000,
          maxBuffer: 42 * 1024 * 1024,
        }
      );

      const result = JSON.parse(stdout.trim()) as Record<string, unknown>;
      if (!result.ok) {
        const code = String(result.code || 'CONVERSION_FAILED');
        const status =
          code === 'UNSUPPORTED_FORMAT' ||
          code.startsWith('TOOLING_UNAVAILABLE') ||
          code === 'DGN_UNSUPPORTED_VERSION' ||
          code === 'DWF_INCOMPATIBLE'
            ? 422
            : 400;
        res.status(status).json(result);
        return;
      }

      res.json(result);
    } catch (err: unknown) {
      const msg =
        err instanceof Error && err.message.includes('ETIMEDOUT')
          ? 'Local drawing conversion timed out. Try a smaller page or lower-resolution export.'
          : 'Failed to process uploaded drawing with the local conversion engine.';
      res.status(500).json({
        ok: false,
        code: 'LOCAL_ENGINE_ERROR',
        error: msg,
        suggestions: ['DXF (.dxf)', 'PDF (.pdf)', 'SVG (.svg)', 'PNG (.png)', 'JPG (.jpg)', 'IFC (.ifc)'],
      });
    } finally {
      if (tempDir) {
        await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
      }
    }
  }

  app.post('/api/local-importer/inspect', (req: Request, res: Response) => {
    void handleLocalImporterRequest('inspect', req, res);
  });

  app.post('/api/local-importer/convert', (req: Request, res: Response) => {
    void handleLocalImporterRequest('convert', req, res);
  });

  // Catch oversized JSON body errors cleanly as JSON instead of HTML stack trace
  // ─── CAD Export Capabilities & Validated DXF / Native DWG Endpoints ───────────────────
  async function resolveNativeDwgEngine(): Promise<{
    ready: boolean;
    engine: string | null;
    binaryPath: string | null;
    mode: 'oda' | 'libredwg' | null;
  }> {
    const candidates: Array<{ envKey: string; mode: 'oda' | 'libredwg'; label: string }> = [
      { envKey: 'ODA_FILE_CONVERTER_PATH', mode: 'oda', label: 'ODA File Converter' },
      { envKey: 'LIBREDWG_DXF2DWG_PATH', mode: 'libredwg', label: 'LibreDWG (dxf2dwg)' },
    ];
    for (const c of candidates) {
      const configured = process.env[c.envKey]?.trim();
      if (!configured) continue;
      // Reject relative path traversal or shell metacharacters
      if (!path.isAbsolute(configured) || /[;&|`$<>]/.test(configured)) continue;
      try {
        await fs.access(configured);
        return { ready: true, engine: c.label, binaryPath: configured, mode: c.mode };
      } catch {
        // Not accessible on disk
      }
    }
    return { ready: false, engine: null, binaryPath: null, mode: null };
  }

  function sanitizeExportFilename(raw: unknown, ext: '.dxf' | '.dwg'): string {
    const base = String(raw || 'bluespace-cad-plan')
      .replace(/[^a-zA-Z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64);
    return `${base || 'bluespace-cad-plan'}${ext}`;
  }

  function validateIncomingProjectPayload(body: unknown): {
    project: ProjectData;
    activeFloor: number;
  } | null {
    if (!body || typeof body !== 'object') return null;
    const raw = body as { project?: unknown; activeFloor?: unknown };
    if (!raw.project || typeof raw.project !== 'object') return null;
    const p = raw.project as Partial<ProjectData>;
    if (!p.site || typeof p.site !== 'object' || !Array.isArray(p.rooms) || !Array.isArray(p.points)) {
      return null;
    }
    const activeFloor =
      typeof raw.activeFloor === 'number' && Number.isFinite(raw.activeFloor)
        ? Math.max(-5, Math.min(200, Math.round(raw.activeFloor)))
        : 1;
    return { project: p as ProjectData, activeFloor };
  }

  app.get('/api/cad/capabilities', async (_req: Request, res: Response) => {
    const dwg = await resolveNativeDwgEngine();
    res.json({
      ok: true,
      dxfReady: true,
      dxfEngine: '@tarikjabiri/dxf + dxf-parser',
      dwgReady: dwg.ready,
      dwgEngine: dwg.engine,
      dwgReason: dwg.ready
        ? undefined
        : 'No native DWG converter binary (ODA File Converter or LibreDWG dxf2dwg) is installed on this server. Validated AutoCAD DXF export is ready and opens directly in AutoCAD, BricsCAD, LibreCAD, and QCAD; Blue Space never renames DXF as DWG.',
    });
  });

  app.post('/api/cad/export-dxf', (req: Request, res: Response) => {
    const parsed = validateIncomingProjectPayload(req.body);
    if (!parsed) {
      res.status(400).json({
        ok: false,
        error: 'Invalid project payload. Expected { project, activeFloor }.',
      });
      return;
    }
    try {
      const { dxfContent, validation } = generateValidatedProjectDxf(
        parsed.project,
        parsed.activeFloor
      );
      if (!validation.valid) {
        res.status(422).json({
          ok: false,
          error: `DXF validation failed: ${validation.errors.join('; ')}`,
          validation,
        });
        return;
      }
      const filename = sanitizeExportFilename(parsed.project.name, '.dxf');
      res.setHeader('Content-Type', 'application/dxf; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('X-CAD-Validation-Entities', String(validation.entityCount));
      res.setHeader('X-CAD-Validation-Layers', String(validation.layerNames.length));
      res.status(200).send(dxfContent);
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to generate validated DXF.',
      });
    }
  });

  app.post('/api/cad/export-dwg', async (req: Request, res: Response) => {
    const dwg = await resolveNativeDwgEngine();
    if (!dwg.ready || !dwg.binaryPath || !dwg.mode) {
      res.status(501).json({
        ok: false,
        code: 'DWG_ENGINE_UNAVAILABLE',
        error:
          'Native binary DWG export requires an installed licensed CAD converter (ODA File Converter or LibreDWG dxf2dwg). Configure ODA_FILE_CONVERTER_PATH or LIBREDWG_DXF2DWG_PATH on the server, or export validated AutoCAD DXF instead. Blue Space never renames DXF as DWG.',
      });
      return;
    }

    const parsed = validateIncomingProjectPayload(req.body);
    if (!parsed) {
      res.status(400).json({
        ok: false,
        error: 'Invalid project payload. Expected { project, activeFloor }.',
      });
      return;
    }

    const { dxfContent, validation } = generateValidatedProjectDxf(
      parsed.project,
      parsed.activeFloor
    );
    if (!validation.valid) {
      res.status(422).json({
        ok: false,
        error: `Intermediate DXF validation failed before DWG conversion: ${validation.errors.join('; ')}`,
        validation,
      });
      return;
    }

    let tmpDir: string | null = null;
    try {
      tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bluespace-dwg-'));
      const inDir = path.join(tmpDir, 'in');
      const outDir = path.join(tmpDir, 'out');
      await fs.mkdir(inDir, { recursive: true });
      await fs.mkdir(outDir, { recursive: true });
      const dxfFile = path.join(inDir, 'plan.dxf');
      const dwgFile = path.join(outDir, 'plan.dwg');
      await fs.writeFile(dxfFile, dxfContent, 'utf8');

      if (dwg.mode === 'oda') {
        await execFileAsync(
          dwg.binaryPath,
          [inDir, outDir, 'ACAD2018', 'DWG', '0', '1', '*.dxf'],
          { timeout: 30_000, windowsHide: true }
        );
      } else {
        await execFileAsync(dwg.binaryPath, ['-y', '-o', dwgFile, dxfFile], {
          timeout: 30_000,
          windowsHide: true,
        });
      }

      const dwgBuffer = await fs.readFile(dwgFile);
      // Verify authentic AutoCAD binary DWG magic header ("AC10xx")
      const headerMagic = dwgBuffer.subarray(0, 4).toString('ascii');
      if (dwgBuffer.length < 32 || headerMagic !== 'AC10') {
        res.status(502).json({
          ok: false,
          error: 'DWG converter did not produce a valid binary AC10 DWG file.',
        });
        return;
      }

      const filename = sanitizeExportFilename(parsed.project.name, '.dwg');
      res.setHeader('Content-Type', 'application/acad');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.status(200).send(dwgBuffer);
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Native DWG conversion failed.',
      });
    } finally {
      if (tmpDir) {
        await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
      }
    }
  });

  // --------------------------------------------------------------------------
  // CENTRAL ELECTRICAL PRODUCT CATALOGUE & RESUMABLE IMPORTER API
  // --------------------------------------------------------------------------
  async function verifyAdminRequest(req: Request) {
    return verifyCatalogueApiRequest(req, 'approved_admin');
  }

  async function verifyApprovedUserRequest(req: Request) {
    return verifyCatalogueApiRequest(req, 'approved_user');
  }

  app.get('/api/catalogue/central', async (req: Request, res: Response) => {
    const auth = await verifyApprovedUserRequest(req);
    if (!auth.ok) {
      res.status(auth.status).json({ ok: false, error: auth.error });
      return;
    }
    try {
      const data = await getCentralCatalogueData();
      res.json({ ok: true, ...data });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to load central product catalogue.',
      });
    }
  });

  app.get('/api/catalogue/diagnostics', async (req: Request, res: Response) => {
    const auth = await verifyAdminRequest(req);
    if (!auth.ok) {
      res.status(auth.status).json({ ok: false, error: auth.error });
      return;
    }
    try {
      const diagnostics = await getCatalogueSupabaseDiagnostics();
      res.status(200).json({ ok: true, diagnostics });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to inspect catalogue diagnostics.',
      });
    }
  });

  app.get('/api/catalogue/migration-status', async (req: Request, res: Response) => {
    const auth = await verifyAdminRequest(req);
    if (!auth.ok) {
      res.status(auth.status).json({ ok: false, error: auth.error });
      return;
    }
    res.status(200).json({ ok: true, migration: getCatalogueMigrationStatus() });
  });

  app.post('/api/catalogue/migrate-to-supabase', async (req: Request, res: Response) => {
    const auth = await verifyAdminRequest(req);
    if (!auth.ok) {
      res.status(auth.status).json({ ok: false, error: auth.error });
      return;
    }
    try {
      const syncImagesFromSource = req.body?.syncImagesFromSource !== false;
      const report = await migrateLocalCatalogueToSupabase({ syncImagesFromSource });
      res.status(report.ok ? 200 : 500).json(report);
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Catalogue migration to Supabase failed.',
      });
    }
  });

  app.get('/api/catalogue/images/:filename', async (req: Request, res: Response) => {
    const filename = String(req.params.filename || '').trim();
    const resolvedPath = resolveLocalCatalogueImagePath(filename);
    if (!resolvedPath) {
      res.status(400).json({ ok: false, error: 'Invalid image identifier.' });
      return;
    }
    try {
      const buf = await fs.readFile(resolvedPath);
      const ext = path.extname(filename).toLowerCase();
      const mime =
        ext === '.png'
          ? 'image/png'
          : ext === '.webp'
            ? 'image/webp'
            : ext === '.gif'
              ? 'image/gif'
              : 'image/jpeg';
      res.setHeader('Content-Type', mime);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      res.status(200).send(buf);
    } catch {
      res.status(404).json({ ok: false, error: 'Catalogue image not found.' });
    }
  });

  app.post('/api/catalogue/images/upload', async (req: Request, res: Response) => {
    const auth = await verifyAdminRequest(req);
    if (!auth.ok) {
      res.status(auth.status).json({ ok: false, error: auth.error });
      return;
    }
    const rawDataUrl = typeof req.body?.dataUrl === 'string' ? req.body.dataUrl.trim() : '';
    const match = rawDataUrl.match(/^data:image\/(jpeg|jpg|png|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/i);
    if (!match) {
      res.status(400).json({ ok: false, error: 'Expected a valid base64 JPEG, PNG, WebP, or GIF image.' });
      return;
    }
    try {
      const buf = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
      const uploaded = await saveUploadedProductImage(buf);
      res.status(200).json({ ok: true, ...uploaded });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to store product image.',
      });
    }
  });

  app.post('/api/catalogue/products', async (req: Request, res: Response) => {
    const auth = await verifyAdminRequest(req);
    if (!auth.ok) {
      res.status(auth.status).json({ ok: false, error: auth.error });
      return;
    }
    const body = req.body as Partial<ProductCatalogueItem>;
    const productName = typeof body?.productName === 'string' ? body.productName.trim() : '';
    if (!productName || !body?.category) {
      res.status(400).json({ ok: false, error: 'productName and category are required.' });
      return;
    }
    try {
      const saved = await upsertCentralProduct({
        id: typeof body.id === 'string' ? body.id : undefined,
        sourceKey: typeof body.sourceKey === 'string' ? body.sourceKey : undefined,
        sourceUrl: typeof body.sourceUrl === 'string' ? body.sourceUrl : null,
        sourceCategory: typeof body.sourceCategory === 'string' ? body.sourceCategory : null,
        category: body.category as CatalogueCategory,
        subcategory: typeof body.subcategory === 'string' ? body.subcategory.trim() || null : null,
        manufacturer: String(body.manufacturer || 'Unspecified').trim(),
        brand: String(body.brand || body.manufacturer || 'Unspecified').trim(),
        productName,
        modelNumber: String(body.modelNumber || 'Not specified').trim(),
        sku: typeof body.sku === 'string' ? body.sku.trim() || null : null,
        specification: String(body.specification || '').trim(),
        technicalSpecs:
          body.technicalSpecs && typeof body.technicalSpecs === 'object' ? body.technicalSpecs : undefined,
        variants: Array.isArray(body.variants) ? body.variants : undefined,
        rating: String(body.rating || '').trim(),
        wattageW: typeof body.wattageW === 'number' && Number.isFinite(body.wattageW) ? body.wattageW : null,
        cableSizeSqMm:
          typeof body.cableSizeSqMm === 'number' && Number.isFinite(body.cableSizeSqMm)
            ? body.cableSizeSqMm
            : null,
        dimensions: String(body.dimensions || '').trim(),
        unit: String(body.unit || 'Nos').trim(),
        mrp: typeof body.mrp === 'number' && Number.isFinite(body.mrp) ? body.mrp : null,
        unitPrice:
          typeof body.unitPrice === 'number' && Number.isFinite(body.unitPrice) ? body.unitPrice : null,
        discountPercent:
          typeof body.discountPercent === 'number' && Number.isFinite(body.discountPercent)
            ? body.discountPercent
            : null,
        gstPercent:
          typeof body.gstPercent === 'number' && Number.isFinite(body.gstPercent) ? body.gstPercent : null,
        gstDetails: body.gstDetails ?? null,
        imageStoragePath: typeof body.imageStoragePath === 'string' ? body.imageStoragePath : null,
        imageUrl: typeof body.imageUrl === 'string' ? body.imageUrl : null,
        galleryImages: Array.isArray(body.galleryImages) ? body.galleryImages : undefined,
        datasheetUrl: typeof body.datasheetUrl === 'string' ? body.datasheetUrl : null,
        manufacturerUrl: typeof body.manufacturerUrl === 'string' ? body.manufacturerUrl : null,
        mappedItemType: body.mappedItemType,
        source: body.source === 'csv-import' || body.source === 'cauvery-import' ? body.source : 'admin-entry',
        isActive: true,
      });
      res.status(200).json({ ok: true, product: saved });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to save catalogue product.',
      });
    }
  });

  app.post('/api/catalogue/products/batch', async (req: Request, res: Response) => {
    const auth = await verifyAdminRequest(req);
    if (!auth.ok) {
      res.status(auth.status).json({ ok: false, error: auth.error });
      return;
    }
    const rawItems = Array.isArray(req.body?.items) ? (req.body.items as Array<Partial<ProductCatalogueItem>>) : null;
    if (!rawItems || rawItems.length === 0) {
      res.status(400).json({ ok: false, error: 'A non-empty items array is required.' });
      return;
    }
    if (rawItems.length > 5_000) {
      res.status(400).json({ ok: false, error: 'Batch import cannot exceed 5,000 products per request.' });
      return;
    }
    const normalized: Array<Omit<ProductCatalogueItem, 'id' | 'updatedAt'> & { id?: string }> = [];
    for (const body of rawItems) {
      const productName = typeof body?.productName === 'string' ? body.productName.trim() : '';
      if (!productName || !body?.category) {
        res.status(400).json({
          ok: false,
          error: 'Every imported product must include productName and category.',
        });
        return;
      }
      normalized.push({
        id: typeof body.id === 'string' ? body.id : undefined,
        sourceKey: typeof body.sourceKey === 'string' ? body.sourceKey : undefined,
        sourceUrl: typeof body.sourceUrl === 'string' ? body.sourceUrl : null,
        sourceCategory: typeof body.sourceCategory === 'string' ? body.sourceCategory : null,
        category: body.category as CatalogueCategory,
        subcategory: typeof body.subcategory === 'string' ? body.subcategory.trim() || null : null,
        manufacturer: String(body.manufacturer || 'Unspecified').trim(),
        brand: String(body.brand || body.manufacturer || 'Unspecified').trim(),
        productName,
        modelNumber: String(body.modelNumber || 'Not specified').trim(),
        sku: typeof body.sku === 'string' ? body.sku.trim() || null : null,
        specification: String(body.specification || '').trim(),
        technicalSpecs:
          body.technicalSpecs && typeof body.technicalSpecs === 'object' ? body.technicalSpecs : undefined,
        variants: Array.isArray(body.variants) ? body.variants : undefined,
        rating: String(body.rating || '').trim(),
        wattageW: typeof body.wattageW === 'number' && Number.isFinite(body.wattageW) ? body.wattageW : null,
        cableSizeSqMm:
          typeof body.cableSizeSqMm === 'number' && Number.isFinite(body.cableSizeSqMm)
            ? body.cableSizeSqMm
            : null,
        dimensions: String(body.dimensions || '').trim(),
        unit: String(body.unit || 'Nos').trim(),
        mrp: typeof body.mrp === 'number' && Number.isFinite(body.mrp) ? body.mrp : null,
        unitPrice:
          typeof body.unitPrice === 'number' && Number.isFinite(body.unitPrice) ? body.unitPrice : null,
        discountPercent:
          typeof body.discountPercent === 'number' && Number.isFinite(body.discountPercent)
            ? body.discountPercent
            : null,
        gstPercent:
          typeof body.gstPercent === 'number' && Number.isFinite(body.gstPercent) ? body.gstPercent : null,
        gstDetails: body.gstDetails ?? null,
        imageStoragePath: typeof body.imageStoragePath === 'string' ? body.imageStoragePath : null,
        imageUrl: typeof body.imageUrl === 'string' ? body.imageUrl : null,
        galleryImages: Array.isArray(body.galleryImages) ? body.galleryImages : undefined,
        datasheetUrl: typeof body.datasheetUrl === 'string' ? body.datasheetUrl : null,
        manufacturerUrl: typeof body.manufacturerUrl === 'string' ? body.manufacturerUrl : null,
        mappedItemType: body.mappedItemType,
        source: body.source === 'csv-import' || body.source === 'cauvery-import' ? body.source : 'csv-import',
        isActive: true,
      });
    }
    try {
      const saved = await batchUpsertCentralProducts(normalized);
      res.status(200).json({ ok: true, products: saved, importedCount: saved.length });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to import catalogue products.',
      });
    }
  });

  app.delete('/api/catalogue/products/:id', async (req: Request, res: Response) => {
    const auth = await verifyAdminRequest(req);
    if (!auth.ok) {
      res.status(auth.status).json({ ok: false, error: auth.error });
      return;
    }
    try {
      await deleteCentralProduct(String(req.params.id || '').trim());
      res.status(200).json({ ok: true });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to delete catalogue product.',
      });
    }
  });

  app.post('/api/catalogue/manufacturers', async (req: Request, res: Response) => {
    const auth = await verifyAdminRequest(req);
    if (!auth.ok) {
      res.status(auth.status).json({ ok: false, error: auth.error });
      return;
    }
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (!name) {
      res.status(400).json({ ok: false, error: 'Manufacturer name is required.' });
      return;
    }
    try {
      const saved = await upsertCentralManufacturer({
        id: typeof req.body?.id === 'string' ? req.body.id : undefined,
        slug: typeof req.body?.slug === 'string' ? req.body.slug : undefined,
        name,
        websiteUrl: typeof req.body?.websiteUrl === 'string' ? req.body.websiteUrl.trim() : '',
        logoUrl: typeof req.body?.logoUrl === 'string' ? req.body.logoUrl.trim() || null : null,
        logoStoragePath:
          typeof req.body?.logoStoragePath === 'string' ? req.body.logoStoragePath : null,
        primaryCategories: Array.isArray(req.body?.primaryCategories)
          ? req.body.primaryCategories
          : [],
        notes: typeof req.body?.notes === 'string' ? req.body.notes.trim() : '',
        source: req.body?.source || 'admin-entry',
      });
      res.status(200).json({ ok: true, manufacturer: saved });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to save manufacturer.',
      });
    }
  });

  app.delete('/api/catalogue/manufacturers/:slug', async (req: Request, res: Response) => {
    const auth = await verifyAdminRequest(req);
    if (!auth.ok) {
      res.status(auth.status).json({ ok: false, error: auth.error });
      return;
    }
    try {
      await deleteCentralManufacturer(String(req.params.slug || '').trim());
      res.status(200).json({ ok: true });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to delete manufacturer.',
      });
    }
  });

  app.get('/api/catalogue/import/cauvery/status', async (req: Request, res: Response) => {
    const auth = await verifyAdminRequest(req);
    if (!auth.ok) {
      res.status(auth.status).json({ ok: false, error: auth.error });
      return;
    }
    try {
      const status = await getCauveryImportStatus();
      res.json({
        ok: true,
        status,
        supabaseServerConfigured: isServerSupabaseConfigured(),
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to read import status.',
      });
    }
  });

  app.post('/api/catalogue/import/cauvery/start', async (req: Request, res: Response) => {
    const auth = await verifyAdminRequest(req);
    if (!auth.ok) {
      res.status(auth.status).json({ ok: false, error: auth.error });
      return;
    }
    const resume = Boolean(req.body?.resume);
    void runCauveryCatalogueImport({ resume, pageSize: 50, downloadImages: true }).catch((err) => {
      console.error('[Cauvery Import] Background import failed:', err);
    });
    const status = await getCauveryImportStatus();
    res.status(202).json({ ok: true, status });
  });

  app.post('/api/catalogue/import/cauvery/pause', async (req: Request, res: Response) => {
    const auth = await verifyAdminRequest(req);
    if (!auth.ok) {
      res.status(auth.status).json({ ok: false, error: auth.error });
      return;
    }
    requestPauseCauveryImport();
    const status = await getCauveryImportStatus();
    res.status(200).json({ ok: true, status });
  });

  // --------------------------------------------------------------------------
  // AUTOMATIC CLOUD PROJECT STORAGE PROVISIONING & STATUS API
  // --------------------------------------------------------------------------
  app.get('/api/projects/cloud-status', async (req: Request, res: Response) => {
    const auth = await verifyStrictSupabaseAdminRequest(req);
    if (!auth.ok) {
      res.status(auth.status).json({
        ok: false,
        code: auth.code ?? 'UNAUTHORIZED',
        error: auth.error ?? 'Forbidden: Approved administrator privileges are required.',
      });
      return;
    }
    try {
      const status = await getCloudProjectStorageStatus();
      res.status(200).json({ ok: true, status });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to check cloud project storage status.',
      });
    }
  });

  app.post('/api/projects/provision', async (req: Request, res: Response) => {
    const auth = await verifyStrictSupabaseAdminRequest(req);
    if (!auth.ok) {
      res.status(auth.status).json({
        ok: false,
        code: auth.code ?? 'UNAUTHORIZED',
        error: auth.error ?? 'Unauthorized.',
      });
      return;
    }
    if (!auth.isSuperAdmin) {
      res.status(403).json({
        ok: false,
        code: 'SUPER_ADMIN_REQUIRED',
        error: 'Forbidden: Only the approved Super Admin can run cloud project storage provisioning.',
      });
      return;
    }
    try {
      const status = await ensureCloudProjectStorageProvisioned();
      res.status(status.provisioned ? 200 : 202).json({ ok: status.provisioned, status });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Automatic cloud project provisioning failed.',
      });
    }
  });

  // --------------------------------------------------------------------------
  // ADMIN EMPLOYEE MANAGEMENT API (EDIT PROFILE/CREDENTIALS & DELETE ACCOUNT)
  // --------------------------------------------------------------------------
  app.patch('/api/admin/employees/:profileId', async (req: Request, res: Response) => {
    const auth = await verifyStrictSupabaseAdminRequest(req);
    if (!auth.ok || !auth.sb || !auth.adminAuthUserId || !auth.adminRole) {
      res.status(auth.status).json({
        ok: false,
        code: auth.code ?? 'UNAUTHORIZED',
        error: auth.error ?? 'Unauthorized.',
      });
      return;
    }

    try {
      const result = await handleAdminUpdateEmployee(
        auth.sb,
        auth.adminAuthUserId,
        String(req.params.profileId || ''),
        req.body,
        auth.adminRole
      );
      if (!result.ok || !result.data) {
        res.status(result.status).json({
          ok: false,
          code: result.code ?? 'UPDATE_FAILED',
          error: result.error ?? 'Failed to update employee account.',
          ...(result.fieldErrors ? { fieldErrors: result.fieldErrors } : {}),
        });
        return;
      }

      res.status(200).json({
        ok: true,
        profile: result.data.profile,
        passwordUpdated: result.data.passwordUpdated,
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        code: 'INTERNAL_ERROR',
        error: err instanceof Error ? err.message : 'Failed to update employee account.',
      });
    }
  });

  app.patch('/api/admin/employees/:profileId/role', async (req: Request, res: Response) => {
    const auth = await verifyStrictSupabaseAdminRequest(req);
    if (!auth.ok || !auth.sb || !auth.adminAuthUserId || !auth.adminRole) {
      res.status(auth.status).json({
        ok: false,
        code: auth.code ?? 'UNAUTHORIZED',
        error: auth.error ?? 'Unauthorized.',
      });
      return;
    }

    if (!auth.isSuperAdmin) {
      res.status(403).json({
        ok: false,
        code: 'SUPER_ADMIN_REQUIRED',
        error: 'Forbidden: Only the approved Super Admin can change user roles.',
      });
      return;
    }

    try {
      const result = await handleSuperAdminSetEmployeeRole(
        auth.sb,
        auth.adminAuthUserId,
        auth.adminRole,
        String(req.params.profileId || ''),
        req.body
      );
      if (!result.ok || !result.data) {
        res.status(result.status).json({
          ok: false,
          code: result.code ?? 'ROLE_UPDATE_FAILED',
          error: result.error ?? 'Failed to update user role.',
        });
        return;
      }

      res.status(200).json({
        ok: true,
        profile: result.data.profile,
        previousRole: result.data.previousRole,
        roleChanged: result.data.roleChanged,
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        code: 'INTERNAL_ERROR',
        error: err instanceof Error ? err.message : 'Failed to update user role.',
      });
    }
  });

  app.delete('/api/admin/employees/:profileId', async (req: Request, res: Response) => {
    const auth = await verifyStrictSupabaseAdminRequest(req);
    if (!auth.ok || !auth.sb || !auth.adminAuthUserId || !auth.adminRole) {
      res.status(auth.status).json({
        ok: false,
        code: auth.code ?? 'UNAUTHORIZED',
        error: auth.error ?? 'Unauthorized.',
      });
      return;
    }

    try {
      const result = await handleAdminDeleteEmployee(
        auth.sb,
        auth.adminAuthUserId,
        String(req.params.profileId || ''),
        auth.adminRole
      );
      if (!result.ok || !result.data) {
        res.status(result.status).json({
          ok: false,
          code: result.code ?? 'DELETE_FAILED',
          error: result.error ?? 'Failed to delete employee account.',
        });
        return;
      }

      res.status(200).json({
        ok: true,
        ...result.data,
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        code: 'INTERNAL_ERROR',
        error: err instanceof Error ? err.message : 'Failed to delete employee account.',
      });
    }
  });

  app.use((err: unknown, _req: Request, res: Response, next: (err?: unknown) => void) => {
    if (err && typeof err === 'object' && 'type' in err && (err as { type?: string }).type === 'entity.too.large') {
      res.status(413).json({
        ok: false,
        code: 'PAYLOAD_TOO_LARGE',
        error: 'Drawing payload is too large. Please crop or reduce the page resolution and try again.',
      });
      return;
    }
    next(err);
  });

  return app;
}

async function startServer() {
  const app = createApp();
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Blue Space server running on http://0.0.0.0:${PORT}`);
    if (process.env.SKIP_STARTUP_PROVISIONING !== 'true') {
      void ensureCloudProjectStorageProvisioned()
        .then((status) => {
          if (status.provisioned) {
            console.log('[Cloud Projects] Supabase tables, RLS policies, and project-assets bucket verified.');
          } else if (status.missingEnvVars.length > 0) {
            console.log(
              `[Cloud Projects] Auto-provisioning waiting on env vars: ${status.missingEnvVars.join(', ')}`
            );
          }
        })
        .catch((err) => {
          console.warn('[Cloud Projects] Auto-provisioning check deferred:', err instanceof Error ? err.message : err);
        });

      void ensureCatalogueMigratedToSupabaseOnStartup()
        .then((migration) => {
          console.log(`[Catalogue Sync] Startup status: ${migration.state} — ${migration.reason ?? ''}`);
        })
        .catch((err) => {
          console.warn('[Catalogue Sync] Startup migration check failed:', err instanceof Error ? err.message : err);
        });
    } else {
      console.log('[Startup] Supabase provisioning and catalogue migration are disabled for this API instance.');
    }
  });
}

// Only bind port when run directly (allows importing createApp() in unit/integration tests)
const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  startServer().catch((err) => {
    console.error('Failed to start Blue Space server:', err);
    process.exit(1);
  });
}
