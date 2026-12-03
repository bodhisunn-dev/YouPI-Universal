import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { CheckoutServer } from '../server.js';
import { BRANDING_CONFIG } from '../config/branding.js';

describe('White-Label Branding & Checkout Identity Tests', () => {
  const server = new CheckoutServer();

  test('renderHtml defaults to YOUPI Demo Store and YOUPI PG branding when state is minimal/demo', () => {
    const html = server.renderHtml('test-payment-123', {
      orderId: 'ORD-999',
      amount: '500.00'
    });

    // 1. Page title must feature YOUPI Demo Store and YOUPI PG
    assert.ok(html.includes('<title>YOUPI Demo Store · YOUPI PG Checkout</title>'), 'Title must have YOUPI Demo Store and YOUPI PG');

    // 2. Header and Sidebar merchant name
    assert.ok(html.includes('<div class="ypg-merchant-name" id="headerMerchantName">YOUPI Demo Store</div>'), 'Header merchant name must be YOUPI Demo Store');
    assert.ok(html.includes('<div class="ypg-pc-merchant-name" id="pcMerchantName">YOUPI Demo Store</div>'), 'Sidebar merchant name must be YOUPI Demo Store');

    // 3. Trust badge must state "Powered by YOUPI PG"
    assert.ok(html.includes('Verified Business · Powered by YOUPI PG'), 'Trust badge must be Powered by YOUPI PG');

    // 4. Logo URL must match official V-Visa asset
    assert.ok(html.includes(BRANDING_CONFIG.logoUrl), 'Rendered HTML must contain configured V-Visa logo URL');

    // 5. Customer support details must match V-Visa support
    assert.ok(html.includes(BRANDING_CONFIG.supportEmail), 'Rendered HTML must contain support@northwind.example');
    assert.ok(html.includes(BRANDING_CONFIG.supportPhone), 'Rendered HTML must contain +1 8610648309');

    // 6. Splash screen and footer powered by text
    assert.ok(html.includes('<strong id="splashSecuredByText" style="color:var(--ypg-blue); font-size:15px; letter-spacing:-0.2px;">YOUPI PG</strong>'), 'Splash footer must say YOUPI PG');
    assert.ok(html.includes('Secured by YOUPI PG & 256-Bit Bank Encryption'), 'Footer must say Secured by YOUPI PG');

    // 7. Success & Processing wording
    assert.ok(html.includes('Processing payment securely with YOUPI PG'), 'Processing modal must state YOUPI PG');

    // 8. No customer-facing YouPI strings in rendered badges/titles
    assert.ok(!html.includes('YouPI PG Verified Business'), 'No YouPI PG Verified Business allowed');
    assert.ok(!html.includes('YouPI PG Trusted Business'), 'No YouPI PG Trusted Business allowed');
    assert.ok(!html.includes('YouPI PG Help &amp; Support'), 'No YouPI PG Help & Support allowed');
  });

  test('renderHtml preserves custom merchant branding when merchant supplies their own brand', () => {
    const html = server.renderHtml('custom-payment-456', {
      merchantName: 'Acme Corp',
      branding: {
        appName: 'Acme Gateway',
        logoUrl: 'https://example.com/logo.png',
        primaryColor: '#ff0000',
        supportEmails: ['help@acme.com'],
        supportMobiles: ['+1 9999999999']
      }
    });

    assert.ok(html.includes('<title>Acme Corp · Acme Gateway Checkout</title>'));
    assert.ok(html.includes('Acme Corp'));
    assert.ok(html.includes('https://example.com/logo.png'));
    assert.ok(html.includes('help@acme.com'));
  });
});
