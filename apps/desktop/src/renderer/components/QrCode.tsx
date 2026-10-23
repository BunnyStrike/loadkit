import { useEffect, useState } from 'react';
import QRCode from 'qrcode';

// `size` is the size at the base 16px font; on screen it scales with the UI (em) so a QR code
// stays as readable on a 4K TV as on a Deck. The bitmap is drawn at 3x so scaling never blurs it.
const BASE_FONT_PX = 16;
const RENDER_SCALE = 3;

/** A QR code for `text`, drawn the same way as the phone sign-in one. Keyed by the text it was
 *  generated for so a stale code never shows under a newer value. */
export function QrCode({ text, alt, size = 200 }: { text: string; alt: string; size?: number }) {
  const [qr, setQr] = useState<{ text: string; data: string } | null>(null);
  useEffect(() => {
    let cancelled = false;
    void QRCode.toDataURL(text, { width: size * RENDER_SCALE, margin: 2 }).then((d) => { if (!cancelled) setQr({ text, data: d }); }).catch(() => {});
    return () => { cancelled = true; };
  }, [text, size]);
  const src = qr && qr.text === text ? qr.data : null;
  const em = `${size / BASE_FONT_PX}em`;
  return (
    <div className="flex items-center justify-center rounded-sm2 bg-white" style={{ width: em, height: em }}>
      {src && <img src={src} alt={alt} style={{ width: em, height: em }} />}
    </div>
  );
}
