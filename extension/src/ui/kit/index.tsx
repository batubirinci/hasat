import { useRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import type { TableStatus } from "../../db";
import { Icon, type IconName } from "../icons";

export { Logo } from "./Logo";

export type Tone = "neutral" | "accent" | "ok" | "warn" | "danger";
export const STATUS_TONE: Record<TableStatus, Tone> = { completed: "ok", partial: "warn", running: "warn", failed: "danger", cancelled: "neutral" };

type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type"> & { variant?: "primary" | "secondary" | "ghost" | "danger"; icon?: IconName; label?: string };

/** A button; `label` is the accessible name and tooltip (required in practice for icon-only buttons). */
export function Button({ variant = "secondary", icon, label, className, children, ...rest }: ButtonProps) {
  const cls = ["btn", `btn-${variant}`, children ? "" : "btn-icon", className ?? ""].filter(Boolean).join(" ");
  return (
    <button type="button" className={cls} aria-label={label} title={label} {...rest}>
      {icon && <Icon name={icon} />}
      {children}
    </button>
  );
}

/** A button that opens a file chooser (a real <button>, so it is keyboard reachable); the input is reset, so the same file can be picked again. */
export function FileButton({ accept, onFile, children }: { accept: string; onFile: (f: File) => void; children: ReactNode }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        accept={accept}
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) onFile(f);
        }}
      />
      <Button onClick={() => input.current?.click()}>{children}</Button>
    </>
  );
}

export function Card({ title, actions, className, children }: { title?: ReactNode; actions?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <section className={className ? `card ${className}` : "card"}>
      {(title || actions) && (
        <header className="card-head">
          {title && <h3>{title}</h3>}
          {actions}
        </header>
      )}
      {children}
    </section>
  );
}

/** A small tinted label; the text carries the meaning, the tone only underlines it. */
export const Chip = ({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) => <span className={`tag tone-${tone}`}>{children}</span>;

/** A coloured dot with its meaning as tooltip and accessible name (never colour alone). */
export const StatusDot = ({ tone, label }: { tone: Tone; label: string }) => <span className={`dot tone-${tone}`} role="img" aria-label={label} title={label} />;

/** A labelled form control: the label wraps the control, an optional hint sits under it. */
export function Field({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  );
}

export function Select<V extends string>({ value, options, onChange, label }: { value: V; options: { value: V; label: string }[]; onChange: (v: V) => void; label?: string }) {
  return (
    <select className="input" value={value} aria-label={label} onChange={(e) => onChange(e.target.value as V)}>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

/** A checkbox drawn as a switch (role=switch, so screen readers say on/off). */
export function Toggle({ label, hint, checked, disabled, onChange }: { label: ReactNode; hint?: ReactNode; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="toggle">
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="toggle-track" aria-hidden="true" />
      <span className="toggle-text">
        {label}
        {hint && <span className="field-hint">{hint}</span>}
      </span>
    </label>
  );
}

export function Tabs<V extends string>({ value, tabs, onChange, label }: { value: V; tabs: { value: V; label: string }[]; onChange: (v: V) => void; label: string }) {
  return (
    <div className="tabs" role="tablist" aria-label={label}>
      {tabs.map((tab) => (
        <button key={tab.value} type="button" role="tab" aria-selected={tab.value === value} className="tab" onClick={() => onChange(tab.value)}>
          {tab.label}
        </button>
      ))}
    </div>
  );
}

/** Empty, error and "daemon needed" states: an icon, one short sentence and at most one action. */
export function EmptyState({ icon, tone = "neutral", text, action }: { icon: IconName; tone?: Tone; text: ReactNode; action?: ReactNode }) {
  return (
    <div className={`empty tone-${tone}`}>
      <Icon name={icon} size={22} />
      <p>{text}</p>
      {action}
    </div>
  );
}
