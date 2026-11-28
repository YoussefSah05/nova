//! Small presentational primitives shared by the settings sections.

import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { SimpleSelect } from "@/components/ui/select";

/// A labelled row: title (+ optional description) on the left, control on the right.
export function SettingRow({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 py-4">
      <div className="min-w-0 flex-1 basis-48">
        <p className="m-0 text-[15px] font-normal text-[var(--nova-text)]">{title}</p>
        {description && (
          <p className="mt-1 text-[13px] leading-relaxed text-[var(--nova-muted)] break-words">
            {description}
          </p>
        )}
      </div>
      {children && <div className="flex max-w-full flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}

export function SettingsCard({ title, children }: { title?: string; children: React.ReactNode }) {
  return (
    <section className="nova-settings-card px-6">
      {title && (
        <h3 className="border-b border-border py-4 text-sm font-medium text-foreground">{title}</h3>
      )}
      <div className="divide-y divide-white/5">{children}</div>
    </section>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label?: string;
}) {
  return <Switch checked={checked} onCheckedChange={onChange} aria-label={label} />;
}

export function SelectInput<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  disabled,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  ariaLabel?: string;
  disabled?: boolean;
}) {
  return (
    <SimpleSelect
      value={value}
      options={options}
      onChange={onChange}
      ariaLabel={ariaLabel}
      disabled={disabled}
    />
  );
}

export function TextInput({
  value,
  onChange,
  placeholder,
  ariaLabel,
  secret = false,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  /// Masked entry for credentials: no autofill, autocorrect or spellcheck.
  secret?: boolean;
}) {
  return (
    <input
      type={secret ? "password" : "text"}
      autoComplete={secret ? "off" : undefined}
      autoCorrect={secret ? "off" : undefined}
      autoCapitalize={secret ? "off" : undefined}
      spellCheck={secret ? false : undefined}
      value={value}
      placeholder={placeholder}
      aria-label={ariaLabel}
      onChange={(e) => onChange(e.target.value)}
      className="h-11 w-full rounded-none border-0 border-b border-[var(--og-line)] bg-transparent px-0.5 text-sm text-[var(--nova-text)] placeholder:text-[var(--og-faint)] focus:border-[var(--og-accent)] focus:outline-none"
    />
  );
}

export function SettingsButton({
  children,
  onClick,
  variant = "default",
  disabled,
  "aria-label": ariaLabel,
}: {
  "aria-label"?: string;
  children: React.ReactNode;
  onClick: () => void;
  variant?: "default" | "primary" | "danger";
  disabled?: boolean;
}) {
  return (
    <Button
      size="sm"
      variant={variant === "primary" ? "primary" : variant === "danger" ? "destructive" : "outline"}
      aria-label={ariaLabel}
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </Button>
  );
}

export function SettingsError({ message, retry }: { message: string; retry?: () => void }) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-3 rounded-[18px] border border-[rgba(255,138,128,0.3)] bg-[rgba(255,138,128,0.05)] p-4 text-sm"
    >
      <p>{message}</p>
      {retry && <SettingsButton onClick={retry}>Try again</SettingsButton>}
    </div>
  );
}
