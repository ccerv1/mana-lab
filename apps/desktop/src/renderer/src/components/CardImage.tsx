import { useState } from 'react';
import { cx } from './ui';

/** A card image from the local cache (downloaded from Scryfall on first view when enabled). */
export function cardImageUrl(name: string, setCode?: string | null, collectorNumber?: string | null): string {
  const q = new URLSearchParams();
  if (setCode && setCode !== '*') q.set('set', setCode);
  if (collectorNumber) q.set('cn', collectorNumber);
  const qs = q.toString();
  return `manalab-img://card/${encodeURIComponent(name)}${qs ? `?${qs}` : ''}`;
}

export function CardImage({
  name,
  setCode,
  collectorNumber,
  className,
}: {
  name: string;
  setCode?: string | null;
  collectorNumber?: string | null;
  className?: string;
}) {
  const src = cardImageUrl(name, setCode, collectorNumber);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const failed = failedSrc === src;
  return (
    <div className={cx('relative aspect-[63/88] overflow-hidden rounded-[4.5%] border border-line bg-surface-3', className)}>
      {!failed ? (
        <img key={src} src={src} alt={name} loading="lazy" className="h-full w-full object-cover" onError={() => setFailedSrc(src)} />
      ) : (
        <div className="flex h-full w-full items-center justify-center p-3 text-center text-xs text-ink-3">
          {name}
          <br />
          (image unavailable offline)
        </div>
      )}
    </div>
  );
}
