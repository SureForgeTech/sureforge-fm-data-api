// fmweb-managed: runtime template v27. Keep this file identical to the shipped template.
'use client';

import * as React from 'react';

/** The picture's own size. The box on screen scales; the saved picture does not. */
const WIDTH = 900;
const HEIGHT = 300;
/** Less ink than this is a stray tap, not a signature. */
const ENOUGH_INK = 40;

/**
 * Sign with a finger, a pen or a mouse, or type a name instead. Nothing is sent until the
 * visitor chooses to use the signature.
 */
export function SignatureField({ id, label, required, helpText, image, disabled, onUse, onChange, onUnsaved }: {
  id: string;
  label: string;
  required: boolean;
  helpText?: string;
  /** The signature this form already holds, shown back to the person who signed. */
  image?: string;
  disabled: boolean;
  onUse: (file: File, image: string) => Promise<void>;
  /** Give up the held signature so another can be drawn. */
  onChange: () => void;
  /** Told whenever there is a signature on screen that the form does not hold yet. */
  onUnsaved: (unsaved: boolean) => void;
}): React.JSX.Element {
  const canvas = React.useRef<HTMLCanvasElement>(null);
  const last = React.useRef<{ x: number; y: number } | undefined>(undefined);
  const ink = React.useRef(0);
  const [ready, setReady] = React.useState(false);
  const [typed, setTyped] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const locked = disabled || busy;

  const mark = (unsaved: boolean): void => { setReady(unsaved);onUnsaved(unsaved); };
  const blank = (): CanvasRenderingContext2D | null => {
    ink.current = 0;last.current = undefined;
    const context = canvas.current?.getContext('2d') ?? null;
    if (context) { context.fillStyle = '#fff';context.fillRect(0, 0, WIDTH, HEIGHT); }
    return context;
  };
  // Whatever was on screen belonged to the signature that is gone, so the next one starts empty.
  React.useEffect(() => { if (!image) clear(); }, [image]);
  // Using or changing a signature removes the button that was pressed; keep the keyboard here.
  const box = React.useRef<HTMLFieldSetElement>(null);
  const refocus = React.useRef(false);
  React.useEffect(() => {
    if (!refocus.current || locked) return;
    refocus.current = false;
    if (!document.activeElement || document.activeElement === document.body) box.current?.focus();
  }, [image, locked]);
  // Leaving the page of a longer form takes the drawing with it.
  const leave = React.useRef(onUnsaved);
  leave.current = onUnsaved;
  React.useEffect(() => () => leave.current(false), []);

  const point = (event: React.PointerEvent<HTMLCanvasElement>): { x: number; y: number } => {
    const box = event.currentTarget.getBoundingClientRect();
    return { x: (event.clientX - box.left) * WIDTH / (box.width || WIDTH), y: (event.clientY - box.top) * HEIGHT / (box.height || HEIGHT) };
  };
  const start = (event: React.PointerEvent<HTMLCanvasElement>): void => {
    if (locked || !event.isPrimary || event.button !== 0) return;
    if (typed) { setTyped('');blank();mark(false); }
    event.currentTarget.setPointerCapture?.(event.pointerId);
    last.current = point(event);
  };
  const move = (event: React.PointerEvent<HTMLCanvasElement>): void => {
    const from = last.current;
    const context = canvas.current?.getContext('2d');
    if (locked || !from || !event.isPrimary || !context) return;
    const to = point(event);
    context.strokeStyle = '#111';context.lineWidth = 5;context.lineCap = 'round';context.lineJoin = 'round';
    context.beginPath();context.moveTo(from.x, from.y);context.lineTo(to.x, to.y);context.stroke();
    ink.current += Math.hypot(to.x - from.x, to.y - from.y);
    last.current = to;
    if (!ready && ink.current >= ENOUGH_INK) mark(true);
  };
  const stop = (): void => { last.current = undefined; };
  const type = (name: string): void => {
    setTyped(name);
    const context = blank();
    if (context && name.trim()) {
      context.fillStyle = '#111';context.textAlign = 'center';context.textBaseline = 'middle';
      let size = 120;
      const font = (): string => `italic ${size}px "Snell Roundhand", "Segoe Script", "Brush Script MT", cursive`;
      context.font = font();
      while (size > 24 && context.measureText(name.trim()).width > WIDTH - 80) { size -= 4;context.font = font(); }
      context.fillText(name.trim(), WIDTH / 2, HEIGHT / 2, WIDTH - 80);
    }
    mark(Boolean(name.trim()));
  };
  const clear = (): void => { blank();setTyped('');mark(false); };
  const use = async (): Promise<void> => {
    const source = canvas.current;
    if (!source || !ready || locked) return;
    setBusy(true);refocus.current = true;
    try {
      const blob = await new Promise<Blob | null>((done) => source.toBlob(done, 'image/png'));
      if (blob) await onUse(new File([blob], 'signature.png', { type: 'image/png' }), source.toDataURL('image/png'));
    } finally { setBusy(false); }
  };

  return <fieldset className="portal-signature" ref={box} id={`signature-${id}`} tabIndex={-1} disabled={locked}
    aria-describedby={helpText ? `signature-${id}-help` : undefined}>
    <legend>{label}{required ? <span data-required-indicator="true" style={{ color: '#b21e3b' }}> *</span> : null}</legend>
    {helpText ? <p id={`signature-${id}-help`}>{helpText}</p> : null}
    {image ? <>
      <img src={image} alt="Your signature" width={WIDTH} height={HEIGHT} />
    </> : <>
      <canvas ref={canvas} width={WIDTH} height={HEIGHT} role="img" aria-label="Signature box. Draw here, or type your name below."
        onPointerDown={start} onPointerMove={move} onPointerUp={stop} onPointerCancel={stop} />
      <label>Or type your name
        <input type="text" value={typed} maxLength={120} autoComplete="off" onChange={(event) => type(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault();void use(); } }} />
      </label>
    </>}
    <div className="portal-signature-actions">
      {image ? <button type="button" onClick={() => { refocus.current = true;onChange(); }}>Change</button> : <>
        <button type="button" className="portal-signature-use" disabled={!ready} onClick={() => void use()}>{busy ? 'Adding…' : 'Use this signature'}</button>
        <button type="button" onClick={clear}>Clear</button>
      </>}
      <span role="status">{image ? 'Signature added.' : ''}</span>
    </div>
  </fieldset>;
}
