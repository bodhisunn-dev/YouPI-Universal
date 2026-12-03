/**
 * Banking, payment and messaging apps whose Android notifications the observer app is
 * allowed to forward as payment evidence. Package names are matched exactly.
 *
 * This list is a starting point for Canada, the US, the UK and the euro area. Merchants
 * add their own bank's app with ADDITIONAL_NOTIFICATION_PACKAGES (comma separated), and
 * the Android build script syncs the final list into the APK.
 */
export const BANKING_APPS = Object.freeze([
  // Canada
  { id: 'rbc', name: 'RBC Mobile', region: 'CA', packageName: 'com.rbc.mobile.android' },
  { id: 'td-ca', name: 'TD Canada', region: 'CA', packageName: 'com.td' },
  { id: 'scotiabank', name: 'Scotiabank', region: 'CA', packageName: 'com.scotiabank.banking' },
  { id: 'bmo', name: 'BMO Mobile Banking', region: 'CA', packageName: 'com.bmo.mobile' },
  { id: 'cibc', name: 'CIBC Mobile Banking', region: 'CA', packageName: 'com.cibc.android.mobi' },
  { id: 'desjardins', name: 'Desjardins', region: 'CA', packageName: 'com.desjardins.mobile' },
  { id: 'national-bank', name: 'National Bank', region: 'CA', packageName: 'ca.bnc.android' },
  { id: 'tangerine', name: 'Tangerine', region: 'CA', packageName: 'ca.tangerine.clients.banking.app' },
  { id: 'koho', name: 'KOHO', region: 'CA', packageName: 'ca.koho' },
  // United States
  { id: 'chase', name: 'Chase', region: 'US', packageName: 'com.chase.sig.android' },
  { id: 'bank-of-america', name: 'Bank of America', region: 'US', packageName: 'com.infonow.bofa' },
  { id: 'wells-fargo', name: 'Wells Fargo', region: 'US', packageName: 'com.wf.wellsfargomobile' },
  { id: 'citi', name: 'Citi Mobile', region: 'US', packageName: 'com.citi.citimobile' },
  { id: 'capital-one', name: 'Capital One', region: 'US', packageName: 'com.konylabs.capitalone' },
  { id: 'us-bank', name: 'U.S. Bank', region: 'US', packageName: 'com.usbank.mobilebanking' },
  { id: 'pnc', name: 'PNC Mobile', region: 'US', packageName: 'com.pnc.ecommerce.mobile' },
  { id: 'ally', name: 'Ally', region: 'US', packageName: 'com.ally.MobileBanking' },
  { id: 'chime', name: 'Chime', region: 'US', packageName: 'com.onedebit.chime' },
  { id: 'zelle', name: 'Zelle', region: 'US', packageName: 'com.zellepay.zelle' },
  { id: 'cashapp', name: 'Cash App', region: 'US', packageName: 'com.squareup.cash' },
  { id: 'venmo', name: 'Venmo', region: 'US', packageName: 'com.venmo' },
  // Global
  { id: 'paypal', name: 'PayPal', region: 'GLOBAL', packageName: 'com.paypal.android.p2pmobile' },
  { id: 'wise', name: 'Wise', region: 'GLOBAL', packageName: 'com.transferwise.android' },
  { id: 'revolut', name: 'Revolut', region: 'EU', packageName: 'com.revolut.revolut' },
  // United Kingdom
  { id: 'monzo', name: 'Monzo', region: 'UK', packageName: 'co.uk.getmondo' },
  { id: 'starling', name: 'Starling Bank', region: 'UK', packageName: 'com.starlingbank.android' },
  { id: 'barclays', name: 'Barclays', region: 'UK', packageName: 'com.barclays.android.barclaysmobilebanking' },
  { id: 'hsbc-uk', name: 'HSBC UK', region: 'UK', packageName: 'uk.co.hsbc.hsbcukmobilebanking' },
  { id: 'lloyds', name: 'Lloyds Bank', region: 'UK', packageName: 'com.grppl.android.shell.CMBlloydsTSB73' },
  { id: 'natwest', name: 'NatWest', region: 'UK', packageName: 'com.rbs.mobile.android.natwest' },
  // Euro area
  { id: 'n26', name: 'N26', region: 'EU', packageName: 'de.number26.android' },
  { id: 'bunq', name: 'bunq', region: 'EU', packageName: 'com.bunq.android' },
  { id: 'ing-nl', name: 'ING (NL)', region: 'EU', packageName: 'com.ing.mobile' },
  { id: 'ing-de', name: 'ING (DE)', region: 'EU', packageName: 'de.ing_diba.kontostand' },
  { id: 'abn-amro', name: 'ABN AMRO', region: 'EU', packageName: 'com.abnamro.nl.mobile.payments' },
  { id: 'rabobank', name: 'Rabobank', region: 'EU', packageName: 'nl.rabomobiel' },
  { id: 'deutsche-bank', name: 'Deutsche Bank', region: 'EU', packageName: 'com.db.pwcc.dbmobile' },
  { id: 'commerzbank', name: 'Commerzbank', region: 'EU', packageName: 'de.commerzbanking.mobil' },
  { id: 'sparkasse', name: 'Sparkasse', region: 'EU', packageName: 'com.starfinanz.smob.android.sfinanzstatus' },
  { id: 'bnp-paribas', name: 'BNP Paribas', region: 'EU', packageName: 'net.bnpparibas.mescomptes' }
].map(app => Object.freeze(app)));

/** SMS apps: bank SMS alerts arrive through these. */
export const MESSAGING_PACKAGES = Object.freeze([
  'com.google.android.apps.messaging',
  'com.samsung.android.messaging'
]);

/** @deprecated kept for older imports; equals MESSAGING_PACKAGES. */
export const BANKING_AND_MESSAGING_PACKAGES = MESSAGING_PACKAGES;

function extraPackagesFromEnv() {
  const raw = String(process.env?.ADDITIONAL_NOTIFICATION_PACKAGES || '');
  return raw.split(',').map(s => s.trim().toLowerCase()).filter(s => /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/.test(s));
}

/**
 * Canonical allowlist of Android packages permitted to deliver payment observations.
 */
export const ALLOWED_NOTIFICATION_PACKAGES = Object.freeze(
  Array.from(new Set([
    ...BANKING_APPS.map(p => p.packageName.toLowerCase()),
    ...MESSAGING_PACKAGES.map(p => p.toLowerCase()),
    ...extraPackagesFromEnv()
  ])).sort()
);

export function getBankingApps(region) {
  if (!region) return [...BANKING_APPS];
  const r = String(region).toUpperCase();
  return BANKING_APPS.filter(a => a.region === r || a.region === 'GLOBAL');
}

export function findBankingAppByPackage(packageName) {
  if (!packageName) return undefined;
  const clean = packageName.trim().toLowerCase();
  return BANKING_APPS.find(p => p.packageName.toLowerCase() === clean);
}

/**
 * Verifies whether an Android package identifier is an authorized banking / SMS source.
 * @param {string} packageName
 * @returns {boolean}
 */
export function isAllowedNotificationPackage(packageName) {
  if (!packageName || typeof packageName !== 'string') return false;
  const clean = packageName.trim().toLowerCase();
  return ALLOWED_NOTIFICATION_PACKAGES.includes(clean) || extraPackagesFromEnv().includes(clean);
}
