import crypto from 'node:crypto';

const FLW_API_BASE = 'https://api.flutterwave.com/v3';
const FETCH_TIMEOUT_MS = 15000;

export function getFlutterwaveConfig(overrides = {}) {
  const overrideEnv = overrides && typeof overrides.env === 'string' ? overrides.env.trim().toLowerCase() : '';
  const processEnv = String(process.env.FLW_ENV || 'test').trim().toLowerCase();
  const rawEnv = overrideEnv || processEnv;

  let env = 'test';
  if (rawEnv === 'mock') {
    env = 'mock';
  } else if (rawEnv === 'live' || rawEnv === 'production' || rawEnv === 'prod') {
    env = 'live';
  }

  const secretKey = String(overrides?.secretKey ?? process.env.FLW_SECRET_KEY ?? '').trim();
  const publicKey = String(overrides?.publicKey ?? process.env.FLW_PUBLIC_KEY ?? '').trim();
  const webhookHash = String(overrides?.webhookHash ?? process.env.FLW_WEBHOOK_SECRET_HASH ?? '').trim();
  const publicBaseUrl = String(overrides?.publicBaseUrl ?? process.env.PUBLIC_BASE_URL ?? '')
    .trim()
    .replace(/\/+$/, '');

  let keyMismatch = false;
  if (env === 'test') {
    if (secretKey.startsWith('FLWSECK-') || publicKey.startsWith('FLWPUBK-')) {
      keyMismatch = true;
    }
  } else if (env === 'live') {
    if (secretKey.startsWith('FLWSECK_TEST') || publicKey.startsWith('FLWPUBK_TEST')) {
      keyMismatch = true;
    }
  }

  const configured = env === 'mock' ? true : Boolean(secretKey) && !keyMismatch;

  return {
    env,
    publicKey,
    secretKey,
    webhookHash,
    publicBaseUrl,
    configured,
    keyMismatch
  };
}

export function buildFlutterwaveTxRef(orderNumber, uniqueSuffix = Date.now()) {
  const cleanNum = String(orderNumber || 'DZ221').replace(/[^A-Za-z0-9_-]/g, '');
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `${cleanNum}-FLW-${uniqueSuffix}-${rand}`;
}

export function extractOrderNumberFromTxRef(txRef) {
  const raw = String(txRef || '').trim();
  if (!raw) return '';
  const match = raw.match(/^(DZ221-\d+)/i);
  if (match) return match[1].toUpperCase();
  const markerIdx = raw.toUpperCase().indexOf('-FLW-');
  if (markerIdx > 0) return raw.slice(0, markerIdx).toUpperCase();
  return raw;
}

export function verifyFlutterwaveWebhookSignature(receivedHash, overrides = {}) {
  const cfg = getFlutterwaveConfig(overrides);
  const expected = cfg.webhookHash;
  const provided = String(receivedHash || '').trim();
  if (!expected || !provided) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function normalizeFlutterwaveStatus(rawStatus) {
  const st = String(rawStatus || '').trim().toLowerCase();
  if (st === 'successful' || st === 'completed' || st === 'succeeded') return 'successful';
  if (st === 'cancelled' || st === 'canceled') return 'cancelled';
  if (st === 'failed' || st === 'error') return 'failed';
  if (st === 'pending' || st === 'new' || st === 'initiated') return 'pending';
  return st || 'pending';
}

export async function createFlutterwaveCheckout(
  { order, customer, redirectUrl, txRef },
  overrides = {}
) {
  const cfg = getFlutterwaveConfig(overrides);
  if (!cfg.configured) {
    throw new Error('Le service de paiement Flutterwave est temporairement indisponible.');
  }

  const usedTxRef = txRef || buildFlutterwaveTxRef(order.number);

  if (cfg.env === 'mock') {
    if (typeof overrides?.mockCreate === 'function') {
      return overrides.mockCreate({ order, customer, redirectUrl, txRef: usedTxRef });
    }
    return {
      paymentUrl: `https://checkout.flutterwave.com/v3/hosted/pay/mock-${encodeURIComponent(usedTxRef)}`,
      txRef: usedTxRef,
      env: 'mock'
    };
  }

  const payload = {
    tx_ref: usedTxRef,
    amount: Math.round(Number(order.total)),
    currency: 'XOF',
    redirect_url: redirectUrl,
    payment_options: 'mobilemoneyfranco',
    customer: {
      email: String(customer?.email || '').trim(),
      phonenumber: String(customer?.phone || '').trim(),
      name: String(customer?.name || 'Client DRIP ZONE 221').trim()
    },
    meta: {
      order_number: String(order.number || ''),
      delivery_zone: String(order.delivery_zone || ''),
      mode: cfg.env
    },
    customizations: {
      title: 'DRIP ZONE 221',
      description: `Commande ${order.number} — Dakar, Sénégal`
    }
  };

  let response;
  try {
    response = await fetch(`${FLW_API_BASE}/payments`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.secretKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
    });
  } catch {
    throw new Error('Impossible de joindre la passerelle de paiement Flutterwave.');
  }

  let data;
  try {
    data = await response.json();
  } catch {
    data = null;
  }

  const link = String(data?.data?.link || '').trim();
  if (!response.ok || data?.status !== 'success' || !link.startsWith('https://')) {
    const safeMsg =
      typeof data?.message === 'string' && !/secret|key|flwseck/i.test(data.message)
        ? data.message
        : 'Initialisation du paiement Flutterwave refusée.';
    throw new Error(safeMsg);
  }

  return {
    paymentUrl: link,
    txRef: usedTxRef,
    env: cfg.env
  };
}

export async function verifyFlutterwaveTransaction({ transactionId, txRef }, overrides = {}) {
  const cfg = getFlutterwaveConfig(overrides);
  if (!cfg.configured) {
    throw new Error('La vérification Flutterwave est temporairement indisponible.');
  }

  const cleanTxId = String(transactionId || '').trim();
  const cleanTxRef = String(txRef || '').trim();

  if (cfg.env === 'mock') {
    if (typeof overrides?.mockVerify === 'function') {
      return overrides.mockVerify({ transactionId: cleanTxId, txRef: cleanTxRef });
    }
    const store = overrides?.mockTransactions;
    const hit =
      (store && cleanTxId && store[cleanTxId]) ||
      (store && cleanTxRef && store[cleanTxRef]) ||
      null;
    if (hit) {
      return {
        ok: true,
        status: normalizeFlutterwaveStatus(hit.status),
        transactionId: String(hit.transactionId || cleanTxId || '990001'),
        txRef: String(hit.txRef || cleanTxRef || ''),
        flwRef: String(hit.flwRef || 'FLW-MOCK-REF'),
        amount: Number(hit.amount ?? 0),
        currency: String(hit.currency || 'XOF').toUpperCase(),
        paymentType: String(hit.paymentType || 'mobilemoneyfranco'),
        rawStatus: String(hit.status || 'successful')
      };
    }
    return {
      ok: false,
      status: 'pending',
      transactionId: cleanTxId,
      txRef: cleanTxRef,
      flwRef: '',
      amount: 0,
      currency: 'XOF',
      paymentType: '',
      rawStatus: 'pending'
    };
  }

  let endpoint = '';
  if (cleanTxId && /^[A-Za-z0-9_-]{1,64}$/.test(cleanTxId)) {
    endpoint = `${FLW_API_BASE}/transactions/${encodeURIComponent(cleanTxId)}/verify`;
  } else if (cleanTxRef) {
    endpoint = `${FLW_API_BASE}/transactions/verify_by_reference?tx_ref=${encodeURIComponent(cleanTxRef)}`;
  } else {
    throw new Error('Identifiant de transaction Flutterwave manquant.');
  }

  let response;
  try {
    response = await fetch(endpoint, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${cfg.secretKey}`,
        Accept: 'application/json'
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
    });
  } catch {
    throw new Error('Impossible de vérifier la transaction auprès de Flutterwave.');
  }

  let json;
  try {
    json = await response.json();
  } catch {
    json = null;
  }

  const tx = json?.data || {};
  if (!response.ok || json?.status !== 'success' || !tx || typeof tx !== 'object') {
    const safeMsg =
      typeof json?.message === 'string' && !/secret|key|flwseck/i.test(json.message)
        ? json.message
        : 'Transaction introuvable ou non vérifiable.';
    return {
      ok: false,
      status: 'failed',
      transactionId: cleanTxId,
      txRef: cleanTxRef,
      flwRef: '',
      amount: 0,
      currency: '',
      paymentType: '',
      error: safeMsg
    };
  }

  return {
    ok: true,
    status: normalizeFlutterwaveStatus(tx.status),
    transactionId: tx.id !== undefined && tx.id !== null ? String(tx.id) : cleanTxId,
    txRef: String(tx.tx_ref || cleanTxRef || '').trim(),
    flwRef: String(tx.flw_ref || '').trim(),
    amount: Number(tx.amount || 0),
    currency: String(tx.currency || '').trim().toUpperCase(),
    paymentType: String(tx.payment_type || '').trim(),
    rawStatus: String(tx.status || '').trim()
  };
}

export function normalizeWavePhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length === 9) return '221' + digits;
  return digits;
}

export async function createFlutterwaveTransfer({ amount, phone, name, reference, narration }, overrides = {}) {
  const cfg = getFlutterwaveConfig(overrides);
  if (!cfg.configured) throw new Error('Virement indisponible : paiement non configuré.');
  const account = normalizeWavePhone(phone);
  if (account.length < 11) throw new Error('Numéro Wave propriétaire invalide.');

  if (cfg.env === 'mock') {
    if (typeof overrides?.mockTransfer === 'function') {
      return overrides.mockTransfer({ amount, account, name, reference });
    }
    return { id: 'mock_transfer_' + reference, status: 'NEW', reference };
  }

  let response;
  try {
    response = await fetch(`${FLW_API_BASE}/transfers`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.secretKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify({
        account_bank: 'WAVE',
        account_number: account,
        amount: Math.round(Number(amount)),
        currency: 'XOF',
        beneficiary_name: String(name || 'DRIP ZONE 221').slice(0, 80),
        narration: String(narration || 'Versement commande DRIP ZONE 221').slice(0, 100),
        reference
      }),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
    });
  } catch {
    throw new Error('Impossible de joindre Flutterwave pour le virement.');
  }
  let json = null;
  try { json = await response.json(); } catch { /* ignore */ }
  if (!response.ok || json?.status !== 'success') {
    const msg = typeof json?.message === 'string' && !/secret|key|flwseck/i.test(json.message)
      ? json.message : 'Virement refusé par Flutterwave.';
    throw new Error(msg);
  }
  return { id: String(json.data?.id ?? ''), status: String(json.data?.status || 'NEW'), reference };
}
