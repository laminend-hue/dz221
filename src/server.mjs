import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {
  ADMIN_ROLES,
  HOST,
  MAX_JSON_BYTES,
  MAX_UPLOAD_BYTES,
  ORDER_STATUSES,
  PORT,
  PUBLIC_DIR,
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
  UPLOADS_DIR
} from './config.mjs';
import {
  claimOrderForDisburse,
  createOrderAtomic,
  createProduct,
  deleteOrderAdmin,
  deleteProduct,
  duplicateProduct,
  finalizeOrderDisburse,
  getDashboardData,
  getDb,
  getOrderDetails,
  getProductById,
  getSettings,
  listProducts,
  markOrderPaidByPaydunya,
  recordAudit,
  saveSettings,
  setOrderPaymentToken,
  updateOrderAdmin,
  updateProduct
} from './db.mjs';
import {
  confirmPaydunyaInvoice,
  createPaydunyaInvoice,
  disbursePaydunyaToWave,
  getPaydunyaConfig,
  verifyPaydunyaIpnHash
} from './paydunya.mjs';
import {
  applySecurityHeaders,
  buildSessionCookie,
  clearSessionCookie,
  detectImageFormat,
  generateToken,
  getClientIp,
  hashPassword,
  isSafeUrl,
  isValidEmail,
  parseCookies,
  RateLimiter,
  sanitizeText,
  sha256,
  verifyCsrf,
  verifyPassword
} from './security.mjs';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.woff2': 'font/woff2'
};

const loginLimiter = new RateLimiter({ windowMs: 15 * 60_000, maxHits: 15, maxKeys: 2000 });
const publicMutationLimiter = new RateLimiter({ windowMs: 60_000, maxHits: 30, maxKeys: 5000 });
const analyticsLimiter = new RateLimiter({ windowMs: 60_000, maxHits: 120, maxKeys: 5000 });

const ROLE_WEIGHT = { owner: 4, admin: 3, manager: 2, fulfillment: 1 };

function hasRole(admin, minRole) {
  return (ROLE_WEIGHT[admin?.role] || 0) >= (ROLE_WEIGHT[minRole] || 99);
}

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(body);
}

async function readBodyBuffer(req, maxBytes) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      const err = new Error('Corps de requête trop volumineux.');
      err.status = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody(req) {
  const buf = await readBodyBuffer(req, MAX_JSON_BYTES);
  if (!buf.length) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    const err = new Error('JSON invalide.');
    err.status = 400;
    throw err;
  }
}

function getSession(db, req) {
  const cookies = parseCookies(req.headers.cookie);
  const rawToken = cookies[SESSION_COOKIE_NAME];
  if (!rawToken) return null;
  const hash = sha256(rawToken);
  const row = db
    .prepare(
      `SELECT s.token_hash, s.csrf_token, s.expires_at,
              a.id AS admin_id, a.email, a.name, a.role, a.active
       FROM sessions s
       JOIN admins a ON a.id = s.admin_id
       WHERE s.token_hash = ?`
    )
    .get(hash);
  if (!row) return null;
  if (!row.active || row.expires_at < Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hash);
    return null;
  }
  return row;
}

function serveStaticFile(req, res, rootDir, relPath, { isUpload = false } = {}) {
  const safeRel = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.resolve(rootDir, safeRel);
  if (!fullPath.startsWith(path.resolve(rootDir))) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Accès interdit');
    return;
  }
  if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Ressource introuvable');
    return;
  }

  applySecurityHeaders(res, { isUpload });
  const ext = path.extname(fullPath).toLowerCase();
  const mime = MIME_TYPES[ext] || 'application/octet-stream';
  const stat = fs.statSync(fullPath);
  const fileSize = stat.size;

  // Streaming vidéo HTTP 206 Partial Content
  const range = req.headers.range;
  if (range && (ext === '.mp4' || ext === '.webm')) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!match) {
      res.writeHead(416, { 'Content-Range': `bytes */${fileSize}` });
      res.end();
      return;
    }
    const start = match[1] ? Number(match[1]) : 0;
    const end = match[2] ? Math.min(Number(match[2]), fileSize - 1) : Math.min(start + 1024 * 1024 - 1, fileSize - 1);
    if (start >= fileSize || start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${fileSize}` });
      res.end();
      return;
    }
    const chunkSize = end - start + 1;
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${fileSize}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': chunkSize,
      'Content-Type': mime,
      'Cache-Control': 'public, max-age=86400'
    });
    fs.createReadStream(fullPath, { start, end }).pipe(res);
    return;
  }

  const headers = {
    'Content-Type': mime,
    'Content-Length': fileSize,
    'Accept-Ranges': 'bytes'
  };
  if (!isUpload) {
    headers['Cache-Control'] = ext === '.html' ? 'no-cache' : 'public, max-age=3600';
  }
  res.writeHead(200, headers);
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  fs.createReadStream(fullPath).pipe(res);
}

async function triggerAutoDisburseIfEligible(db, orderId, req, { force = false, actorEmail = 'paydunya-disburse' } = {}) {
  const settings = getSettings(db);
  const cfg = getPaydunyaConfig(settings);
  if (!force && !cfg.autoWithdraw) return { skipped: true, reason: 'Retrait auto désactivé' };
  if (!cfg.configured || !cfg.withdrawPhone) {
    return { skipped: true, reason: 'Numéro Wave ou clés PayDunya non configurés' };
  }
  const claimed = claimOrderForDisburse(db, orderId);
  if (!claimed) return { skipped: true, already: true };

  const proto = req?.headers?.['x-forwarded-proto'] || 'http';
  const fallbackOrigin = `${proto}://${req?.headers?.host || '127.0.0.1:3000'}`;
  try {
    const resDisb = await disbursePaydunyaToWave(claimed, settings, fallbackOrigin);
    finalizeOrderDisburse(db, claimed.id, { ok: true, token: resDisb.disburse_token, actorEmail });
    return { ok: true, disburse_token: resDisb.disburse_token };
  } catch (err) {
    finalizeOrderDisburse(db, claimed.id, { ok: false, error: err.message, actorEmail });
    return { ok: false, error: err.message };
  }
}

export function createAppServer({ dbPath } = {}) {
  const db = getDb(dbPath);
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });

  const server = http.createServer(async (req, res) => {
    try {
      applySecurityHeaders(res);
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const pathname = decodeURIComponent(url.pathname);
      const method = req.method || 'GET';

      // --- ROUTES DE PAGES ---
      if (method === 'GET' || method === 'HEAD') {
        if (pathname === '/' || pathname === '/index.html') {
          return serveStaticFile(req, res, PUBLIC_DIR, 'index.html');
        }
        if (pathname === '/admin/login' || pathname === '/admin/login/') {
          return serveStaticFile(req, res, PUBLIC_DIR, 'admin-login.html');
        }
        if (pathname === '/admin' || pathname === '/admin/') {
          const sess = getSession(db, req);
          if (!sess) {
            res.writeHead(302, { Location: '/admin/login' });
            res.end();
            return;
          }
          return serveStaticFile(req, res, PUBLIC_DIR, 'admin.html');
        }
        if (pathname.startsWith('/uploads/')) {
          const rel = pathname.slice('/uploads/'.length);
          return serveStaticFile(req, res, UPLOADS_DIR, rel, { isUpload: true });
        }
        if (!pathname.startsWith('/api/')) {
          const rel = pathname.replace(/^\/+/, '');
          if (rel && fs.existsSync(path.resolve(PUBLIC_DIR, rel))) {
            return serveStaticFile(req, res, PUBLIC_DIR, rel);
          }
        }
      }

      // --- API PUBLIQUE ---
      if (pathname === '/api/health' && method === 'GET') {
        const dbCheck = db.prepare('SELECT 1 AS ok').get();
        return sendJson(res, 200, { ok: Boolean(dbCheck?.ok), service: 'drip-zone-221', time: new Date().toISOString() });
      }

      if (pathname === '/api/storefront' && method === 'GET') {
        const category = url.searchParams.get('category') || '';
        const products = listProducts(db, { activeOnly: true, category });
        const settings = getSettings(db);
        // Ne jamais exposer les clés privées SMTP ou PayDunya côté boutique publique
        const publicSettings = { ...settings };
        delete publicSettings.smtp_host;
        delete publicSettings.smtp_port;
        delete publicSettings.smtp_user;
        delete publicSettings.smtp_secure;
        delete publicSettings.smtp_enabled;
        delete publicSettings.paydunya_master_key;
        delete publicSettings.paydunya_private_key;
        delete publicSettings.paydunya_token;
        delete publicSettings.paydunya_withdraw_phone;
        delete publicSettings.paydunya_auto_withdraw;
        const pdCfg = getPaydunyaConfig(settings);
        publicSettings.paydunya_configured = pdCfg.configured;
        publicSettings.paydunya_mode = pdCfg.mode;
        return sendJson(res, 200, {
          settings: publicSettings,
          categories: ['Tout', 'Vêtements', 'Sneakers', 'Accessoires'],
          products
        });
      }

      const prodMatch = /^\/api\/products\/(\d+)$/.exec(pathname);
      if (prodMatch && method === 'GET') {
        const product = getProductById(db, Number(prodMatch[1]));
        if (!product || !product.active) {
          return sendJson(res, 404, { error: 'Pièce introuvable.' });
        }
        const all = listProducts(db, { activeOnly: true }).filter((p) => p.id !== product.id);
        const sameCat = all.filter((p) => p.category === product.category);
        const others = all.filter((p) => p.category !== product.category);
        const related = [...sameCat, ...others].slice(0, 4);
        return sendJson(res, 200, { product, related });
      }

      if (pathname === '/api/orders' && method === 'POST') {
        const rl = publicMutationLimiter.check(`order:${getClientIp(req)}`);
        if (!rl.allowed) return sendJson(res, 429, { error: 'Trop de requêtes. Veuillez patienter.' });
        const csrf = verifyCsrf(req, null, { requireJson: true });
        if (!csrf.ok) return sendJson(res, 403, { error: csrf.reason });
        const body = await readJsonBody(req);
        const idemKey = sanitizeText(req.headers['idempotency-key'] || body.idempotency_key || '', 120);
        const rawPm = sanitizeText(body.payment_method || 'Wave (via PayDunya)', 100);
        if (rawPm !== 'Wave (via PayDunya)') {
          return sendJson(res, 400, {
            error: 'Seul le paiement Wave (via PayDunya) est accepté.'
          });
        }
        const isPaydunyaWave = true;
        const settings = getSettings(db);
        if (isPaydunyaWave && !getPaydunyaConfig(settings).configured) {
          return sendJson(res, 400, {
            error:
              'Le paiement Wave via PayDunya n’est pas encore activé (clés PayDunya non renseignées dans Admin → Paramètres).'
          });
        }
        try {
          const result = createOrderAtomic(db, body, idemKey || null);
          if (isPaydunyaWave && !result.replayed) {
            try {
              const proto = req.headers['x-forwarded-proto'] || 'http';
              const fallbackOrigin = `${proto}://${req.headers.host || '127.0.0.1:3000'}`;
              const inv = await createPaydunyaInvoice(result.order, settings, fallbackOrigin);
              setOrderPaymentToken(db, result.order.id, 'paydunya_wave', inv.token);
              result.payment_url = inv.checkout_url;
              result.payment_token = inv.token;
              result.payment_mode = inv.mode;
            } catch (pdErr) {
              // Annule proprement la commande + restitue le stock si PayDunya rejette la facture
              try { deleteOrderAdmin(db, result.order.id); } catch { /* ignore */ }
              return sendJson(res, 502, { error: pdErr.message });
            }
          }
          return sendJson(res, result.replayed ? 200 : 201, result);
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }

      // --- WEBHOOK IPN PAYDUNYA (WAVE SÉNÉGAL) ---
      if (pathname === '/api/payments/paydunya/ipn' && method === 'POST') {
        const rawBuf = await readBodyBuffer(req, MAX_JSON_BYTES);
        const rawStr = rawBuf.toString('utf8');
        let receivedHash = '';
        let invoiceToken = '';
        let orderNumber = '';

        const ct = (req.headers['content-type'] || '').toLowerCase();
        if (ct.includes('application/json')) {
          try {
            const j = JSON.parse(rawStr);
            receivedHash = j?.data?.hash || j?.hash || '';
            invoiceToken = j?.data?.invoice?.token || j?.invoice_token || j?.token || '';
            orderNumber = j?.data?.custom_data?.order_number || '';
          } catch { /* ignore */ }
        } else {
          const params = new URLSearchParams(rawStr);
          receivedHash = params.get('data[hash]') || params.get('hash') || '';
          invoiceToken = params.get('data[invoice][token]') || params.get('invoice_token') || params.get('token') || '';
          orderNumber = params.get('data[custom_data][order_number]') || '';
        }

        const settings = getSettings(db);
        const cfg = getPaydunyaConfig(settings);
        if (!cfg.configured || !verifyPaydunyaIpnHash(receivedHash, invoiceToken, cfg.masterKey)) {
          return sendJson(res, 401, { error: 'Signature IPN PayDunya invalide.' });
        }
        if (!invoiceToken) {
          return sendJson(res, 400, { error: 'Token de facture manquant.' });
        }

        const check = await confirmPaydunyaInvoice(invoiceToken, settings);
        if (check.ok && check.data?.status === 'completed') {
          const ordNum = check.data?.custom_data?.order_number || orderNumber;
          const paid = markOrderPaidByPaydunya(db, invoiceToken, ordNum);
          if (paid?.order?.id) {
            await triggerAutoDisburseIfEligible(db, paid.order.id, req);
          }
          return sendJson(res, 200, { ok: true, status: 'completed' });
        }
        return sendJson(res, 200, { ok: true, status: check.data?.status || 'pending' });
      }

      // --- WEBHOOK IPN RETRAIT (DISBURSE PAYDUNYA) ---
      if (pathname === '/api/payments/paydunya/disburse-ipn' && method === 'POST') {
        const rawBuf = await readBodyBuffer(req, MAX_JSON_BYTES);
        const rawStr = rawBuf.toString('utf8');
        let receivedHash = '';
        let disbToken = '';
        let disbStatus = '';

        const ct = (req.headers['content-type'] || '').toLowerCase();
        if (ct.includes('application/json')) {
          try {
            const j = JSON.parse(rawStr);
            receivedHash = j?.hash || j?.data?.hash || '';
            disbToken = j?.disburse_token || j?.token || j?.data?.disburse_token || '';
            disbStatus = String(j?.status || j?.data?.status || '').toLowerCase();
          } catch { /* ignore */ }
        } else {
          const params = new URLSearchParams(rawStr);
          receivedHash = params.get('hash') || params.get('data[hash]') || '';
          disbToken = params.get('disburse_token') || params.get('token') || '';
          disbStatus = String(params.get('status') || '').toLowerCase();
        }

        const settings = getSettings(db);
        const cfg = getPaydunyaConfig(settings);
        if (!cfg.configured || !verifyPaydunyaIpnHash(receivedHash, disbToken, cfg.masterKey)) {
          return sendJson(res, 401, { error: 'Signature IPN Disburse invalide.' });
        }
        if (disbToken) {
          const ord = db.prepare('SELECT id FROM orders WHERE disburse_token = ?').get(disbToken);
          if (ord) {
            if (disbStatus === 'success') {
              finalizeOrderDisburse(db, ord.id, { ok: true, token: disbToken, actorEmail: 'paydunya-disburse-ipn' });
            } else if (disbStatus === 'failed') {
              finalizeOrderDisburse(db, ord.id, {
                ok: false,
                token: disbToken,
                error: 'Échec signalé par IPN PayDunya',
                actorEmail: 'paydunya-disburse-ipn'
              });
            }
          }
        }
        return sendJson(res, 200, { ok: true });
      }

      // --- VÉRIFICATION RETOUR CLIENT PAYDUNYA ---
      if (pathname === '/api/payments/paydunya/verify' && method === 'GET') {
        const orderNum = sanitizeText(url.searchParams.get('order') || '', 60);
        const tokenParam = sanitizeText(url.searchParams.get('token') || '', 120);
        const row = tokenParam
          ? db.prepare('SELECT number, status, payment_status, payment_token, total FROM orders WHERE payment_token = ?').get(tokenParam)
          : orderNum
            ? db.prepare('SELECT number, status, payment_status, payment_token, total FROM orders WHERE number = ?').get(orderNum)
            : null;
        if (!row) return sendJson(res, 404, { error: 'Commande introuvable.' });

        if (row.payment_status !== 'Payée' && row.payment_token) {
          try {
            const settings = getSettings(db);
            const check = await confirmPaydunyaInvoice(row.payment_token, settings);
            if (check.ok && check.data?.status === 'completed') {
              const paid = markOrderPaidByPaydunya(db, row.payment_token, row.number);
              if (paid?.order?.id) {
                await triggerAutoDisburseIfEligible(db, paid.order.id, req);
              }
              return sendJson(res, 200, {
                paid: true,
                order_number: row.number,
                status: 'Confirmée',
                payment_status: 'Payée',
                total: row.total
              });
            }
          } catch { /* ignore */ }
        }
        return sendJson(res, 200, {
          paid: row.payment_status === 'Payée',
          order_number: row.number,
          status: row.status,
          payment_status: row.payment_status,
          total: row.total
        });
      }

      if (pathname === '/api/messages' && method === 'POST') {
        const rl = publicMutationLimiter.check(`msg:${getClientIp(req)}`);
        if (!rl.allowed) return sendJson(res, 429, { error: 'Trop de messages envoyés. Réessayez plus tard.' });
        const csrf = verifyCsrf(req, null, { requireJson: true });
        if (!csrf.ok) return sendJson(res, 403, { error: csrf.reason });
        const body = await readJsonBody(req);
        // Honeypot anti-spam
        if (body.website && String(body.website).trim() !== '') {
          return sendJson(res, 201, { ok: true, id: 0 });
        }
        const name = sanitizeText(body.name, 120);
        const email = sanitizeText(body.email, 160).toLowerCase();
        const phone = sanitizeText(body.phone, 40);
        const subject = sanitizeText(body.subject || 'Contact boutique', 160);
        const messageBody = sanitizeText(body.body || body.message, 3000);
        if (!name || !isValidEmail(email) || !messageBody) {
          return sendJson(res, 400, { error: 'Veuillez renseigner votre nom, un email valide et votre message.' });
        }
        const info = db
          .prepare('INSERT INTO messages (name, email, phone, subject, body) VALUES (?, ?, ?, ?, ?)')
          .run(name, email, phone, subject, messageBody);
        return sendJson(res, 201, { ok: true, id: Number(info.lastInsertRowid) });
      }

      if (pathname === '/api/analytics' && method === 'POST') {
        const rl = analyticsLimiter.check(`ana:${getClientIp(req)}`);
        if (!rl.allowed) return sendJson(res, 204, {});
        const body = await readJsonBody(req);
        const allowed = new Set(['visit', 'product_view', 'add_to_cart', 'checkout_start', 'purchase']);
        if (!allowed.has(body.event_type)) return sendJson(res, 400, { error: 'Événement invalide.' });
        const visitorId = sanitizeText(body.visitor_id, 80);
        const productId = body.product_id ? Number(body.product_id) : null;
        db.prepare(
          'INSERT INTO analytics_events (event_type, visitor_id, product_id, meta_json) VALUES (?, ?, ?, ?)'
        ).run(body.event_type, visitorId, productId, JSON.stringify(body.meta || {}));
        return sendJson(res, 201, { ok: true });
      }

      // --- AUTH ADMIN ---
      if (pathname === '/api/admin/login' && method === 'POST') {
        const rl = loginLimiter.check(`login:${getClientIp(req)}`);
        if (!rl.allowed) {
          return sendJson(res, 429, { error: 'Trop de tentatives de connexion. Patientez 15 minutes.' });
        }
        const csrf = verifyCsrf(req, null, { requireJson: true });
        if (!csrf.ok) return sendJson(res, 403, { error: csrf.reason });
        const body = await readJsonBody(req);
        const email = sanitizeText(body.email, 160).toLowerCase();
        const password = String(body.password || '');
        const admin = db.prepare('SELECT * FROM admins WHERE email = ?').get(email);
        if (!admin || !admin.active || !verifyPassword(password, admin.password_hash)) {
          return sendJson(res, 401, { error: 'Identifiants incorrects.' });
        }

        const rawToken = generateToken(32);
        const tokenHash = sha256(rawToken);
        const csrfToken = generateToken(24);
        const expiresAt = Date.now() + SESSION_TTL_MS;

        db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
        db.prepare(
          'INSERT INTO sessions (token_hash, admin_id, csrf_token, expires_at) VALUES (?, ?, ?, ?)'
        ).run(tokenHash, admin.id, csrfToken, expiresAt);
        db.prepare("UPDATE admins SET last_login_at = datetime('now') WHERE id = ?").run(admin.id);
        recordAudit(db, admin, 'Connexion admin', 'admin', admin.id, { ip: getClientIp(req) });

        return sendJson(
          res,
          200,
          {
            admin: { id: admin.id, email: admin.email, name: admin.name, role: admin.role },
            csrf_token: csrfToken
          },
          { 'Set-Cookie': buildSessionCookie(rawToken, SESSION_TTL_MS / 1000, req) }
        );
      }

      // --- ROUTES ADMIN PROTÉGÉES ---
      if (pathname.startsWith('/api/admin/')) {
        const session = getSession(db, req);
        if (!session) {
          return sendJson(res, 401, { error: 'Session expirée ou non authentifiée.' });
        }
        const actor = { id: session.admin_id, email: session.email, name: session.name, role: session.role };

        if (pathname === '/api/admin/me' && method === 'GET') {
          const pendingOrders = db.prepare("SELECT COUNT(*) AS c FROM orders WHERE status = 'En attente'").get().c;
          const unreadMessages = db.prepare('SELECT COUNT(*) AS c FROM messages WHERE is_read = 0').get().c;
          return sendJson(res, 200, {
            admin: actor,
            csrf_token: session.csrf_token,
            badges: { pending_orders: pendingOrders, unread_messages: unreadMessages }
          });
        }

        // Vérification CSRF stricte sur toutes les mutations admin
        if (method !== 'GET' && method !== 'HEAD') {
          const isUploadRoute = pathname === '/api/admin/uploads';
          const csrf = verifyCsrf(req, session, { requireJson: !isUploadRoute });
          if (!csrf.ok) return sendJson(res, 403, { error: csrf.reason });
        }

        if (pathname === '/api/admin/logout' && method === 'POST') {
          db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(session.token_hash);
          recordAudit(db, actor, 'Déconnexion admin', 'admin', actor.id);
          return sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearSessionCookie(req) });
        }

        if (pathname === '/api/admin/password' && method === 'POST') {
          const body = await readJsonBody(req);
          const current = String(body.current_password || '');
          const next = String(body.new_password || '');
          if (next.length < 8) {
            return sendJson(res, 400, { error: 'Le nouveau mot de passe doit contenir au moins 8 caractères.' });
          }
          const adminRow = db.prepare('SELECT password_hash FROM admins WHERE id = ?').get(actor.id);
          if (!verifyPassword(current, adminRow.password_hash)) {
            return sendJson(res, 400, { error: 'Mot de passe actuel incorrect.' });
          }
          db.prepare('UPDATE admins SET password_hash = ? WHERE id = ?').run(hashPassword(next), actor.id);
          recordAudit(db, actor, 'Changement de mot de passe', 'admin', actor.id);
          return sendJson(res, 200, { ok: true });
        }

        // 1. DASHBOARD & ANALYTICS
        if (pathname === '/api/admin/dashboard' && method === 'GET') {
          const period = url.searchParams.get('period') || 'day';
          return sendJson(res, 200, getDashboardData(db, period));
        }

        if (pathname === '/api/admin/analytics/reset' && method === 'POST') {
          if (!hasRole(actor, 'admin')) return sendJson(res, 403, { error: 'Permission insuffisante.' });
          db.prepare('DELETE FROM analytics_events').run();
          recordAudit(db, actor, 'Réinitialisation des statistiques boutique', 'analytics', 'all');
          return sendJson(res, 200, { ok: true });
        }

        // 2. COMMANDES
        if (pathname === '/api/admin/orders' && method === 'GET') {
          const q = sanitizeText(url.searchParams.get('q') || '', 100).toLowerCase();
          const status = sanitizeText(url.searchParams.get('status') || '', 40);
          const from = sanitizeText(url.searchParams.get('from') || '', 20);
          const to = sanitizeText(url.searchParams.get('to') || '', 20);

          const clauses = [];
          const params = [];
          if (status && ORDER_STATUSES.includes(status)) {
            clauses.push('status = ?');
            params.push(status);
          }
          if (from) {
            clauses.push('date(created_at) >= date(?)');
            params.push(from);
          }
          if (to) {
            clauses.push('date(created_at) <= date(?)');
            params.push(to);
          }
          if (q) {
            clauses.push('(LOWER(number) LIKE ? OR LOWER(customer_name) LIKE ? OR LOWER(customer_email) LIKE ? OR LOWER(customer_phone) LIKE ?)');
            const like = `%${q}%`;
            params.push(like, like, like, like);
          }
          const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
          const rows = db.prepare(`SELECT * FROM orders ${where} ORDER BY id DESC LIMIT 200`).all(...params);
          const itemStmt = db.prepare('SELECT * FROM order_items WHERE order_id = ?');
          const orders = rows.map((o) => ({ ...o, items: itemStmt.all(o.id) }));
          return sendJson(res, 200, { orders });
        }

        const orderDisburseMatch = /^\/api\/admin\/orders\/(\d+)\/disburse$/.exec(pathname);
        if (orderDisburseMatch && method === 'POST') {
          if (!hasRole(actor, 'admin')) return sendJson(res, 403, { error: 'Permission insuffisante.' });
          const oid = Number(orderDisburseMatch[1]);
          const outcome = await triggerAutoDisburseIfEligible(db, oid, req, {
            force: true,
            actorEmail: actor.email
          });
          if (outcome.ok) {
            recordAudit(db, actor, 'Retrait Wave PayDunya déclenché', 'order', oid, {
              disburse_token: outcome.disburse_token
            });
            return sendJson(res, 200, { ok: true, order: getOrderDetails(db, oid) });
          }
          return sendJson(res, 400, {
            error: outcome.error || outcome.reason || 'Retrait déjà effectué ou commande non éligible.',
            order: getOrderDetails(db, oid)
          });
        }

        const orderIdMatch = /^\/api\/admin\/orders\/(\d+)$/.exec(pathname);
        if (orderIdMatch) {
          const oid = Number(orderIdMatch[1]);
          if (method === 'GET') {
            const detail = getOrderDetails(db, oid);
            if (!detail) return sendJson(res, 404, { error: 'Commande introuvable.' });
            return sendJson(res, 200, { order: detail });
          }
          if (method === 'PATCH') {
            const body = await readJsonBody(req);
            try {
              const updated = updateOrderAdmin(db, oid, body, actor.email);
              recordAudit(db, actor, 'Modification commande', 'order', updated.number, {
                status: updated.status,
                payment_status: updated.payment_status
              });
              if (
                (updated.status === 'Confirmée' || updated.payment_status === 'Payée') &&
                updated.disburse_status !== 'Effectué'
              ) {
                await triggerAutoDisburseIfEligible(db, updated.id, req, { actorEmail: actor.email });
              }
              return sendJson(res, 200, { order: getOrderDetails(db, oid) });
            } catch (err) {
              return sendJson(res, 400, { error: err.message });
            }
          }
          if (method === 'DELETE') {
            if (!hasRole(actor, 'admin')) return sendJson(res, 403, { error: 'Permission insuffisante.' });
            try {
              const existing = getOrderDetails(db, oid);
              deleteOrderAdmin(db, oid);
              recordAudit(db, actor, 'Suppression commande', 'order', existing?.number || oid);
              return sendJson(res, 200, { ok: true });
            } catch (err) {
              return sendJson(res, 400, { error: err.message });
            }
          }
        }

        // 3. PRODUITS & UPLOADS
        if (pathname === '/api/admin/products' && method === 'GET') {
          return sendJson(res, 200, { products: listProducts(db, { activeOnly: false }) });
        }

        if (pathname === '/api/admin/products' && method === 'POST') {
          if (!hasRole(actor, 'manager')) return sendJson(res, 403, { error: 'Permission insuffisante.' });
          const body = await readJsonBody(req);
          try {
            const product = createProduct(db, body);
            recordAudit(db, actor, 'Création produit', 'product', product.id, { name: product.name });
            return sendJson(res, 201, { product });
          } catch (err) {
            return sendJson(res, 400, { error: err.message });
          }
        }

        const prodDupMatch = /^\/api\/admin\/products\/(\d+)\/duplicate$/.exec(pathname);
        if (prodDupMatch && method === 'POST') {
          if (!hasRole(actor, 'manager')) return sendJson(res, 403, { error: 'Permission insuffisante.' });
          try {
            const product = duplicateProduct(db, Number(prodDupMatch[1]));
            recordAudit(db, actor, 'Duplication produit', 'product', product.id, { name: product.name });
            return sendJson(res, 201, { product });
          } catch (err) {
            return sendJson(res, 400, { error: err.message });
          }
        }

        const prodAdminMatch = /^\/api\/admin\/products\/(\d+)$/.exec(pathname);
        if (prodAdminMatch) {
          const pid = Number(prodAdminMatch[1]);
          if (method === 'PUT' || method === 'PATCH') {
            if (!hasRole(actor, 'manager')) return sendJson(res, 403, { error: 'Permission insuffisante.' });
            const body = await readJsonBody(req);
            try {
              const product = updateProduct(db, pid, body);
              recordAudit(db, actor, 'Modification produit', 'product', product.id, { name: product.name });
              return sendJson(res, 200, { product });
            } catch (err) {
              return sendJson(res, 400, { error: err.message });
            }
          }
          if (method === 'DELETE') {
            if (!hasRole(actor, 'admin')) return sendJson(res, 403, { error: 'Permission insuffisante.' });
            try {
              const existing = getProductById(db, pid);
              deleteProduct(db, pid);
              recordAudit(db, actor, 'Suppression produit', 'product', pid, { name: existing?.name });
              return sendJson(res, 200, { ok: true });
            } catch (err) {
              return sendJson(res, 400, { error: err.message });
            }
          }
        }

        if (pathname === '/api/admin/uploads' && method === 'POST') {
          if (!hasRole(actor, 'manager')) return sendJson(res, 403, { error: 'Permission insuffisante.' });
          const rawBuf = await readBodyBuffer(req, MAX_UPLOAD_BYTES);
          const format = detectImageFormat(rawBuf);
          if (!format) {
            return sendJson(res, 400, {
              error: 'Format non supporté. Seules les images JPEG, PNG et WebP valides sont acceptées.'
            });
          }
          const filename = `dz221_${Date.now()}_${generateToken(6)}${format.ext}`;
          fs.mkdirSync(UPLOADS_DIR, { recursive: true });
          fs.writeFileSync(path.join(UPLOADS_DIR, filename), rawBuf);
          recordAudit(db, actor, 'Upload image', 'upload', filename, { bytes: rawBuf.length, mime: format.mime });
          return sendJson(res, 201, { url: `/uploads/${filename}`, mime: format.mime, size: rawBuf.length });
        }

        // 4. MESSAGES
        if (pathname === '/api/admin/messages' && method === 'GET') {
          const messages = db.prepare('SELECT * FROM messages ORDER BY id DESC LIMIT 200').all();
          return sendJson(res, 200, { messages });
        }

        const msgMatch = /^\/api\/admin\/messages\/(\d+)$/.exec(pathname);
        if (msgMatch) {
          const mid = Number(msgMatch[1]);
          if (method === 'PATCH') {
            const body = await readJsonBody(req);
            const isRead = body.is_read ? 1 : 0;
            db.prepare('UPDATE messages SET is_read = ? WHERE id = ?').run(isRead, mid);
            const row = db.prepare('SELECT * FROM messages WHERE id = ?').get(mid);
            return sendJson(res, 200, { message: row });
          }
          if (method === 'DELETE') {
            db.prepare('DELETE FROM messages WHERE id = ?').run(mid);
            recordAudit(db, actor, 'Suppression message', 'message', mid);
            return sendJson(res, 200, { ok: true });
          }
        }

        // 5. CLIENTS
        if (pathname === '/api/admin/customers' && method === 'GET') {
          const q = sanitizeText(url.searchParams.get('q') || '', 100).toLowerCase();
          const where = q
            ? 'WHERE LOWER(c.name) LIKE ? OR LOWER(c.email) LIKE ? OR LOWER(c.phone) LIKE ?'
            : '';
          const params = q ? [`%${q}%`, `%${q}%`, `%${q}%`] : [];
          const customers = db
            .prepare(
              `SELECT c.*,
                      COUNT(o.id) AS orders_count,
                      COALESCE(SUM(CASE WHEN o.status NOT IN ('Annulée','Remboursée') THEN o.total ELSE 0 END), 0) AS total_spent
               FROM customers c
               LEFT JOIN orders o ON o.customer_id = c.id
               ${where}
               GROUP BY c.id
               ORDER BY total_spent DESC, c.id DESC`
            )
            .all(...params);
          return sendJson(res, 200, { customers });
        }

        const custMatch = /^\/api\/admin\/customers\/(\d+)$/.exec(pathname);
        if (custMatch) {
          const cid = Number(custMatch[1]);
          if (method === 'PUT' || method === 'PATCH') {
            const body = await readJsonBody(req);
            const name = sanitizeText(body.name, 120);
            const email = sanitizeText(body.email, 160).toLowerCase();
            if (!name || !isValidEmail(email)) {
              return sendJson(res, 400, { error: 'Nom et email valide requis.' });
            }
            try {
              db.prepare(
                "UPDATE customers SET name = ?, email = ?, phone = ?, address = ?, city = ?, notes = ?, updated_at = datetime('now') WHERE id = ?"
              ).run(
                name,
                email,
                sanitizeText(body.phone, 40),
                sanitizeText(body.address, 300),
                sanitizeText(body.city, 80),
                sanitizeText(body.notes, 500),
                cid
              );
              const updated = db.prepare('SELECT * FROM customers WHERE id = ?').get(cid);
              recordAudit(db, actor, 'Modification client', 'customer', cid, { email });
              return sendJson(res, 200, { customer: updated });
            } catch (err) {
              return sendJson(res, 400, { error: err.message });
            }
          }
          if (method === 'DELETE') {
            if (!hasRole(actor, 'admin')) return sendJson(res, 403, { error: 'Permission insuffisante.' });
            const hasOrders = db.prepare('SELECT COUNT(*) AS c FROM orders WHERE customer_id = ?').get(cid).c;
            if (hasOrders > 0) {
              return sendJson(res, 409, {
                error: 'Impossible de supprimer un client ayant des commandes existantes.'
              });
            }
            db.prepare('DELETE FROM customers WHERE id = ?').run(cid);
            recordAudit(db, actor, 'Suppression client', 'customer', cid);
            return sendJson(res, 200, { ok: true });
          }
        }

        // 6. EMAIL TEMPLATES
        if (pathname === '/api/admin/templates' && method === 'GET') {
          const templates = db.prepare('SELECT * FROM email_templates ORDER BY key ASC').all();
          return sendJson(res, 200, { templates });
        }

        const tplMatch = /^\/api\/admin\/templates\/([a-z0-9_]+)$/.exec(pathname);
        if (tplMatch && method === 'PUT') {
          if (!hasRole(actor, 'manager')) return sendJson(res, 403, { error: 'Permission insuffisante.' });
          const key = tplMatch[1];
          const body = await readJsonBody(req);
          const subject = sanitizeText(body.subject, 240);
          const tplBody = sanitizeText(body.body, 6000);
          if (!subject || !tplBody) return sendJson(res, 400, { error: 'Objet et corps requis.' });
          db.prepare(
            "UPDATE email_templates SET subject = ?, body = ?, updated_at = datetime('now') WHERE key = ?"
          ).run(subject, tplBody, key);
          const updated = db.prepare('SELECT * FROM email_templates WHERE key = ?').get(key);
          recordAudit(db, actor, 'Modification modèle email', 'template', key);
          return sendJson(res, 200, { template: updated });
        }

        // 7. PARAMÈTRES
        if (pathname === '/api/admin/settings' && method === 'GET') {
          return sendJson(res, 200, { settings: getSettings(db) });
        }

        if (pathname === '/api/admin/settings' && method === 'PUT') {
          if (!hasRole(actor, 'admin')) return sendJson(res, 403, { error: 'Permission insuffisante.' });
          const body = await readJsonBody(req);
          if (body.email && !isValidEmail(body.email)) {
            return sendJson(res, 400, { error: 'Adresse email boutique invalide.' });
          }
          if (body.snapchat && /^https?:\/\//i.test(body.snapchat) && !isSafeUrl(body.snapchat)) {
            return sendJson(res, 400, { error: 'URL Snapchat invalide.' });
          }
          if (body.tiktok && /^https?:\/\//i.test(body.tiktok) && !isSafeUrl(body.tiktok)) {
            return sendJson(res, 400, { error: 'URL TikTok invalide.' });
          }
          const updated = saveSettings(db, body);
          recordAudit(db, actor, 'Mise à jour paramètres', 'settings', 'global');
          return sendJson(res, 200, { settings: updated });
        }

        // 8. ACCÈS & RÔLES
        if (pathname === '/api/admin/users' && method === 'GET') {
          if (!hasRole(actor, 'admin')) return sendJson(res, 403, { error: 'Permission insuffisante.' });
          const users = db
            .prepare('SELECT id, email, name, role, active, created_at, last_login_at FROM admins ORDER BY id ASC')
            .all();
          return sendJson(res, 200, { users });
        }

        if (pathname === '/api/admin/users' && method === 'POST') {
          if (!hasRole(actor, 'owner')) return sendJson(res, 403, { error: 'Réservé au propriétaire (Owner).' });
          const body = await readJsonBody(req);
          const email = sanitizeText(body.email, 160).toLowerCase();
          const name = sanitizeText(body.name, 100);
          const role = ADMIN_ROLES.includes(body.role) ? body.role : 'manager';
          const password = String(body.password || '');
          if (!isValidEmail(email) || !name || password.length < 8) {
            return sendJson(res, 400, { error: 'Email valide, nom et mot de passe (8+ car.) requis.' });
          }
          try {
            const info = db
              .prepare('INSERT INTO admins (email, name, role, password_hash, active) VALUES (?, ?, ?, ?, 1)')
              .run(email, name, role, hashPassword(password));
            recordAudit(db, actor, 'Création accès admin', 'admin', info.lastInsertRowid, { email, role });
            const user = db
              .prepare('SELECT id, email, name, role, active, created_at FROM admins WHERE id = ?')
              .get(info.lastInsertRowid);
            return sendJson(res, 201, { user });
          } catch (err) {
            return sendJson(res, 400, { error: 'Cet email est déjà utilisé.' });
          }
        }

        const userMatch = /^\/api\/admin\/users\/(\d+)$/.exec(pathname);
        if (userMatch) {
          if (!hasRole(actor, 'owner')) return sendJson(res, 403, { error: 'Réservé au propriétaire (Owner).' });
          const uid = Number(userMatch[1]);
          if (method === 'PATCH') {
            const body = await readJsonBody(req);
            const target = db.prepare('SELECT * FROM admins WHERE id = ?').get(uid);
            if (!target) return sendJson(res, 404, { error: 'Utilisateur introuvable.' });
            const nextRole = body.role && ADMIN_ROLES.includes(body.role) ? body.role : target.role;
            const nextActive = body.active !== undefined ? (body.active ? 1 : 0) : target.active;
            if (uid === actor.id && !nextActive) {
              return sendJson(res, 400, { error: 'Vous ne pouvez pas désactiver votre propre compte.' });
            }
            db.prepare('UPDATE admins SET role = ?, active = ?, name = ? WHERE id = ?').run(
              nextRole,
              nextActive,
              sanitizeText(body.name || target.name, 100),
              uid
            );
            recordAudit(db, actor, 'Modification accès admin', 'admin', uid, { role: nextRole, active: nextActive });
            return sendJson(res, 200, { ok: true });
          }
          if (method === 'DELETE') {
            if (uid === actor.id) return sendJson(res, 400, { error: 'Impossible de supprimer votre propre compte.' });
            db.prepare('DELETE FROM admins WHERE id = ?').run(uid);
            recordAudit(db, actor, 'Suppression accès admin', 'admin', uid);
            return sendJson(res, 200, { ok: true });
          }
        }

        // 9. JOURNAL D'ACTIVITÉ
        if (pathname === '/api/admin/audit' && method === 'GET') {
          const logs = db.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 200').all();
          return sendJson(res, 200, { logs });
        }

        return sendJson(res, 404, { error: 'Route admin introuvable.' });
      }

      return sendJson(res, 404, { error: 'Route introuvable.' });
    } catch (err) {
      const status = err.status || 500;
      if (status >= 500) console.error('[DRIP ZONE 221 ERROR]', err);
      return sendJson(res, status, { error: status >= 500 ? 'Erreur interne du serveur.' : err.message });
    }
  });

  return { server, db };
}

// Lancement direct si exécuté comme script principal
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
if (isMain) {
  const { server } = createAppServer();
  server.listen(PORT, HOST, () => {
    console.log(`DRIP ZONE 221 en ligne sur http://${HOST}:${PORT}`);
  });
}
