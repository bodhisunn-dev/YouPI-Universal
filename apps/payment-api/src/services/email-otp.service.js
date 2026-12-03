import { EventEmitter } from 'node:events';

/**
 * Gateway-owned buyer verification over e-mail.
 *
 * Sends one-time codes (and operator test messages) through any SMTP server: your own
 * mail host, Amazon SES, Postmark, SendGrid, Mailgun, Resend, Google Workspace, etc.
 *
 * Configuration (environment):
 *   SMTP_HOST, SMTP_PORT (default 587), SMTP_SECURE ("true" for port 465),
 *   SMTP_USER, SMTP_PASS, OTP_EMAIL_FROM (e.g. "Acme Checkout <no-reply@acme.com>"),
 *   OTP_EMAIL_REPLY_TO (optional), OTP_EMAIL_BRAND (optional display name).
 *
 * Without SMTP_HOST the service runs in log-only mode: codes are written to the server
 * log instead of being delivered. Log-only mode refuses to run when NODE_ENV=production.
 */
export class EmailOtpService extends EventEmitter {
  /**
   * @param {{
   *   host?: string, port?: number, secure?: boolean, user?: string, pass?: string,
   *   from?: string, replyTo?: string, brand?: string,
   *   transport?: { sendMail: (msg: object) => Promise<any>, verify?: () => Promise<any> },
   *   logger?: Pick<Console, 'log' | 'warn' | 'error'>
   * }} [options]
   */
  constructor(options = {}) {
    super();
    const env = process.env;
    this.host = options.host ?? (env.SMTP_HOST || '').trim();
    this.port = Number(options.port ?? env.SMTP_PORT ?? 587);
    this.secure = options.secure ?? (String(env.SMTP_SECURE || '').toLowerCase() === 'true' || this.port === 465);
    this.user = options.user ?? (env.SMTP_USER || '').trim();
    this.pass = options.pass ?? (env.SMTP_PASS || '');
    this.brand = options.brand ?? ((env.OTP_EMAIL_BRAND || env.DEFAULT_APP_NAME || 'Checkout').trim());
    this.from = options.from ?? ((env.OTP_EMAIL_FROM || '').trim() || (this.user ? `${this.brand} <${this.user}>` : `${this.brand} <no-reply@localhost>`));
    this.replyTo = options.replyTo ?? ((env.OTP_EMAIL_REPLY_TO || '').trim() || undefined);
    this.logger = options.logger || console;
    this._transport = options.transport || null;
    this.lastError = null;
    this.lastSentAt = null;
    this.sentCount = 0;
  }

  /** True when real delivery is configured (SMTP host or an injected transport). */
  isConfigured() {
    return Boolean(this._transport || this.host);
  }

  async getTransport() {
    if (this._transport) return this._transport;
    if (!this.host) return null;
    const nodemailer = (await import('nodemailer')).default;
    this._transport = nodemailer.createTransport({
      host: this.host,
      port: this.port,
      secure: this.secure,
      auth: this.user ? { user: this.user, pass: this.pass } : undefined
    });
    return this._transport;
  }

  /** CONNECTED (SMTP configured), LOG_ONLY (development), or ERROR (last send failed). */
  getStatus() {
    if (!this.isConfigured()) return 'LOG_ONLY';
    return this.lastError ? 'ERROR' : 'CONNECTED';
  }

  getClientInfo() {
    return {
      status: this.getStatus(),
      channel: 'EMAIL',
      host: this.host || null,
      port: this.host ? this.port : null,
      from: this.from,
      lastSentAt: this.lastSentAt ? this.lastSentAt.toISOString() : null,
      sentCount: this.sentCount,
      lastError: this.lastError
    };
  }

  /** Checks SMTP credentials without sending anything. */
  async verifyConnection() {
    const transport = await this.getTransport();
    if (!transport) return { ok: false, status: 'LOG_ONLY', error: 'SMTP_HOST is not configured.' };
    try {
      if (typeof transport.verify === 'function') await transport.verify();
      this.lastError = null;
      return { ok: true, status: 'CONNECTED' };
    } catch (err) {
      this.lastError = err.message;
      return { ok: false, status: 'ERROR', error: err.message };
    }
  }

  /**
   * Sends a one-time verification code.
   * @param {string} to
   * @param {string} otpCode
   * @param {string} [customerName]
   * @param {{ expiresInMinutes?: number }} [options]
   * @returns {Promise<{ success: boolean, delivered: boolean, simulated?: boolean, messageId?: string, error?: string }>}
   */
  async sendOtp(to, otpCode, customerName = '', options = {}) {
    const minutes = options.expiresInMinutes || 5;
    const greeting = customerName ? `Hi ${customerName},` : 'Hi,';
    const subject = `${otpCode} is your ${this.brand} verification code`;
    const text = [
      greeting,
      '',
      `Your verification code is ${otpCode}.`,
      `It expires in ${minutes} minutes. If you did not try to check out, you can ignore this e-mail.`,
      '',
      `- ${this.brand}`
    ].join('\n');
    const html = `<!doctype html><html><body style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#0f172a;">
<p>${escapeHtml(greeting)}</p>
<p>Your verification code is:</p>
<p style="font-size:32px;font-weight:800;letter-spacing:6px;margin:16px 0;">${escapeHtml(otpCode)}</p>
<p style="color:#475569;">It expires in ${minutes} minutes. If you did not try to check out, you can ignore this e-mail.</p>
<p style="color:#475569;">- ${escapeHtml(this.brand)}</p>
</body></html>`;
    return this.deliver({ to, subject, text, html, isOtp: true });
  }

  /**
   * Sends a plain operator message (used by the admin "send test e-mail" button).
   * @param {string} to
   * @param {string} message
   */
  async sendMessage(to, message) {
    return this.deliver({ to, subject: `${this.brand} test message`, text: String(message || ''), isOtp: false });
  }

  async deliver({ to, subject, text, html, isOtp }) {
    const recipient = String(to || '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[a-zA-Z]{2,}$/.test(recipient)) {
      return { success: false, delivered: false, error: 'Invalid recipient e-mail address.' };
    }
    const transport = await this.getTransport();
    if (!transport) {
      if (process.env.NODE_ENV === 'production') {
        this.lastError = 'SMTP_HOST is not configured';
        this.logger.error('[EmailOtp] SMTP_HOST is not configured; refusing to log codes in production.');
        return { success: false, delivered: false, error: 'E-mail delivery is not configured.' };
      }
      // Development only: the code goes to the server log so the flow can be tested locally.
      this.logger.log(`[EmailOtp] (log-only) To: ${recipient} | ${subject}${isOtp ? '' : ` | ${text}`}`);
      return { success: true, delivered: false, simulated: true };
    }
    try {
      const info = await transport.sendMail({ from: this.from, to: recipient, replyTo: this.replyTo, subject, text, html });
      this.lastError = null;
      this.lastSentAt = new Date();
      this.sentCount += 1;
      this.emit('sent', { to: recipient, isOtp });
      return { success: true, delivered: true, messageId: info?.messageId };
    } catch (err) {
      this.lastError = err.message;
      this.logger.warn(`[EmailOtp] Delivery failed: ${err.message}`);
      return { success: false, delivered: false, error: err.message };
    }
  }

  /** Nothing to tear down for SMTP; kept for lifecycle symmetry with other services. */
  async disconnect() {
    if (this._transport && typeof this._transport.close === 'function') {
      try { this._transport.close(); } catch {}
    }
  }
}

function escapeHtml(s) {
  return String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

let singleton = null;

/** Process-wide e-mail OTP service built from environment configuration. */
export function getEmailOtpService(options) {
  if (!singleton) singleton = new EmailOtpService(options);
  return singleton;
}
