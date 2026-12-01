import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  FURNITURE_BY_CATEGORY,
  FURNITURE_CATALOG,
  FURNITURE_LIBRARY_CATEGORIES,
  FurnitureCatalogItem,
  FurnitureLibraryCategory,
  searchFurnitureApplianceLibrary,
} from '../data/furnitureApplianceLibrary';
import { FurnitureCategoryId, FurnitureKind } from '../types/design';
import { computeSubmenuPlacement, SubmenuPlacement } from './ElectricalLibraryMenu';

export const FURNITURE_DRAG_MIME = 'application/x-bluespace-furniture';

interface FurnitureApplianceLibraryMenuProps {
  activeFloorLabel: string;
  viewMode: '2d' | '3d';
  placedCount: number;
  onSelectPlaceItem: (kind: FurnitureKind) => void;
  onArmClickPlaceItem: (kind: FurnitureKind) => void;
  onClose: () => void;
}

const MOUNT_BADGE_LABELS: Record<FurnitureCatalogItem['mountType'], string> = {
  floor: 'Floor',
  wall: 'Wall',
  countertop: 'Counter',
};

export const FurnitureApplianceLibraryMenu: React.FC<FurnitureApplianceLibraryMenuProps> = ({
  activeFloorLabel,
  viewMode,
  placedCount,
  onSelectPlaceItem,
  onArmClickPlaceItem,
  onClose,
}) => {
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [activeCategoryId, setActiveCategoryId] = useState<FurnitureCategoryId | null>(null);
  const [pinnedCategoryId, setPinnedCategoryId] = useState<FurnitureCategoryId | null>(null);
  const [submenuPlacement, setSubmenuPlacement] = useState<SubmenuPlacement | null>(null);
  const [isCompactViewport, setIsCompactViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < 640 : false
  );
  const [isDraggingItem, setIsDraggingItem] = useState<boolean>(false);

  const menuRef = useRef<HTMLDivElement | null>(null);
  const submenuRef = useRef<HTMLDivElement | null>(null);
  const categoryRowRefs = useRef<Partial<Record<FurnitureCategoryId, HTMLButtonElement | null>>>({});
  const closeTimerRef = useRef<number | null>(null);

  const openCategoryId = activeCategoryId ?? pinnedCategoryId;

  const activeCategory: FurnitureLibraryCategory | null = useMemo(
    () =>
      openCategoryId
        ? FURNITURE_LIBRARY_CATEGORIES.find((c) => c.id === openCategoryId) ?? null
        : null,
    [openCategoryId]
  );

  const activeCategoryItems: FurnitureCatalogItem[] = useMemo(
    () => (openCategoryId ? FURNITURE_BY_CATEGORY[openCategoryId] ?? [] : []),
    [openCategoryId]
  );

  const trimmedSearch = searchQuery.trim();
  const searchMatches = useMemo(
    () => (trimmedSearch ? searchFurnitureApplianceLibrary(trimmedSearch, 'all') : []),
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
    if (pinnedCategoryId || isDraggingItem) return;
    closeTimerRef.current = window.setTimeout(() => {
      setActiveCategoryId(null);
    }, 200);
  }, [clearCloseTimer, pinnedCategoryId, isDraggingItem]);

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
    const items = FURNITURE_BY_CATEGORY[openCategoryId] ?? [];

    setSubmenuPlacement(
      computeSubmenuPlacement({
        menuRect,
        rowRect,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        itemCount: items.length,
        submenuWidth: 320,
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
  }, [clearCloseTimer, onClose, openCategoryId, recalcSubmenuPlacement]);

  const handleCategoryEnter = (catId: FurnitureCategoryId) => {
    clearCloseTimer();
    setActiveCategoryId(catId);
  };

  const handleCategoryClick = (catId: FurnitureCategoryId) => {
    clearCloseTimer();
    if (pinnedCategoryId === catId) {
      setPinnedCategoryId(null);
      setActiveCategoryId(null);
    } else {
      setPinnedCategoryId(catId);
      setActiveCategoryId(catId);
    }
  };

  const handleItemDragStart = (
    e: React.DragEvent<HTMLDivElement>,
    item: FurnitureCatalogItem
  ) => {
    setIsDraggingItem(true);
    e.dataTransfer.setData(FURNITURE_DRAG_MIME, item.kind);
    e.dataTransfer.setData('text/plain', item.label);
    e.dataTransfer.effectAllowed = 'copy';
  };

  const handleItemDragEnd = () => {
    setIsDraggingItem(false);
    onClose();
  };

  const renderItemRow = (item: FurnitureCatalogItem) => {
    const dimsText = `${item.defaultWidth.toFixed(2)}×${item.defaultDepth.toFixed(2)}×${item.defaultHeight.toFixed(2)}m`;
    return (
      <div
        key={item.kind}
        draggable
        onDragStart={(e) => handleItemDragStart(e, item)}
        onDragEnd={handleItemDragEnd}
        title={`${item.label} — ${item.description}. Drag onto ${viewMode.toUpperCase()} viewport or click to place.`}
        className="group flex items-center gap-2 px-2 py-1.5 rounded-sm hover:bg-surface-container-high border border-transparent hover:border-outline-variant transition-colors cursor-grab active:cursor-grabbing"
      >
        <span
          className="inline-flex items-center justify-center w-7 h-7 rounded-sm bg-surface-container-low border border-outline-variant text-primary shrink-0"
          aria-hidden="true"
        >
          <span className="material-symbols-outlined text-[16px]">{item.icon}</span>
        </span>
        <button
          type="button"
          onClick={() => {
            onSelectPlaceItem(item.kind);
            onClose();
          }}
          className="flex-1 min-w-0 text-left cursor-pointer"
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="font-body text-xs text-on-surface group-hover:text-primary truncate font-medium">
              {item.label}
            </span>
          </div>
          <div className="flex items-center gap-1.5 mt-0.5">
            <span className="font-mono text-[10px] text-on-surface-variant tabular-nums">
              {dimsText}
            </span>
            <span className="font-mono text-[9px] px-1 py-0.2 rounded-sm bg-surface border border-outline-variant text-on-surface-variant uppercase">
              {MOUNT_BADGE_LABELS[item.mountType]}
              {item.defaultElevationZ > 0 ? ` Z:${item.defaultElevationZ}m` : ''}
            </span>
          </div>
        </button>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onArmClickPlaceItem(item.kind);
            onClose();
          }}
          title={`Click anywhere in ${viewMode.toUpperCase()} view to drop ${item.label}`}
          className="shrink-0 inline-flex items-center justify-center w-6 h-6 rounded-sm bg-surface border border-outline-variant text-on-surface-variant hover:text-primary hover:border-primary cursor-pointer"
        >
          <span className="material-symbols-outlined text-[14px]" aria-hidden="true">
            add_location_alt
          </span>
        </button>
      </div>
    );
  };

  return (
    <>
      <div
        ref={menuRef}
        onPointerDown={(e) => e.stopPropagation()}
        onMouseLeave={scheduleSubmenuClose}
        className="absolute left-0 top-full mt-1 w-[308px] max-w-[92vw] z-40 bg-surface-container border border-outline rounded-md shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Header & Search */}
        <div className="p-2 border-b border-outline-variant bg-surface-container-high flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="material-symbols-outlined text-primary text-[15px]" aria-hidden="true">
                chair
              </span>
              <span className="font-label text-[11px] uppercase tracking-wider text-on-surface truncate">
                3D Furniture &amp; Appliances ({FURNITURE_CATALOG.length})
              </span>
            </div>
            <span className="font-mono text-[10px] text-on-surface-variant shrink-0">
              {placedCount} placed
            </span>
          </div>
          <div className="relative flex items-center">
            <span
              className="material-symbols-outlined text-on-surface-variant text-[15px] absolute left-2 pointer-events-none"
              aria-hidden="true"
            >
              search
            </span>
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search bed, sofa, fridge, AC, geyser..."
              aria-label="Search 3D furniture and appliances"
              className="w-full bg-surface border border-outline rounded-sm pl-7 pr-7 py-1 font-body text-xs text-on-surface placeholder:text-on-surface-variant focus:outline-none focus:border-primary"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Clear search"
                className="absolute right-1.5 inline-flex items-center justify-center text-on-surface-variant hover:text-on-surface cursor-pointer"
              >
                <span className="material-symbols-outlined text-[14px]">close</span>
              </button>
            )}
          </div>
          <div className="flex items-center justify-between text-[10px] font-mono text-on-surface-variant">
            <span>Target: {activeFloorLabel}</span>
            <span>Drag onto 3D / 2D or click</span>
          </div>
        </div>

        {/* Body: Live Search Results OR Categorized Cascading Menu */}
        {trimmedSearch ? (
          <div className="max-h-[380px] overflow-y-auto p-1.5 flex flex-col gap-0.5">
            {searchMatches.length === 0 ? (
              <div className="px-3 py-5 text-center font-body text-xs text-on-surface-variant">
                No 3D furniture or appliance matches &ldquo;{trimmedSearch}&rdquo;.
              </div>
            ) : (
              searchMatches.map((item) => renderItemRow(item))
            )}
          </div>
        ) : (
          <div className="max-h-[420px] overflow-y-auto py-1 flex flex-col">
            {FURNITURE_LIBRARY_CATEGORIES.map((cat) => {
              const items = FURNITURE_BY_CATEGORY[cat.id] ?? [];
              const isOpen = openCategoryId === cat.id;
              return (
                <div key={cat.id} className="flex flex-col">
                  <button
                    ref={(el) => {
                      categoryRowRefs.current[cat.id] = el;
                    }}
                    type="button"
                    onMouseEnter={() => {
                      if (!isCompactViewport) handleCategoryEnter(cat.id);
                    }}
                    onClick={() => handleCategoryClick(cat.id)}
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 text-left transition-colors cursor-pointer ${
                      isOpen
                        ? 'bg-primary-container/35 text-primary'
                        : 'text-on-surface hover:bg-surface-container-high'
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <span
                        className={`material-symbols-outlined text-[16px] shrink-0 ${
                          isOpen ? 'text-primary' : 'text-on-surface-variant'
                        }`}
                        aria-hidden="true"
                      >
                        {cat.icon}
                      </span>
                      <span className="flex flex-col min-w-0">
                        <span className="font-label text-xs truncate">{cat.label}</span>
                        <span className="font-body text-[10px] text-on-surface-variant truncate">
                          {cat.description}
                        </span>
                      </span>
                    </span>
                    <span className="flex items-center gap-1 shrink-0">
                      <span className="font-mono text-[10px] text-on-surface-variant">
                        {items.length}
                      </span>
                      <span
                        className={`material-symbols-outlined text-[16px] text-on-surface-variant transition-transform ${
                          isCompactViewport && isOpen ? 'rotate-90' : ''
                        }`}
                        aria-hidden="true"
                      >
                        chevron_right
                      </span>
                    </span>
                  </button>

                  {/* Compact mobile inline accordion expansion */}
                  {isCompactViewport && isOpen && (
                    <div className="bg-surface-container-low border-y border-outline-variant p-1.5 flex flex-col gap-0.5">
                      {items.map((item) => renderItemRow(item))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Desktop Cascading Second-Level Portal Submenu */}
      {!isCompactViewport &&
        !trimmedSearch &&
        openCategoryId &&
        activeCategory &&
        submenuPlacement &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={submenuRef}
            onPointerDown={(e) => e.stopPropagation()}
            onMouseEnter={clearCloseTimer}
            onMouseLeave={scheduleSubmenuClose}
            style={{
              position: 'fixed',
              top: `${submenuPlacement.top}px`,
              left: `${submenuPlacement.left}px`,
              width: `${submenuPlacement.width}px`,
              maxHeight: `${submenuPlacement.maxHeight}px`,
            }}
            className="z-50 bg-surface-container border border-outline rounded-md shadow-2xl flex flex-col overflow-hidden"
          >
            <div className="px-2.5 py-2 border-b border-outline-variant bg-surface-container-high flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="material-symbols-outlined text-primary text-[15px]" aria-hidden="true">
                  {activeCategory.icon}
                </span>
                <span className="font-label text-xs uppercase tracking-wider text-on-surface truncate">
                  {activeCategory.label}
                </span>
              </div>
              <span className="font-mono text-[10px] text-on-surface-variant shrink-0">
                Drag or Click
              </span>
            </div>
            <div className="overflow-y-auto p-1.5 flex flex-col gap-0.5">
              {activeCategoryItems.map((item) => renderItemRow(item))}
            </div>
          </div>,
          document.body
        )}
    </>
  );
};
