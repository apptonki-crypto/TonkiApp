"use client";

import Image, { type ImageProps } from "next/image";
import { useCallback, useState } from "react";

import {
  TONKI_IMAGE_FALLBACK_CLASS,
  TONKI_IMAGE_FALLBACK_SRC,
} from "src/lib/imageFallback";

function mergeClassNames(...parts: Array<string | undefined | false>) {
  return parts.filter(Boolean).join(" ");
}

export type FallbackNextImageProps = Omit<ImageProps, "src" | "onError"> & {
  src: string;
  fallbackSrc?: string;
  fallbackClassName?: string;
};

export function FallbackNextImage({
  src,
  alt,
  className,
  fallbackSrc = TONKI_IMAGE_FALLBACK_SRC,
  fallbackClassName = TONKI_IMAGE_FALLBACK_CLASS,
  ...props
}: FallbackNextImageProps) {
  // Guarda qué src falló; si cambia el src, se vuelve a intentar sin efecto.
  const [failedSrc, setFailedSrc] = useState<typeof src | null>(null);
  const usingFallback = !src || failedSrc === src;
  const currentSrc = usingFallback ? fallbackSrc : src;

  const handleError = useCallback(() => {
    if (!usingFallback) {
      setFailedSrc(src);
    }
  }, [src, usingFallback]);

  return (
    <Image
      {...props}
      src={currentSrc}
      alt={alt}
      onError={handleError}
      className={mergeClassNames(
        className,
        usingFallback ? fallbackClassName : undefined
      )}
    />
  );
}
