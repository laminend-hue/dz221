import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAppServer } from '../src/server.mjs';
import { saveSettings } from '../src/db.mjs';
import { DEFAULT_ADMIN_EMAIL, DEFAULT_ADMIN_PASSWORD } from '../src/config.mjs';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dz221-e2e-'));
const tmpDb = path.join(tmpDir, 'test.sqlite');

const { server, db } = createAppServer({ dbPath: tmpDb });
saveSettings(db, {
  paydunya_mode: 'mock',
  paydunya_auto_withdraw: true,
  paydunya_withdraw_phone: '+221771112233',
  paydunya_master_key: 'test_master_key',
  paydunya_private_key: 'test_priv_key',
  paydunya_token: 'test_tok'
});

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
  await test('GET /api/storefront retourne le catalogue seedé', async () => {
    const res = await fetch(`${BASE}/api/storefront`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.settings.brand_name, 'DRIP ZONE 221');
    assert.equal(data.settings.email, 'owele60@gmail.com');
    assert.ok(data.products.length >= 6);
    firstProduct = data.products[0];
    firstVariant = firstProduct.colors[0].variants[0];
    assert.ok(firstVariant.stock >= 2);
  });

  let createdOrderId = null;
  const initialStock = firstVariant.stock;
  const idemKey = 'test-idem-key-001';

  await test('POST /api/orders rejette livraison/Orange Money/virement + déduit stock atomiquement via PayDunya Wave + IPN SHA-512 + Idempotency-Key', async () => {
    for (const badPm of ['Paiement à la livraison', 'Orange Money', 'Virement bancaire']) {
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

    const payload = {
      customer_name: 'Fatou Sall',
      customer_email: 'fatou.sall@example.com',
      customer_phone: '+221771234567',
      delivery_zone: 'Almadies / Ngor / Mamelles',
      address: 'Route des Almadies, Dakar',
      payment_method: 'Wave (via PayDunya)',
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
    assert.ok(d1.payment_url && d1.payment_url.includes('payment=success'));
    assert.ok(d1.payment_token);
    createdOrderId = d1.order.id;

    // Vérifier déduction stock
    const pRes = await fetch(`${BASE}/api/products/${firstProduct.id}`);
    const pData = await pRes.json();
    const updatedVar = pData.product.colors[0].variants.find((v) => v.id === firstVariant.id);
    assert.equal(updatedVar.stock, initialStock - 2);

    // Faux hash IPN -> 401
    const badIpn = await fetch(`${BASE}/api/payments/paydunya/ipn`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ invoice_token: d1.payment_token, hash: 'deadbeef' })
    });
    assert.equal(badIpn.status, 401);

    // Vrai hash IPN SHA-512 -> marque commande Payée & Confirmée
    const validHash = crypto
      .createHash('sha512')
      .update('test_master_key' + d1.payment_token)
      .digest('hex');
    const okIpn = await fetch(`${BASE}/api/payments/paydunya/ipn`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        invoice_token: d1.payment_token,
        hash: validHash,
        data: { custom_data: { order_number: d1.order.number } }
      })
    });
    assert.equal(okIpn.status, 200);
    const ipnJson = await okIpn.json();
    assert.equal(ipnJson.status, 'completed');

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

    // Vérifier que l'IPN PayDunya a bien marqué la commande Payée et déclenché le retrait Wave auto
    const detailRes = await fetch(`${BASE}/api/admin/orders/${createdOrderId}`, {
      headers: { Cookie: sessionCookie }
    });
    assert.equal(detailRes.status, 200);
    const { order } = await detailRes.json();
    assert.equal(order.payment_status, 'Payée');
    assert.equal(order.status, 'Confirmée');
    assert.equal(order.disburse_status, 'Effectué');
    assert.ok(order.disburse_token.startsWith('mock_disb_'));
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

  console.log(`\nTous les tests E2E ont réussi (${passed}/${passed}) ✓\n`);
} finally {
  server.close();
  try { db.close(); } catch { /* ignore */ }
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
