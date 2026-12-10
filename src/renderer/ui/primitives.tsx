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
  size?: "xs" | "sm" | "md";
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

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Modal behavior for hand-built dialogs: moves focus inside on open, keeps Tab
 * within the dialog, makes the background inert, closes on Escape, and returns
 * focus to the opener. Mount the calling component only while the dialog is open.
 * Attach the returned ref to the element carrying role="dialog".
 */
export function useModalDialog<T extends HTMLElement>(onClose: () => void) {
  const ref = useRef<T>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const opener =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : undefined;
    const background = new Map<HTMLElement, boolean>();
    for (
      let branch: HTMLElement = dialog;
      branch.parentElement && branch.parentElement !== document.documentElement;
      branch = branch.parentElement
    ) {
      for (const sibling of branch.parentElement.children) {
        if (sibling instanceof HTMLElement && sibling !== branch) {
          background.set(sibling, sibling.inert);
          sibling.inert = true;
        }
      }
    }
    const focusables = () =>
      [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
        (element) =>
          element.tabIndex >= 0 &&
          !element.closest("[inert]") &&
          (element.offsetParent !== null || element === document.activeElement),
      );
    const first =
      dialog.querySelector<HTMLElement>("[autofocus]") ??
      focusables().find(
        (element) => !element.classList.contains("modal-close"),
      ) ??
      dialog;
    first.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const items = focusables();
      if (items.length === 0) {
        event.preventDefault();
        return;
      }
      const head = items[0]!;
      const tail = items[items.length - 1]!;
      if (!items.includes(document.activeElement as HTMLElement)) {
        event.preventDefault();
        (event.shiftKey ? tail : head).focus();
      } else if (event.shiftKey && document.activeElement === head) {
        event.preventDefault();
        tail.focus();
      } else if (!event.shiftKey && document.activeElement === tail) {
        event.preventDefault();
        head.focus();
      }
    };
    dialog.addEventListener("keydown", onKeyDown);
    return () => {
      dialog.removeEventListener("keydown", onKeyDown);
      for (const [element, inert] of background) element.inert = inert;
      if (opener?.isConnected) opener.focus();
    };
  }, []);
  return ref;
}

type ConfirmDialogProps = {
  open: boolean;
  title: ReactNode;
  description?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
  danger?: boolean;
};

export function ConfirmDialog({ open, ...props }: ConfirmDialogProps) {
  return open ? <OpenConfirmDialog {...props} /> : null;
}

function OpenConfirmDialog({
  title,
  description,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  onConfirm,
  onCancel,
  danger = false,
}: Omit<ConfirmDialogProps, "open">) {
  const dialogRef = useModalDialog<HTMLElement>(onCancel);
  return (
    <div
      className="ui-dialog-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <section
        ref={dialogRef}
        className="ui-dialog"
        role="dialog"
        tabIndex={-1}
        aria-modal="true"
        aria-labelledby="ui-dialog-title"
      >
        <h2 id="ui-dialog-title">{title}</h2>
        {description ? <p>{description}</p> : null}
        <div className="ui-dialog-actions">
          <Button onClick={onCancel}>{cancelLabel}</Button>
          <Button variant={danger ? "danger" : "primary"} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </div>
      </section>
    </div>
  );
}
