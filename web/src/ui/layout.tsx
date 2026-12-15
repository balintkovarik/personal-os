import type { LucideIcon } from "lucide-react";
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { Icon } from "./controls";
import s from "./layout.module.css";

const cx = (...c: (string | false | undefined)[]) => c.filter(Boolean).join(" ");

export function Page({ children, tabs = true }: { children: ReactNode; tabs?: boolean }) {
  return <main className={cx(s.page, !tabs && s.pageNoTabs)}>{children}</main>;
}

export function TopBar({ start, title, end }: { start?: ReactNode; title?: ReactNode; end?: ReactNode }) {
  return (
    <header className={s.topBar}>
      <div className={s.topBarStart}>{start}</div>
      <div className={s.topBarTitle}>{title}</div>
      <div className={s.topBarEnd}>{end}</div>
    </header>
  );
}

export function LargeTitle({ children }: { children: ReactNode }) {
  return <h1 className={s.largeTitle}>{children}</h1>;
}

export function SectionHeader({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className={s.sectionHeader}>
      <span>{children}</span>
      {aside && <span>{aside}</span>}
    </div>
  );
}

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return <section className={cx(s.card, className)}>{children}</section>;
}

export function List({ children }: { children: ReactNode }) {
  return <div className={s.list}>{children}</div>;
}

type RowProps = {
  label: ReactNode;
  sub?: ReactNode;
  value?: ReactNode;
  icon?: LucideIcon;
  chevron?: boolean;
  danger?: boolean;
  onClick?: () => void;
  end?: ReactNode;
};

export function ListRow({ label, sub, value, icon, chevron, danger, onClick, end }: RowProps) {
  const content = (
    <>
      <span className={s.rowLabel}>
        {label}
        {sub && <span className={s.rowSub}>{sub}</span>}
      </span>
      {value !== undefined && <span className={cx(s.rowValue, "num")}>{value}</span>}
      {end}
      {icon && <span className={s.rowIcon}><Icon icon={icon} small /></span>}
      {chevron && <span className={s.rowChevron}><Icon icon={ChevronRight} small /></span>}
    </>
  );
  return onClick ? (
    <button type="button" className={cx(s.row, danger && s.rowDanger)} onClick={onClick}>{content}</button>
  ) : (
    <div className={cx(s.row, danger && s.rowDanger)}>{content}</div>
  );
}

export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className={s.empty}>
      <p className={s.emptyTitle}>{title}</p>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}
