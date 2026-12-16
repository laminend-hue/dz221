import crypto from 'node:crypto';

const DEXPAY_LIVE_BASE = 'https://api.dexpay.africa/api/v1';
const DEXPAY_SANDBOX_BASE = 'https://api-sandbox.dexpay.africa/api/v1';
const FETCH_TIMEOUT_MS = 20000;
const PROVIDERS_CACHE_TTL_MS = 5 * 60 * 1000;

const providersCache = new Map();

export const DEXPAY_CHECKOUT_METHODS = {
  Wave: { label: 'Wave', channel: 'mobile_money', operatorKey: 'wave', defaultShortName: 'WAVE_SN' },
  'Orange Money': {
    label: 'Orange Money',
    channel: 'mobile_money',
    operatorKey: 'orange',
    defaultShortName: 'ORANGE_SN'
  },
  'Free Money': {
    label: 'Free Money',
    channel: 'mobile_money',
    operatorKey: 'free',
    defaultShortName: 'FREE_SN'
  },
  'Carte bancaire': {
    label: 'Carte bancaire',
    channel: 'card',
    operatorKey: 'card',
    defaultShortName: ''
  },
  DexPay: { label: 'Wave', channel: 'mobile_money', operatorKey: 'wave', defaultShortName: 'WAVE_SN' }
};

export function resolveCheckoutMethodMeta(rawMethod) {
  const key = String(rawMethod || '').trim();
  return DEXPAY_CHECKOUT_METHODS[key] || null;
}

export function getDexpayConfig(overrides = {}) {
  const overrideEnv = overrides && typeof overrides.env === 'string' ? overrides.env.trim().toLowerCase() : '';
  const processEnv = String(process.env.DEXPAY_ENV || 'sandbox').trim().toLowerCase();
  const rawEnv = overrideEnv || processEnv;

  let env = 'sandbox';
  if (rawEnv === 'mock') {
    env = 'mock';
  } else if (rawEnv === 'live' || rawEnv === 'production' || rawEnv === 'prod') {
    env = 'live';
  }

  const apiKey = String(overrides?.apiKey ?? process.env.DEXPAY_API_KEY ?? '').trim();
  const apiSecret = String(overrides?.apiSecret ?? process.env.DEXPAY_API_SECRET ?? '').trim();
  const webhookSecret = String(
    overrides?.webhookSecret ?? process.env.DEXPAY_WEBHOOK_SECRET ?? apiSecret
  ).trim();
  const publicBaseUrl = String(overrides?.publicBaseUrl ?? process.env.PUBLIC_BASE_URL ?? '')
    .trim()
    .replace(/\/+$/, '');
  const apiBaseUrl = String(
    overrides?.apiBaseUrl || (env === 'live' ? DEXPAY_LIVE_BASE : DEXPAY_SANDBOX_BASE)
  ).replace(/\/+$/, '');

  let keyMismatch = false;
  if (env === 'sandbox') {
    if (apiKey.startsWith('pk_live_') || apiSecret.startsWith('sk_live_')) {
      keyMismatch = true;
    }
  } else if (env === 'live') {
    if (apiKey.startsWith('pk_test_') || apiSecret.startsWith('sk_test_')) {
      keyMismatch = true;
    }
  }

  const configured = env === 'mock' ? true : Boolean(apiKey && apiSecret) && !keyMismatch;

  return {
    env,
    apiKey,
    apiSecret,
    webhookSecret,
    publicBaseUrl,
    apiBaseUrl,
    configured,
    keyMismatch
  };
}

export function formatSenegalPhone(raw) {
  const trimmed = String(raw || '').trim();
  const digits = trimmed.replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length === 9) return `+221${digits}`;
  if (digits.startsWith('00221') && digits.length === 14) return `+${digits.slice(2)}`;
  if (digits.startsWith('221') && digits.length === 12) return `+${digits}`;
  return `+${digits}`;
}

export const formatSenegalWavePhone = formatSenegalPhone;

export function buildDexpayReference(orderNumber, uniqueSuffix = Date.now()) {
  const cleanNum = String(orderNumber || 'DZ221').replace(/[^A-Za-z0-9_-]/g, '');
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `${cleanNum}-DEX-${uniqueSuffix}-${rand}`;
}

export function extractOrderNumberFromRef(ref) {
  const raw = String(ref || '').trim();
  if (!raw) return '';
  const match = raw.match(/^(DZ221-\d+)/i);
  if (match) return match[1].toUpperCase();
  const markerIdx = raw.toUpperCase().indexOf('-DEX-');
  if (markerIdx > 0) return raw.slice(0, markerIdx).toUpperCase();
  return raw;
}

export function normalizeDexpayStatus(rawStatus) {
  const st = String(rawStatus || '').trim().toLowerCase();
  if (
    st === 'completed' ||
    st === 'successful' ||
    st === 'succeeded' ||
    st === 'paid' ||
    st === 'approved' ||
    st === 'checkout.completed'
  ) {
    return 'successful';
  }
  if (st === 'cancelled' || st === 'canceled' || st === 'checkout.cancelled') {
    return 'cancelled';
  }
  if (
    st === 'failed' ||
    st === 'error' ||
    st === 'rejected' ||
    st === 'expired' ||
    st === 'checkout.failed'
  ) {
    return 'failed';
  }
  if (st === 'refunded' || st === 'checkout.refunded') {
    return 'refunded';
  }
  return 'pending';
}

export function computeDexpayWebhookSignature(rawBody, secret) {
  const buf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody ?? ''), 'utf8');
  return crypto.createHmac('sha256', String(secret || '')).update(buf).digest('hex');
}

export function verifyDexpayWebhookSignature(rawBody, receivedSignature, overrides = {}) {
  const cfg = getDexpayConfig(overrides);
  const secret = cfg.webhookSecret;
  const cleanedSig = String(receivedSignature || '')
    .trim()
    .replace(/^sha256=/i, '')
    .toLowerCase();

  if (!secret || !cleanedSig) return false;
  if (!/^[0-9a-f]{64}$/.test(cleanedSig)) return false;

  const expected = computeDexpayWebhookSignature(rawBody, secret).toLowerCase();
  const a = Buffer.from(cleanedSig, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function buildAuthHeaders(cfg) {
  return {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'x-api-key': cfg.apiKey,
    'x-api-secret': cfg.apiSecret
  };
}

function sanitizeGatewayErrorMessage(rawMessage, fallback) {
  if (typeof rawMessage !== 'string' || !rawMessage.trim()) return fallback;
  if (/secret|sk_test|sk_live|pk_test|pk_live|api[-_ ]?key/i.test(rawMessage)) {
    return fallback;
  }
  return rawMessage.trim();
}

async function resolvePaymentProviderShortName(cfg, methodMeta) {
  const cacheKey = `${cfg.apiBaseUrl}:${cfg.apiKey.slice(0, 12)}`;
  let list = null;
  const cached = providersCache.get(cacheKey);
  if (cached && Date.now() - cached.at < PROVIDERS_CACHE_TTL_MS) {
    list = cached.list;
  } else {
    try {
      const res = await fetch(`${cfg.apiBaseUrl}/payment-providers`, {
        method: 'GET',
        headers: buildAuthHeaders(cfg),
        signal: AbortSignal.timeout(8000)
      });
      if (res.ok) {
        const json = await res.json();
        const unwrapped = Array.isArray(json?.data) ? json.data : Array.isArray(json) ? json : null;
        if (unwrapped) {
          list = unwrapped;
          providersCache.set(cacheKey, { at: Date.now(), list });
        }
      }
    } catch {
      // Fallback sur defaultShortName si la liste des providers n'est pas joignable
    }
  }

  if (Array.isArray(list) && list.length > 0) {
    const candidates = list.filter((p) => {
      if (p?.provider_status && p.provider_status !== 'active') return false;
      const country = String(p?.provider_country || '').toUpperCase();
      if (country && country !== 'SN' && country !== 'GLOBAL') return false;
      const pType = String(p?.provider_type || '').toLowerCase();
      if (pType && pType !== methodMeta.channel) return false;
      return true;
    });

    const matcher =
      methodMeta.operatorKey === 'wave'
        ? /wave/i
        : methodMeta.operatorKey === 'orange'
          ? /orange|\bom\b/i
          : methodMeta.operatorKey === 'free'
            ? /free|mixx|yas/i
            : /card|visa|master/i;

    const hit =
      candidates.find(
        (p) =>
          matcher.test(String(p?.provider_short_name || '')) ||
          matcher.test(String(p?.provider_name || ''))
      ) || (methodMeta.channel === 'card' ? candidates[0] : null);

    if (hit?.provider_short_name) {
      return String(hit.provider_short_name);
    }
  }

  return methodMeta.defaultShortName || '';
}

export async function createDexpayCheckout(
  {
    order,
    customer,
    paymentMethod = 'Wave',
    debitPhone = '',
    cardHolder = '',
    successUrl,
    failureUrl,
    webhookUrl,
    reference
  },
  overrides = {}
) {
  const cfg = getDexpayConfig(overrides);
  if (!cfg.configured) {
    throw new Error('Le service de paiement est temporairement indisponible.');
  }

  const methodMeta = resolveCheckoutMethodMeta(paymentMethod) || DEXPAY_CHECKOUT_METHODS.Wave;
  const usedRef = reference || buildDexpayReference(order.number);
  const formattedPhone = formatSenegalPhone(debitPhone || customer?.phone || '');
  const payerName = String(
    (methodMeta.channel === 'card' && cardHolder ? cardHolder : customer?.name) ||
      'Client DRIP ZONE 221'
  ).trim();
  const payerEmail = String(customer?.email || '').trim();

  if (cfg.env === 'mock') {
    if (typeof overrides?.mockCreate === 'function') {
      return overrides.mockCreate({
        order,
        customer,
        paymentMethod: methodMeta.label,
        debitPhone: formattedPhone,
        cardHolder: payerName,
        successUrl,
        failureUrl,
        webhookUrl,
        reference: usedRef
      });
    }
    const mockUrl = `https://checkout.dexpay.africa/pay/mock-${encodeURIComponent(usedRef)}?method=${encodeURIComponent(methodMeta.operatorKey)}`;
    return {
      paymentUrl: mockUrl,
      fallbackPaymentUrl: mockUrl,
      directPush: false,
      channel: methodMeta.channel,
      operator: methodMeta.operatorKey,
      reference: usedRef,
      sessionId: `sess_mock_${usedRef}`,
      env: 'mock'
    };
  }

  const sessionPayload = {
    reference: usedRef,
    item_name: `Commande ${order.number} — DRIP ZONE 221`,
    amount: Math.round(Number(order.total)),
    currency: 'XOF',
    countryISO: 'SN',
    success_url: successUrl,
    failure_url: failureUrl,
    webhook_url: webhookUrl,
    customer: {
      name: payerName,
      email: payerEmail,
      ...(formattedPhone ? { phone: formattedPhone } : {})
    },
    metadata: {
      order_number: String(order.number || ''),
      payment_method: methodMeta.label,
      payment_channel: methodMeta.channel,
      debit_phone: formattedPhone,
      delivery_zone: String(order.delivery_zone || ''),
      mode: cfg.env
    }
  };

  let response;
  try {
    response = await fetch(`${cfg.apiBaseUrl}/checkout-sessions`, {
      method: 'POST',
      headers: buildAuthHeaders(cfg),
      body: JSON.stringify(sessionPayload),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
    });
  } catch {
    throw new Error('Impossible de joindre la passerelle de paiement DexPay.');
  }

  let json = null;
  try {
    json = await response.json();
  } catch {
    json = null;
  }

  const session = json?.data && typeof json.data === 'object' ? json.data : json;
  const sessionUrl = String(
    (cfg.env === 'sandbox'
      ? session?.sandbox_payment_url || session?.payment_url
      : session?.payment_url) || ''
  ).trim();

  if (!response.ok || !sessionUrl.startsWith('https://')) {
    const safeMsg = sanitizeGatewayErrorMessage(
      json?.message || json?.error,
      'Initialisation de la session de paiement refusée.'
    );
    throw new Error(safeMsg);
  }

  const sessionRef = String(session?.reference || usedRef).trim();

  // Tentative de débit direct sur l'opérateur choisi (numéro Mobile Money saisi ou provider Carte 3DS)
  const operatorShortName = await resolvePaymentProviderShortName(cfg, methodMeta);
  if (operatorShortName && (methodMeta.channel === 'card' || formattedPhone)) {
    try {
      const attRes = await fetch(
        `${cfg.apiBaseUrl}/checkout-sessions/${encodeURIComponent(sessionRef)}/transaction-attempt`,
        {
          method: 'POST',
          headers: buildAuthHeaders(cfg),
          body: JSON.stringify({
            payment_method: methodMeta.channel,
            operator: operatorShortName,
            countryISO: 'SN',
            customer: {
              name: payerName,
              email: payerEmail,
              phone: formattedPhone
            }
          }),
          signal: AbortSignal.timeout(12000)
        }
      );
      if (attRes.ok) {
        const attJson = await attRes.json().catch(() => null);
        const attempt = attJson?.data && typeof attJson.data === 'object' ? attJson.data : attJson;
        if (attempt && typeof attempt === 'object') {
          const directUrl = String(attempt.cashout_url || attempt.payment_url || '').trim();
          if (directUrl.startsWith('https://')) {
            return {
              paymentUrl: directUrl,
              fallbackPaymentUrl: sessionUrl,
              directPush: false,
              channel: methodMeta.channel,
              operator: String(attempt.operator || operatorShortName),
              reference: sessionRef,
              sessionId: String(attempt.transaction_id || attempt.id || session?.id || ''),
              env: cfg.env
            };
          }
          if (attempt.cashout_url === null && (attempt.id || attempt.transaction_id)) {
            return {
              paymentUrl: null,
              fallbackPaymentUrl: sessionUrl,
              directPush: true,
              channel: methodMeta.channel,
              operator: String(attempt.operator || operatorShortName),
              reference: sessionRef,
              sessionId: String(attempt.transaction_id || attempt.id || session?.id || ''),
              env: cfg.env
            };
          }
        }
      }
    } catch {
      // Fallback transparent sur la page hébergée DexPay (sessionUrl)
    }
  }

  return {
    paymentUrl: sessionUrl,
    fallbackPaymentUrl: sessionUrl,
    directPush: false,
    channel: methodMeta.channel,
    operator: operatorShortName || methodMeta.operatorKey,
    reference: sessionRef,
    sessionId: session?.id ? String(session.id) : '',
    env: cfg.env
  };
}

export async function verifyDexpaySession({ reference, sessionId }, overrides = {}) {
  const cfg = getDexpayConfig(overrides);
  if (!cfg.configured) {
    throw new Error('La vérification de paiement est temporairement indisponible.');
  }

  const cleanRef = String(reference || '').trim();
  const cleanId = String(sessionId || '').trim();

  if (cfg.env === 'mock') {
    if (typeof overrides?.mockVerify === 'function') {
      return overrides.mockVerify({ reference: cleanRef, sessionId: cleanId });
    }
    const store = overrides?.mockSessions;
    const hit =
      (store && cleanRef && store[cleanRef]) ||
      (store && cleanId && store[cleanId]) ||
      null;
    if (hit) {
      return {
        ok: true,
        status: normalizeDexpayStatus(hit.status),
        transactionId: String(hit.transactionId || cleanId || 'dex_tx_9001'),
        reference: String(hit.reference || cleanRef || ''),
        amount: Number(hit.amount ?? 0),
        currency: String(hit.currency || 'XOF').toUpperCase(),
        operator: String(hit.operator || 'wave'),
        rawStatus: String(hit.status || 'COMPLETED')
      };
    }
    return {
      ok: false,
      status: 'pending',
      transactionId: cleanId,
      reference: cleanRef,
      amount: 0,
      currency: 'XOF',
      operator: 'wave',
      rawStatus: 'PENDING'
    };
  }

  const endpoints = [];
  if (cleanRef) {
    endpoints.push(`${cfg.apiBaseUrl}/checkout-sessions/${encodeURIComponent(cleanRef)}`);
    endpoints.push(`${cfg.apiBaseUrl}/checkout-sessions/reference/${encodeURIComponent(cleanRef)}`);
  } else if (cleanId && /^[A-Za-z0-9_-]{1,80}$/.test(cleanId)) {
    endpoints.push(`${cfg.apiBaseUrl}/checkout-sessions/${encodeURIComponent(cleanId)}`);
  } else {
    throw new Error('Référence de session DexPay manquante.');
  }

  let response = null;
  let json = null;
  for (let i = 0; i < endpoints.length; i++) {
    try {
      response = await fetch(endpoints[i], {
        method: 'GET',
        headers: buildAuthHeaders(cfg),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
      });
    } catch {
      throw new Error('Impossible de vérifier la transaction auprès de DexPay.');
    }
    json = await response.json().catch(() => null);
    if (response.status !== 404 || i === endpoints.length - 1) {
      break;
    }
  }

  const session = json?.data && typeof json.data === 'object' ? json.data : json;
  if (!response?.ok || !session || typeof session !== 'object') {
    const safeMsg = sanitizeGatewayErrorMessage(
      json?.message || json?.error,
      'Session de paiement introuvable ou non vérifiable.'
    );
    return {
      ok: false,
      status: 'failed',
      transactionId: cleanId,
      reference: cleanRef,
      amount: 0,
      currency: '',
      operator: '',
      error: safeMsg
    };
  }

  const txId =
    session?.payment_attempt?.id ||
    session?.transaction_id ||
    session?.id ||
    cleanId ||
    '';

  return {
    ok: true,
    status: normalizeDexpayStatus(session.status),
    transactionId: txId ? String(txId) : '',
    reference: String(session.reference || cleanRef || '').trim(),
    amount: Number(session.amount || 0),
    currency: String(session.currency || '').trim().toUpperCase(),
    operator: String(session?.payment_attempt?.operator || session?.operator || 'wave').trim(),
    rawStatus: String(session.status || '').trim()
  };
}

async function resolveWavePayoutOperator(cfg) {
  try {
    const res = await fetch(`${cfg.apiBaseUrl}/payouts-providers?country=SN&status=active`, {
      method: 'GET',
      headers: buildAuthHeaders(cfg),
      signal: AbortSignal.timeout(10000)
    });
    if (!res.ok) return 'wave_sn_payout';
    const json = await res.json();
    const list = Array.isArray(json?.data) ? json.data : Array.isArray(json) ? json : [];
    const waveProv = list.find(
      (p) =>
        /wave/i.test(String(p?.provider_short_name || '')) ||
        /wave/i.test(String(p?.provider_name || ''))
    );
    if (waveProv?.provider_short_name) {
      return String(waveProv.provider_short_name);
    }
  } catch {
    // Fallback sur l'identifiant standard DexPay
  }
  return 'wave_sn_payout';
}

export async function createDexpayPayout(
  { amount, phone, name, orderNumber },
  overrides = {}
) {
  const cfg = getDexpayConfig(overrides);
  if (!cfg.configured) {
    throw new Error('Versement indisponible : passerelle DexPay non configurée.');
  }

  const destPhone = formatSenegalPhone(phone);
  if (destPhone.replace(/\D/g, '').length < 11) {
    throw new Error('Numéro Wave propriétaire invalide.');
  }

  if (cfg.env === 'mock') {
    if (typeof overrides?.mockPayout === 'function') {
      return overrides.mockPayout({ amount, destination_phone: destPhone, name, orderNumber });
    }
    const mockRef = `PO_MOCK_${String(orderNumber || 'DZ221').replace(/[^A-Za-z0-9]/g, '')}`;
    return {
      id: `payout_${mockRef}`,
      reference: mockRef,
      status: 'PENDING'
    };
  }

  const primaryOperator = await resolveWavePayoutOperator(cfg);
  const operatorsToTry = primaryOperator === 'wave' ? ['wave'] : [primaryOperator, 'wave'];

  let lastError = 'Versement refusé par DexPay.';
  for (const operator of operatorsToTry) {
    let response;
    try {
      response = await fetch(`${cfg.apiBaseUrl}/payouts`, {
        method: 'POST',
        headers: buildAuthHeaders(cfg),
        body: JSON.stringify({
          amount: Math.round(Number(amount)),
          currency: 'XOF',
          destination_phone: destPhone,
          destination_details: {
            operator,
            countryISO: 'SN',
            recipient_name: String(name || 'DRIP ZONE 221').slice(0, 80)
          },
          metadata: {
            order_number: String(orderNumber || '')
          }
        }),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
      });
    } catch {
      throw new Error('Impossible de joindre DexPay pour le versement Wave.');
    }

    let json = null;
    try {
      json = await response.json();
    } catch {
      json = null;
    }

    const payout = json?.data && typeof json.data === 'object' ? json.data : json;
    if (response.ok && payout && (payout.reference || payout.id)) {
      return {
        id: String(payout.id || ''),
        reference: String(payout.reference || payout.id || ''),
        status: String(payout.status || 'PENDING')
      };
    }

    lastError = sanitizeGatewayErrorMessage(
      json?.message || json?.error,
      'Versement refusé par DexPay.'
    );
    if (response.status !== 422 && response.status !== 400) {
      break;
    }
  }

  throw new Error(lastError);
}
