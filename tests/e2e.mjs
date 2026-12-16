import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAppServer } from '../src/server.mjs';
import { saveSettings } from '../src/db.mjs';
import { computeDexpayWebhookSignature, getDexpayConfig } from '../src/dexpay.mjs';
import { DEFAULT_ADMIN_EMAIL, DEFAULT_ADMIN_PASSWORD } from '../src/config.mjs';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dz221-e2e-'));
const tmpDb = path.join(tmpDir, 'test.sqlite');
const mockSessions = {};
const MOCK_SECRET = 'sk_test_mock_secret_key_123';

const { server, db } = createAppServer({
  dbPath: tmpDb,
  dexpayConfig: {
    env: 'mock',
    apiKey: 'pk_test_mock_api_key_123',
    apiSecret: MOCK_SECRET,
    publicBaseUrl: '',
    mockSessions
  }
});

saveSettings(db, { auto_payout: true, owner_wave_phone: '+221771112233', owner_wave_name: 'Owele' });
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const BASE = `http://127.0.0.1:${port}`;

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}`);
    console.error(err);
    process.exitCode = 1;
    throw err;
  }
}

try {
  console.log('\nDRIP ZONE 221 — Suite E2E (base temporaire jetable)\n');

  await test('GET /api/health & en-têtes de sécurité', async () => {
    const res = await fetch(`${BASE}/api/health`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.ok((res.headers.get('content-security-policy') || '').includes("frame-ancestors 'none'"));
    const body = await res.json();
    assert.equal(body.ok, true);
  });

  await test('Streaming vidéo intro HTTP 206 Partial Content', async () => {
    const res = await fetch(`${BASE}/media/intro.mp4`, { headers: { Range: 'bytes=0-1023' } });
    assert.equal(res.status, 206);
    assert.equal(res.headers.get('content-type'), 'video/mp4');
    assert.ok((res.headers.get('content-range') || '').startsWith('bytes 0-1023/'));
    const buf = Buffer.from(await res.arrayBuffer());
    assert.equal(buf.length, 1024);
  });

  let firstProduct = null;
  let firstVariant = null;
  await test('GET /api/storefront & route /payment/return (aucune clé secrète exposée)', async () => {
    const returnPage = await fetch(`${BASE}/payment/return?status=cancelled&ref=DZ221-TEST`);
    assert.equal(returnPage.status, 200);
    assert.ok((returnPage.headers.get('content-type') || '').includes('text/html'));

    const res = await fetch(`${BASE}/api/storefront`);
    assert.equal(res.status, 200);
    const raw = await res.text();
    assert.ok(!raw.includes('sk_test_'));
    assert.ok(!raw.includes('pk_test_'));
    const data = JSON.parse(raw);
    assert.equal(data.settings.brand_name, 'DRIP ZONE 221');
    assert.equal(data.settings.email, 'owele60@gmail.com');
    assert.equal(data.settings.dexpay_configured, true);
    assert.equal(data.settings.dexpay_mode, 'mock');
    assert.ok(data.products.length >= 6);
    firstProduct = data.products[0];
    firstVariant = firstProduct.colors[0].variants[0];
    assert.ok(firstVariant.stock >= 2);
  });

  let createdOrderId = null;
  const initialStock = firstVariant.stock;
  const idemKey = 'test-idem-key-001';

  await test('DexPay Checkout : création, états cancelled/pending/failed, reprise, HMAC-SHA256 webhook, contrôle montant/devise, payout Wave & Idempotency-Key', async () => {
    for (const badPm of ['Paiement à la livraison', 'Virement bancaire']) {
      const rejected = await fetch(`${BASE}/api/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: BASE },
        body: JSON.stringify({
          customer_name: 'Fatou Sall',
          customer_email: 'fatou.sall@example.com',
          customer_phone: '+221771234567',
          delivery_zone: 'Almadies / Ngor / Mamelles',
          address: 'Route des Almadies, Dakar',
          payment_method: badPm,
          items: [{ variant_id: firstVariant.id, quantity: 1 }]
        })
      });
      assert.equal(rejected.status, 400);
    }

    // Garde PCI-DSS : tout envoi direct de PAN / CVV au serveur marchand doit être bloqué en 400
    const rawCardRejected = await fetch(`${BASE}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE },
      body: JSON.stringify({
        customer_name: 'Fatou Sall',
        customer_email: 'fatou.sall@example.com',
        customer_phone: '+221771234567',
        delivery_zone: 'Almadies / Ngor / Mamelles',
        address: 'Route des Almadies, Dakar',
        payment_method: 'Carte bancaire',
        card_number: '4111222233334444',
        cvv: '123',
        items: [{ variant_id: firstVariant.id, quantity: 1 }]
      })
    });
    assert.equal(rawCardRejected.status, 400);

    const payload = {
      customer_name: 'Fatou Sall',
      customer_email: 'fatou.sall@example.com',
      customer_phone: '+221771234567',
      wave_phone: '771234567',
      delivery_zone: 'Almadies / Ngor / Mamelles',
      address: 'Route des Almadies, Dakar',
      payment_method: 'Wave',
      items: [{ variant_id: firstVariant.id, quantity: 2 }]
    };

    const res1 = await fetch(`${BASE}/api/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': idemKey,
        Origin: BASE
      },
      body: JSON.stringify(payload)
    });
    assert.equal(res1.status, 201);
    const d1 = await res1.json();
    assert.equal(d1.replayed, false);
    assert.ok(d1.order.number.startsWith('DZ221-'));
    assert.ok(d1.payment_url && d1.payment_url.startsWith('https://checkout.dexpay.africa/'));
    assert.ok(d1.reference && d1.reference.startsWith(d1.order.number));
    createdOrderId = d1.order.id;

    // Vérifier déduction stock atomique
    const pRes = await fetch(`${BASE}/api/products/${firstProduct.id}`);
    const pData = await pRes.json();
    const updatedVar = pData.product.colors[0].variants.find((v) => v.id === firstVariant.id);
    assert.equal(updatedVar.stock, initialStock - 2);

    // 1) Retour client annulé (cancelled) -> pay_status = Annulée, relance possible
    const cancelCheck = await (
      await fetch(`${BASE}/api/payments/dexpay/verify?order=${encodeURIComponent(d1.order.number)}&ref=${encodeURIComponent(d1.reference)}&status=cancelled`)
    ).json();
    assert.equal(cancelCheck.paid, false);
    assert.equal(cancelCheck.outcome, 'cancelled');
    assert.equal(cancelCheck.payment_status, 'Annulée');
    assert.equal(cancelCheck.can_retry, true);

    // 2) Relance via POST /api/payments/dexpay/create
    const retryRes = await fetch(`${BASE}/api/payments/dexpay/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE },
      body: JSON.stringify({ order_number: d1.order.number, reference: d1.reference })
    });
    assert.equal(retryRes.status, 200);
    const retryData = await retryRes.json();
    assert.ok(retryData.payment_url.startsWith('https://checkout.dexpay.africa/'));
    assert.ok(retryData.reference && retryData.reference !== d1.reference);
    assert.equal(retryData.customer_email, undefined);

    // 3) Statut PENDING vérifié côté serveur
    mockSessions[retryData.reference] = {
      transactionId: 'dex_tx_88000',
      reference: retryData.reference,
      status: 'PENDING',
      amount: d1.order.total,
      currency: 'XOF'
    };
    const pendingCheck = await (
      await fetch(`${BASE}/api/payments/dexpay/verify?order=${encodeURIComponent(d1.order.number)}&ref=${encodeURIComponent(retryData.reference)}`)
    ).json();
    assert.equal(pendingCheck.paid, false);
    assert.equal(pendingCheck.outcome, 'pending');
    assert.equal(pendingCheck.payment_status, 'En attente');

    // 4) Statut FAILED vérifié côté serveur
    mockSessions[retryData.reference] = {
      transactionId: 'dex_tx_88001',
      reference: retryData.reference,
      status: 'FAILED',
      amount: d1.order.total,
      currency: 'XOF'
    };
    const failedCheck = await (
      await fetch(`${BASE}/api/payments/dexpay/verify?order=${encodeURIComponent(d1.order.number)}&ref=${encodeURIComponent(retryData.reference)}`)
    ).json();
    assert.equal(failedCheck.paid, false);
    assert.equal(failedCheck.outcome, 'failed');
    assert.equal(failedCheck.payment_status, 'Échouée');
    assert.equal(failedCheck.can_retry, true);

    // 5) Webhook avec mauvaise signature HMAC-SHA256 -> 401
    const badWhBody = JSON.stringify({
      event: 'checkout.completed',
      reference: retryData.reference,
      transaction_id: 'dex_tx_88003'
    });
    const badWh = await fetch(`${BASE}/api/payments/dexpay/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-webhook-signature': 'deadbeef' },
      body: badWhBody
    });
    assert.equal(badWh.status, 401);

    // 6) Webhook signé mais montant inférieur au total commande -> refusé par le contrôle serveur
    mockSessions[retryData.reference] = {
      transactionId: 'dex_tx_88002',
      reference: retryData.reference,
      status: 'COMPLETED',
      amount: d1.order.total - 500,
      currency: 'XOF'
    };
    const underpaidBody = JSON.stringify({
      event: 'checkout.completed',
      reference: retryData.reference,
      transaction_id: 'dex_tx_88002'
    });
    const underpaidWh = await (
      await fetch(`${BASE}/api/payments/dexpay/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-webhook-signature': computeDexpayWebhookSignature(underpaidBody, MOCK_SECRET)
        },
        body: underpaidBody
      })
    ).json();
    assert.equal(underpaidWh.paid, false);
    assert.equal(underpaidWh.reason, 'AMOUNT_OR_CURRENCY_MISMATCH');

    // 7) Webhook signé HMAC-SHA256 + devise XOF + montant exact -> marqué Payée & Confirmée + Payout Wave auto
    mockSessions[retryData.reference] = {
      transactionId: 'dex_tx_88003',
      reference: retryData.reference,
      status: 'COMPLETED',
      amount: d1.order.total,
      currency: 'XOF',
      operator: 'wave'
    };
    const validBody = JSON.stringify({
      event: 'checkout.completed',
      reference: retryData.reference,
      transaction_id: 'dex_tx_88003',
      metadata: { order_number: d1.order.number }
    });
    const validWh = await fetch(`${BASE}/api/payments/dexpay/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-webhook-signature': `sha256=${computeDexpayWebhookSignature(validBody, MOCK_SECRET)}`
      },
      body: validBody
    });
    assert.equal(validWh.status, 200);
    const whJson = await validWh.json();
    assert.equal(whJson.ok, true);
    assert.equal(whJson.paid, true);
    assert.equal(whJson.outcome, 'successful');

    // Replay Idempotency-Key : pas de fuite PII (nom/email/tél/adresse absents)
    const res2 = await fetch(`${BASE}/api/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': idemKey,
        Origin: BASE
      },
      body: JSON.stringify(payload)
    });
    assert.equal(res2.status, 200);
    const d2 = await res2.json();
    assert.equal(d2.replayed, true);
    assert.equal(d2.order.number, d1.order.number);
    assert.equal(d2.order.customer_email, undefined);
    assert.equal(d2.order.customer_phone, undefined);
    assert.equal(d2.order.address, undefined);
  });

  await test('POST /api/messages + honeypot anti-spam', async () => {
    const res = await fetch(`${BASE}/api/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE },
      body: JSON.stringify({
        name: 'Ibrahima Fall',
        email: 'ibrahima@example.com',
        subject: 'Taille Hoodie',
        body: 'Bonjour, est-ce que la taille L taille grand ?'
      })
    });
    assert.equal(res.status, 201);

    // Honeypot rempli -> ignoré silencieusement (id: 0)
    const spam = await fetch(`${BASE}/api/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE },
      body: JSON.stringify({
        name: 'Bot',
        email: 'bot@spam.test',
        body: 'spam',
        website: 'http://spam.invalid'
      })
    });
    assert.equal(spam.status, 201);
    const spamBody = await spam.json();
    assert.equal(spamBody.id, 0);
  });

  let sessionCookie = '';
  let csrfToken = '';

  await test('Connexion Admin + protection CSRF stricte', async () => {
    const loginRes = await fetch(`${BASE}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE },
      body: JSON.stringify({ email: DEFAULT_ADMIN_EMAIL, password: DEFAULT_ADMIN_PASSWORD })
    });
    assert.equal(loginRes.status, 200);
    const setCookie = loginRes.headers.get('set-cookie') || '';
    assert.ok(setCookie.includes('HttpOnly'));
    assert.ok(setCookie.includes('SameSite=Strict'));
    sessionCookie = setCookie.split(';')[0];
    const loginData = await loginRes.json();
    csrfToken = loginData.csrf_token;
    assert.ok(csrfToken.length >= 32);

    // Mutation sans X-CSRF-Token doit échouer en 403
    const badCsrf = await fetch(`${BASE}/api/admin/orders/${createdOrderId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: sessionCookie, Origin: BASE },
      body: JSON.stringify({ status: 'Confirmée' })
    });
    assert.equal(badCsrf.status, 403);

    // Vérifier que le webhook DexPay a bien marqué la commande Payée & Confirmée + versement Wave sans exposer de secrets
    const detailRes = await fetch(`${BASE}/api/admin/orders/${createdOrderId}`, {
      headers: { Cookie: sessionCookie }
    });
    assert.equal(detailRes.status, 200);
    const { order } = await detailRes.json();
    assert.equal(order.payment_status, 'Payée');
    assert.equal(order.status, 'Confirmée');
    assert.equal(order.payment_provider, 'dexpay');
    assert.equal(order.payment_tx_id, 'dex_tx_88003');
    assert.equal(order.payout_status, 'Envoyé');

    const admSettingsRes = await fetch(`${BASE}/api/admin/settings`, {
      headers: { Cookie: sessionCookie }
    });
    assert.equal(admSettingsRes.status, 200);
    const admSettingsRaw = await admSettingsRes.text();
    assert.ok(!admSettingsRaw.includes('sk_test_'));
    const admSettingsJson = JSON.parse(admSettingsRaw);
    assert.equal(admSettingsJson.dexpay.env, 'mock');
    assert.equal(admSettingsJson.dexpay.configured, true);
  });

  await test('Transitions statut commande : restitution stock sur Annulée puis re-déduction à la réouverture', async () => {
    // Annuler -> restitue +2
    const cancelRes = await fetch(`${BASE}/api/admin/orders/${createdOrderId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: sessionCookie,
        'X-CSRF-Token': csrfToken,
        Origin: BASE
      },
      body: JSON.stringify({ status: 'Annulée' })
    });
    assert.equal(cancelRes.status, 200);

    let pData = await (await fetch(`${BASE}/api/products/${firstProduct.id}`)).json();
    assert.equal(pData.product.colors[0].variants.find((v) => v.id === firstVariant.id).stock, initialStock);

    // Rouvrir en Confirmée -> re-déduit -2
    const reopenRes = await fetch(`${BASE}/api/admin/orders/${createdOrderId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: sessionCookie,
        'X-CSRF-Token': csrfToken,
        Origin: BASE
      },
      body: JSON.stringify({ status: 'Confirmée' })
    });
    assert.equal(reopenRes.status, 200);

    pData = await (await fetch(`${BASE}/api/products/${firstProduct.id}`)).json();
    assert.equal(pData.product.colors[0].variants.find((v) => v.id === firstVariant.id).stock, initialStock - 2);
  });

  await test('Upload image vérifié par signature binaire + CSP sandbox sur /uploads/*', async () => {
    // Faux fichier texte rejeté
    const badRes = await fetch(`${BASE}/api/admin/uploads`, {
      method: 'POST',
      headers: {
        'Content-Type': 'image/png',
        Cookie: sessionCookie,
        'X-CSRF-Token': csrfToken,
        Origin: BASE
      },
      body: Buffer.from('<script>alert(1)</script>')
    });
    assert.equal(badRes.status, 400);

    // Vrai header PNG minimal accepté
    const validPng = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52
    ]);
    const okRes = await fetch(`${BASE}/api/admin/uploads`, {
      method: 'POST',
      headers: {
        'Content-Type': 'image/png',
        Cookie: sessionCookie,
        'X-CSRF-Token': csrfToken,
        Origin: BASE
      },
      body: validPng
    });
    assert.equal(okRes.status, 201);
    const { url } = await okRes.json();

    const getUpload = await fetch(`${BASE}${url}`);
    assert.equal(getUpload.status, 200);
    assert.ok((getUpload.headers.get('content-security-policy') || '').includes('sandbox'));
  });

  await test('Suppression client bloqué si commandes existantes + Dashboard & Audit Log', async () => {
    const custs = await (
      await fetch(`${BASE}/api/admin/customers`, { headers: { Cookie: sessionCookie } })
    ).json();
    assert.ok(custs.customers.length >= 1);
    const delCust = await fetch(`${BASE}/api/admin/customers/${custs.customers[0].id}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json', Cookie: sessionCookie, 'X-CSRF-Token': csrfToken, Origin: BASE },
      body: '{}'
    });
    assert.equal(delCust.status, 409);

    const dash = await (await fetch(`${BASE}/api/admin/dashboard`, { headers: { Cookie: sessionCookie } })).json();
    assert.equal(dash.kpis.total_orders, 1);

    const audit = await (await fetch(`${BASE}/api/admin/audit`, { headers: { Cookie: sessionCookie } })).json();
    assert.ok(audit.logs.length >= 3);
  });

  await test('Commandes Mobile Money (Orange Money / numéro débité) & Carte Bancaire (titulaire + 3DS)', async () => {
    const omRes = await fetch(`${BASE}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE },
      body: JSON.stringify({
        customer_name: 'Cheikh Ndiaye',
        customer_email: 'cheikh@example.com',
        customer_phone: '+221771110000',
        debit_phone: '+221778889900',
        delivery_zone: 'Plateau / Centre-ville',
        address: 'Avenue Pompidou, Dakar',
        payment_method: 'Orange Money',
        items: [{ variant_id: firstVariant.id, quantity: 1 }]
      })
    });
    assert.equal(omRes.status, 201);
    const omData = await omRes.json();
    assert.equal(omData.order.payment_method, 'Orange Money');
    assert.equal(omData.order.debit_phone, '+221778889900');
    assert.equal(omData.payment_channel, 'mobile_money');
    assert.ok(omData.payment_url.includes('method=orange'));

    const cardRes = await fetch(`${BASE}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE },
      body: JSON.stringify({
        customer_name: 'Awa Diop',
        customer_email: 'awa.diop@example.com',
        customer_phone: '+221775554433',
        debit_phone: '+221775554433',
        card_holder: 'AWA DIOP',
        delivery_zone: 'Almadies / Ngor / Mamelles',
        address: 'Ngor Virage, Dakar',
        payment_method: 'Carte bancaire',
        items: [{ variant_id: firstVariant.id, quantity: 1 }]
      })
    });
    assert.equal(cardRes.status, 201);
    const cardData = await cardRes.json();
    assert.equal(cardData.order.payment_method, 'Carte bancaire');
    assert.equal(cardData.order.card_holder, 'AWA DIOP');
    assert.equal(cardData.payment_channel, 'card');
    assert.ok(cardData.payment_url.includes('method=card'));
  });

  await test('Garde sécurité DexPay : mode SANDBOX par défaut & blocage mismatch SANDBOX/LIVE', async () => {
    const defCfg = getDexpayConfig({ env: '', apiKey: '', apiSecret: '' });
    assert.equal(defCfg.env, 'sandbox');
    assert.equal(defCfg.configured, false);

    const badSandboxWithLiveKey = getDexpayConfig({ env: 'sandbox', apiKey: 'pk_live_123', apiSecret: 'sk_live_123' });
    assert.equal(badSandboxWithLiveKey.keyMismatch, true);
    assert.equal(badSandboxWithLiveKey.configured, false);

    const badLiveWithTestKey = getDexpayConfig({ env: 'live', apiKey: 'pk_test_123', apiSecret: 'sk_test_123' });
    assert.equal(badLiveWithTestKey.keyMismatch, true);
    assert.equal(badLiveWithTestKey.configured, false);

    const goodSandbox = getDexpayConfig({ env: 'sandbox', apiKey: 'pk_test_ok123', apiSecret: 'sk_test_ok123' });
    assert.equal(goodSandbox.keyMismatch, false);
    assert.equal(goodSandbox.configured, true);
  });

  console.log(`\nTous les tests E2E ont réussi (${passed}/${passed}) ✓\n`);
} finally {
  server.close();
  try { db.close(); } catch { /* ignore */ }
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
