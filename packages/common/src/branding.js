/**
 * Centralized White-Label Branding Configuration
 *
 * Configures customer-facing brand identity across checkout-portal,
 * payment-api, and banking observers.
 */
export const BRANDING_CONFIG = Object.freeze({
  businessName: 'YOUPI Demo Store',
  poweredBy: 'YOUPI PG',
  appName: 'YOUPI PG',
  supportEmail: 'support@youpi.local',
  supportEmails: Object.freeze(['support@youpi.local']),
  supportPhone: '',
  supportMobiles: Object.freeze([]),
  logoUrl: '',
  primaryColor: '#2563eb',
  sidebarNotice: 'Fast & Secure 256-Bit Bank Encryption',
  trustBadgeText: 'Verified Business · Powered by YOUPI PG',
  counterInstructions: 'Please visit the billing counter and present this screen to the cashier.',
  cardCounterInstructions: 'Please swipe, insert, or tap your credit or debit card on the store POS terminal at the billing desk.',
});
