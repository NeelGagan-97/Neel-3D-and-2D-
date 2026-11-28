import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ELECTRICAL_LIBRARY_BY_CATEGORY,
  ELECTRICAL_LIBRARY_CATEGORIES,
  ELECTRICAL_LIBRARY_ITEMS,
  ElectricalLibraryCategory,
  ElectricalLibraryCategoryId,
  ElectricalLibraryItem,
  searchElectricalLibrary,
} from '../data/electricalLibrary';
import { ElectricalSymbolIcon } from './ElectricalSymbolIcon';

export interface SubmenuPlacement {
  top: number;
  left: number;
  width: number;
  maxHeight: number;
  side: 'right' | 'left';
}

/**
 * Pure geometry calculator for the VLC-style second-level cascading submenu.
 * Opens to the right of the main menu aligned with the active category row,
 * flips left only if the viewport right edge would clip it, and clamps
 * vertically so it never overflows the viewport.
 */
export function computeSubmenuPlacement(params: {
  menuRect: { left: number; right: number; top: number; bottom: number };
  rowRect: { top: number; bottom: number };
  viewportWidth: number;
  viewportHeight: number;
  itemCount: number;
  submenuWidth?: number;
  margin?: number;
}): SubmenuPlacement {
  const width = params.submenuWidth ?? 292;
  const margin = params.margin ?? 10;
  const headerHeight = 36;
  const rowHeight = 32;
  const paddingY = 10;
  const desiredHeight = Math.min(460, headerHeight + params.itemCount * rowHeight + paddingY);
  const maxHeight = Math.max(180, Math.min(460, params.viewportHeight - margin * 2));
  const effectiveHeight = Math.min(desiredHeight, maxHeight);

  const spaceRight = params.viewportWidth - params.menuRect.right - margin;
  const spaceLeft = params.menuRect.left - margin;

  let side: 'right' | 'left' = 'right';
  let left = params.menuRect.right + 2;

  if (spaceRight < width && spaceLeft >= width) {
    side = 'left';
    left = params.menuRect.left - width - 2;
  } else if (spaceRight < width) {
    side = 'right';
    left = Math.max(margin, params.viewportWidth - width - margin);
  }

  let top = params.rowRect.top - 4;
  if (top + effectiveHeight > params.viewportHeight - margin) {
    top = params.viewportHeight - effectiveHeight - margin;
  }
  top = Math.max(margin, top);

  return {
    top: Math.round(top),
    left: Math.round(left),
    width,
    maxHeight: Math.round(maxHeight),
    side,
  };
}

interface ElectricalLibraryMenuProps {
  catalogueProductCount: number;
  catalogueManufacturerCount: number;
  hasDbPoint: boolean;
  hasEarthingPoint: boolean;
  onOpenCentralCatalogue: () => void;
  onAddMissingDbAndEarthing: () => void;
  onSelectProduct: (item: ElectricalLibraryItem) => void;
  onClose: () => void;
}

export const ElectricalLibraryMenu: React.FC<ElectricalLibraryMenuProps> = ({
  catalogueProductCount,
  catalogueManufacturerCount,
  hasDbPoint,
  hasEarthingPoint,
  onOpenCentralCatalogue,
  onAddMissingDbAndEarthing,
  onSelectProduct,
  onClose,
}) => {
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [activeCategoryId, setActiveCategoryId] = useState<ElectricalLibraryCategoryId | null>(
    null
  );
  const [pinnedCategoryId, setPinnedCategoryId] = useState<ElectricalLibraryCategoryId | null>(
    null
  );
  const [submenuPlacement, setSubmenuPlacement] = useState<SubmenuPlacement | null>(null);
  const [isCompactViewport, setIsCompactViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < 640 : false
  );
  const [isDraggingProduct, setIsDraggingProduct] = useState<boolean>(false);

  const menuRef = useRef<HTMLDivElement | null>(null);
  const submenuRef = useRef<HTMLDivElement | null>(null);
  const categoryRowRefs = useRef<
    Partial<Record<ElectricalLibraryCategoryId, HTMLButtonElement | null>>
  >({});
  const closeTimerRef = useRef<number | null>(null);

  const openCategoryId = activeCategoryId ?? pinnedCategoryId;

  const activeCategory: ElectricalLibraryCategory | null = useMemo(
    () =>
      openCategoryId
        ? ELECTRICAL_LIBRARY_CATEGORIES.find((c) => c.id === openCategoryId) ?? null
        : null,
    [openCategoryId]
  );

  const activeCategoryItems: ElectricalLibraryItem[] = useMemo(
    () => (openCategoryId ? ELECTRICAL_LIBRARY_BY_CATEGORY[openCategoryId] ?? [] : []),
    [openCategoryId]
  );

  const trimmedSearch = searchQuery.trim();
  const searchMatches = useMemo(
    () => (trimmedSearch ? searchElectricalLibrary(trimmedSearch, 'all') : []),
    [trimmedSearch]
  );

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const scheduleSubmenuClose = useCallback(() => {
    clearCloseTimer();
    if (pinnedCategoryId || isDraggingProduct) return;
    closeTimerRef.current = window.setTimeout(() => {
      setActiveCategoryId(null);
    }, 200);
  }, [clearCloseTimer, pinnedCategoryId, isDraggingProduct]);

  const recalcSubmenuPlacement = useCallback(() => {
    if (!openCategoryId || isCompactViewport || trimmedSearch) {
      setSubmenuPlacement(null);
      return;
    }
    const menuEl = menuRef.current;
    const rowEl = categoryRowRefs.current[openCategoryId];
    if (!menuEl || !rowEl) return;

    const menuRect = menuEl.getBoundingClientRect();
    const rowRect = rowEl.getBoundingClientRect();
    const items = ELECTRICAL_LIBRARY_BY_CATEGORY[openCategoryId] ?? [];

    setSubmenuPlacement(
      computeSubmenuPlacement({
        menuRect,
        rowRect,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        itemCount: items.length,
      })
    );
  }, [openCategoryId, isCompactViewport, trimmedSearch]);

  useLayoutEffect(() => {
    recalcSubmenuPlacement();
  }, [recalcSubmenuPlacement]);

  useEffect(() => {
    const handleResize = () => {
      setIsCompactViewport(window.innerWidth < 640);
      recalcSubmenuPlacement();
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (openCategoryId) {
          setActiveCategoryId(null);
          setPinnedCategoryId(null);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('resize', handleResize);
    window.addEventListener('scroll', recalcSubmenuPlacement, true);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('scroll', recalcSubmenuPlacement, true);
      window.removeEventListener('keydown', handleKeyDown);
      clearCloseTimer();
    };
  }, [recalcSubmenuPlacement, openCategoryId, onClose, clearCloseTimer]);

  const handleCategoryHover = (catId: ElectricalLibraryCategoryId) => {
    if (isCompactViewport) return;
    clearCloseTimer();
    setActiveCategoryId(catId);
    // If user previously clicked a different category, move the open submenu smoothly to the newly hovered one
    if (pinnedCategoryId && pinnedCategoryId !== catId) {
      setPinnedCategoryId(null);
    }
  };

  const handleCategoryClick = (catId: ElectricalLibraryCategoryId) => {
    clearCloseTimer();
    if (pinnedCategoryId === catId) {
      setPinnedCategoryId(null);
      setActiveCategoryId(isCompactViewport ? null : catId);
    } else {
      setPinnedCategoryId(catId);
      setActiveCategoryId(catId);
    }
  };

  const handleCategoryKeyDown = (
    e: React.KeyboardEvent<HTMLButtonElement>,
    index: number,
    catId: ElectricalLibraryCategoryId
  ) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = ELECTRICAL_LIBRARY_CATEGORIES[(index + 1) % ELECTRICAL_LIBRARY_CATEGORIES.length];
      categoryRowRefs.current[next.id]?.focus();
      setActiveCategoryId(next.id);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const prev =
        ELECTRICAL_LIBRARY_CATEGORIES[
          (index - 1 + ELECTRICAL_LIBRARY_CATEGORIES.length) % ELECTRICAL_LIBRARY_CATEGORIES.length
        ];
      categoryRowRefs.current[prev.id]?.focus();
      setActiveCategoryId(prev.id);
    } else if (e.key === 'ArrowRight' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      setPinnedCategoryId(catId);
      setActiveCategoryId(catId);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setPinnedCategoryId(null);
      setActiveCategoryId(null);
    }
  };

  const handleProductDragStart = (
    e: React.DragEvent<HTMLButtonElement>,
    item: ElectricalLibraryItem
  ) => {
    e.dataTransfer.setData('application/x-bluespace-library-item', item.id);
    e.dataTransfer.setData('application/x-bluespace-electrical', item.itemType);
    e.dataTransfer.effectAllowed = 'copy';
    // Delay fading slightly so browser captures full-opacity drag ghost first,
    // without unmounting the dragged node (which would cancel HTML5 drag-and-drop).
    window.setTimeout(() => setIsDraggingProduct(true), 0);
  };

  const handleProductDragEnd = () => {
    setIsDraggingProduct(false);
    onClose();
  };

  const renderProductRow = (item: ElectricalLibraryItem) => (
    <button
      key={item.id}
      type="button"
      role="menuitem"
      draggable={true}
      onDragStart={(e) => handleProductDragStart(e, item)}
      onDragEnd={handleProductDragEnd}
      title={`${item.name} (${item.category}) — Click to place or drag & drop onto 2D / 3D canvas`}
      onClick={() => {
        onSelectProduct(item);
        onClose();
      }}
      className="w-full flex items-center justify-between gap-2 px-2.5 py-[6px] rounded-[3px] text-left transition-colors duration-100 hover:bg-primary/18 focus:bg-primary/18 focus:outline-none group/prod cursor-grab active:cursor-grabbing"
    >
      <div className="flex items-center gap-2 min-w-0">
        <span className="shrink-0 flex items-center justify-center">
          <ElectricalSymbolIcon symbol={item.symbol} size={17} />
        </span>
        <span className="font-body text-[12.5px] leading-snug text-on-surface group-hover/prod:text-primary truncate">
          {item.name}
        </span>
      </div>
      <span className="font-mono text-[10px] text-on-surface-variant group-hover/prod:text-primary/80 shrink-0">
        {item.defaultWattage > 0 ? `${item.defaultWattage}W` : item.shortCode}
      </span>
    </button>
  );

  const submenuPortal =
    !isCompactViewport &&
    !trimmedSearch &&
    activeCategory &&
    submenuPlacement &&
    typeof document !== 'undefined'
      ? createPortal(
          <div
            ref={submenuRef}
            role="menu"
            aria-label={`${activeCategory.name} products`}
            onMouseEnter={clearCloseTimer}
            onMouseLeave={scheduleSubmenuClose}
            onPointerDown={(e) => e.stopPropagation()}
            style={{
              position: 'fixed',
              top: `${submenuPlacement.top}px`,
              left: `${submenuPlacement.left}px`,
              width: `${submenuPlacement.width}px`,
              maxHeight: `${submenuPlacement.maxHeight}px`,
              zIndex: 9999,
            }}
            className={`bg-surface-container border border-outline rounded-md shadow-2xl flex flex-col transition-opacity duration-100 ${
              isDraggingProduct ? 'opacity-20 pointer-events-none' : 'opacity-100'
            }`}
          >
            {/* Invisible hover bridge between first-level menu and submenu so pointer movement never drops */}
            <div
              aria-hidden="true"
              className={`absolute top-0 bottom-0 w-3 ${
                submenuPlacement.side === 'right' ? '-left-3' : '-right-3'
              }`}
            />

            {/* Submenu Header */}
            <div className="px-2.5 py-1.5 border-b border-outline-variant/80 bg-surface-container-high/90 rounded-t-md flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-1.5 min-w-0">
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{ backgroundColor: activeCategory.accentColor }}
                  aria-hidden="true"
                />
                <span className="font-label text-[11px] text-on-surface uppercase tracking-wider truncate">
                  {activeCategory.name}
                </span>
              </div>
              <span className="font-mono text-[10px] text-on-surface-variant shrink-0">
                {activeCategoryItems.length}
              </span>
            </div>

            {/* Scrollable Second-Level Products List */}
            <div className="flex-1 min-h-0 overflow-y-auto p-1 flex flex-col gap-0.5">
              {activeCategoryItems.map(renderProductRow)}
            </div>
          </div>,
          document.body
        )
      : null;

  return (
    <>
      <div
        ref={menuRef}
        onMouseEnter={clearCloseTimer}
        onMouseLeave={scheduleSubmenuClose}
        onPointerDown={(e) => e.stopPropagation()}
        className={`absolute left-0 top-full mt-1 w-[290px] sm:w-[304px] max-h-[82vh] z-40 bg-surface-container border border-outline rounded-md shadow-2xl flex flex-col transition-opacity duration-100 ${
          isDraggingProduct ? 'opacity-20 pointer-events-none' : 'opacity-100'
        }`}
      >
        {/* Top Utility Strip: Search + Central Catalogue */}
        <div className="p-2 flex flex-col gap-1.5 border-b border-outline-variant/70 shrink-0">
          <div className="relative">
            <span
              className="material-symbols-outlined text-[15px] text-on-surface-variant absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            >
              search
            </span>
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                if (e.target.value.trim()) {
                  setActiveCategoryId(null);
                  setPinnedCategoryId(null);
                }
              }}
              placeholder="Search 10 categories & 113 products..."
              aria-label="Search Electrical Library"
              className="w-full pl-7 pr-6 py-1.5 text-xs bg-surface border border-outline rounded-sm text-on-surface placeholder:text-on-surface-variant/70 focus:border-primary focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Clear Electrical Library search"
                className="absolute right-1.5 top-1/2 -translate-y-1/2 text-on-surface-variant hover:text-on-surface cursor-pointer"
              >
                <span className="material-symbols-outlined text-[14px]">close</span>
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenCentralCatalogue();
            }}
            className="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-sm bg-primary-container/30 border border-primary/70 text-primary hover:bg-primary-container/45 text-left transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="material-symbols-outlined text-[15px] shrink-0" aria-hidden="true">
                inventory_2
              </span>
              <span className="font-label text-[11px] truncate">Central Product Catalogue</span>
            </div>
            <span className="font-mono text-[10px] shrink-0">
              {catalogueProductCount > 0
                ? `${catalogueProductCount.toLocaleString('en-IN')} SKUs · ${catalogueManufacturerCount}`
                : `${catalogueManufacturerCount} Brands`}
            </span>
          </button>

          {(!hasDbPoint || !hasEarthingPoint) && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onAddMissingDbAndEarthing();
              }}
              className="w-full flex items-center justify-between gap-2 px-2 py-1 rounded-sm bg-secondary-container/25 border border-secondary/70 text-secondary hover:bg-secondary-container/40 text-left transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="material-symbols-outlined text-[14px] shrink-0" aria-hidden="true">
                  electrical_services
                </span>
                <span className="font-label text-[11px] truncate">
                  Add Missing{' '}
                  {!hasDbPoint && !hasEarthingPoint
                    ? 'DB & Earthing'
                    : !hasDbPoint
                      ? 'Distribution Board'
                      : 'Earthing Point'}
                </span>
              </div>
              <span className="font-mono text-[10px] shrink-0">GF</span>
            </button>
          )}
        </div>

        {/* Main Body: Either Search Results OR VLC-Style 10-Category Cascading Menu */}
        {trimmedSearch ? (
          <div className="flex-1 min-h-0 max-h-[380px] overflow-y-auto p-1.5 flex flex-col gap-2">
            {searchMatches.length === 0 ? (
              <div className="px-2 py-6 text-center font-mono text-[11px] text-on-surface-variant">
                No Electrical Library items match &ldquo;{searchQuery}&rdquo;.
              </div>
            ) : (
              ELECTRICAL_LIBRARY_CATEGORIES.filter((cat) =>
                searchMatches.some((item) => item.categoryId === cat.id)
              ).map((cat) => {
                const catItems = searchMatches.filter((item) => item.categoryId === cat.id);
                return (
                  <div key={cat.id} className="flex flex-col gap-0.5">
                    <div className="sticky top-0 z-10 flex items-center justify-between px-2 py-1 bg-surface-container-high border-y border-outline-variant/60">
                      <span className="font-label text-[10px] uppercase tracking-wider text-primary truncate">
                        {cat.name}
                      </span>
                      <span className="font-mono text-[10px] text-on-surface-variant shrink-0">
                        {catItems.length}
                      </span>
                    </div>
                    {catItems.map(renderProductRow)}
                  </div>
                );
              })
            )}
          </div>
        ) : (
          <div
            role="menu"
            aria-label="Electrical Library Categories"
            className="flex-1 min-h-0 overflow-y-auto py-1 px-1 flex flex-col gap-[2px]"
          >
            {ELECTRICAL_LIBRARY_CATEGORIES.map((cat, idx) => {
              const items = ELECTRICAL_LIBRARY_BY_CATEGORY[cat.id] ?? [];
              const isActive = openCategoryId === cat.id;

              return (
                <div key={cat.id} className="flex flex-col">
                  <button
                    ref={(el) => {
                      categoryRowRefs.current[cat.id] = el;
                    }}
                    type="button"
                    role="menuitem"
                    aria-haspopup="menu"
                    aria-expanded={isActive}
                    onMouseEnter={() => handleCategoryHover(cat.id)}
                    onFocus={() => {
                      if (!isCompactViewport) {
                        clearCloseTimer();
                        setActiveCategoryId(cat.id);
                      }
                    }}
                    onClick={() => handleCategoryClick(cat.id)}
                    onKeyDown={(e) => handleCategoryKeyDown(e, idx, cat.id)}
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-[7px] rounded-[3px] text-left transition-colors duration-100 cursor-pointer select-none border-l-2 ${
                      isActive
                        ? 'bg-primary/18 text-on-surface border-l-primary'
                        : 'border-l-transparent text-on-surface/90 hover:bg-surface-container-high hover:text-on-surface'
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="w-1.5 h-1.5 rounded-full shrink-0"
                        style={{ backgroundColor: cat.accentColor }}
                        aria-hidden="true"
                      />
                      <span
                        className={`font-body text-[12.5px] leading-snug truncate ${
                          isActive ? 'text-primary font-medium' : 'text-on-surface'
                        }`}
                      >
                        {cat.name}
                      </span>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <span
                        className={`font-mono text-[10px] ${
                          isActive ? 'text-primary/90' : 'text-on-surface-variant'
                        }`}
                      >
                        {items.length}
                      </span>
                      <span
                        className={`material-symbols-outlined text-[16px] leading-none transition-transform duration-100 ${
                          isActive ? 'text-primary' : 'text-on-surface-variant'
                        } ${isCompactViewport && isActive ? 'rotate-90' : ''}`}
                        aria-hidden="true"
                      >
                        chevron_right
                      </span>
                    </div>
                  </button>

                  {/* Compact mobile/touch inline expansion fallback (< 640px) */}
                  {isCompactViewport && isActive && (
                    <div
                      role="menu"
                      aria-label={`${cat.name} products`}
                      className="ml-3 pl-1.5 pr-0.5 py-1 my-0.5 border-l border-primary/50 bg-surface/60 rounded-r-sm max-h-[240px] overflow-y-auto flex flex-col gap-0.5"
                    >
                      {items.map(renderProductRow)}
                    </div>
                  )}
                </div>
              );
            })}

            <div className="mt-1 pt-1.5 pb-1 px-2 border-t border-outline-variant/50 flex items-center justify-between text-[10px] font-mono text-on-surface-variant">
              <span>Hover or click category</span>
              <span>{ELECTRICAL_LIBRARY_ITEMS.length} items</span>
            </div>
          </div>
        )}
      </div>

      {submenuPortal}
    </>
  );
};
