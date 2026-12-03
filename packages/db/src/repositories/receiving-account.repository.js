import crypto from 'node:crypto';
import { getDefaultRail, inferRailFromAddress, normalizePayeeAddress, getRailDefinition, getDefaultCurrency } from '@youpi/common';

/**
 * Resolves the rail/currency/details triple for a write, keeping existing values when the
 * caller does not supply them and inferring the rail from the address format otherwise.
 */
function resolveRailFields(data, existing = null) {
  const address = data.payeeAddress !== undefined ? String(data.payeeAddress).trim() : existing?.payeeAddress;
  let rail = data.rail ? String(data.rail).trim().toUpperCase() : null;
  if (!rail) rail = inferRailFromAddress(address, existing?.rail || getDefaultRail());
  const def = getRailDefinition(rail);
  let currency = data.currency ? String(data.currency).trim().toUpperCase() : null;
  if (!currency) {
    currency = existing && existing.rail === rail ? existing.currency : (def ? def.currencies[0] : 'CAD');
  }
  const railDetails = data.railDetails !== undefined
    ? (data.railDetails || {})
    : (existing && existing.rail === rail ? existing.railDetails : {});
  return { rail, currency, railDetails, payeeAddress: normalizePayeeAddress(address, rail) };
}

export class ReceivingAccountRepository {
  /**
   * @param {import('../database.js').Database} db
   */
  constructor(db) {
    this.db = db;
  }

  /**
   * Creates a new receiving account (Interac, Zelle, SEPA IBAN, UK account, Cash App, ...).
   * If isActive is true, atomically deactivates any other active account in the SAME currency.
   * Invariant: at most ONE active receiving account per merchant per currency (e.g. one CAD
   * Interac account and one USD Zelle account can be active together).
   */
  create(data) {
    const id = data.id || crypto.randomUUID();
    const now = new Date().toISOString();
    const isActive = data.isActive !== undefined ? Boolean(data.isActive) : true;
    const isMerchantEnabled = data.isMerchantEnabled !== undefined ? Boolean(data.isMerchantEnabled) : true;
    const rf = resolveRailFields(data);

    return this.db.transaction(() => {
      // If this new account is marked active, deactivate the merchant's other active account in this currency
      if (isActive) {
        this.db.execute(`
          UPDATE payment_receiving_accounts
          SET is_active = 0, updated_at = ?
          WHERE merchant_id = ? AND currency = ?
        `, [now, data.merchantId, rf.currency]);
      }

      const sql = `
        INSERT INTO payment_receiving_accounts (
          id, merchant_id, rail, currency, payee_address, payee_name, rail_details, is_merchant_enabled,
          is_active, is_slot_busy, current_active_session_id, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `;

      this.db.execute(sql, [
        id,
        data.merchantId,
        rf.rail,
        rf.currency,
        rf.payeeAddress,
        String(data.payeeName || 'Merchant Store').trim(),
        JSON.stringify(rf.railDetails || {}),
        isMerchantEnabled ? 1 : 0,
        isActive ? 1 : 0,
        0,
        null,
        now,
        now
      ]);

      return this.findById(id);
    });
  }

  findById(id) {
    const row = this.db.queryOne('SELECT * FROM payment_receiving_accounts WHERE id = ?', [id]);
    if (!row) return null;
    return this.mapRow(row);
  }

  findByMerchantId(merchantId) {
    const rows = this.db.query(
      'SELECT * FROM payment_receiving_accounts WHERE merchant_id = ? ORDER BY is_active DESC, created_at ASC',
      [merchantId]
    );
    return rows.map(r => this.mapRow(r));
  }

  /**
   * The active receiving account for a merchant. With a currency, the active account in that
   * currency (or null). Without one, the primary account: the one in DEFAULT_CURRENCY if active,
   * otherwise the oldest active account.
   * @param {string} merchantId
   * @param {string|null} [currency]
   */
  findActiveForMerchant(merchantId, currency = null) {
    if (currency) {
      const row = this.db.queryOne(
        'SELECT * FROM payment_receiving_accounts WHERE merchant_id = ? AND is_active = 1 AND currency = ? ORDER BY created_at ASC LIMIT 1',
        [merchantId, String(currency).trim().toUpperCase()]
      );
      return row ? this.mapRow(row) : null;
    }
    const row = this.db.queryOne(
      `SELECT * FROM payment_receiving_accounts WHERE merchant_id = ? AND is_active = 1
       ORDER BY CASE WHEN currency = ? THEN 0 ELSE 1 END, created_at ASC LIMIT 1`,
      [merchantId, getDefaultCurrency()]
    );
    if (!row) return null;
    return this.mapRow(row);
  }

  /** All active receiving accounts for a merchant (one per currency), primary first. */
  findAllActiveForMerchant(merchantId) {
    const rows = this.db.query(
      `SELECT * FROM payment_receiving_accounts WHERE merchant_id = ? AND is_active = 1
       ORDER BY CASE WHEN currency = ? THEN 0 ELSE 1 END, created_at ASC`,
      [merchantId, getDefaultCurrency()]
    );
    return rows.map(r => this.mapRow(r));
  }

  /**
   * Atomically activates an account and deactivates the merchant's other accounts in the same
   * currency. Invariant: at most ONE active receiving account per merchant per currency.
   */
  activateAccount(merchantId, accountId) {
    return this.db.transaction(() => {
      const now = new Date().toISOString();
      const target = this.findById(accountId);
      if (!target || target.merchantId !== merchantId) return null;

      // Deactivate the other accounts in this currency
      this.db.execute(`
        UPDATE payment_receiving_accounts
        SET is_active = 0, updated_at = ?
        WHERE merchant_id = ? AND currency = ?
      `, [now, merchantId, target.currency]);

      // Activate the targeted account
      this.db.execute(`
        UPDATE payment_receiving_accounts
        SET is_active = 1, updated_at = ?
        WHERE id = ? AND merchant_id = ?
      `, [now, accountId, merchantId]);

      return this.findById(accountId);
    });
  }

  /**
   * Deactivates a specific account.
   */
  deactivateAccount(merchantId, accountId) {
    const now = new Date().toISOString();
    this.db.execute(`
      UPDATE payment_receiving_accounts
      SET is_active = 0, updated_at = ?
      WHERE id = ? AND merchant_id = ?
    `, [now, accountId, merchantId]);

    return this.findById(accountId);
  }

  /**
   * Updates an existing account's details.
   */
  updateAccount(id, data) {
    return this.db.transaction(() => {
      const existing = this.findById(id);
      if (!existing) return null;

      const now = new Date().toISOString();
      const rf = resolveRailFields(data, existing);
      const payeeAddress = rf.payeeAddress;
      const railChanged = rf.rail !== existing.rail || rf.currency !== existing.currency;

      if (existing.isSlotBusy && ((data.payeeAddress !== undefined && payeeAddress !== existing.payeeAddress) || railChanged)) {
        throw new Error('Cannot change the receiving address or rail while the account slot is busy with an active payment session.');
      }
      this.db.execute(`
        UPDATE payment_receiving_accounts SET rail = ?, currency = ?, rail_details = ? WHERE id = ?
      `, [rf.rail, rf.currency, JSON.stringify(rf.railDetails || {}), id]);

      const payeeName = data.payeeName !== undefined ? data.payeeName.trim() : existing.payeeName;
      const isMerchantEnabled = data.isMerchantEnabled !== undefined ? Boolean(data.isMerchantEnabled) : existing.isMerchantEnabled;

      if (data.isActive === true) {
        this.db.execute(`
          UPDATE payment_receiving_accounts
          SET is_active = 0, updated_at = ?
          WHERE merchant_id = ? AND currency = ? AND id != ?
        `, [now, existing.merchantId, rf.currency, id]);

        this.db.execute(`
          UPDATE payment_receiving_accounts
          SET payee_address = ?, payee_name = ?, is_merchant_enabled = ?, is_active = 1, updated_at = ?
          WHERE id = ?
        `, [payeeAddress, payeeName, isMerchantEnabled ? 1 : 0, now, id]);
      } else if (data.isActive === false) {
        this.db.execute(`
          UPDATE payment_receiving_accounts
          SET payee_address = ?, payee_name = ?, is_merchant_enabled = ?, is_active = 0, updated_at = ?
          WHERE id = ?
        `, [payeeAddress, payeeName, isMerchantEnabled ? 1 : 0, now, id]);
      } else {
        this.db.execute(`
          UPDATE payment_receiving_accounts
          SET payee_address = ?, payee_name = ?, is_merchant_enabled = ?, updated_at = ?
          WHERE id = ?
        `, [payeeAddress, payeeName, isMerchantEnabled ? 1 : 0, now, id]);
      }

      return this.findById(id);
    });
  }

  /**
   * Deletes a receiving account.
   * Throws if the slot is currently busy.
   */
  deleteAccount(merchantId, accountId) {
    const account = this.findById(accountId);
    if (!account || account.merchantId !== merchantId) {
      throw new Error(`Account not found or does not belong to merchant: ${accountId}`);
    }

    if (account.isSlotBusy || account.currentActiveSessionId) {
      throw new Error(`Cannot delete account ${account.payeeAddress} because it has an active checkout session.`);
    }

    this.db.execute('DELETE FROM payment_receiving_accounts WHERE id = ? AND merchant_id = ?', [accountId, merchantId]);
    return true;
  }

  /**
   * Sets slot busy status and currently active session ID.
   */
  setSlotStatus(id, isBusy, activeSessionId = null) {
    const now = new Date().toISOString();
    this.db.execute(`
      UPDATE payment_receiving_accounts
      SET is_slot_busy = ?, current_active_session_id = ?, updated_at = ?
      WHERE id = ?
    `, [isBusy ? 1 : 0, activeSessionId, now, id]);

    return this.findById(id);
  }

  /**
   * Updates or creates the active receiving account for a merchant.
   * @param {string} merchantId
   * @param {string} payeeAddress
   * @param {string} [payeeName]
   * @param {boolean} [isMerchantEnabled=true]
   * @param {{ rail?: string, currency?: string, railDetails?: Record<string, string> }} [railOptions]
   */
  upsertActiveForMerchant(merchantId, payeeAddress, payeeName = null, isMerchantEnabled = true, railOptions = {}) {
    // Target the active account in the requested currency (or the rail's currency); with neither,
    // the primary account. A currency with no active account gets a new one, so setting up a USD
    // Zelle account never overwrites the CAD Interac account.
    let targetCurrency = railOptions.currency ? String(railOptions.currency).trim().toUpperCase() : null;
    if (!targetCurrency && railOptions.rail) {
      const def = getRailDefinition(String(railOptions.rail).trim().toUpperCase());
      targetCurrency = def ? def.currencies[0] : null;
    }
    const existing = targetCurrency
      ? this.findActiveForMerchant(merchantId, targetCurrency)
      : this.findActiveForMerchant(merchantId);
    const rf = resolveRailFields({ payeeAddress, ...railOptions }, existing);
    const now = new Date().toISOString();

    if (existing) {
      this.db.execute(`
        UPDATE payment_receiving_accounts
        SET rail = ?, currency = ?, rail_details = ?, payee_address = ?, payee_name = COALESCE(?, payee_name), is_merchant_enabled = ?, updated_at = ?
        WHERE id = ?
      `, [rf.rail, rf.currency, JSON.stringify(rf.railDetails || {}), rf.payeeAddress, payeeName?.trim() || null, isMerchantEnabled ? 1 : 0, now, existing.id]);
      return this.findById(existing.id);
    } else {
      return this.create({
        merchantId,
        rail: rf.rail,
        currency: rf.currency,
        railDetails: rf.railDetails,
        payeeAddress: rf.payeeAddress,
        payeeName: payeeName?.trim() || 'Merchant Store',
        isMerchantEnabled,
        isActive: true
      });
    }
  }

  mapRow(row) {
    return {
      id: row.id,
      merchantId: row.merchant_id,
      rail: row.rail || 'INTERAC',
      currency: row.currency || 'CAD',
      railDetails: (() => { try { return JSON.parse(row.rail_details || '{}') || {}; } catch { return {}; } })(),
      payeeAddress: row.payee_address,
      payeeName: row.payee_name,
      isMerchantEnabled: Boolean(row.is_merchant_enabled !== undefined ? row.is_merchant_enabled : 1),
      isActive: Boolean(row.is_active),
      isSlotBusy: Boolean(row.is_slot_busy),
      currentActiveSessionId: row.current_active_session_id,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at)
    };
  }
}
