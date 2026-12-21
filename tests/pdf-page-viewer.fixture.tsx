import { createRoot } from "react-dom/client";
import { PdfPageViewer } from "../src/renderer/sci/PdfPageViewer";
import "../src/renderer/sci/sci.css";

export function show(base64: string): void {
  createRoot(document.body).render(
    <PdfPageViewer base64={base64} initialPage={2} />,
  );
}
