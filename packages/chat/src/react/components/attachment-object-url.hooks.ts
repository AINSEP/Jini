import { useEffect, useState } from 'react';

/** Blob URL operations, injectable in environments that do not provide them. */
export interface ObjectUrlPort {
  create: (file: File) => string;
  revoke: (url: string) => void;
}

const browserObjectUrls: ObjectUrlPort = {
  create: (file) => URL.createObjectURL(file),
  revoke: (url) => URL.revokeObjectURL(url),
};

export function platformObjectUrls(): ObjectUrlPort | undefined {
  return typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' ? browserObjectUrls : undefined;
}

/** Own the URL in the effect so every acquisition has its own cleanup, including in Strict Mode. */
export function useAttachmentObjectUrl({ source, objectUrls }: { source: File | undefined; objectUrls: ObjectUrlPort | undefined }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!source || !objectUrls) {
      setUrl(undefined);
      return undefined;
    }
    const created = objectUrls.create(source);
    setUrl(created);
    return () => objectUrls.revoke(created);
  }, [source, objectUrls]);
  return url;
}
