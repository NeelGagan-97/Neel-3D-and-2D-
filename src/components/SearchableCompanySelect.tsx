import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  GENERIC_COMPANY_LABEL,
  normalizeManufacturerKey,
} from '../data/electricalLibrary';
import { ManufacturerReference } from '../types/catalogue';

export interface CompanySelectionValue {
  manufacturerId: string | null;
  manufacturer: string;
  slug?: string;
}

interface SearchableCompanySelectProps {
  manufacturers: ManufacturerReference[];
  manufacturerId?: string | null;
  manufacturer?: string | null;
  onChange: (next: CompanySelectionValue) => void;
  ariaLabel?: string;
  placeholder?: string;
  compact?: boolean;
  className?: string;
}

/**
 * Searchable Company (Manufacturer) selector populated dynamically from Supabase
 * catalogue_manufacturers. Renders its popover in a portal so it is never clipped
 * inside horizontally scrollable BOQ tables or narrow inspector drawers.
 */
export const SearchableCompanySelect: React.FC<SearchableCompanySelectProps> = ({
  manufacturers,
  manufacturerId,
  manufacturer,
  onChange,
  ariaLabel = 'Select company',
  placeholder = GENERIC_COMPANY_LABEL,
  compact = false,
  className = '',
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [coords, setCoords] = useState<{ top: number; left: number; width: number }>({
    top: 0,
    left: 0,
    width: 240,
  });
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const selectedManufacturer = useMemo(() => {
    if (manufacturerId) {
      const byId = manufacturers.find(
        (m) => m.id === manufacturerId || m.slug === manufacturerId
      );
      if (byId) return byId;
    }
    const norm = normalizeManufacturerKey(manufacturer);
    if (!norm || norm === 'generic-unbranded' || norm === 'not-specified' || norm === 'unspecified') {
      return undefined;
    }
    return manufacturers.find(
      (m) =>
        normalizeManufacturerKey(m.name) === norm ||
        normalizeManufacturerKey(m.slug) === norm
    );
  }, [manufacturers, manufacturerId, manufacturer]);

  const displayLabel = selectedManufacturer
    ? selectedManufacturer.name
    : manufacturer &&
        manufacturer.trim() &&
        manufacturer.trim() !== GENERIC_COMPANY_LABEL &&
        manufacturer.trim() !== 'Not specified' &&
        manufacturer.trim() !== 'Unspecified'
      ? manufacturer.trim()
      : placeholder;

  const isGeneric =
    !selectedManufacturer &&
    (!manufacturer ||
      !manufacturer.trim() ||
      manufacturer.trim() === GENERIC_COMPANY_LABEL ||
      manufacturer.trim() === 'Not specified' ||
      manufacturer.trim() === 'Unspecified');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const active = manufacturers.filter((m) => m.isActive !== false);
    if (!q) return active;
    return active.filter(
      (m) =>
        m.name.toLowerCase().includes(q) ||
        (m.slug || '').toLowerCase().includes(q) ||
        (m.primaryCategories ?? []).some((c) => c.toLowerCase().includes(q))
    );
  }, [manufacturers, query]);

  const updatePosition = () => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const menuWidth = Math.max(rect.width, 236);
    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;
    const estimatedMenuHeight = 270;
    const left = Math.max(8, Math.min(rect.left, viewportW - menuWidth - 8));
    const openUpward = rect.bottom + estimatedMenuHeight > viewportH && rect.top > estimatedMenuHeight;
    const top = openUpward ? Math.max(8, rect.top - estimatedMenuHeight - 4) : rect.bottom + 4;
    setCoords({ top, left, width: menuWidth });
  };

  useEffect(() => {
    if (!open) return;
    updatePosition();
    const t = window.setTimeout(() => inputRef.current?.focus(), 10);

    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const handleScrollOrResize = () => updatePosition();

    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    window.addEventListener('resize', handleScrollOrResize);
    window.addEventListener('scroll', handleScrollOrResize, true);
    return () => {
      window.clearTimeout(t);
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
      window.removeEventListener('resize', handleScrollOrResize);
      window.removeEventListener('scroll', handleScrollOrResize, true);
    };
  }, [open]);

  const handleChoose = (next: CompanySelectionValue) => {
    onChange(next);
    setOpen(false);
    setQuery('');
  };

  const popover =
    open && typeof document !== 'undefined'
      ? createPortal(
          <div
            ref={popoverRef}
            style={{
              position: 'fixed',
              top: coords.top,
              left: coords.left,
              width: coords.width,
              zIndex: 9999,
            }}
            className="bg-surface-container border border-outline rounded-md shadow-2xl overflow-hidden flex flex-col"
          >
            <div className="p-1.5 border-b border-outline-variant bg-surface-container-high">
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={`Search ${manufacturers.length} companies...`}
                className="w-full bg-surface border border-outline rounded-sm px-2 py-1 font-body text-xs text-on-surface focus:border-primary focus:outline-none"
              />
            </div>
            <div className="max-h-56 overflow-y-auto divide-y divide-outline-variant/40">
              <button
                type="button"
                onClick={() =>
                  handleChoose({
                    manufacturerId: null,
                    manufacturer: '',
                  })
                }
                className={`w-full px-2.5 py-1.5 text-left flex items-center justify-between gap-2 hover:bg-surface-container-high cursor-pointer transition-colors ${
                  isGeneric ? 'bg-primary/15 text-primary' : 'text-on-surface-variant'
                }`}
              >
                <span className="font-body text-xs truncate">{GENERIC_COMPANY_LABEL}</span>
                <span className="font-mono text-[10px] opacity-75 shrink-0">Unbranded</span>
              </button>

              {filtered.length === 0 ? (
                <div className="px-2.5 py-3 text-center font-mono text-[11px] text-on-surface-variant">
                  No matching companies in catalogue
                </div>
              ) : (
                filtered.map((m) => {
                  const idVal = m.id || m.slug || m.name;
                  const isActive =
                    (selectedManufacturer &&
                      (selectedManufacturer.id === m.id || selectedManufacturer.slug === m.slug)) ||
                    normalizeManufacturerKey(displayLabel) === normalizeManufacturerKey(m.name);
                  return (
                    <button
                      key={idVal}
                      type="button"
                      onClick={() =>
                        handleChoose({
                          manufacturerId: m.id || m.slug || null,
                          manufacturer: m.name,
                          slug: m.slug,
                        })
                      }
                      className={`w-full px-2.5 py-1.5 text-left flex items-center justify-between gap-2 hover:bg-surface-container-high cursor-pointer transition-colors ${
                        isActive ? 'bg-primary/15 text-primary font-medium' : 'text-on-surface'
                      }`}
                    >
                      <span className="font-body text-xs truncate">{m.name}</span>
                      {typeof m.productCount === 'number' && m.productCount > 0 && (
                        <span className="font-mono text-[10px] text-on-surface-variant shrink-0">
                          {m.productCount}
                        </span>
                      )}
                    </button>
                  );
                })
              )}
            </div>
          </div>,
          document.body
        )
      : null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={`w-full flex items-center justify-between gap-1.5 bg-surface/70 border border-outline-variant/60 hover:border-outline focus:border-primary focus:outline-none rounded-sm text-left cursor-pointer transition-colors ${
          compact ? 'px-1.5 py-1 text-[11px]' : 'px-2 py-1 text-body-sm'
        } ${isGeneric ? 'text-on-surface-variant' : 'text-on-surface'} ${className}`}
      >
        <span className="truncate font-body">{displayLabel}</span>
        <span
          className="material-symbols-outlined text-[15px] text-on-surface-variant shrink-0"
          aria-hidden="true"
        >
          {open ? 'expand_less' : 'expand_more'}
        </span>
      </button>
      {popover}
    </>
  );
};
