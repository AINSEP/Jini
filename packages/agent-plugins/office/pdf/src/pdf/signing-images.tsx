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

type InkPoint = { x: number; y: number };
type InkStroke = { id: number; last: InkPoint; end: InkPoint };

function inkPoint(canvas: HTMLCanvasElement, bounds: DOMRect, { clientX, clientY }: Pick<PointerEvent, 'clientX' | 'clientY'>) {
  return { x: (clientX - bounds.left) * canvas.width / bounds.width, y: (clientY - bounds.top) * canvas.height / bounds.height };
}

function startInk(canvas: HTMLCanvasElement, event: PointerEvent<HTMLCanvasElement>, color: string): InkStroke {
  const point = inkPoint(canvas, canvas.getBoundingClientRect(), event);
  const context = canvas.getContext('2d')!;
  context.strokeStyle = context.fillStyle = color;
  context.lineCap = 'round';
  context.lineJoin = 'round';
  context.lineWidth = 4;
  context.beginPath();
  context.arc(point.x, point.y, context.lineWidth / 2, 0, Math.PI * 2);
  context.fill();
  return { id: event.pointerId, last: point, end: point };
}

function drawInk(stroke: InkStroke, event: PointerEvent<HTMLCanvasElement>, finish = false) {
  const canvas = event.currentTarget;
  const bounds = canvas.getBoundingClientRect();
  const context = canvas.getContext('2d')!;
  const samples = event.nativeEvent.getCoalescedEvents?.();
  context.beginPath();
  context.moveTo(stroke.end.x, stroke.end.y);
  // Each sample controls a quadratic segment ending halfway to the next sample.
  for (const sample of samples?.length ? samples : [event]) {
    const point = inkPoint(canvas, bounds, sample);
    const { x, y } = stroke.last;
    stroke.end = { x: (x + point.x) / 2, y: (y + point.y) / 2 };
    context.quadraticCurveTo(x, y, stroke.end.x, stroke.end.y);
    stroke.last = point;
  }
  if (finish) context.lineTo(stroke.last.x, stroke.last.y);
  context.stroke();
}

export function SigningPad({ ui, label, saved, change }: { label: string; saved?: PdfSignatureImage | undefined; change: (image?: PdfSignatureImage) => void } & { ui: DocumentsUi }) {
  const { useT } = ui;
  const t = useT();
  const canvas = useRef<HTMLCanvasElement>(null);
  const pointer = useRef<InkStroke>(null);
  const [error, setError] = useState('');
  const [stroke, setStroke] = useState(false);
  const finish = (event: PointerEvent<HTMLCanvasElement>) => {
    if (pointer.current?.id !== event.pointerId) return;
    if (event.type === 'pointerup') drawInk(pointer.current, event, true);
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
        event.currentTarget.setPointerCapture(event.pointerId);
        pointer.current = startInk(event.currentTarget, event, ui.signatureInk);
      }}
      onPointerMove={(event) => { if (pointer.current?.id === event.pointerId) drawInk(pointer.current, event); }}
      onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish} />
    <button type="button" onClick={() => {
      const surface = canvas.current!;
      surface.getContext('2d')!.clearRect(0, 0, surface.width, surface.height);
      setError('');
      change();
    }}>{t('Clear')} {label.toLowerCase()}</button>
    {saved && !stroke && <img src={pngUrl(saved)} alt={label + t(' preview')} />}
    {error && <p role="alert">{t(error)}</p>}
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
    {error && <p role="alert">{t(error)}</p>}
  </div>;
}
