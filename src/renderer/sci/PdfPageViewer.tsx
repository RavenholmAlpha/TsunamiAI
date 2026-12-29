// The modern build of pdf.js needs a newer Chromium than that of Electron.
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import pdfWorkerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import { type CSSProperties, useEffect, useRef, useState } from "react";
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

const MIN_SCALE = 0.35;
const MAX_SCALE = 2.4;

function clampScale(value: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, +value.toFixed(2)));
}

function base64ToUint8Array(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function isCancelledPdfError(err: unknown): boolean {
  if (!err || typeof err !== "object" || !("name" in err)) return false;
  const name = String((err as { name?: unknown }).name ?? "");
  return name === "RenderingCancelledException" || name === "AbortException";
}

function highlightMatchingTextSpans(
  container: HTMLElement,
  snippet: string,
): void {
  const tokens = snippet
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/gi, " ")
    .trim()
    .split(/\s+/)
    .filter((tok) => tok.length >= 4)
    .slice(0, 6);
  if (tokens.length === 0) return;
  const spans = container.querySelectorAll<HTMLElement>("span");
  let matched = 0;
  for (const span of spans) {
    const text = (span.textContent ?? "").toLowerCase();
    if (!text.trim()) continue;
    if (tokens.some((tok) => text.includes(tok))) {
      span.classList.add("sci-pdf-match-hl");
      matched += 1;
      if (matched >= 18) break;
    }
  }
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
  const anchorPage = Math.max(1, initialPage);
  const viewerRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);
  const docRef = useRef<pdfjsLib.PDFDocumentProxy | null>(null);
  const [docVersion, setDocVersion] = useState(0);
  const [pageCount, setPageCount] = useState(0);
  const [page, setPage] = useState(anchorPage);
  const [fitWidth, setFitWidth] = useState(true);
  const [manualScale, setManualScale] = useState(1.15);
  const [effectiveScale, setEffectiveScale] = useState(1.15);
  const [containerWidth, setContainerWidth] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();

  useEffect(() => {
    setPage(anchorPage);
  }, [anchorPage]);

  // Track container width for auto Fit Width mode
  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const updateWidth = () => {
      const next = Math.floor(el.clientWidth);
      if (next > 0) setContainerWidth(next);
    };
    updateWidth();
    const observer = new ResizeObserver(updateWidth);
    observer.observe(el);
    return () => observer.disconnect();
  }, [loading, error]);

  // Ctrl+Wheel / Cmd+Wheel zoom without hijacking normal scroll
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const onWheel = (ev: WheelEvent) => {
      if (!ev.ctrlKey && !ev.metaKey) return;
      ev.preventDefault();
      const delta = ev.deltaY < 0 ? 0.12 : -0.12;
      setFitWidth(false);
      setManualScale((curr) =>
        clampScale((fitWidth ? effectiveScale : curr) + delta),
      );
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [fitWidth, effectiveScale, loading, error]);

  // Load PDF document once per base64 payload
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(undefined);
    setPageCount(0);

    let data: Uint8Array;
    try {
      if (typeof base64 !== "string" || !base64.trim()) {
        throw new Error(
          zh ? "PDF 内容为空或格式无效" : "Empty or invalid PDF data",
        );
      }
      data = base64ToUint8Array(base64);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : zh
            ? "无法解码 PDF 数据"
            : "Failed to decode PDF data",
      );
      setLoading(false);
      return;
    }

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
        setDocVersion((v) => v + 1);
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
  }, [base64, zh]);

  // Render active page onto canvas + selectable text layer
  useEffect(() => {
    const pdf = docRef.current;
    const canvas = canvasRef.current;
    if (loading || !pdf || !canvas || pageCount === 0) return;
    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;
    let textLayerTask: pdfjsLib.TextLayer | null = null;
    const clampedPage = Math.min(Math.max(1, page), pageCount);

    void pdf
      .getPage(clampedPage)
      .then(async (pdfPage) => {
        if (cancelled) return;
        const baseViewport = pdfPage.getViewport({ scale: 1 });
        const wrapWidth = containerWidth || wrapRef.current?.clientWidth || 0;
        const computedScale =
          fitWidth && wrapWidth > 32 && baseViewport.width > 0
            ? clampScale((wrapWidth - 16) / baseViewport.width)
            : clampScale(manualScale);
        setEffectiveScale(computedScale);

        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const viewport = pdfPage.getViewport({ scale: computedScale });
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
        await renderTask.promise;
        if (cancelled) return;

        const textHost = textLayerRef.current;
        if (textHost && typeof pdfjsLib.TextLayer === "function") {
          textHost.innerHTML = "";
          textHost.style.width = `${Math.floor(viewport.width)}px`;
          textHost.style.height = `${Math.floor(viewport.height)}px`;
          textHost.style.setProperty(
            "--total-scale-factor",
            String(computedScale),
          );
          try {
            const textContent = await pdfPage.getTextContent();
            if (cancelled) return;
            if (
              Array.isArray(textContent.items) &&
              textContent.items.length > 0
            ) {
              textLayerTask = new pdfjsLib.TextLayer({
                textContentSource: textContent,
                container: textHost,
                viewport,
              });
              await textLayerTask.render();
              if (
                !cancelled &&
                highlightSnippet &&
                clampedPage === anchorPage
              ) {
                highlightMatchingTextSpans(textHost, highlightSnippet);
              }
            }
          } catch (textErr) {
            if (!isCancelledPdfError(textErr)) {
              // Keep canvas render intact even if text layer extraction fails
              textHost.innerHTML = "";
            }
          } finally {
            pdfjsLib.TextLayer.cleanup?.();
          }
        }
      })
      .catch((err) => {
        if (!cancelled && isCancelledPdfError(err)) {
          return;
        }
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      });

    return () => {
      cancelled = true;
      renderTask?.cancel();
      textLayerTask?.cancel();
    };
  }, [
    page,
    pageCount,
    fitWidth,
    manualScale,
    containerWidth,
    loading,
    docVersion,
    base64,
    highlightSnippet,
    anchorPage,
  ]);

  const handleKeyDown = (ev: React.KeyboardEvent<HTMLDivElement>) => {
    const target = ev.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT")
    ) {
      return;
    }
    if (ev.key === "ArrowLeft" || ev.key === "PageUp") {
      if (page > 1) {
        ev.preventDefault();
        setPage((p) => Math.max(1, p - 1));
      }
    } else if (ev.key === "ArrowRight" || ev.key === "PageDown") {
      if (page < pageCount) {
        ev.preventDefault();
        setPage((p) => Math.min(pageCount, p + 1));
      }
    }
  };

  const stepZoom = (delta: number) => {
    const base = fitWidth ? effectiveScale : manualScale;
    setFitWidth(false);
    setManualScale(clampScale(base + delta));
  };

  const clampedAnchorPage =
    pageCount > 0 ? Math.min(anchorPage, pageCount) : anchorPage;

  return (
    <div
      ref={viewerRef}
      className="sci-pdf-viewer"
      tabIndex={0}
      onKeyDown={handleKeyDown}
      aria-label={title || "PDF"}
    >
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
            title={zh ? "上一页 (←)" : "Previous page (←)"}
            aria-label={zh ? "上一页" : "Previous page"}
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
            title={zh ? "下一页 (→)" : "Next page (→)"}
            aria-label={zh ? "下一页" : "Next page"}
          >
            ▶
          </button>
          <button
            type="button"
            className="sci-mini-btn"
            onClick={() => stepZoom(-0.15)}
            title={zh ? "缩小 (Ctrl+滚轮)" : "Zoom out (Ctrl+Wheel)"}
          >
            −
          </button>
          <span className="sci-pdf-zoom">
            {Math.round(effectiveScale * 100)}%
          </span>
          <button
            type="button"
            className="sci-mini-btn"
            onClick={() => stepZoom(0.15)}
            title={zh ? "放大 (Ctrl+滚轮)" : "Zoom in (Ctrl+Wheel)"}
          >
            +
          </button>
          <button
            type="button"
            className={`sci-mini-btn${fitWidth ? " primary" : ""}`}
            onClick={() => setFitWidth((v) => !v)}
            aria-pressed={fitWidth}
            title={zh ? "自动适应面板宽度" : "Auto fit width"}
          >
            {zh ? "适宽" : "Fit"}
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
            {zh
              ? `定位页 p.${clampedAnchorPage}`
              : `Anchored p.${clampedAnchorPage}`}
          </span>
          <span className="sci-pdf-anchor-snippet" title={highlightSnippet}>
            {highlightSnippet}
          </span>
          {page !== clampedAnchorPage && (
            <button
              type="button"
              className="sci-mini-btn"
              onClick={() => setPage(clampedAnchorPage)}
            >
              {zh ? "跳回锚点页" : "Jump back"}
            </button>
          )}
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
        <div ref={wrapRef} className="sci-pdf-canvas-wrap">
          <div
            className="sci-pdf-page-stage"
            style={{ position: "relative", flex: "none" }}
          >
            <canvas ref={canvasRef} className="sci-pdf-canvas" />
            <div
              ref={textLayerRef}
              className="sci-pdf-text-layer textLayer"
              style={
                {
                  position: "absolute",
                  inset: 0,
                  overflow: "clip",
                  lineHeight: 1,
                  "--total-scale-factor": String(effectiveScale),
                } as CSSProperties
              }
            />
          </div>
        </div>
      )}
    </div>
  );
}
