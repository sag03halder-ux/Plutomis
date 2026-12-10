import { useEffect, useState, type ReactNode } from "react";

/**
 * A picture that shows `fallback` (initials) when there is no address, or when the address does not load: LinkedIn picture links
 * expire, and a bare <img> then shows a broken-image icon. Asking again with a new address tries the picture again.
 */
export function PictureOrFallback({ src, alt = "", className, fallback }: { src?: string | null; alt?: string; className?: string; fallback: ReactNode }) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  useEffect(() => {
    setFailedSrc(null);
  }, [src]);
  if (!src || failedSrc === src) return <>{fallback}</>;
  return <img src={src} alt={alt} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setFailedSrc(src)} className={className} />;
}
