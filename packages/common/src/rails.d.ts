export declare const PaymentRail: Readonly<{
  INTERAC: 'INTERAC'; ZELLE: 'ZELLE'; SEPA: 'SEPA'; FASTER_PAYMENTS: 'FASTER_PAYMENTS';
  CASHAPP: 'CASHAPP'; VENMO: 'VENMO'; PAYPAL_ME: 'PAYPAL_ME';
}>;
export type PaymentRailId = typeof PaymentRail[keyof typeof PaymentRail];
export interface RailDefinition {
  id: PaymentRailId; name: string; shortName: string; region: string; currencies: readonly string[];
  addressLabel: string; addressPlaceholder: string; referenceField: string; referenceSupported: boolean;
  supportsQr: boolean; supportsDeepLink: boolean; brandColor: string;
  detailFields: readonly { key: string; label: string; required: boolean }[];
}
export declare const SUPPORTED_RAILS: readonly PaymentRailId[];
export declare const RAIL_DEFINITIONS: Readonly<Record<PaymentRailId, RailDefinition>>;
export declare function isSupportedRail(rail: string): boolean;
export declare function getRailDefinition(rail: string): RailDefinition | null;
export declare function defaultRailForCurrency(currency?: string | null): PaymentRailId;
export declare function getDefaultRail(): PaymentRailId;
export declare function railSupportsCurrency(rail: string, currency: string): boolean;
export declare function normalizePhoneE164(raw: string): string;
export declare function isNanpPhone(raw: string): boolean;
export declare function isValidIban(raw: string): boolean;
export declare function formatIban(raw: string): string;
export declare function isValidBic(raw: string): boolean;
export declare function normalizeSortCode(raw: string): string;
export declare function formatSortCode(raw: string): string;
export declare function inferRailFromAddress(address: string, preferred?: string): string;
export declare function normalizePayeeAddress(address: string, rail?: string): string;
export declare function isValidPayeeAddress(address: string, rail?: string): boolean;
export declare function validateRailDetails(rail: string, details?: Record<string, unknown>): { ok: boolean; errors: string[]; details: Record<string, string> };
export declare function validateReceivingAccountConfig(input: { rail: string; currency?: string; payeeAddress: string; payeeName?: string; railDetails?: Record<string, unknown> }): { ok: boolean; errors: string[]; value?: { rail: string; currency: string; payeeAddress: string; railDetails: Record<string, string> } };
export declare function getPaymentReferencePrefix(): string;
export declare function generatePaymentReference(prefix?: string): string;
export declare function extractPaymentReferences(text: string, prefix?: string): string[];
export declare function buildEpcQrPayload(options: { iban: string; name: string; amountMinor?: bigint | number | null; remittance?: string; bic?: string }): string;
export declare function buildRailDeepLink(options: { rail: string; payeeAddress: string; amountMinor?: bigint | number | null; currency?: string; reference?: string | null }): string | null;
export interface PaymentInstructions {
  rail: string; railName: string; railShortName: string; brandColor: string; currency: string; currencySymbol: string;
  amount: string; displayAmount: string; payeeAddress: string; payeeName: string; reference: string | null; referenceField: string;
  fields: { label: string; value: string; copy: boolean }[]; steps: string[];
  qrPayload: string | null; qrKind: 'EPC' | 'URL' | null; deepLink: string | null;
}
export declare function buildPaymentInstructions(options: { rail: string; payeeAddress: string; payeeName: string; amountMinor: bigint | number | string; currency?: string; reference?: string | null; railDetails?: Record<string, unknown> }): PaymentInstructions;
export declare function buildStandPayload(options: { rail: string; payeeAddress: string; payeeName: string; amountMinor?: bigint | number | null; currency?: string; railDetails?: Record<string, unknown> }): { qrPayload: string | null; qrKind: 'EPC' | 'URL' | null };
