import {
  GENERIC_COMPANY_LABEL,
  normalizeManufacturerKey,
  resolveManufacturerMatch,
} from '../data/electricalLibrary';
import { resolveProductWithVariant } from '../services/productCatalogueStorage';
import { ManufacturerReference, ProductCatalogueItem } from '../types/catalogue';
import { BoqRow, ElectricalPoint, ProjectData, ProjectSummaryOverrides } from '../types/design';

export interface BoqRowSyncTarget {
  key: string;
  isCustom?: boolean;
  linkedPointIds?: string[];
  libraryItemId?: string;
  itemType: BoqRow['itemType'];
  productId?: string;
  manufacturerId?: string | null;
  manufacturer?: string;
  variantSku?: string;
  unitPrice: number;
  quantity: number;
}

export interface CompanyChoice {
  manufacturerId: string | null;
  manufacturer: string;
}

function resolveCanonicalCompany(
  choice: CompanyChoice,
  manufacturers: ManufacturerReference[]
): { manufacturerId: string | null; manufacturer: string } {
  const trimmedName = (choice.manufacturer || '').trim();
  if (
    !choice.manufacturerId &&
    (!trimmedName ||
      trimmedName === GENERIC_COMPANY_LABEL ||
      trimmedName === 'Not specified' ||
      trimmedName === 'Unspecified')
  ) {
    return { manufacturerId: null, manufacturer: '' };
  }
  const matched = resolveManufacturerMatch(manufacturers, choice.manufacturerId, trimmedName);
  if (matched) {
    return {
      manufacturerId: matched.id || matched.slug || null,
      manufacturer: matched.name,
    };
  }
  return {
    manufacturerId: choice.manufacturerId || null,
    manufacturer: trimmedName,
  };
}

function getTargetPointIds(project: ProjectData, row: BoqRowSyncTarget): Set<string> {
  if (row.linkedPointIds && row.linkedPointIds.length > 0) {
    return new Set(row.linkedPointIds);
  }
  const ids = new Set<string>();
  const rowMfrKey = normalizeManufacturerKey(row.manufacturer);
  for (const pt of project.points) {
    if (row.libraryItemId && pt.libraryItemId !== row.libraryItemId) continue;
    if (!row.libraryItemId && row.itemType !== 'custom' && pt.itemType !== row.itemType) continue;
    if (row.productId && pt.productId !== row.productId) continue;
    if (!row.productId && pt.productId) continue;
    if (row.manufacturerId && pt.manufacturerId !== row.manufacturerId) continue;
    if (!row.manufacturerId && rowMfrKey && normalizeManufacturerKey(pt.manufacturer) !== rowMfrKey) {
      continue;
    }
    ids.add(pt.id);
  }
  return ids;
}

/**
 * Synchronizes a Company (Manufacturer) selection made in a BOQ row back to the
 * linked 2D/3D Canvas ElectricalPoints (or custom BOQ row), storing canonical
 * manufacturerId from Supabase catalogue_manufacturers and preventing duplicate rows.
 */
export function syncBoqCompanyChangeToProject(
  project: ProjectData,
  row: BoqRowSyncTarget,
  choice: CompanyChoice,
  manufacturers: ManufacturerReference[]
): ProjectData {
  const canonical = resolveCanonicalCompany(choice, manufacturers);
  const cur: ProjectSummaryOverrides = project.summaryOverrides ?? {};
  const isSameCompany =
    (canonical.manufacturerId || '') === (row.manufacturerId || '') &&
    normalizeManufacturerKey(canonical.manufacturer) === normalizeManufacturerKey(row.manufacturer);

  if (row.isCustom) {
    const nextAdded = (cur.addedBoqRows ?? []).map((b) => {
      if ((b.id ?? b.itemType) !== row.key) return b;
      const clearSku = !isSameCompany;
      return {
        ...b,
        manufacturerId: canonical.manufacturerId,
        manufacturer: canonical.manufacturer || undefined,
        brand: canonical.manufacturer || undefined,
        ...(clearSku
          ? {
              productId: undefined,
              modelNumber: undefined,
              variantId: null,
              variantSku: undefined,
              variantLabel: undefined,
            }
          : {}),
      };
    });
    return {
      ...project,
      summaryOverrides: {
        ...cur,
        addedBoqRows: nextAdded,
      },
    };
  }

  const targetIds = getTargetPointIds(project, row);
  if (targetIds.size === 0) {
    // Fallback: record in boqEdits if no linked point was found
    return {
      ...project,
      summaryOverrides: {
        ...cur,
        boqEdits: {
          ...(cur.boqEdits ?? {}),
          [row.key]: {
            ...(cur.boqEdits?.[row.key] ?? {}),
            manufacturerId: canonical.manufacturerId,
            manufacturer: canonical.manufacturer || undefined,
          },
        },
      },
    };
  }

  const nextPoints: ElectricalPoint[] = project.points.map((pt) => {
    if (!targetIds.has(pt.id)) return pt;
    const clearSku = !isSameCompany;
    const nextPt: ElectricalPoint = {
      ...pt,
      manufacturerId: canonical.manufacturerId,
      manufacturer: canonical.manufacturer || undefined,
      brand: canonical.manufacturer || undefined,
    };
    if (clearSku) {
      delete nextPt.productId;
      delete nextPt.modelNumber;
      delete nextPt.variantId;
      delete nextPt.variantSku;
      delete nextPt.variantLabel;
      if (pt.librarySubcategory) {
        nextPt.name = pt.librarySubcategory;
      }
    }
    return nextPt;
  });

  // Remove stale boqEdits entry for the old row key so changing company never leaves ghost overrides
  const nextBoqEdits = { ...(cur.boqEdits ?? {}) };
  if (nextBoqEdits[row.key]) {
    delete nextBoqEdits[row.key];
  }

  return {
    ...project,
    points: nextPoints,
    summaryOverrides: {
      ...cur,
      boqEdits: nextBoqEdits,
    },
  };
}

/**
 * Synchronizes a real Supabase catalogue_products model & variant selection
 * (from either BOQ or Inspector) onto the linked Canvas ElectricalPoints or custom BOQ row,
 * preserving historical price snapshot timestamp and GST.
 */
export function syncBoqCatalogueProductToProject(
  project: ProjectData,
  row: BoqRowSyncTarget,
  rawProduct: ProductCatalogueItem,
  variantSku: string | undefined,
  manufacturers: ManufacturerReference[]
): ProjectData {
  const resolved = resolveProductWithVariant(rawProduct, variantSku);
  const chosenVariant = variantSku
    ? rawProduct.variants?.find((v) => v.sku === variantSku)
    : rawProduct.variants?.[0];
  const matchedMfr = resolveManufacturerMatch(
    manufacturers,
    resolved.manufacturerId,
    resolved.manufacturer
  );
  const canonicalMfrId =
    matchedMfr?.id || resolved.manufacturerId || matchedMfr?.slug || null;
  const canonicalMfrName = matchedMfr?.name || resolved.manufacturer;
  const capturedAt = new Date().toISOString();
  const cur: ProjectSummaryOverrides = project.summaryOverrides ?? {};

  const resolvedUnitPrice =
    resolved.unitPrice !== null && Number.isFinite(resolved.unitPrice)
      ? Number(resolved.unitPrice.toFixed(2))
      : row.unitPrice;

  if (row.isCustom) {
    const nextAdded = (cur.addedBoqRows ?? []).map((b) => {
      if ((b.id ?? b.itemType) !== row.key) return b;
      const qty = Math.max(0, Number(b.quantity) || row.quantity || 1);
      const unitWattage = resolved.wattageW !== null ? resolved.wattageW : null;
      return {
        ...b,
        productId: resolved.id,
        manufacturerId: canonicalMfrId,
        manufacturer: canonicalMfrName,
        brand: resolved.brand || canonicalMfrName,
        modelNumber: resolved.modelNumber,
        specification: resolved.specification,
        productName: `${resolved.brand || canonicalMfrName} ${resolved.productName}`.trim(),
        unit: resolved.unit || b.unit || 'Nos',
        unitPrice: resolvedUnitPrice,
        mrp: resolved.mrp ?? null,
        discountPercent: resolved.discountPercent ?? null,
        gstPercent: resolved.gstPercent ?? null,
        variantId: chosenVariant?.id ?? null,
        variantSku: resolved.sku || undefined,
        variantLabel: chosenVariant?.label,
        priceCapturedAt: capturedAt,
        totalWattage: unitWattage !== null ? unitWattage * qty : b.totalWattage,
        estimatedCost: Number((qty * resolvedUnitPrice).toFixed(2)),
      };
    });
    return {
      ...project,
      summaryOverrides: {
        ...cur,
        addedBoqRows: nextAdded,
      },
    };
  }

  const targetIds = getTargetPointIds(project, row);
  const nextPoints: ElectricalPoint[] = project.points.map((pt) => {
    if (!targetIds.has(pt.id)) return pt;
    return {
      ...pt,
      name: `${resolved.brand || canonicalMfrName} ${resolved.productName}`.trim(),
      productId: resolved.id,
      manufacturerId: canonicalMfrId,
      manufacturer: canonicalMfrName,
      brand: resolved.brand || canonicalMfrName,
      modelNumber: resolved.modelNumber,
      specification: resolved.specification,
      wattage: resolved.wattageW ?? pt.wattage,
      unit: resolved.unit || pt.unit || 'Nos',
      unitCost: resolved.unitPrice !== null ? resolvedUnitPrice : pt.unitCost,
      manualPriceOverride: null,
      mrp: resolved.mrp ?? null,
      discountPercent: resolved.discountPercent ?? null,
      gstPercent: resolved.gstPercent ?? undefined,
      variantId: chosenVariant?.id ?? null,
      variantSku: resolved.sku || undefined,
      variantLabel: chosenVariant?.label,
      priceCapturedAt: capturedAt,
    };
  });

  const nextBoqEdits = { ...(cur.boqEdits ?? {}) };
  if (nextBoqEdits[row.key]) {
    delete nextBoqEdits[row.key];
  }

  return {
    ...project,
    points: nextPoints,
    summaryOverrides: {
      ...cur,
      boqEdits: nextBoqEdits,
    },
  };
}
