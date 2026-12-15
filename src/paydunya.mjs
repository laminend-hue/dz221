import crypto from 'node:crypto';

export function normalizeWavePhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('00221') && digits.length >= 14) return digits.slice(5);
  if (digits.startsWith('221') && digits.length >= 12) return digits.slice(3);
  return digits;
}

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
  const autoWithdraw = settings.paydunya_auto_withdraw !== false;
  const withdrawPhone = normalizeWavePhone(
    process.env.PAYDUNYA_WITHDRAW_PHONE || settings.paydunya_withdraw_phone || ''
  );

  const baseUrl =
    mode === 'live'
      ? 'https://app.paydunya.com/api/v1'
      : 'https://app.paydunya.com/sandbox-api/v1';

  const disburseBaseUrl =
    mode === 'live'
      ? 'https://app.paydunya.com/api/v2'
      : 'https://app.paydunya.com/sandbox-api/v2';

  return {
    mode,
    baseUrl,
    disburseBaseUrl,
    masterKey,
    privateKey,
    token,
    publicBaseUrl,
    autoWithdraw,
    withdrawPhone,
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
      mode: 'mock',
      softpay: true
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

  let checkoutUrl = data.response_text;
  let softpayUsed = false;

  // Débit Wave direct via PayDunya SoftPay (si disponible sur le compte marchand)
  const wavePhone = normalizeWavePhone(order.customer_phone);
  if (wavePhone.length >= 8) {
    try {
      const softRes = await fetch(`${cfg.baseUrl}/softpay/wave-senegal`, {
        method: 'POST',
        headers: buildHeaders(cfg),
        body: JSON.stringify({
          wave_senegal_fullName: order.customer_name || 'Client',
          wave_senegal_email: order.customer_email || settings.email || 'client@dripzone221.sn',
          wave_senegal_phone: wavePhone,
          wave_senegal_payment_token: data.token
        })
      });
      const softData = await softRes.json().catch(() => ({}));
      if (softRes.ok && softData.success && softData.url) {
        checkoutUrl = softData.url;
        softpayUsed = true;
      }
    } catch {
      // Fallback transparent sur l'URL checkout PayDunya
    }
  }

  return {
    token: data.token,
    checkout_url: checkoutUrl,
    mode: cfg.mode,
    softpay: softpayUsed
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

export async function disbursePaydunyaToWave(order, settings, fallbackOrigin = 'http://127.0.0.1:3000') {
  const cfg = getPaydunyaConfig(settings);
  if (!cfg.configured) {
    throw new Error('PayDunya non configuré pour le retrait automatique.');
  }
  if (!cfg.withdrawPhone || cfg.withdrawPhone.length < 8) {
    throw new Error('Numéro Wave du propriétaire non configuré dans Admin → Paramètres.');
  }
  const amount = Math.round(Number(order.total) || 0);
  if (amount <= 0) {
    throw new Error('Montant de retrait invalide.');
  }

  if (cfg.mode === 'mock') {
    return {
      ok: true,
      disburse_token: `mock_disb_${order.number}`,
      status: 'success',
      tx_id: `TX-${order.number}`
    };
  }

  const siteUrl = cfg.publicBaseUrl || fallbackOrigin.replace(/\/+$/, '');

  // Étape 1 : Initialiser l'invoice de décaissement (Disburse API v2)
  const gRes = await fetch(`${cfg.disburseBaseUrl}/disburse/get-invoice`, {
    method: 'POST',
    headers: buildHeaders(cfg),
    body: JSON.stringify({
      account_alias: cfg.withdrawPhone,
      amount,
      withdraw_mode: 'wave-senegal',
      callback_url: `${siteUrl}/api/payments/paydunya/disburse-ipn`
    })
  });
  const gData = await gRes.json().catch(() => ({}));
  const disbToken = gData.disburse_token || gData.token || '';
  if (!gRes.ok || gData.response_code !== '00' || !disbToken) {
    throw new Error(
      `Retrait PayDunya (étape 1) refusé (${gData.response_code || gRes.status}) : ${gData.response_text || gData.description || 'Erreur inconnue'}`
    );
  }

  // Étape 2 : Soumettre et exécuter le transfert vers le compte Wave du propriétaire
  const sRes = await fetch(`${cfg.disburseBaseUrl}/disburse/submit-invoice`, {
    method: 'POST',
    headers: buildHeaders(cfg),
    body: JSON.stringify({
      disburse_token: disbToken,
      disburse_id: order.number
    })
  });
  const sData = await sRes.json().catch(() => ({}));
  if (!sRes.ok || sData.response_code !== '00') {
    throw new Error(
      `Retrait PayDunya (étape 2) refusé (${sData.response_code || sRes.status}) : ${sData.response_text || sData.description || 'Erreur inconnue'}`
    );
  }

  return {
    ok: true,
    disburse_token: disbToken,
    status: sData.status || 'success',
    tx_id: sData.transaction_id || ''
  };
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
