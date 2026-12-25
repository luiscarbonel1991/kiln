"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { DownloadSimpleIcon, XIcon } from "@/components/ui/icons";
import { mockWords } from "@/domain/mock-take";
import { assetFilename, downloadAsset } from "@/lib/download";

// Click-to-zoom image/video. The thumbnail fills its container; clicking opens a
// full-screen lightbox. Reusable across the master preview and card renders.
export function ZoomableImage({
  src,
  alt,
  type = "image",
  mock,
  testId = "zoom",
}: {
  src: string;
  alt: string;
  type?: "image" | "video";
  // A mock run made it: the large view says so.
  mock?: boolean;
  testId?: string;
}) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`Zoom ${alt}`}
        data-testid={`${testId}-open`}
        className="block size-full cursor-zoom-in"
      >
        {type === "video" ? (
          <video
            src={src}
            className="size-full object-cover"
            muted
            playsInline
            preload="metadata"
          />
        ) : (
          // biome-ignore lint/performance/noImgElement: durable storage URL, not using next/image in this studio
          <img src={src} alt={alt} className="size-full object-cover" />
        )}
      </button>
      {open ? (
        <Lightbox
          src={src}
          alt={alt}
          type={type}
          mock={mock}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

// A full-screen view of one image or clip, portaled to body so it escapes the
// overflow of the card or frame that opened it. Escape, the backdrop and the X
// close it; focus moves to the X and back to where it was on close.
export function Lightbox({
  src,
  alt,
  type = "image",
  mock = false,
  onClose,
}: {
  src: string;
  alt: string;
  type?: "image" | "video";
  mock?: boolean;
  onClose: () => void;
}) {
  const close = useRef<HTMLButtonElement>(null);
  // The latest onClose, so a parent's re-render does not re-run the effect
  // and move focus again.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const opener =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    close.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCloseRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      opener?.focus();
    };
  }, []);

  const filename = assetFilename(alt, type);
  const words = mock ? mockWords(src) : null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={words ? `${alt}: ${words.mark}` : alt}
      data-testid="zoom-view"
      className="fixed inset-0 z-50"
    >
      <button
        type="button"
        onClick={onClose}
        aria-label="Close zoom"
        data-testid="zoom-backdrop"
        className="absolute inset-0 cursor-zoom-out bg-foreground/85 backdrop-blur-sm"
      />
      <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6 sm:p-12">
        {type === "video" ? (
          // biome-ignore lint/a11y/useMediaCaption: generated product clip, no caption track
          <video
            src={src}
            className="pointer-events-auto max-h-full max-w-full rounded-render shadow-render"
            controls
            autoPlay
            playsInline
          />
        ) : (
          // biome-ignore lint/performance/noImgElement: durable storage URL, not using next/image in this studio
          <img
            src={src}
            alt={alt}
            className="max-h-full max-w-full rounded-render object-contain shadow-render"
          />
        )}
      </div>
      {words ? (
        <span
          data-testid="zoom-mock"
          className="pointer-events-none absolute top-5 left-5 flex h-10 items-center rounded-pill bg-card/90 px-4 font-sans text-[0.8rem] font-semibold text-foreground shadow-render"
        >
          {words.mark}
        </span>
      ) : null}
      <button
        type="button"
        onClick={() => {
          void downloadAsset(src, filename);
        }}
        aria-label="Download"
        data-testid="zoom-download"
        className="absolute top-5 right-[68px] flex size-10 items-center justify-center rounded-pill bg-card/90 text-foreground shadow-render transition-colors hover:bg-card"
      >
        <DownloadSimpleIcon className="size-5" />
      </button>
      <button
        ref={close}
        type="button"
        onClick={onClose}
        aria-label="Close"
        data-testid="zoom-close"
        className="absolute top-5 right-5 flex size-10 items-center justify-center rounded-pill bg-card/90 text-foreground shadow-render transition-colors hover:bg-card"
      >
        <XIcon className="size-5" />
      </button>
    </div>,
    document.body,
  );
}
