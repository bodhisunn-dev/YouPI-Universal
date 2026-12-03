import { canonicalizeAmountString, extractPaymentReferences, extractBankReference } from '@youpi/common';

/**
 * Parses an operator-downloaded bank statement CSV (Canada, US, UK, euro area).
 *
 * Accepted layouts, detected from the header row:
 *   - separate credit / debit columns ("Deposits", "Withdrawals", "Money in", "Paid out",
 *     "Credit", "Debit", "Haben", "Soll", "Crédit", "Débit", ...)
 *   - one signed amount column ("Amount", "Betrag", "Montant", "Bedrag", "Importe")
 * Comma- and semicolon-separated files are both accepted (European exports usually use ";"),
 * as are "1,234.56", "1.234,56", "(12.00)" and trailing CR / DR markers.
 *
 * Each credit line carries the references found on it: gateway payment codes the buyer
 * quoted (e.g. YP7K3Q9M) and bank / network references (Interac reference number, SEPA
 * end-to-end ID, ...). There is no bank-feed client here.
 */

const MAX_STATEMENT_ROWS = 2000;

function detectDelimiter(text) {
  const firstLines = String(text || '').split(/\r?\n/).slice(0, 15).join('\n');
  const semis = (firstLines.match(/;/g) || []).length;
  const commas = (firstLines.match(/,/g) || []).length;
  const tabs = (firstLines.match(/\t/g) || []).length;
  if (tabs > semis && tabs > commas) return '\t';
  return semis > commas ? ';' : ',';
}

function parseCsv(text, delimiter = ',') {
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;
  const src = String(text || '').replace(/^﻿/, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inQuotes) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += c;
      }
      continue;
    }
    if (c === '"') {
      inQuotes = true;
    } else if (c === delimiter) {
      row.push(cell);
      cell = '';
    } else if (c === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (c !== '\r') {
      cell += c;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

function headerKey(value) {
  return String(value || '').toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim();
}

function classifyHeader(value) {
  const h = headerKey(value);
  if (!h) return null;
  if (['date', 'txn date', 'transaction date', 'tran date', 'posted date', 'posting date', 'post date', 'booking date',
    'buchungstag', 'buchungsdatum', 'date operation', 'date de l operation', 'datum', 'fecha', 'data', 'completed date', 'started date'].includes(h)) return 'date';
  if (h === 'value dt' || h === 'value date' || h.startsWith('value dt') || h === 'valuta' || h === 'wertstellung' || h === 'date de valeur') return 'valueDate';
  if (['description', 'narration', 'details', 'memo', 'payee', 'name', 'counterparty', 'transaction description', 'verwendungszweck',
    'libelle', 'omschrijving', 'concepto', 'descrizione', 'transaction details', 'merchant', 'beguenstigter zahlungspflichtiger'].includes(h) ||
    h.includes('particular') || h.includes('remark') || h.includes('description')) return 'narration';
  if (h.includes('withdrawal') || h === 'debit' || h.startsWith('debit ') || h === 'money out' || h === 'paid out' || h === 'soll' || h === 'debit amount' || h === 'out') return 'debit';
  if (h.includes('deposit') || h === 'credit' || h.startsWith('credit ') || h === 'money in' || h === 'paid in' || h === 'haben' || h === 'credit amount' || h === 'in') return 'credit';
  if (['amount', 'betrag', 'montant', 'bedrag', 'importe', 'importo', 'transaction amount', 'amount cad', 'amount usd', 'amount eur', 'amount gbp'].includes(h)) return 'amount';
  if (h.includes('chq') || h.includes('ref') || h.includes('confirmation') || h === 'transaction id' || h === 'end to end id') return 'ref';
  return null;
}

function columnMap(headerRow) {
  const map = {};
  headerRow.forEach((cell, index) => {
    const kind = classifyHeader(cell);
    if (kind && map[kind] === undefined) map[kind] = index;
  });
  if (map.date === undefined || map.narration === undefined) return null;
  if (map.credit === undefined && map.amount === undefined) return null;
  return map;
}

/**
 * Parses a statement money cell into signed integer minor units.
 * Returns 0 for empty cells and null for unreadable ones.
 * @param {string} raw
 * @returns {number | null}
 */
export function statementAmountToMinor(raw) {
  let text = String(raw ?? '').trim();
  if (!text || text === '-' || /^0+([.,]0+)?$/.test(text)) return 0;
  let sign = 1;
  if (/^\(.*\)$/.test(text)) { sign = -1; text = text.slice(1, -1); }
  if (/\s*dr\.?$/i.test(text)) { sign = -1; text = text.replace(/\s*dr\.?$/i, ''); }
  text = text.replace(/\s*cr\.?$/i, '');
  text = text.replace(/(?:CA|US|C)?\$|€|£|\b(?:CAD|USD|EUR|GBP|CHF|SEK|NOK|DKK|PLN)\b|zł/gi, '').trim();
  if (text.startsWith('-')) { sign = -sign; text = text.slice(1).trim(); }
  if (text.startsWith('+')) text = text.slice(1).trim();
  if (text.endsWith('-')) { sign = -sign; text = text.slice(0, -1).trim(); }
  const canonical = canonicalizeAmountString(text);
  if (!canonical) return null;
  const [whole, frac = ''] = canonical.split('.');
  return sign * (Number(whole) * 100 + Number(frac.padEnd(2, '0')));
}

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };

function pad2(n) { return String(n).padStart(2, '0'); }

/**
 * Normalizes a statement date to YYYY-MM-DD.
 * @param {string} raw
 * @param {'DMY' | 'MDY'} [order] day/month order for slash dates (default DMY unless detected)
 * @returns {string | null}
 */
export function parseStatementDate(raw, order = 'DMY') {
  const text = String(raw || '').trim().replace(/\s+\d{1,2}:\d{2}(:\d{2})?.*$/, '');
  let match = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(text);
  if (match) return `${match[1]}-${pad2(match[2])}-${pad2(match[3])}`;
  match = /^(\d{1,2})\.(\d{1,2})\.(\d{2,4})$/.exec(text); // German style is always D.M.Y
  if (match) {
    const year = match[3].length === 2 ? (Number(match[3]) < 70 ? 2000 : 1900) + Number(match[3]) : Number(match[3]);
    return `${year}-${pad2(match[2])}-${pad2(match[1])}`;
  }
  match = /^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/.exec(text);
  if (match) {
    const a = Number(match[1]);
    const b = Number(match[2]);
    const year = match[3].length === 2 ? (Number(match[3]) < 70 ? 2000 : 1900) + Number(match[3]) : Number(match[3]);
    const [day, month] = order === 'MDY' ? [b, a] : [a, b];
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    return `${year}-${pad2(month)}-${pad2(day)}`;
  }
  match = /^(\d{1,2})[\s-]([A-Za-z]{3,4})[a-z]*\.?[\s-,]+(\d{4})$/.exec(text); // 05 Jan 2025
  if (match && MONTHS[match[2].toLowerCase()]) return `${match[3]}-${pad2(MONTHS[match[2].toLowerCase()])}-${pad2(match[1])}`;
  match = /^([A-Za-z]{3,4})[a-z]*\.?\s(\d{1,2}),?\s(\d{4})$/.exec(text); // Jan 05, 2025
  if (match && MONTHS[match[1].toLowerCase()]) return `${match[3]}-${pad2(MONTHS[match[1].toLowerCase()])}-${pad2(match[2])}`;
  return null;
}

/**
 * Decides whether slash dates in a column are day-first or month-first. An explicit
 * STATEMENT_DATE_ORDER (DMY / MDY) wins; otherwise any first field over 12 means DMY,
 * any second field over 12 means MDY, and the default is DMY.
 */
function detectDateOrder(values) {
  const forced = String(process.env.STATEMENT_DATE_ORDER || '').toUpperCase();
  if (forced === 'DMY' || forced === 'MDY') return forced;
  for (const v of values) {
    const m = /^(\d{1,2})[/-](\d{1,2})[/-]\d{2,4}/.exec(String(v || '').trim());
    if (!m) continue;
    if (Number(m[1]) > 12) return 'DMY';
    if (Number(m[2]) > 12) return 'MDY';
  }
  return 'DMY';
}

/**
 * All references found on a statement line: gateway payment codes first, then the bank
 * / network reference from the reference column or narration.
 * @returns {{ paymentReferences: string[], bankReferences: string[] }}
 */
export function extractStatementReferences(narration, ref) {
  const text = `${ref || ''} ${narration || ''}`;
  const paymentReferences = extractPaymentReferences(text);
  const bankReferences = [];
  const refCell = String(ref || '').trim();
  if (refCell && /^[A-Za-z0-9][A-Za-z0-9_-]{5,34}$/.test(refCell) && !paymentReferences.includes(refCell.toUpperCase())) {
    bankReferences.push(refCell);
  }
  const fromNarration = extractBankReference(String(narration || ''));
  if (fromNarration && !paymentReferences.includes(fromNarration.toUpperCase()) && !bankReferences.includes(fromNarration)) {
    bankReferences.push(fromNarration);
  }
  if (!bankReferences.length) {
    // Statements often print the network reference bare ("E-TRANSFER CA1aBcD2eF3g"): accept a
    // single mixed letter+digit token of 8-24 characters as the reference.
    const tokens = (String(narration || '').match(/\b(?=[A-Za-z0-9]*\d)(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{8,24}\b/g) || [])
      .filter(t => !paymentReferences.includes(t.toUpperCase()));
    if (tokens.length === 1) bankReferences.push(tokens[0]);
  }
  return { paymentReferences, bankReferences };
}

/**
 * @param {string} csvText
 * @returns {{ error?: string, lines: Array<{
 *   bookedOn: string|null, amountMinor: number, direction: 'CREDIT'|'DEBIT',
 *   txnRef: string|null, references: string[], paymentReferences: string[],
 *   referenceCount: number, narration: string, ref: string
 * }> }}
 */
export function parseStatementCsv(csvText) {
  const rows = parseCsv(csvText, detectDelimiter(csvText));
  let headerAt = -1;
  let columns = null;
  const scanLimit = Math.min(rows.length, 40);
  for (let i = 0; i < scanLimit; i++) {
    const mapped = columnMap(rows[i]);
    if (mapped) {
      headerAt = i;
      columns = mapped;
      break;
    }
  }
  if (!columns) {
    return {
      error: 'UNSUPPORTED_STATEMENT',
      lines: []
    };
  }

  const dataRows = rows.slice(headerAt + 1);
  const dateOrder = detectDateOrder(dataRows.map(r => r[columns.valueDate ?? columns.date] || r[columns.date]));

  const lines = [];
  for (const row of dataRows) {
    if (lines.length >= MAX_STATEMENT_ROWS) {
      return { error: 'STATEMENT_TOO_LARGE', lines: [] };
    }
    const bookedOn = parseStatementDate(row[columns.valueDate ?? columns.date] || row[columns.date], dateOrder);
    const narration = String(row[columns.narration] || '').trim();
    const ref = columns.ref === undefined ? '' : String(row[columns.ref] || '').trim();
    if (!bookedOn && !narration) continue;

    let credit = 0;
    let debit = 0;
    if (columns.credit !== undefined) {
      const c = statementAmountToMinor(row[columns.credit]);
      const d = columns.debit === undefined ? 0 : statementAmountToMinor(row[columns.debit]);
      if (c === null || d === null || !bookedOn) continue;
      credit = Math.abs(c);
      debit = Math.abs(d);
    } else {
      const signed = statementAmountToMinor(row[columns.amount]);
      if (signed === null || !bookedOn) continue;
      if (signed > 0) credit = signed; else debit = -signed;
    }
    if (credit > 0 && debit > 0) continue;
    if (credit === 0 && debit === 0) continue;

    const { paymentReferences, bankReferences } = extractStatementReferences(narration, ref);
    const references = [...paymentReferences, ...bankReferences];
    // A line quoting exactly one gateway code is identified by it; otherwise by the single bank reference.
    const primary = paymentReferences.length === 1
      ? paymentReferences[0]
      : (paymentReferences.length === 0 && bankReferences.length === 1 ? bankReferences[0] : null);
    lines.push({
      bookedOn,
      amountMinor: credit > 0 ? credit : debit,
      direction: credit > 0 ? 'CREDIT' : 'DEBIT',
      txnRef: primary,
      references,
      paymentReferences,
      referenceCount: paymentReferences.length > 0 ? paymentReferences.length : bankReferences.length,
      narration,
      ref
    });
  }
  return { lines };
}
