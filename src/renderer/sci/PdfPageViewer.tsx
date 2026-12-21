// The modern build of pdf.js needs a newer Chromium than that of Electron.
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import pdfWorkerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import { useEffect, useRef, useState } from "react";
import type { Language } from "../../shared/contracts.js";
import { PdfFiles } from "./pdf-files";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface PdfPageViewerProps {
  /** Base64-encoded PDF file bytes. */
  base64: string;
  title?: string;
  /** 1-based page number to jump directly to (e.g., from sci_show page_index_1based). */
  initialPage?: number;
  /** Optional anchored snippet or block label displayed in the header bar. */
  highlightSnippet?: string;
  language?: Language;
  onClose?: () => void;
}

function base64ToUint8Array(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function PdfPageViewer({
  base64,
  title,
  initialPage = 1,
  highlightSnippet,
  language = "zh-CN",
  onClose,
}: PdfPageViewerProps) {
  const zh = language === "zh-CN";
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const docRef = useRef<pdfjsLib.PDFDocumentProxy | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [page, setPage] = useState(Math.max(1, initialPage));
  const [scale, setScale] = useState(1.15);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();

  useEffect(() => {
    setPage(Math.max(1, initialPage));
  }, [initialPage]);

  // Load PDF document once per base64 payload
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(undefined);
    const data = base64ToUint8Array(base64);
    const task = pdfjsLib.getDocument({
      data,
      useSystemFonts: true,
      BinaryDataFactory: PdfFiles,
    });
    void task.promise
      .then((pdf) => {
        if (cancelled) {
          void task.destroy();
          return;
        }
        docRef.current = pdf;
        setPageCount(pdf.numPages);
        setPage((curr) => Math.min(Math.max(1, curr), pdf.numPages));
        setLoading(false);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
      void task.destroy();
      docRef.current = null;
    };
  }, [base64]);

  // Render active page onto canvas
  useEffect(() => {
    const pdf = docRef.current;
    const canvas = canvasRef.current;
    if (!pdf || !canvas || pageCount === 0) return;
    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;
    const clampedPage = Math.min(Math.max(1, page), pageCount);

    void pdf
      .getPage(clampedPage)
      .then((pdfPage) => {
        if (cancelled) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const viewport = pdfPage.getViewport({ scale });
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        renderTask = pdfPage.render({
          canvasContext: ctx,
          viewport,
          canvas,
        });
        return renderTask.promise;
      })
      .catch((err) => {
        if (
          !cancelled &&
          err &&
          typeof err === "object" &&
          "name" in err &&
          (err as { name: string }).name === "RenderingCancelledException"
        ) {
          return;
        }
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      });

    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [page, pageCount, scale]);

  return (
    <div className="sci-pdf-viewer">
      <div className="sci-pdf-toolbar">
        <span className="sci-pdf-title" title={title}>
          {title || "PDF"}
        </span>
        <div className="sci-pdf-controls">
          <button
            type="button"
            className="sci-mini-btn"
            disabled={page <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
          >
            ◀
          </button>
          <span className="sci-pdf-page-ind">
            <input
              type="number"
              className="sci-pdf-page-input"
              min={1}
              max={Math.max(1, pageCount)}
              value={page}
              onChange={(e) => {
                const v = Number.parseInt(e.target.value, 10);
                if (Number.isFinite(v)) {
                  setPage(Math.min(Math.max(1, v), Math.max(1, pageCount)));
                }
              }}
              aria-label={zh ? "页码" : "Page number"}
            />
            <span>/ {pageCount || "—"}</span>
          </span>
          <button
            type="button"
            className="sci-mini-btn"
            disabled={page >= pageCount}
            onClick={() => setPage((p) => Math.min(pageCount, p + 1))}
          >
            ▶
          </button>
          <button
            type="button"
            className="sci-mini-btn"
            onClick={() =>
              setScale((s) => Math.max(0.6, +(s - 0.15).toFixed(2)))
            }
            title={zh ? "缩小" : "Zoom out"}
          >
            −
          </button>
          <span className="sci-pdf-zoom">{Math.round(scale * 100)}%</span>
          <button
            type="button"
            className="sci-mini-btn"
            onClick={() =>
              setScale((s) => Math.min(2.4, +(s + 0.15).toFixed(2)))
            }
            title={zh ? "放大" : "Zoom in"}
          >
            +
          </button>
          {onClose && (
            <button
              type="button"
              className="sci-mini-btn"
              onClick={onClose}
              title={zh ? "关闭预览" : "Close preview"}
            >
              ✕
            </button>
          )}
        </div>
      </div>

      {highlightSnippet && (
        <div className="sci-pdf-anchor-banner">
          <span className="sci-pill info">
            {zh ? `定位页 p.${page}` : `Anchored p.${page}`}
          </span>
          <span className="sci-pdf-anchor-snippet">{highlightSnippet}</span>
        </div>
      )}

      {error ? (
        <div className="sci-card" role="alert">
          <span className="sci-pill err">{error}</span>
        </div>
      ) : loading ? (
        <p className="dock-artifact-hint">
          {zh ? "正在本地渲染 PDF 页面…" : "Rendering PDF locally…"}
        </p>
      ) : (
        <div className="sci-pdf-canvas-wrap">
          <canvas ref={canvasRef} className="sci-pdf-canvas" />
        </div>
      )}
    </div>
  );
}
