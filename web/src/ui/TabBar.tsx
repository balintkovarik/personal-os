import { BarChart3, NotebookPen, Repeat, User } from "lucide-react";
import type { ReactNode } from "react";
import { NavLink } from "react-router-dom";
import { Icon } from "./controls";
import s from "./TabBar.module.css";

const TABS = [
  { to: "/", label: "Log", icon: NotebookPen, end: true },
  { to: "/routines", label: "Routines", icon: Repeat },
  { to: "/stats", label: "Statistics", icon: BarChart3 },
  { to: "/profile", label: "Profile", icon: User },
];

export function TabBar({ above }: { above?: ReactNode }) {
  return (
    <nav className={s.bar} aria-label="Main">
      {above && <div className={s.extra}>{above}</div>}
      <div className={s.inner}>
        {TABS.map((t) => (
          <NavLink key={t.to} to={t.to} end={t.end} className={({ isActive }) => `${s.tab} ${isActive ? s.active : ""}`}>
            <Icon icon={t.icon} />
            {t.label}
          </NavLink>
        ))}
      </div>
    </nav>
  );
}
