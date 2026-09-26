import type {
  ButtonHTMLAttributes,
  HTMLAttributes,
  ReactNode,
  Ref,
} from "react";
import { useEffect, useRef } from "react";

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  ref?: Ref<HTMLButtonElement>;
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "sm" | "md";
};

export function Button({
  className = "",
  variant = "secondary",
  size = "md",
  ...props
}: ButtonProps) {
  return (
    <button
      {...props}
      className={`ui-button ui-button-${variant} ui-button-${size} ui-focus-ring ${className}`.trim()}
    />
  );
}

export type IconButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  label: string;
  size?: "sm" | "md";
};

export function IconButton({
  label,
  className = "",
  size = "md",
  ...props
}: IconButtonProps) {
  return (
    <button
      {...props}
      type={props.type ?? "button"}
      aria-label={label}
      className={`ui-icon-button ui-icon-button-${size} ui-focus-ring ${className}`.trim()}
    />
  );
}

export function PanelHeader({
  title,
  description,
  action,
  className = "",
  ...props
}: HTMLAttributes<HTMLElement> & {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <header {...props} className={`ui-panel-header ${className}`.trim()}>
      <div className="ui-panel-header-copy">
        <h2>{title}</h2>
        {description ? <p>{description}</p> : null}
      </div>
      {action ? <div className="ui-panel-header-action">{action}</div> : null}
    </header>
  );
}

export function ListRow({
  title,
  description,
  leading,
  trailing,
  className = "",
  ...props
}: HTMLAttributes<HTMLDivElement> & {
  title: ReactNode;
  description?: ReactNode;
  leading?: ReactNode;
  trailing?: ReactNode;
}) {
  return (
    <div
      {...props}
      role={props.role ?? "listitem"}
      className={`ui-list-row ${className}`.trim()}
    >
      {leading ? <div className="ui-list-row-leading">{leading}</div> : null}
      <div className="ui-list-row-copy">
        <strong>{title}</strong>
        {description ? <small>{description}</small> : null}
      </div>
      {trailing ? <div className="ui-list-row-trailing">{trailing}</div> : null}
    </div>
  );
}

export type Status =
  | "idle"
  | "running"
  | "waiting"
  | "success"
  | "error"
  | "disconnected"
  | "paused";
export function StatusBadge({
  status,
  label,
  className = "",
  ...props
}: HTMLAttributes<HTMLSpanElement> & { status: Status; label: ReactNode }) {
  return (
    <span
      {...props}
      data-status={status}
      className={`ui-status-badge ui-status-${status} ${className}`.trim()}
    >
      <span className="ui-status-dot" aria-hidden="true" />
      {label}
    </span>
  );
}

export function EmptyState({
  title,
  description,
  action,
  variant = "default",
  className = "",
  ...props
}: HTMLAttributes<HTMLDivElement> & {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  variant?: "default" | "disconnected" | "search" | "error";
}) {
  return (
    <div
      {...props}
      data-variant={variant}
      className={`ui-empty-state ui-empty-${variant} ${className}`.trim()}
    >
      <div className="ui-empty-state-copy">
        <h3>{title}</h3>
        {description ? <p>{description}</p> : null}
      </div>
      {action ? <div className="ui-empty-state-action">{action}</div> : null}
    </div>
  );
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  onConfirm,
  onCancel,
  danger = false,
}: {
  open: boolean;
  title: ReactNode;
  description?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
  danger?: boolean;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (open) cancelRef.current?.focus();
  }, [open]);
  if (!open) return null;
  return (
    <div
      className="ui-dialog-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <section
        className="ui-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ui-dialog-title"
      >
        <h2 id="ui-dialog-title">{title}</h2>
        {description ? <p>{description}</p> : null}
        <div className="ui-dialog-actions">
          <Button ref={cancelRef} onClick={onCancel}>
            {cancelLabel}
          </Button>
          <Button variant={danger ? "danger" : "primary"} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </div>
      </section>
    </div>
  );
}
