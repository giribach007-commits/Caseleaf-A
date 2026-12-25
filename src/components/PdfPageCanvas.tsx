import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { useEffect, useRef, useState } from 'react';
import type { BoundingBox } from '../../shared/types';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface PdfPageCanvasProps {
  url: string;
  pageNumber: number;
  highlightBox?: BoundingBox | null;
  onNumPages?: (count: number) => void;
  onError?: (message: string) => void;
}

export function PdfPageCanvas({
  url,
  pageNumber,
  highlightBox,
  onNumPages,
  onError,
}: PdfPageCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [loading, setLoading] = useState(true);
  const [renderError, setRenderError] = useState('');
  const [dimensions, setDimensions] = useState<{ width: number; height: number } | null>(null);

  useEffect(() => {
    let cancelled = false;
    let renderTask: { cancel: () => void } | null = null;
    let loadingTask: pdfjsLib.PDFDocumentLoadingTask | null = null;

    async function render() {
      setLoading(true);
      setRenderError('');
      try {
        loadingTask = pdfjsLib.getDocument({ url });
        const pdf = await loadingTask.promise;
        if (cancelled) return;
        onNumPages?.(pdf.numPages);

        const clampedPage = Math.min(Math.max(1, pageNumber), pdf.numPages);
        const page = await pdf.getPage(clampedPage);
        if (cancelled) return;

        const baseViewport = page.getViewport({ scale: 1 });
        const containerWidth = containerRef.current?.clientWidth
          ? Math.max(260, containerRef.current.clientWidth - 2)
          : 380;
        const scale = containerWidth / baseViewport.width;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const viewport = page.getViewport({ scale });
        const scaledViewport = page.getViewport({ scale: scale * dpr });

        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        canvas.width = Math.floor(scaledViewport.width);
        canvas.height = Math.floor(scaledViewport.height);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        setDimensions({ width: Math.floor(viewport.width), height: Math.floor(viewport.height) });

        renderTask = page.render({
          canvasContext: ctx,
          viewport: scaledViewport,
          canvas,
        } as never);
        await (renderTask as unknown as { promise: Promise<void> }).promise;
        if (!cancelled) setLoading(false);
      } catch (err) {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : 'Unable to render PDF page.';
        setRenderError(msg);
        setLoading(false);
        onError?.(msg);
      }
    }

    render();
    return () => {
      cancelled = true;
      try {
        renderTask?.cancel();
      } catch {
        // ignore cancel error
      }
      loadingTask?.destroy().catch(() => undefined);
    };
  }, [url, pageNumber]);

  return (
    <div ref={containerRef} className="w-full">
      {renderError ? (
        <div className="p-4 text-xs text-[#842029] bg-[#FDF2F2] border border-[#F1C9CC] rounded-lg">
          Could not render PDF preview ({renderError}). Switch to the Cleaned text tab below.
        </div>
      ) : (
        <div className="relative mx-auto bg-white border border-[#D4DDD7] rounded overflow-hidden">
          {loading && (
            <div className="absolute inset-0 flex items-center justify-center bg-white/85 text-xs text-[#4E6058] z-10">
              Rendering page {pageNumber}…
            </div>
          )}
          <canvas ref={canvasRef} className="block w-full h-auto" />
          {!loading && highlightBox && dimensions && (
            <div
              aria-label="Highlighted supporting region"
              className="pointer-events-none absolute border border-[#B08938] bg-[#E8C56B]/30 rounded-[2px]"
              style={{
                left: `${highlightBox.x * 100}%`,
                top: `${highlightBox.y * 100}%`,
                width: `${highlightBox.width * 100}%`,
                height: `${highlightBox.height * 100}%`,
              }}
            />
          )}
        </div>
      )}
    </div>
  );
}
