export interface BankingApp { id: string; name: string; region: string; packageName: string }
export declare const BANKING_APPS: readonly BankingApp[];
export declare const MESSAGING_PACKAGES: readonly string[];
export declare const BANKING_AND_MESSAGING_PACKAGES: readonly string[];
export declare const ALLOWED_NOTIFICATION_PACKAGES: readonly string[];
export declare function getBankingApps(region?: string): BankingApp[];
export declare function findBankingAppByPackage(packageName: string): BankingApp | undefined;
export declare function isAllowedNotificationPackage(packageName: string): boolean;
