// Renders a crisp HiDPI PNG payment receipt card on <canvas> for sharing / downloading
// Always clearly discloses "Test only — not a real bank or UPI receipt".
function drawRoundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export async function renderReceiptPngBlob({
  amountText,
  direction,
  status,
  statusLabel,
  dateText,
  bankTitle,
  rows = [],
}) {
  const cleanRows = rows.filter(([, v]) => Boolean(v));
  const width = 760;
  const rowHeight = 62;
  const cardTop = 304;
  const cardPad = 36;
  const cardHeight = 86 + cleanRows.length * rowHeight;
  const height = cardTop + cardHeight + 110;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');

  // Background
  ctx.fillStyle = '#f1f5f9';
  ctx.fillRect(0, 0, width, height);

  // Subtle top brand bar
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, 92);
  ctx.fillStyle = '#e2e8f0';
  ctx.fillRect(0, 91, width, 1);

  // Brand emblem + title
  drawRoundRect(ctx, 44, 26, 40, 40, 11);
  ctx.fillStyle = '#2563eb';
  ctx.fill();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 3.2;
  ctx.beginPath();
  ctx.arc(64, 46, 9.5, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(57.5, 52.5);
  ctx.lineTo(70.5, 39.5);
  ctx.stroke();

  ctx.fillStyle = '#0f172a';
  ctx.font = '700 24px system-ui, -apple-system, Segoe UI, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('PaySphere', 96, 46);

  // "TEST ONLY" pill on right
  drawRoundRect(ctx, width - 170, 29, 126, 34, 17);
  ctx.fillStyle = '#fef3c7';
  ctx.fill();
  ctx.fillStyle = '#92400e';
  ctx.font = '700 14px system-ui, -apple-system, Segoe UI, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('TEST ONLY', width - 107, 46);

  // Hero block
  ctx.textAlign = 'center';
  ctx.fillStyle = '#475569';
  ctx.font = '600 22px system-ui, -apple-system, Segoe UI, sans-serif';
  ctx.fillText(direction, width / 2, 138);

  ctx.fillStyle = '#0f172a';
  ctx.font = '700 62px system-ui, -apple-system, Segoe UI, sans-serif';
  ctx.fillText(amountText, width / 2, 198);

  // Status badge pill
  const palette = status === 'success'
    ? { bg: '#ecfdf5', fg: '#047857', sym: '✓' }
    : status === 'pending'
      ? { bg: '#fffbeb', fg: '#92400e', sym: '…' }
      : status === 'reversed'
        ? { bg: '#eff6ff', fg: '#1d4ed8', sym: '↺' }
        : { bg: '#fef2f2', fg: '#b91c1c', sym: '!' };

  ctx.font = '700 18px system-ui, -apple-system, Segoe UI, sans-serif';
  const badgeText = `${palette.sym}  ${statusLabel}`;
  const badgeW = Math.max(170, ctx.measureText(badgeText).width + 44);
  drawRoundRect(ctx, (width - badgeW) / 2, 240, badgeW, 38, 19);
  ctx.fillStyle = palette.bg;
  ctx.fill();
  ctx.fillStyle = palette.fg;
  ctx.fillText(badgeText, width / 2, 259);

  // Details card
  drawRoundRect(ctx, 40, cardTop, width - 80, cardHeight, 22);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = 2;
  ctx.stroke();

  // Bank header row inside card
  ctx.textAlign = 'left';
  ctx.fillStyle = '#0f172a';
  ctx.font = '700 21px system-ui, -apple-system, Segoe UI, sans-serif';
  ctx.fillText(bankTitle, 40 + cardPad, cardTop + 42);
  ctx.fillStyle = '#e2e8f0';
  ctx.fillRect(40 + cardPad, cardTop + 72, width - 80 - cardPad * 2, 1.5);

  cleanRows.forEach(([label, value], idx) => {
    const y = cardTop + 98 + idx * rowHeight;
    ctx.fillStyle = '#64748b';
    ctx.font = '500 15px system-ui, -apple-system, Segoe UI, sans-serif';
    ctx.fillText(label, 40 + cardPad, y);

    ctx.fillStyle = '#0f172a';
    ctx.font = '600 18px ui-monospace, SFMono-Regular, Consolas, monospace';
    const text = String(value);
    const maxChars = 48;
    ctx.fillText(text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text, 40 + cardPad, y + 25);
  });

  // Footer disclosure
  ctx.textAlign = 'center';
  ctx.fillStyle = '#64748b';
  ctx.font = '500 15px system-ui, -apple-system, Segoe UI, sans-serif';
  ctx.fillText(dateText, width / 2, cardTop + cardHeight + 36);
  ctx.font = '600 14px system-ui, -apple-system, Segoe UI, sans-serif';
  ctx.fillText('PaySphere test transaction only — not a real bank or UPI receipt.', width / 2, cardTop + cardHeight + 68);

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Could not generate PNG'))), 'image/png');
  });
}
