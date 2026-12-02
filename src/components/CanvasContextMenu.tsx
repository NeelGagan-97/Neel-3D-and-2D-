import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';

export interface CanvasContextMenuItem {
  id: string;
  label: string;
  icon: string;
  shortcut?: string;
  sublabel?: string;
  disabled?: boolean;
  danger?: boolean;
  active?: boolean;
  dividerBefore?: boolean;
  onSelect: () => void;
  submenu?: CanvasContextMenuItem[];
}

interface CanvasContextMenuProps {
  x: number;
  y: number;
  headerLabel: string;
  items: CanvasContextMenuItem[];
  onClose: () => void;
}

export const CanvasContextMenu: React.FC<CanvasContextMenuProps> = ({
  x,
  y,
  headerLabel,
  items,
  onClose,
}) => {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  const [openSubmenuId, setOpenSubmenuId] = useState<string | null>(null);
  const [submenuFlipLeft, setSubmenuFlipLeft] = useState(false);

  // Clamp context menu within the viewport so it never clips off-screen
  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pad = 10;
    const maxLeft = Math.max(pad, window.innerWidth - rect.width - pad);
    const maxTop = Math.max(pad, window.innerHeight - rect.height - pad);
    const nextLeft = Math.min(Math.max(pad, x), maxLeft);
    const nextTop = Math.min(Math.max(pad, y), maxTop);
    setPos({ left: nextLeft, top: nextTop });
    // Flip flyout submenu to the left if there isn't enough room on the right
    setSubmenuFlipLeft(nextLeft + rect.width + 250 > window.innerWidth);
  }, [x, y, items.length]);

  useEffect(() => {
    const handlePointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const handleResize = () => onClose();
    window.addEventListener('mousedown', handlePointerDown, true);
    window.addEventListener('resize', handleResize);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown, true);
      window.removeEventListener('resize', handleResize);
    };
  }, [onClose]);

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label="Canvas options"
      style={{ left: pos.left, top: pos.top }}
      onContextMenu={(e) => e.preventDefault()}
      className="fixed z-50 w-56 rounded-md bg-surface-container border border-outline shadow-2xl py-1 select-none"
    >
      <div className="px-gutter-sm py-1 border-b border-outline-variant flex items-center justify-between gap-2">
        <span className="font-mono text-[10px] uppercase tracking-wider text-on-surface-variant truncate">
          {headerLabel}
        </span>
      </div>

      <div className="py-1 flex flex-col">
        {items.map((item) => {
          const hasSubmenu = Boolean(item.submenu && item.submenu.length > 0);
          const isSubOpen = hasSubmenu && openSubmenuId === item.id;
          return (
            <React.Fragment key={item.id}>
              {item.dividerBefore && <div className="my-1 border-t border-outline-variant" />}
              <div
                className="relative"
                onMouseEnter={() => {
                  if (hasSubmenu && !item.disabled) {
                    setOpenSubmenuId(item.id);
                  } else {
                    setOpenSubmenuId(null);
                  }
                }}
              >
                <button
                  type="button"
                  role="menuitem"
                  aria-haspopup={hasSubmenu ? 'menu' : undefined}
                  aria-expanded={hasSubmenu ? isSubOpen : undefined}
                  disabled={item.disabled}
                  onClick={() => {
                    if (item.disabled) return;
                    onClose();
                    item.onSelect();
                  }}
                  className={`w-full px-gutter-sm py-1.5 flex items-center justify-between gap-gutter-sm text-left font-label text-label-sm transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                    item.danger
                      ? 'text-error hover:bg-error/15'
                      : isSubOpen
                        ? 'bg-surface-container-high text-primary'
                        : 'text-on-surface hover:bg-surface-container-high hover:text-primary'
                  }`}
                >
                  <span className="inline-flex items-center gap-gutter-xs min-w-0">
                    <span
                      className={`material-symbols-outlined text-[15px] shrink-0 ${
                        item.danger ? 'text-error' : 'text-primary'
                      }`}
                      aria-hidden="true"
                    >
                      {item.icon}
                    </span>
                    <span className="truncate">{item.label}</span>
                  </span>
                  <span className="inline-flex items-center gap-1 shrink-0">
                    {item.shortcut && (
                      <span className="font-mono text-[10px] text-on-surface-variant">
                        {item.shortcut}
                      </span>
                    )}
                    {hasSubmenu && (
                      <span
                        className="material-symbols-outlined text-[14px] text-on-surface-variant"
                        aria-hidden="true"
                      >
                        chevron_right
                      </span>
                    )}
                  </span>
                </button>

                {isSubOpen && item.submenu && (
                  <div
                    role="menu"
                    aria-label={`${item.label} options`}
                    className={`absolute top-0 z-50 w-60 rounded-md bg-surface-container border border-outline shadow-2xl py-1 ${
                      submenuFlipLeft ? 'right-full mr-1' : 'left-full ml-1'
                    }`}
                  >
                    <div className="px-gutter-sm py-1 border-b border-outline-variant">
                      <span className="font-mono text-[10px] uppercase tracking-wider text-secondary">
                        Indian Standards (IS 694)
                      </span>
                    </div>
                    <div className="py-1 flex flex-col">
                      {item.submenu.map((sub) => (
                        <React.Fragment key={sub.id}>
                          {sub.dividerBefore && (
                            <div className="my-1 border-t border-outline-variant" />
                          )}
                          <button
                            type="button"
                            role="menuitem"
                            disabled={sub.disabled}
                            onClick={() => {
                              if (sub.disabled) return;
                              onClose();
                              sub.onSelect();
                            }}
                            className={`w-full px-gutter-sm py-1.5 flex items-center justify-between gap-2 text-left transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                              sub.active
                                ? 'bg-primary-container/30 text-primary font-semibold'
                                : 'text-on-surface hover:bg-surface-container-high hover:text-primary'
                            }`}
                          >
                            <span className="inline-flex items-center gap-1.5 min-w-0">
                              <span
                                className="material-symbols-outlined text-[14px] text-primary shrink-0"
                                aria-hidden="true"
                              >
                                {sub.icon}
                              </span>
                              <span className="flex flex-col min-w-0">
                                <span className="font-label text-label-sm truncate">
                                  {sub.label}
                                </span>
                                {sub.sublabel && (
                                  <span className="font-mono text-[9px] text-on-surface-variant truncate">
                                    {sub.sublabel}
                                  </span>
                                )}
                              </span>
                            </span>
                            {sub.shortcut && (
                              <span className="font-mono text-[10px] text-on-surface-variant shrink-0">
                                {sub.shortcut}
                              </span>
                            )}
                          </button>
                        </React.Fragment>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </React.Fragment>
          );
        })}
      </div>
    </div>
  );
};
