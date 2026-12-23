import { useState } from 'react';
import { assertConnectorHttpsUrl } from '../core/url.js';

function cardImageUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    // Hosts can supply listings directly, bypassing the registry parser.
    return assertConnectorHttpsUrl({ url }).href;
  } catch {
    return undefined;
  }
}

export function CardIcon({ iconUrl }: { iconUrl?: string | undefined }) {
  const src = cardImageUrl(iconUrl);
  const [failed, setFailed] = useState(false);
  return (
    <span className="jini-connectors-card__icon" aria-hidden="true">
      {src && !failed ? (
        <img src={src} alt="" loading="lazy" referrerPolicy="no-referrer" crossOrigin="anonymous" onError={() => setFailed(true)} />
      ) : (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round">
          <path d="M8 3v5m8-5v5M5 8h14v3a7 7 0 0 1-14 0zM12 18v3" />
        </svg>
      )}
    </span>
  );
}
