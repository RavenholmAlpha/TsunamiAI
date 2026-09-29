import { type ReactNode, useCallback, useRef, useState } from "react";
import { ConfirmDialog } from "./primitives.js";

interface ConfirmRequest {
  title: ReactNode;
  description?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}

/**
 * Promise-based replacement for window.confirm that renders the app's own
 * ConfirmDialog (focus-managed, themed, localized). Render `dialog` once in
 * the component and `await confirm({...})` where window.confirm was used.
 */
export function useConfirm(): {
  confirm: (request: ConfirmRequest) => Promise<boolean>;
  dialog: ReactNode;
} {
  const [request, setRequest] = useState<ConfirmRequest>();
  const resolveRef = useRef<(value: boolean) => void>(undefined);
  const settle = useCallback((value: boolean) => {
    resolveRef.current?.(value);
    resolveRef.current = undefined;
    setRequest(undefined);
  }, []);
  const confirm = useCallback((next: ConfirmRequest) => {
    // A new request cancels one still open.
    resolveRef.current?.(false);
    setRequest(next);
    return new Promise<boolean>((resolve) => {
      resolveRef.current = resolve;
    });
  }, []);
  const dialog = (
    <ConfirmDialog
      open={Boolean(request)}
      title={request?.title ?? ""}
      description={request?.description}
      confirmLabel={request?.confirmLabel}
      cancelLabel={request?.cancelLabel}
      danger={request?.danger}
      onConfirm={() => settle(true)}
      onCancel={() => settle(false)}
    />
  );
  return { confirm, dialog };
}
