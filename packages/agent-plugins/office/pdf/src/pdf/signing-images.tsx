import type { DocumentsUi } from '../ports.js';
import { useRef, useState, type PointerEvent } from 'react';
import type { PdfSignatureImage } from '@jini-ai/office/pdf';
import { maxSignatureImageLength } from '@jini-ai/office/pdf';

function png(canvas: HTMLCanvasElement): PdfSignatureImage {
  const data = canvas.toDataURL('image/png').split(',')[1]!;
  if (data.length > maxSignatureImageLength) throw new Error('Choose an image with a simple background or lower resolution.');
  return { kind: 'image', png: data };
}

export function typedInitialsImage(ui: DocumentsUi, initials: string) {
  const { signatureInitialsFont, signatureInk } = ui;
  const canvas = document.createElement('canvas');
  canvas.width = 640;
  canvas.height = 96;
  const context = canvas.getContext('2d')!;
  context.font = signatureInitialsFont;
  context.fillStyle = signatureInk;
  context.fillText(initials, 8, 72, 620);
  return croppedInk(canvas) ?? png(canvas);
}

export function pngUrl(image: PdfSignatureImage) {
  return 'data:image/png;base64,' + image.png;
}

function alphaBounds(canvas: HTMLCanvasElement) {
  const context = canvas.getContext('2d')!;
  const { width, height } = canvas;
  const { data } = context.getImageData(0, 0, width, height);
  let left = width, top = height, right = -1, bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!data[(y * width + x) * 4 + 3]) continue;
      left = Math.min(left, x); top = Math.min(top, y);
      right = Math.max(right, x); bottom = Math.max(bottom, y);
    }
  }
  return right < 0 ? undefined : { left, top, width: right - left + 1, height: bottom - top + 1 };
}

function croppedInk(canvas: HTMLCanvasElement) {
  const bounds = alphaBounds(canvas);
  if (!bounds) return;
  const crop = document.createElement('canvas');
  crop.width = bounds.width + 8;
  crop.height = bounds.height + 8;
  crop.getContext('2d')!.drawImage(canvas, bounds.left, bounds.top, bounds.width, bounds.height, 4, 4, bounds.width, bounds.height);
  return png(crop);
}

function drawInk(ui: DocumentsUi, event: PointerEvent<HTMLCanvasElement>, start: boolean) {
  const { signatureInk } = ui;
  const canvas = event.currentTarget;
  const bounds = canvas.getBoundingClientRect();
  const x = (event.clientX - bounds.left) * canvas.width / bounds.width;
  const y = (event.clientY - bounds.top) * canvas.height / bounds.height;
  const context = canvas.getContext('2d')!;
  context.strokeStyle = signatureInk;
  context.lineCap = 'round';
  context.lineJoin = 'round';
  context.lineWidth = 4;
  if (start) {
    context.beginPath();
    context.moveTo(x, y);
  } else {
    context.lineTo(x, y);
    context.stroke();
  }
}

export function SigningPad({ ui, label, saved, change }: { label: string; saved?: PdfSignatureImage | undefined; change: (image?: PdfSignatureImage) => void } & { ui: DocumentsUi }) {
  const { useT } = ui;
  const t = useT();
  const canvas = useRef<HTMLCanvasElement>(null);
  const pointer = useRef<number>(null);
  const [error, setError] = useState('');
  const [stroke, setStroke] = useState(false);
  const finish = (event: PointerEvent<HTMLCanvasElement>) => {
    if (pointer.current !== event.pointerId) return;
    pointer.current = null;
    try { change(croppedInk(event.currentTarget)); }
    catch (error) { change(); setError((error as Error).message); }
  };
  return <fieldset className="jini-office-sign-art">
    <legend>{label}</legend>
    <canvas ref={canvas} width={640} height={168} aria-label={label}
      onPointerDown={(event) => {
        if (pointer.current !== null || event.button !== 0) return;
        setError('');
        setStroke(true);
        pointer.current = event.pointerId;
        event.currentTarget.setPointerCapture(event.pointerId);
        drawInk(ui, event, true);
      }}
      onPointerMove={(event) => { if (pointer.current === event.pointerId) drawInk(ui, event, false); }}
      onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish} />
    <button type="button" onClick={() => {
      const surface = canvas.current!;
      surface.getContext('2d')!.clearRect(0, 0, surface.width, surface.height);
      setError('');
      change();
    }}>{t('Clear')} {label.toLowerCase()}</button>
    {saved && !stroke && <img src={pngUrl(saved)} alt={label + t(' preview')} />}
    {error && <p role="alert">{error}</p>}
  </fieldset>;
}

async function normalizeImage(file: File) {
  if (!['image/png', 'image/jpeg'].includes(file.type) || file.size > 5 * 1024 * 1024) throw new Error('Choose a PNG or JPEG image up to 5 MB.');
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 900 / bitmap.width, 300 / bitmap.height);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    if (!alphaBounds(canvas)) throw new Error('Choose an image containing a visible mark.');
    return png(canvas);
  } finally { bitmap.close(); }
}

function catalogImageFailure(error: unknown) {
  return error instanceof Error ? error.message : 'Could not open the image.';
}

export function SigningUpload({ ui, label, image, change, pending }: {
  label: string; image?: PdfSignatureImage | undefined; change: (image?: PdfSignatureImage) => void; pending: (pending: boolean) => void;
} & { ui: DocumentsUi }) {
  const { useT } = ui;
  const t = useT();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const choose = async (file: File) => {
    setError('');
    change();
    setBusy(true);
    pending(true);
    try { change(await normalizeImage(file)); }
    catch (error) { setError(catalogImageFailure(error)); }
    finally { setBusy(false); pending(false); }
  };
  return <div className="jini-office-sign-art">
    <label>{label} <input aria-label={label} type="file" accept="image/png,image/jpeg" disabled={busy}
      onChange={(event) => {
        const file = event.currentTarget.files?.[0];
        if (file) void choose(file);
      }} /></label>
    {image && <img src={pngUrl(image)} alt={label + t(' preview')} />}
    {error && <p role="alert">{error}</p>}
  </div>;
}
