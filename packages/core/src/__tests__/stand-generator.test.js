import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  generateStandSvg,
  generateStandHtml,
  formatPhoneDisplay
} from '../stand-generator.js';

describe('Stand Generator Unit Tests', () => {
  describe('formatPhoneDisplay', () => {
    test('formats North American numbers and leaves international numbers readable', () => {
      assert.equal(formatPhoneDisplay('4165550123'), '+1 416-555-0123');
      assert.equal(formatPhoneDisplay('+1 (416) 555-0123'), '+1 416-555-0123');
      assert.equal(formatPhoneDisplay('+44 20 7946 0958'), '+442079460958');
    });

    test('handles empty or malformed inputs gracefully', () => {
      assert.equal(formatPhoneDisplay(''), '');
      assert.equal(formatPhoneDisplay('123'), '123');
    });
  });

  describe('generateStandSvg', () => {
    test('throws when the payee address is invalid for the rail', () => {
      assert.throws(() => {
        generateStandSvg({ businessName: 'Maple Sweets', payeeAddress: 'not-an-address', rail: 'INTERAC' });
      }, /Invalid payee address for Interac e-Transfer/);
      assert.throws(() => {
        generateStandSvg({ businessName: 'Corner Shop', payeeAddress: '12345678', rail: 'FASTER_PAYMENTS' });
      }, /sort code is required/);
    });

    test('Interac stand prints the e-mail handle instead of a QR code', () => {
      const svg = generateStandSvg({
        businessName: 'Maple Sweets & Bakery',
        payeeAddress: 'pay@maplesweets.ca',
        rail: 'INTERAC',
        contactPhone: '4165550123'
      });

      assert.ok(svg.startsWith('<svg'));
      assert.ok(svg.endsWith('</svg>'));
      assert.ok(svg.includes('viewBox="0 0 1200 1800"'));
      assert.ok(svg.includes('Maple Sweets &amp; Bakery'));
      assert.ok(svg.includes('pay@maplesweets.ca'));
      assert.ok(svg.includes('Pay by Interac e-Transfer'));
      assert.ok(svg.includes('+1 416-555-0123'));
      assert.ok(svg.includes('CAD'));
    });

    test('SEPA stand renders an EPC QR code and the IBAN', () => {
      const svg = generateStandSvg({
        businessName: 'Café Berlin',
        payeeAddress: 'DE89 3704 0044 0532 0130 00',
        railDetails: { bic: 'COBADEFFXXX' },
        format: 'desk-badge'
      });

      assert.ok(svg.includes('viewBox="0 0 1050 1050"'));
      assert.ok(svg.includes('IBAN DE89 3704 0044 0532 0130 00'));
      assert.ok(svg.includes('BIC COBADEFFXXX'));
      assert.ok((svg.match(/<rect/g) || []).length > 100, 'QR modules are rendered');
      assert.ok(svg.includes('EUR'));
    });

    test('Cash App counter stand with a prefilled amount', () => {
      const svg = generateStandSvg({
        businessName: 'Brooklyn Tacos',
        payeeAddress: '$bkTacos',
        amountMinor: 1250n,
        format: 'counter-stand'
      });

      assert.ok(svg.includes('viewBox="0 0 1500 2100"'));
      assert.ok(svg.includes('$bkTacos'));
      assert.ok(svg.includes('US$12.50'));
      assert.ok(svg.includes('<rect'));
    });

    test('UK stand prints sort code and account number', () => {
      const svg = generateStandSvg({
        businessName: 'Corner Shop',
        payeeAddress: '12345678',
        rail: 'FASTER_PAYMENTS',
        railDetails: { sortCode: '040004' }
      });
      assert.ok(svg.includes('Sort code 04-00-04'));
      assert.ok(svg.includes('Account 12345678'));
      assert.ok(svg.includes('GBP'));
    });
  });

  describe('generateStandHtml', () => {
    test('wraps the stand in a print-calibrated page', () => {
      const html = generateStandHtml({ businessName: 'Maple <Shop>', payeeAddress: 'pay@maple.ca', rail: 'INTERAC' });
      assert.ok(html.startsWith('<!DOCTYPE html>'));
      assert.ok(html.includes('@page { size: 4in 6in; margin: 0; }'));
      assert.ok(html.includes('Maple &lt;Shop&gt;'));
      assert.ok(html.includes('window.print()'));
    });
  });
});
