import type { LucideIcon } from "lucide-react";
import { X } from "lucide-react";
import { Fragment, useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Button, Icon, IconButton } from "./controls";
import s from "./overlays.module.css";

function useEscape(onClose: () => void) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);
}

export function Sheet({ title, onClose, children }: { title?: ReactNode; onClose: () => void; children: ReactNode }) {
  useEscape(onClose);
  return createPortal(
    <>
      <div className={s.backdrop} onClick={onClose} />
      <div className={s.sheet} role="dialog" aria-modal="true" aria-label={typeof title === "string" ? title : undefined}>
        <div className={s.sheetHeader}>
          {title && <div className={s.sheetTitle}>{title}</div>}
          <IconButton className={s.sheetClose} icon={X} label="Close" size="sm" onClick={onClose} />
        </div>
        <div className={s.sheetBody}>{children}</div>
      </div>
    </>,
    document.body,
  );
}

export function SheetSection({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <div>
      {label && <p className={s.sheetLabel}>{label}</p>}
      {children}
    </div>
  );
}

export type MenuItem = { label: string; icon: LucideIcon; onSelect: () => void; danger?: boolean } | "divider";

export function Menu({ items, onClose }: { items: MenuItem[]; onClose: () => void }) {
  useEscape(onClose);
  return createPortal(
    <>
      <div className={s.menuBackdrop} onClick={onClose} />
      <div className={s.menu} role="menu">
        {items.map((it, i) =>
          it === "divider" ? (
            <div key={i} className={s.menuDivider} />
          ) : (
            <Fragment key={it.label}>
              <button type="button" role="menuitem" className={`${s.menuItem} ${it.danger ? s.menuItemDanger : ""}`}
                onClick={() => { onClose(); it.onSelect(); }}>
                <Icon icon={it.icon} small />
                {it.label}
              </button>
            </Fragment>
          ),
        )}
      </div>
    </>,
    document.body,
  );
}

export function ConfirmDialog({ message, confirmLabel, onConfirm, onCancel }: {
  message: string; confirmLabel: string; onConfirm: () => void; onCancel: () => void;
}) {
  useEscape(onCancel);
  return createPortal(
    <>
      <div className={s.dialogBackdrop} onClick={onCancel} />
      <div className={s.dialog} role="alertdialog" aria-modal="true">
        <p>{message}</p>
        <div className={s.dialogActions}>
          <Button variant="secondary" onClick={onCancel}>Cancel</Button>
          <Button variant="danger" onClick={onConfirm}>{confirmLabel}</Button>
        </div>
      </div>
    </>,
    document.body,
  );
}
