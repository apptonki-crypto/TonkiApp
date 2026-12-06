"use client";

import {
  useCallback,
  useState,
  type ImgHTMLAttributes,
} from "react";

import {
  TONKI_IMAGE_FALLBACK_CLASS,
  TONKI_IMAGE_FALLBACK_SRC,
} from "src/lib/imageFallback";

export type FallbackImageProps = ImgHTMLAttributes<HTMLImageElement> & {
  fallbackSrc?: string;
  fallbackClassName?: string;
};

function mergeClassNames(...parts: Array<string | undefined | false>) {
  return parts.filter(Boolean).join(" ");
}

export function FallbackImage({
  src,
  alt = "",
  onError,
  className,
  fallbackSrc = TONKI_IMAGE_FALLBACK_SRC,
  fallbackClassName = TONKI_IMAGE_FALLBACK_CLASS,
  ...props
}: FallbackImageProps) {
  // Guarda qué src falló; si cambia el src, se vuelve a intentar sin efecto.
  const [failedSrc, setFailedSrc] = useState<typeof src | null>(null);
  const usingFallback = !src || failedSrc === src;

  const resolvedSrc = usingFallback || !src ? fallbackSrc : String(src);

  const handleError = useCallback(
    (event: React.SyntheticEvent<HTMLImageElement>) => {
      if (!usingFallback) {
        setFailedSrc(src);
      }
      onError?.(event);
    },
    [onError, usingFallback, src]
  );

  return (
    <img
      {...props}
      src={resolvedSrc}
      alt={alt}
      onError={handleError}
      className={mergeClassNames(
        className,
        usingFallback || !src ? fallbackClassName : undefined
      )}
    />
  );
}
