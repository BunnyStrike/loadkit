import { useEffect, useState } from 'react';
import QRCode from 'qrcode';

/** A QR code for `text`, drawn the same way as the phone sign-in one. Keyed by the text it was
 *  generated for so a stale code never shows under a newer value. */
export function QrCode({ text, alt, size = 200 }: { text: string; alt: string; size?: number }) {
  const [qr, setQr] = useState<{ text: string; data: string } | null>(null);
  useEffect(() => {
    let cancelled = false;
    void QRCode.toDataURL(text, { width: size, margin: 2 }).then((d) => { if (!cancelled) setQr({ text, data: d }); }).catch(() => {});
    return () => { cancelled = true; };
  }, [text, size]);
  const src = qr && qr.text === text ? qr.data : null;
  return (
    <div className="flex items-center justify-center rounded-sm2 bg-white" style={{ width: size, height: size }}>
      {src && <img src={src} alt={alt} width={size} height={size} />}
    </div>
  );
}
