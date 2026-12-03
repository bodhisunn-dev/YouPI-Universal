import { PaymentStatus, PublicPaymentOutcome, PaymentMethod, ObserverSource, TicketStatus, SenderType } from './enums.js';

// --- Merchant API Contracts ---
export interface CreatePaymentRequest {
  orderId: string;
  amount: string | number; // e.g. "200.00" or 200
  currency?: string;
  returnUrl?: string;
  method?: PaymentMethod;
  customer?: {
    phoneNumber: string;
    fullName?: string;
  };
  metadata?: Record<string, unknown>;
}

export interface CreatePaymentResponse {
  paymentId: string;
  orderId: string;
  amount: string;
  amountMinor: string;
  currency: string;
  status: PaymentStatus;
  checkoutUrl: string;
}

export interface QueryPaymentResponse {
  paymentId: string;
  orderId: string;
  amount: string;
  currency: string;
  status: PublicPaymentOutcome | PaymentStatus;
  method: PaymentMethod;
  completedAt?: string;
  metadata?: Record<string, unknown>;
}

// --- Checkout Portal Contracts ---
export interface CheckoutStateResponse {
  paymentId: string;
  orderId: string;
  merchantName: string;
  amount: string;
  amountMinor: string;
  currency: string;
  status: PaymentStatus;
  method: PaymentMethod;
  queuePosition: number;
  timeRemainingSeconds: number;
  upiUri?: string;
  payeeAddress?: string;
  payeeName?: string;
  canClickPaymentDone: boolean;
  branding: {
    appName: string;
    primaryColor: string;
    logoUrl?: string;
  };
}

// --- Webhook Payload Contract ---
export interface WebhookEventPayload {
  event: PublicPaymentOutcome;
  paymentId: string;
  orderId: string;
  amount: string;
  amountMinor: number;
  currency: string;
  method: PaymentMethod;
  completedAt?: string;
  metadata?: Record<string, unknown>;
}

// --- Observer Payload Contracts ---
export interface AndroidObservationPayload {
  deviceId: string;
  source: ObserverSource.ANDROID_OBSERVER;
  amountMinor: number;
  observedAt: string;
  observationId?: string;
  senderHandle?: string;
  bankReferenceNumber?: string;
  rawNotification?: Record<string, unknown>;
}

export interface AndroidHeartbeatPayload {
  deviceId: string;
  timestamp: string;
  batteryLevel?: number;
  appVersion?: string;
}

// --- Customer & Support Contracts ---
export interface CustomerProfile {
  id: string;
  name: string;
  email: string;
  mobileNumber: string;
  status: string;
  lastLoginAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CustomerRegisterRequest {
  name: string;
  email: string;
  mobileNumber: string;
  password: string;
}

export interface CustomerLoginRequest {
  identifier?: string;
  email?: string;
  mobileNumber?: string;
  password: string;
}

export interface CustomerSessionDto {
  id: string;
  customerId: string;
  token: string;
  expiresAt: string;
  isActive: boolean;
  createdAt: string;
}

/**
 * Normalizes an email address to trimmed lowercase.
 */
export function normalizeEmail(email: string | null | undefined): string {
  if (!email || typeof email !== 'string') return '';
  return email.trim().toLowerCase();
}

/**
 * Validates email format with standard requirements.
 */
export function isValidEmail(email: string | null | undefined): boolean {
  const norm = normalizeEmail(email);
  if (!norm) return false;
  return /^[^\s@]+@[^\s@]+\.[a-zA-Z]{2,}$/.test(norm);
}

/**
 * Normalizes a mobile number to E.164 ("+14165550123"). Ten-digit numbers without a
 * country code are treated as North American (NANP, +1).
 */
export function normalizeMobile(mobile: string | null | undefined): string {
  if (!mobile) return '';
  const raw = String(mobile).trim();
  const digits = raw.replace(/\D/g, '');
  if (!digits) return '';
  if (raw.startsWith('+')) return `+${digits}`;
  if (raw.startsWith('00') && digits.length > 10) return `+${digits.slice(2)}`;
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return `+${digits}`;
}

/**
 * Validates an international mobile number (E.164, 8-15 digits). North American numbers
 * must have a valid area code and exchange (both starting 2-9).
 */
export function isValidMobile(mobile: string | null | undefined): boolean {
  const norm = normalizeMobile(mobile);
  if (!/^\+[1-9]\d{7,14}$/.test(norm)) return false;
  if (norm.startsWith('+1')) return /^\+1[2-9]\d{2}[2-9]\d{6}$/.test(norm);
  return true;
}

/**
 * Compares two phone numbers by their trailing national digits, tolerant of formatting.
 */
export function samePhoneNumber(a: string | null | undefined, b: string | null | undefined): boolean {
  const da = String(a || '').replace(/\D/g, '');
  const db = String(b || '').replace(/\D/g, '');
  if (da.length < 7 || db.length < 7) return false;
  const n = Math.min(da.length, db.length, 10);
  return da.slice(-n) === db.slice(-n);
}

/**
 * Validates password strength (minimum 6 characters).
 */
export function isValidPassword(password: string | null | undefined): boolean {
  return typeof password === 'string' && password.length >= 6;
}

export interface SupportTicketSummary {
  id: string;
  subject: string;
  status: TicketStatus;
  paymentId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface TicketMessageDto {
  id: string;
  ticketId: string;
  senderType: SenderType;
  senderId: string;
  message: string;
  createdAt: string;
}
