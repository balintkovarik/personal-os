import type { LucideIcon } from "lucide-react";
import { Search } from "lucide-react";
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, TextareaHTMLAttributes } from "react";
import s from "./controls.module.css";

const cx = (...c: (string | false | undefined)[]) => c.filter(Boolean).join(" ");

export function Icon({ icon: I, small }: { icon: LucideIcon; small?: boolean }) {
  return <I className={small ? s.iconSm : s.icon} aria-hidden strokeWidth={2} />;
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "tinted" | "plain" | "danger";
  size?: "md" | "sm";
  block?: boolean;
  icon?: LucideIcon;
};

export function Button({ variant = "primary", size = "md", block, icon, className, children, ...rest }: ButtonProps) {
  return (
    <button type="button" className={cx(s.button, s[variant], size === "sm" && s.sm, block && s.block, className)} {...rest}>
      {icon && <Icon icon={icon} small={size === "sm"} />}
      {children}
    </button>
  );
}

type IconButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  icon: LucideIcon;
  label: string;
  tone?: "default" | "ghost" | "accent";
  size?: "md" | "sm";
};

export function IconButton({ icon, label, tone = "default", size = "md", className, ...rest }: IconButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cx(s.iconButton, tone === "ghost" && s.iconButtonGhost, tone === "accent" && s.iconButtonAccent, size === "sm" && s.iconButtonSm, className)}
      {...rest}
    >
      <Icon icon={icon} small={size === "sm"} />
    </button>
  );
}

export function Segmented<T extends string>({ value, options, onChange, label }: {
  value: T; options: { value: T; label: ReactNode }[]; onChange: (v: T) => void; label: string;
}) {
  return (
    <div className={s.segmented} role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value}
          className={cx(s.segment, o.value === value && s.segmentActive)} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function SearchField(props: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className={s.search}>
      <Icon icon={Search} small />
      <input type="search" autoComplete="off" {...props} />
    </label>
  );
}

export function TextInput({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cx(s.textInput, className)} {...rest} />;
}

export function TextArea({ className, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={cx(s.textInput, className)} {...rest} />;
}
