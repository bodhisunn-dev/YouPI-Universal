import {
  buildStandPayload,
  getRailDefinition,
  isValidPayeeAddress,
  normalizePayeeAddress,
  inferRailFromAddress,
  formatIban,
  formatSortCode,
  formatMoney,
  normalizeCurrency,
  PaymentRail
} from '@youpi/common';
import { QrCode } from './qr.js';

/**
 * Escapes text for XML/SVG safety.
 * @param {string} str
 * @returns {string}
 */
function escapeXml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Formats a phone number for display: NANP numbers as "+1 416-555-0123", others grouped.
 * @param {string} phone
 * @returns {string}
 */
export function formatPhoneDisplay(phone) {
  if (!phone) return '';
  const digits = String(phone).replace(/\D/g, '');
  const nanp = digits.length === 10 ? digits : (digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : null);
  if (nanp) return `+1 ${nanp.slice(0, 3)}-${nanp.slice(3, 6)}-${nanp.slice(6)}`;
  if (String(phone).trim().startsWith('+') && digits.length >= 8) return `+${digits}`;
  return String(phone);
}

/**
 * Renders the QR matrix modules for a payload as SVG rects.
 */
function renderQrMatrixSvg(payload, x, y, size, color = '#0f172a') {
  const matrix = QrCode.encode(payload, 'M');
  const numModules = matrix.length;
  const moduleSize = size / numModules;
  let rects = '';
  for (let r = 0; r < numModules; r++) {
    for (let c = 0; c < numModules; c++) {
      if (matrix[r][c] === 1) {
        const s = (moduleSize + 0.05).toFixed(2);
        rects += `<rect x="${(x + c * moduleSize).toFixed(2)}" y="${(y + r * moduleSize).toFixed(2)}" width="${s}" height="${s}" fill="${color}" />\n`;
      }
    }
  }
  return rects;
}

/** Display lines describing where to send money, per rail. */
function payeeLines(rail, payeeAddress, railDetails) {
  switch (rail) {
    case PaymentRail.INTERAC:
    case PaymentRail.ZELLE:
      return [/^\+/.test(payeeAddress) ? formatPhoneDisplay(payeeAddress) : payeeAddress];
    case PaymentRail.SEPA:
      return [`IBAN ${formatIban(payeeAddress)}`, ...(railDetails.bic ? [`BIC ${railDetails.bic}`] : [])];
    case PaymentRail.FASTER_PAYMENTS:
      return [`Sort code ${formatSortCode(railDetails.sortCode)}`, `Account ${payeeAddress}`];
    case PaymentRail.VENMO:
      return [`@${payeeAddress}`];
    case PaymentRail.PAYPAL_ME:
      return [`paypal.me/${payeeAddress}`];
    default:
      return [payeeAddress];
  }
}

function headlineFor(rail, def) {
  switch (rail) {
    case PaymentRail.INTERAC: return 'Pay by Interac e-Transfer';
    case PaymentRail.ZELLE: return 'Pay with Zelle';
    case PaymentRail.SEPA: return 'Scan with your banking app';
    case PaymentRail.FASTER_PAYMENTS: return 'Pay by bank transfer';
    default: return `Scan to pay with ${def.shortName}`;
  }
}

/**
 * Generates a print-ready vector SVG for a counter stand, table tent or desk badge.
 *
 * Rails with a scannable standard get a QR code (EPC "GiroCode" for SEPA, a deep link for
 * Cash App / Venmo / PayPal). Interac e-Transfer, Zelle and UK Faster Payments have no
 * universal QR, so the stand prints the payee details in large type instead.
 *
 * @param {{
 *   businessName: string,
 *   payeeAddress: string,
 *   rail?: string,
 *   currency?: string,
 *   railDetails?: Record<string, string>,
 *   payeeName?: string,
 *   contactPhone?: string,
 *   primaryColor?: string,
 *   accentColor?: string,
 *   amountMinor?: bigint | null,
 *   tagline?: string,
 *   theme?: 'standard' | 'dark',
 *   poweredBy?: string,
 *   format?: 'table-tent' | 'counter-stand' | 'desk-badge'
 * }} options
 * @returns {string}
 */
export function generateStandSvg(options) {
  const rail = String(options.rail || inferRailFromAddress(options.payeeAddress)).toUpperCase();
  const def = getRailDefinition(rail);
  if (!def || !isValidPayeeAddress(options.payeeAddress, rail)) {
    throw new Error(`Invalid payee address for ${def ? def.name : rail}: ${options.payeeAddress}`);
  }
  const railDetails = options.railDetails || {};
  if (rail === PaymentRail.FASTER_PAYMENTS && !/^\d{6}$/.test(String(railDetails.sortCode || '').replace(/\D/g, ''))) {
    throw new Error('A 6-digit sort code is required for a Faster Payments stand');
  }

  const businessName = (options.businessName || 'Merchant Store').trim();
  const payeeAddress = normalizePayeeAddress(options.payeeAddress, rail);
  const payeeName = (options.payeeName || businessName).trim();
  const currency = normalizeCurrency(options.currency || def.currencies[0]);
  const primaryColor = options.primaryColor || def.brandColor || '#2563eb';
  const accentColor = options.accentColor || '#0ea5e9';
  const dark = options.theme === 'dark';
  const bg = dark ? '#0f172a' : '#f8fafc';
  const ink = dark ? '#f8fafc' : '#0f172a';
  const muted = dark ? '#94a3b8' : '#475569';
  const format = options.format === 'desk-badge' ? 'desk-badge' : (options.format === 'counter-stand' ? 'counter-stand' : 'table-tent');
  const [W, H] = format === 'desk-badge' ? [1050, 1050] : (format === 'counter-stand' ? [1500, 2100] : [1200, 1800]);
  const scale = W / 1200;
  const poweredBy = (options.poweredBy || '').trim();
  const tagline = (options.tagline || headlineFor(rail, def)).trim();
  const hasAmount = options.amountMinor !== undefined && options.amountMinor !== null;

  const { qrPayload } = buildStandPayload({
    rail, payeeAddress, payeeName, amountMinor: hasAmount ? options.amountMinor : null, currency, railDetails
  });

  const fs = (n) => Math.round(n * scale);
  const headerH = fs(format === 'desk-badge' ? 190 : 300);
  let y = headerH;
  let body = '';

  // Business name + rail banner
  const header = `
  <rect width="${W}" height="${headerH}" rx="${fs(36)}" fill="${escapeXml(primaryColor)}"/>
  <rect y="${headerH - fs(40)}" width="${W}" height="${fs(40)}" fill="${escapeXml(primaryColor)}"/>
  <text x="${W / 2}" y="${Math.round(headerH * 0.46)}" text-anchor="middle" font-family="system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" font-size="${fs(format === 'desk-badge' ? 52 : 68)}" font-weight="800" fill="#ffffff">${escapeXml(businessName)}</text>
  <text x="${W / 2}" y="${Math.round(headerH * 0.78)}" text-anchor="middle" font-family="system-ui, -apple-system, sans-serif" font-size="${fs(34)}" font-weight="600" fill="#ffffff" opacity="0.92">${escapeXml(tagline)}</text>`;

  if (qrPayload) {
    const qrSize = fs(format === 'desk-badge' ? 560 : 760);
    const qrX = (W - qrSize) / 2;
    y += fs(70);
    body += `<rect x="${qrX - fs(30)}" y="${y - fs(30)}" width="${qrSize + fs(60)}" height="${qrSize + fs(60)}" rx="${fs(28)}" fill="#ffffff" stroke="${escapeXml(accentColor)}" stroke-width="${fs(6)}"/>\n`;
    body += renderQrMatrixSvg(qrPayload, qrX, y, qrSize, '#0f172a');
    y += qrSize + fs(110);
  } else {
    y += fs(130);
    body += `<text x="${W / 2}" y="${y}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="${fs(40)}" font-weight="600" fill="${muted}">Send to</text>\n`;
    y += fs(40);
  }

  for (const line of payeeLines(rail, payeeAddress, railDetails)) {
    y += fs(qrPayload ? 0 : 50);
    const size = line.length > 30 ? 44 : (line.length > 22 ? 52 : 64);
    body += `<text x="${W / 2}" y="${y}" text-anchor="middle" font-family="ui-monospace, 'SF Mono', Menlo, monospace" font-size="${fs(qrPayload ? 40 : size)}" font-weight="700" fill="${ink}">${escapeXml(line)}</text>\n`;
    y += fs(qrPayload ? 60 : 40);
  }

  y += fs(50);
  body += `<text x="${W / 2}" y="${y}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="${fs(36)}" font-weight="600" fill="${muted}">Payee: ${escapeXml(payeeName)}</text>\n`;

  if (hasAmount) {
    y += fs(110);
    body += `<text x="${W / 2}" y="${y}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="${fs(84)}" font-weight="800" fill="${ink}">${escapeXml(formatMoney(options.amountMinor, currency))}</text>\n`;
  }

  if (options.contactPhone) {
    y += fs(80);
    body += `<text x="${W / 2}" y="${y}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="${fs(32)}" fill="${muted}">Questions? ${escapeXml(formatPhoneDisplay(options.contactPhone))}</text>\n`;
  }

  // Footer: rail + instruction
  const footerY = H - fs(poweredBy ? 150 : 110);
  const footerNote = def.referenceSupported
    ? `Pay the exact amount. Add your order code in the ${def.referenceField} field if the cashier gives you one.`
    : 'Pay the exact amount, then show the confirmation to the cashier.';
  const footer = `
  <text x="${W / 2}" y="${footerY}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="${fs(30)}" font-weight="700" fill="${escapeXml(primaryColor)}">${escapeXml(def.name)} · ${escapeXml(currency)}</text>
  <text x="${W / 2}" y="${footerY + fs(44)}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="${fs(24)}" fill="${muted}">${escapeXml(footerNote)}</text>
  ${poweredBy ? `<text x="${W / 2}" y="${footerY + fs(92)}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="${fs(22)}" fill="${muted}">${escapeXml(poweredBy)}</text>` : ''}`;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
  <rect width="${W}" height="${H}" rx="${fs(36)}" fill="${bg}" stroke="#e2e8f0" stroke-width="3"/>
  ${header}
  ${body}
  ${footer}
</svg>`;
}

/**
 * Generates a print-calibrated HTML page around the stand SVG (CSS @page sized for
 * 4"x6" table tents, 5"x7" counter stands or 3.5" square desk badges).
 * @param {Parameters<typeof generateStandSvg>[0]} options
 * @returns {string}
 */
export function generateStandHtml(options) {
  const svgMarkup = generateStandSvg(options);
  const businessName = escapeXml(options.businessName || 'Merchant Payment Stand');
  const format = options.format || 'table-tent';
  const page = format === 'desk-badge' ? '3.5in 3.5in' : (format === 'counter-stand' ? '5in 7in' : '4in 6in');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Payment Stand - ${businessName}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; background: #0f172a; color: #f8fafc;
           min-height: 100vh; display: flex; flex-direction: column; align-items: center; padding: 32px 16px; gap: 20px; }
    .toolbar { display: flex; gap: 12px; }
    .toolbar button { background: #2563eb; color: #fff; border: 0; border-radius: 10px; padding: 12px 22px; font-weight: 700; cursor: pointer; }
    .stand { width: min(480px, 92vw); background: #fff; border-radius: 18px; overflow: hidden; box-shadow: 0 20px 50px rgba(0,0,0,.4); }
    .stand svg { display: block; width: 100%; height: auto; }
    @page { size: ${page}; margin: 0; }
    @media print {
      body { background: #fff; padding: 0; }
      .toolbar { display: none; }
      .stand { width: 100%; box-shadow: none; border-radius: 0; }
    }
  </style>
</head>
<body>
  <div class="toolbar"><button type="button" onclick="window.print()">Print stand</button></div>
  <div class="stand">${svgMarkup}</div>
</body>
</html>`;
}
