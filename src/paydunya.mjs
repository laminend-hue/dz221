import crypto from 'node:crypto';

export function getPaydunyaConfig(settings = {}) {
  const modeRaw = (process.env.PAYDUNYA_MODE || settings.paydunya_mode || 'sandbox').toLowerCase();
  const mode =
    modeRaw === 'mock'
      ? 'mock'
      : modeRaw === 'live' || modeRaw === 'prod' || modeRaw === 'production'
        ? 'live'
        : 'sandbox';
  const masterKey = (process.env.PAYDUNYA_MASTER_KEY || settings.paydunya_master_key || '').trim();
  const privateKey = (process.env.PAYDUNYA_PRIVATE_KEY || settings.paydunya_private_key || '').trim();
  const token = (process.env.PAYDUNYA_TOKEN || settings.paydunya_token || '').trim();
  const publicBaseUrl = (process.env.PUBLIC_BASE_URL || settings.public_base_url || '').trim().replace(/\/+$/, '');

  const baseUrl =
    mode === 'live'
      ? 'https://app.paydunya.com/api/v1'
      : 'https://app.paydunya.com/sandbox-api/v1';

  return {
    mode,
    baseUrl,
    masterKey,
    privateKey,
    token,
    publicBaseUrl,
    configured: Boolean(masterKey && privateKey && token)
  };
}

function buildHeaders(cfg) {
  return {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'PAYDUNYA-MASTER-KEY': cfg.masterKey,
    'PAYDUNYA-PRIVATE-KEY': cfg.privateKey,
    'PAYDUNYA-TOKEN': cfg.token
  };
}

export async function createPaydunyaInvoice(order, settings, fallbackOrigin = 'http://127.0.0.1:3000') {
  const cfg = getPaydunyaConfig(settings);
  if (!cfg.configured) {
    throw new Error(
      'PayDunya (Wave) n’est pas encore configuré. Renseignez vos clés Master Key, Private Key et Token dans Admin → Paramètres → Wave / PayDunya.'
    );
  }

  const siteUrl = cfg.publicBaseUrl || fallbackOrigin.replace(/\/+$/, '');
  if (cfg.mode === 'mock') {
    const token = `mock_${order.number}`;
    return {
      token,
      checkout_url: `${siteUrl}/?payment=success&order=${encodeURIComponent(order.number)}`,
      mode: 'mock'
    };
  }
  const brand = settings.brand_name || 'DRIP ZONE 221';

  const itemsObj = {};
  (order.items || []).forEach((it, idx) => {
    itemsObj[`item_${idx}`] = {
      name: `${it.product_name} (${it.color_name || 'Std'}, ${it.size || 'TU'})`,
      quantity: it.quantity,
      unit_price: String(it.unit_price),
      total_price: String(it.line_total),
      description: it.sku || it.product_name
    };
  });

  const payload = {
    invoice: {
      items: itemsObj,
      total_amount: Math.round(Number(order.total) || 0),
      description: `Commande ${order.number} — ${brand}`,
      channels: ['wave-senegal']
    },
    store: {
      name: brand,
      tagline: settings.slogan || 'Maison de Luxe · Dakar, Sénégal',
      phone: settings.whatsapp || '+221770000000',
      postal_address: settings.city || 'Dakar, Sénégal',
      website_url: siteUrl,
      logo_url: `${siteUrl}/img/logo-email-transparent.png`
    },
    actions: {
      cancel_url: `${siteUrl}/?payment=cancel&order=${encodeURIComponent(order.number)}`,
      return_url: `${siteUrl}/?payment=success&order=${encodeURIComponent(order.number)}`,
      callback_url: `${siteUrl}/api/payments/paydunya/ipn`
    },
    custom_data: {
      order_id: String(order.id),
      order_number: order.number
    }
  };

  const res = await fetch(`${cfg.baseUrl}/checkout-invoice/create`, {
    method: 'POST',
    headers: buildHeaders(cfg),
    body: JSON.stringify(payload)
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.response_code !== '00' || !data.response_text || !data.token) {
    throw new Error(
      `Erreur PayDunya (${data.response_code || res.status}) : ${data.response_text || data.description || 'Impossible de créer la facture Wave.'}`
    );
  }

  return {
    token: data.token,
    checkout_url: data.response_text,
    mode: cfg.mode
  };
}

export async function confirmPaydunyaInvoice(invoiceToken, settings) {
  const cfg = getPaydunyaConfig(settings);
  if (!cfg.configured) {
    throw new Error('PayDunya non configuré.');
  }
  if (cfg.mode === 'mock') {
    return { ok: true, data: { response_code: '00', status: 'completed' } };
  }
  const res = await fetch(
    `${cfg.baseUrl}/checkout-invoice/confirm/${encodeURIComponent(invoiceToken)}`,
    {
      method: 'GET',
      headers: buildHeaders(cfg)
    }
  );
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok && data.response_code === '00', data };
}

export function verifyPaydunyaIpnHash(receivedHash, invoiceToken, masterKey) {
  if (!receivedHash || !masterKey) return false;
  const rec = Buffer.from(String(receivedHash).trim().toLowerCase(), 'utf8');

  const candidates = [
    crypto.createHash('sha512').update(masterKey).digest('hex'),
    invoiceToken ? crypto.createHash('sha512').update(masterKey + invoiceToken).digest('hex') : ''
  ].filter(Boolean);

  for (const hex of candidates) {
    const exp = Buffer.from(hex, 'utf8');
    if (rec.length === exp.length && crypto.timingSafeEqual(rec, exp)) {
      return true;
    }
  }
  return false;
}
