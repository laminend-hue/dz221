import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  ALLOWED_CATEGORIES,
  DB_PATH,
  DEFAULT_ADMIN_EMAIL,
  DEFAULT_ADMIN_PASSWORD,
  ORDER_STATUSES,
  RESTOCK_STATUSES,
  SEED_DIR,
  UPLOADS_DIR
} from './config.mjs';
import { hashPassword, sanitizeText, toPositiveInt } from './security.mjs';

let dbInstance = null;

export function getDb(customPath = DB_PATH) {
  if (dbInstance && customPath === DB_PATH) return dbInstance;
  fs.mkdirSync(path.dirname(customPath), { recursive: true });
  const db = new DatabaseSync(customPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  initSchema(db);
  seedIfEmpty(db);
  if (customPath === DB_PATH) dbInstance = db;
  return db;
}

export function closeDb() {
  if (dbInstance) {
    try { dbInstance.close(); } catch { /* ignore */ }
    dbInstance = null;
  }
}

function initSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS admins (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'admin',
      password_hash TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_login_at TEXT
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      admin_id INTEGER NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
      csrf_token TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_admin ON sessions(admin_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_exp ON sessions(expires_at);

    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      price INTEGER NOT NULL,
      compare_at_price INTEGER,
      active INTEGER NOT NULL DEFAULT 1,
      featured INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS product_colors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      hex TEXT NOT NULL DEFAULT '#171714',
      images_json TEXT NOT NULL DEFAULT '[]',
      sort_order INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_pcolors_product ON product_colors(product_id);

    CREATE TABLE IF NOT EXISTS product_variants (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      color_id INTEGER NOT NULL REFERENCES product_colors(id) ON DELETE CASCADE,
      size TEXT NOT NULL,
      sku TEXT NOT NULL UNIQUE,
      stock INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_pvar_product ON product_variants(product_id);
    CREATE INDEX IF NOT EXISTS idx_pvar_color ON product_variants(color_id);

    CREATE TABLE IF NOT EXISTS customers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      phone TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      city TEXT NOT NULL DEFAULT 'Dakar',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      number TEXT NOT NULL UNIQUE,
      customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
      customer_name TEXT NOT NULL,
      customer_email TEXT NOT NULL,
      customer_phone TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      city TEXT NOT NULL DEFAULT 'Dakar',
      delivery_zone TEXT NOT NULL DEFAULT '',
      payment_method TEXT NOT NULL DEFAULT 'Wave',
      payment_status TEXT NOT NULL DEFAULT 'En attente',
      status TEXT NOT NULL DEFAULT 'En attente',
      subtotal INTEGER NOT NULL DEFAULT 0,
      shipping INTEGER NOT NULL DEFAULT 0,
      total INTEGER NOT NULL DEFAULT 0,
      note TEXT NOT NULL DEFAULT '',
      idempotency_key TEXT UNIQUE,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
    CREATE INDEX IF NOT EXISTS idx_orders_created ON orders(created_at);

    CREATE TABLE IF NOT EXISTS order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
      variant_id INTEGER REFERENCES product_variants(id) ON DELETE SET NULL,
      product_name TEXT NOT NULL,
      color_name TEXT NOT NULL DEFAULT '',
      size TEXT NOT NULL DEFAULT '',
      sku TEXT NOT NULL DEFAULT '',
      image TEXT NOT NULL DEFAULT '',
      unit_price INTEGER NOT NULL,
      quantity INTEGER NOT NULL,
      line_total INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_oitems_order ON order_items(order_id);

    CREATE TABLE IF NOT EXISTS order_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      action TEXT NOT NULL,
      old_status TEXT,
      new_status TEXT,
      note TEXT NOT NULL DEFAULT '',
      actor_email TEXT NOT NULL DEFAULT 'système',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL,
      phone TEXT NOT NULL DEFAULT '',
      subject TEXT NOT NULL DEFAULT 'Demande boutique',
      body TEXT NOT NULL,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS email_templates (
      key TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      subject TEXT NOT NULL,
      body TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS analytics_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_type TEXT NOT NULL,
      visitor_id TEXT NOT NULL DEFAULT '',
      product_id INTEGER,
      meta_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_analytics_type ON analytics_events(event_type);
    CREATE INDEX IF NOT EXISTS idx_analytics_created ON analytics_events(created_at);

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_email TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      action TEXT NOT NULL,
      target_type TEXT NOT NULL DEFAULT '',
      target_id TEXT NOT NULL DEFAULT '',
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at);
  `);

  // Migration douce pour colonnes de paiement sur bases existantes
  const orderCols = db.prepare('PRAGMA table_info(orders)').all().map((c) => c.name);
  if (!orderCols.includes('payment_provider')) {
    db.exec("ALTER TABLE orders ADD COLUMN payment_provider TEXT NOT NULL DEFAULT '';");
  }
  if (!orderCols.includes('payment_token')) {
    db.exec("ALTER TABLE orders ADD COLUMN payment_token TEXT NOT NULL DEFAULT '';");
  }
  if (!orderCols.includes('payment_tx_id')) {
    db.exec("ALTER TABLE orders ADD COLUMN payment_tx_id TEXT NOT NULL DEFAULT '';");
  }
  if (!orderCols.includes('payment_reference')) {
    db.exec("ALTER TABLE orders ADD COLUMN payment_reference TEXT NOT NULL DEFAULT '';");
  }
  for (const col of ['payout_status', 'payout_ref', 'payout_error', 'debit_phone', 'card_holder']) {
    if (!orderCols.includes(col)) {
      db.exec(`ALTER TABLE orders ADD COLUMN ${col} TEXT NOT NULL DEFAULT ''`);
    }
  }
  if (!orderCols.includes('payment_last_error')) {
    db.exec("ALTER TABLE orders ADD COLUMN payment_last_error TEXT NOT NULL DEFAULT '';");
  }
}

export function slugify(text) {
  return String(text || 'produit')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64) || 'produit';
}

export function generateSku(productName, colorName, size, uniqueSuffix = '') {
  const p = slugify(productName).replace(/-/g, '').slice(0, 4).toUpperCase() || 'PROD';
  const c = slugify(colorName).replace(/-/g, '').slice(0, 3).toUpperCase() || 'STD';
  const s = slugify(size).replace(/-/g, '').slice(0, 4).toUpperCase() || 'TU';
  const suf = uniqueSuffix ? `-${uniqueSuffix}` : '';
  return `DZ221-${p}-${c}-${s}${suf}`;
}

function ensureUniqueSlug(db, baseSlug, excludeId = null) {
  let slug = baseSlug;
  let n = 2;
  while (true) {
    const row = excludeId
      ? db.prepare('SELECT id FROM products WHERE slug = ? AND id != ?').get(slug, excludeId)
      : db.prepare('SELECT id FROM products WHERE slug = ?').get(slug);
    if (!row) return slug;
    slug = `${baseSlug}-${n++}`;
  }
}

function ensureUniqueSku(db, baseSku, excludeVariantId = null) {
  let sku = baseSku;
  let n = 2;
  while (true) {
    const row = excludeVariantId
      ? db.prepare('SELECT id FROM product_variants WHERE sku = ? AND id != ?').get(sku, excludeVariantId)
      : db.prepare('SELECT id FROM product_variants WHERE sku = ?').get(sku);
    if (!row) return sku;
    sku = `${baseSku}-${n++}`;
  }
}

function seedIfEmpty(db) {
  const adminCount = db.prepare('SELECT COUNT(*) AS c FROM admins').get().c;
  if (adminCount === 0) {
    db.prepare(
      'INSERT INTO admins (email, name, role, password_hash, active) VALUES (?, ?, ?, ?, 1)'
    ).run(DEFAULT_ADMIN_EMAIL, 'Direction DRIP ZONE 221', 'owner', hashPassword(DEFAULT_ADMIN_PASSWORD));
  }

  const seedFile = path.join(SEED_DIR, 'seed.json');
  if (!fs.existsSync(seedFile)) return;
  const seed = JSON.parse(fs.readFileSync(seedFile, 'utf8'));

  const settingsCount = db.prepare('SELECT COUNT(*) AS c FROM settings').get().c;
  if (settingsCount === 0 && seed.settings) {
    const stmt = db.prepare('INSERT OR REPLACE INTO settings (key, value_json) VALUES (?, ?)');
    for (const [k, v] of Object.entries(seed.settings)) {
      stmt.run(k, JSON.stringify(v));
    }
  }

  const tplCount = db.prepare('SELECT COUNT(*) AS c FROM email_templates').get().c;
  if (tplCount === 0 && Array.isArray(seed.email_templates)) {
    const stmt = db.prepare(
      'INSERT OR REPLACE INTO email_templates (key, name, subject, body) VALUES (?, ?, ?, ?)'
    );
    for (const t of seed.email_templates) {
      stmt.run(t.key, t.name, t.subject, t.body);
    }
  }

  const prodCount = db.prepare('SELECT COUNT(*) AS c FROM products').get().c;
  if (prodCount === 0 && Array.isArray(seed.products)) {
    for (const p of seed.products) {
      const colors = (p.colors || []).map((c) => ({
        name: c.name,
        hex: c.hex || '#171714',
        images: c.images || [],
        variants: (p.sizes || []).map((s) => ({
          size: s.size,
          stock: s.stock,
          sku: ''
        }))
      }));
      createProduct(db, {
        name: p.name,
        category: p.category,
        description: p.description,
        price: p.price,
        compare_at_price: p.compare_at_price,
        active: p.active ?? 1,
        featured: p.featured ?? 1,
        sort_order: p.sort_order ?? 0,
        colors
      });
    }
  }
}

export function getSettings(db) {
  const rows = db.prepare('SELECT key, value_json FROM settings').all();
  const out = {};
  for (const r of rows) {
    try { out[r.key] = JSON.parse(r.value_json); } catch { out[r.key] = r.value_json; }
  }
  return out;
}

export function saveSettings(db, patch) {
  const stmt = db.prepare(
    "INSERT OR REPLACE INTO settings (key, value_json, updated_at) VALUES (?, ?, datetime('now'))"
  );
  db.exec('BEGIN');
  try {
    for (const [k, v] of Object.entries(patch)) {
      stmt.run(k, JSON.stringify(v));
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return getSettings(db);
}

const SIZE_ORDER = ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL', 'TU'];
export function sortSizes(sizes) {
  return [...sizes].sort((a, b) => {
    const na = Number(a);
    const nb = Number(b);
    if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
    const ia = SIZE_ORDER.indexOf(String(a).toUpperCase());
    const ib = SIZE_ORDER.indexOf(String(b).toUpperCase());
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return String(a).localeCompare(String(b), 'fr');
  });
}

export function hydrateProduct(db, productRow) {
  if (!productRow) return null;
  const colorRows = db
    .prepare('SELECT * FROM product_colors WHERE product_id = ? ORDER BY sort_order ASC, id ASC')
    .all(productRow.id);
  const variantRows = db
    .prepare('SELECT * FROM product_variants WHERE product_id = ? ORDER BY id ASC')
    .all(productRow.id);

  const variantsByColor = new Map();
  for (const v of variantRows) {
    if (!variantsByColor.has(v.color_id)) variantsByColor.set(v.color_id, []);
    variantsByColor.get(v.color_id).push(v);
  }

  let totalStock = 0;
  const colors = colorRows.map((c) => {
    let images = [];
    try { images = JSON.parse(c.images_json); } catch { images = []; }
    const rawVars = variantsByColor.get(c.id) || [];
    const sortedOrder = sortSizes(rawVars.map((v) => v.size));
    const variants = sortedOrder.map((sz) => rawVars.find((v) => v.size === sz)).filter(Boolean);
    for (const v of variants) totalStock += v.stock;
    return {
      id: c.id,
      name: c.name,
      hex: c.hex,
      images,
      sort_order: c.sort_order,
      variants
    };
  });

  const primaryImage = colors[0]?.images?.[0] || '/img/balaclava-hoodie-noir.png';
  return {
    ...productRow,
    active: Boolean(productRow.active),
    featured: Boolean(productRow.featured),
    primary_image: primaryImage,
    total_stock: totalStock,
    colors
  };
}

export function listProducts(db, { activeOnly = false, category = '' } = {}) {
  const clauses = [];
  const params = [];
  if (activeOnly) clauses.push('active = 1');
  if (category && category !== 'Tout') {
    clauses.push('category = ?');
    params.push(category);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db
    .prepare(`SELECT * FROM products ${where} ORDER BY sort_order ASC, id ASC`)
    .all(...params);
  return rows.map((r) => hydrateProduct(db, r));
}

export function getProductById(db, id) {
  const row = db.prepare('SELECT * FROM products WHERE id = ?').get(Number(id));
  return hydrateProduct(db, row);
}

export function createProduct(db, data) {
  const name = sanitizeText(data.name, 140);
  if (!name) throw new Error('Le nom du produit est requis.');
  const category = ALLOWED_CATEGORIES.includes(data.category) ? data.category : ALLOWED_CATEGORIES[0];
  const price = toPositiveInt(data.price, 0);
  if (price <= 0) throw new Error('Le prix doit être supérieur à 0.');
  const compareAt =
    data.compare_at_price !== null && data.compare_at_price !== undefined && data.compare_at_price !== ''
      ? toPositiveInt(data.compare_at_price, 0)
      : null;
  if (compareAt !== null && compareAt <= price) {
    throw new Error('Le prix barré doit être supérieur au prix de vente.');
  }
  const description = sanitizeText(data.description, 2000);
  const active = data.active === false || data.active === 0 ? 0 : 1;
  const featured = data.featured === false || data.featured === 0 ? 0 : 1;
  const sortOrder = toPositiveInt(data.sort_order, 0);
  const slug = ensureUniqueSlug(db, slugify(data.slug || name));

  const colors = Array.isArray(data.colors) && data.colors.length
    ? data.colors
    : [{ name: 'Noir', hex: '#171714', images: ['/img/balaclava-hoodie-noir.png'], variants: [{ size: 'TU', stock: 5 }] }];

  db.exec('BEGIN');
  try {
    const prodRes = db
      .prepare(
        `INSERT INTO products (slug, name, category, description, price, compare_at_price, active, featured, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(slug, name, category, description, price, compareAt, active, featured, sortOrder);
    const productId = Number(prodRes.lastInsertRowid);

    const insColor = db.prepare(
      'INSERT INTO product_colors (product_id, name, hex, images_json, sort_order) VALUES (?, ?, ?, ?, ?)'
    );
    const insVar = db.prepare(
      'INSERT INTO product_variants (product_id, color_id, size, sku, stock) VALUES (?, ?, ?, ?, ?)'
    );

    colors.forEach((c, idx) => {
      const cName = sanitizeText(c.name || `Couleur ${idx + 1}`, 60);
      const hex = /^#[0-9a-fA-F]{3,8}$/.test(c.hex || '') ? c.hex : '#171714';
      const imgs = Array.isArray(c.images) ? c.images.filter((u) => typeof u === 'string' && u.trim()) : [];
      const cRes = insColor.run(productId, cName, hex, JSON.stringify(imgs), idx);
      const colorId = Number(cRes.lastInsertRowid);

      const vars = Array.isArray(c.variants) && c.variants.length ? c.variants : [{ size: 'TU', stock: 0 }];
      for (const v of vars) {
        const size = sanitizeText(v.size || 'TU', 20).toUpperCase();
        const stock = toPositiveInt(v.stock, 0);
        const rawSku = sanitizeText(v.sku, 60) || generateSku(name, cName, size);
        const sku = ensureUniqueSku(db, rawSku);
        insVar.run(productId, colorId, size, sku, stock);
      }
    });

    db.exec('COMMIT');
    return getProductById(db, productId);
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function updateProduct(db, id, data) {
  const existing = getProductById(db, id);
  if (!existing) throw new Error('Produit introuvable.');

  const name = data.name !== undefined ? sanitizeText(data.name, 140) : existing.name;
  if (!name) throw new Error('Le nom du produit est requis.');
  const category = data.category && ALLOWED_CATEGORIES.includes(data.category) ? data.category : existing.category;
  const price = data.price !== undefined ? toPositiveInt(data.price, 0) : existing.price;
  if (price <= 0) throw new Error('Le prix doit être supérieur à 0.');
  const compareAt =
    data.compare_at_price === undefined
      ? existing.compare_at_price
      : data.compare_at_price === null || data.compare_at_price === ''
        ? null
        : toPositiveInt(data.compare_at_price, 0);
  if (compareAt !== null && compareAt <= price) {
    throw new Error('Le prix barré doit être supérieur au prix de vente.');
  }
  const description = data.description !== undefined ? sanitizeText(data.description, 2000) : existing.description;
  const active = data.active !== undefined ? (data.active ? 1 : 0) : existing.active ? 1 : 0;
  const featured = data.featured !== undefined ? (data.featured ? 1 : 0) : existing.featured ? 1 : 0;
  const sortOrder = data.sort_order !== undefined ? toPositiveInt(data.sort_order, 0) : existing.sort_order;
  const slug = data.name && data.name !== existing.name
    ? ensureUniqueSlug(db, slugify(name), existing.id)
    : existing.slug;

  db.exec('BEGIN');
  try {
    db.prepare(
      `UPDATE products
       SET slug = ?, name = ?, category = ?, description = ?, price = ?, compare_at_price = ?,
           active = ?, featured = ?, sort_order = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(slug, name, category, description, price, compareAt, active, featured, sortOrder, existing.id);

    if (Array.isArray(data.colors) && data.colors.length) {
      db.prepare('DELETE FROM product_variants WHERE product_id = ?').run(existing.id);
      db.prepare('DELETE FROM product_colors WHERE product_id = ?').run(existing.id);

      const insColor = db.prepare(
        'INSERT INTO product_colors (product_id, name, hex, images_json, sort_order) VALUES (?, ?, ?, ?, ?)'
      );
      const insVar = db.prepare(
        'INSERT INTO product_variants (product_id, color_id, size, sku, stock) VALUES (?, ?, ?, ?, ?)'
      );

      data.colors.forEach((c, idx) => {
        const cName = sanitizeText(c.name || `Couleur ${idx + 1}`, 60);
        const hex = /^#[0-9a-fA-F]{3,8}$/.test(c.hex || '') ? c.hex : '#171714';
        const imgs = Array.isArray(c.images) ? c.images.filter((u) => typeof u === 'string' && u.trim()) : [];
        const cRes = insColor.run(existing.id, cName, hex, JSON.stringify(imgs), idx);
        const colorId = Number(cRes.lastInsertRowid);

        const vars = Array.isArray(c.variants) && c.variants.length ? c.variants : [{ size: 'TU', stock: 0 }];
        for (const v of vars) {
          const size = sanitizeText(v.size || 'TU', 20).toUpperCase();
          const stock = toPositiveInt(v.stock, 0);
          const rawSku = sanitizeText(v.sku, 60) || generateSku(name, cName, size);
          const sku = ensureUniqueSku(db, rawSku);
          insVar.run(existing.id, colorId, size, sku, stock);
        }
      });
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  cleanupOrphanUploads(db);
  return getProductById(db, existing.id);
}

export function duplicateProduct(db, id) {
  const src = getProductById(db, id);
  if (!src) throw new Error('Produit introuvable.');
  return createProduct(db, {
    name: `${src.name} (Copie)`,
    category: src.category,
    description: src.description,
    price: src.price,
    compare_at_price: src.compare_at_price,
    active: false,
    featured: false,
    sort_order: src.sort_order + 1,
    colors: src.colors.map((c) => ({
      name: c.name,
      hex: c.hex,
      images: c.images,
      variants: c.variants.map((v) => ({
        size: v.size,
        stock: v.stock,
        sku: ''
      }))
    }))
  });
}

export function deleteProduct(db, id) {
  const existing = getProductById(db, id);
  if (!existing) throw new Error('Produit introuvable.');
  db.prepare('DELETE FROM products WHERE id = ?').run(existing.id);
  cleanupOrphanUploads(db);
  return true;
}

export function cleanupOrphanUploads(db) {
  if (!fs.existsSync(UPLOADS_DIR)) return;
  const referenced = new Set();
  const colorRows = db.prepare('SELECT images_json FROM product_colors').all();
  for (const r of colorRows) {
    try {
      const arr = JSON.parse(r.images_json);
      for (const u of arr) {
        if (typeof u === 'string' && u.startsWith('/uploads/')) {
          referenced.add(path.basename(u));
        }
      }
    } catch { /* ignore */ }
  }
  const orderImgs = db.prepare('SELECT image FROM order_items').all();
  for (const r of orderImgs) {
    if (typeof r.image === 'string' && r.image.startsWith('/uploads/')) {
      referenced.add(path.basename(r.image));
    }
  }
  for (const file of fs.readdirSync(UPLOADS_DIR)) {
    if (!referenced.has(file)) {
      try { fs.unlinkSync(path.join(UPLOADS_DIR, file)); } catch { /* ignore */ }
    }
  }
}

export function createOrderAtomic(db, payload, idempotencyKey) {
  if (idempotencyKey) {
    const existing = db
      .prepare('SELECT number, status, total, created_at FROM orders WHERE idempotency_key = ?')
      .get(idempotencyKey);
    if (existing) {
      // Anti-fuite PII : ne jamais renvoyer nom/email/téléphone/adresse sur replay
      return {
        replayed: true,
        order: {
          number: existing.number,
          status: existing.status,
          total: existing.total,
          currency: 'FCFA',
          created_at: existing.created_at
        }
      };
    }
  }

  const customerName = sanitizeText(payload.customer_name, 120);
  const customerEmail = sanitizeText(payload.customer_email, 160).toLowerCase();
  const customerPhone = sanitizeText(payload.customer_phone, 40);
  const address = sanitizeText(payload.address, 300);
  const city = sanitizeText(payload.city || 'Dakar', 80);
  const deliveryZone = sanitizeText(payload.delivery_zone, 120);
  const ALLOWED_ONLINE_METHODS = new Map([
    ['Wave', 'Wave'],
    ['Orange Money', 'Orange Money'],
    ['Free Money', 'Free Money'],
    ['Carte bancaire', 'Carte bancaire'],
    ['DexPay', 'Wave'],
    ['Wave (DexPay)', 'Wave']
  ]);
  const rawPm = sanitizeText(payload.payment_method || 'Wave', 100);
  if (!ALLOWED_ONLINE_METHODS.has(rawPm)) {
    throw new Error(
      'Mode de paiement non accepté. Choisissez Mobile Money (Wave, Orange Money, Free Money) ou Carte bancaire.'
    );
  }
  const paymentMethod = ALLOWED_ONLINE_METHODS.get(rawPm);
  const debitPhone = sanitizeText(payload.debit_phone || payload.wave_phone || customerPhone, 40);
  const cardHolder =
    paymentMethod === 'Carte bancaire'
      ? sanitizeText(payload.card_holder || customerName, 120)
      : '';
  const note = sanitizeText(payload.note, 600);
  const items = Array.isArray(payload.items) ? payload.items : [];

  if (!customerName) throw new Error('Votre nom complet est requis.');
  if (!customerEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(customerEmail)) {
    throw new Error('Adresse email invalide.');
  }
  if (!customerPhone) throw new Error('Numéro de téléphone requis.');
  if (paymentMethod === 'Carte bancaire') {
    if (!cardHolder) throw new Error('Le nom du titulaire de la carte bancaire est requis.');
  } else if (debitPhone.replace(/\D/g, '').length < 8) {
    throw new Error('Veuillez saisir un numéro Mobile Money valide à débiter.');
  }
  if (!address) throw new Error('Adresse de livraison requise.');
  if (!items.length) throw new Error('Votre panier est vide.');

  const settings = getSettings(db);
  const zones = Array.isArray(settings.delivery_zones) ? settings.delivery_zones : [];
  const matchedZone = zones.find((z) => z.name === deliveryZone);
  const baseShipping = matchedZone ? toPositiveInt(matchedZone.fee, 0) : toPositiveInt(settings.flat_shipping, 0);
  const freeThreshold = toPositiveInt(settings.free_shipping_threshold, 0);

  // Merge duplicate variant_ids
  const merged = new Map();
  for (const it of items) {
    const vid = Number(it.variant_id);
    const qty = toPositiveInt(it.quantity, 0);
    if (!vid || qty <= 0) throw new Error('Article invalide dans le panier.');
    merged.set(vid, (merged.get(vid) || 0) + qty);
  }

  db.exec('BEGIN IMMEDIATE');
  try {
    const resolvedItems = [];
    let subtotal = 0;

    for (const [variantId, qty] of merged.entries()) {
      const row = db
        .prepare(
          `SELECT pv.id AS variant_id, pv.size, pv.sku, pv.stock,
                  pc.name AS color_name, pc.images_json,
                  p.id AS product_id, p.name AS product_name, p.price, p.active
           FROM product_variants pv
           JOIN product_colors pc ON pc.id = pv.color_id
           JOIN products p ON p.id = pv.product_id
           WHERE pv.id = ?`
        )
        .get(variantId);

      if (!row || !row.active) {
        throw new Error('Un article de votre panier n’est plus disponible.');
      }
      if (row.stock < qty) {
        throw new Error(
          `Stock insuffisant pour ${row.product_name} (${row.color_name}, ${row.size}) : ${row.stock} restant(s).`
        );
      }

      const upd = db
        .prepare('UPDATE product_variants SET stock = stock - ? WHERE id = ? AND stock >= ?')
        .run(qty, variantId, qty);
      if (upd.changes !== 1) {
        throw new Error(`Stock épuisé pour ${row.product_name}.`);
      }

      let imgs = [];
      try { imgs = JSON.parse(row.images_json); } catch { imgs = []; }
      const lineTotal = row.price * qty;
      subtotal += lineTotal;
      resolvedItems.push({
        product_id: row.product_id,
        variant_id: row.variant_id,
        product_name: row.product_name,
        color_name: row.color_name,
        size: row.size,
        sku: row.sku,
        image: imgs[0] || '',
        unit_price: row.price,
        quantity: qty,
        line_total: lineTotal
      });
    }

    const shipping = freeThreshold > 0 && subtotal >= freeThreshold ? 0 : baseShipping;
    const total = subtotal + shipping;

    // Customer upsert
    let cust = db.prepare('SELECT id FROM customers WHERE email = ?').get(customerEmail);
    let customerId;
    if (cust) {
      customerId = cust.id;
      db.prepare(
        "UPDATE customers SET name = ?, phone = ?, address = ?, city = ?, updated_at = datetime('now') WHERE id = ?"
      ).run(customerName, customerPhone, address, city, customerId);
    } else {
      const cRes = db
        .prepare('INSERT INTO customers (name, email, phone, address, city) VALUES (?, ?, ?, ?, ?)')
        .run(customerName, customerEmail, customerPhone, address, city);
      customerId = Number(cRes.lastInsertRowid);
    }

    const now = new Date();
    const ymd = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
    const rand = String(Math.floor(1000 + Math.random() * 9000));
    const number = `DZ221-${ymd}-${rand}`;

    const oRes = db
      .prepare(
        `INSERT INTO orders (
          number, customer_id, customer_name, customer_email, customer_phone,
          address, city, delivery_zone, payment_method, debit_phone, card_holder,
          payment_status, status, subtotal, shipping, total, note, idempotency_key
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'En attente', 'En attente', ?, ?, ?, ?, ?)`
      )
      .run(
        number,
        customerId,
        customerName,
        customerEmail,
        customerPhone,
        address,
        city,
        deliveryZone || city,
        paymentMethod,
        debitPhone,
        cardHolder,
        subtotal,
        shipping,
        total,
        note,
        idempotencyKey || null
      );
    const orderId = Number(oRes.lastInsertRowid);

    const insItem = db.prepare(
      `INSERT INTO order_items (
        order_id, product_id, variant_id, product_name, color_name, size, sku, image, unit_price, quantity, line_total
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const it of resolvedItems) {
      insItem.run(
        orderId,
        it.product_id,
        it.variant_id,
        it.product_name,
        it.color_name,
        it.size,
        it.sku,
        it.image,
        it.unit_price,
        it.quantity,
        it.line_total
      );
    }

    db.prepare(
      'INSERT INTO order_history (order_id, action, old_status, new_status, note, actor_email) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(orderId, 'Commande créée', null, 'En attente', note || 'Commande passée sur la boutique', customerEmail);

    db.exec('COMMIT');

    return {
      replayed: false,
      order: {
        id: orderId,
        number,
        customer_name: customerName,
        customer_email: customerEmail,
        customer_phone: customerPhone,
        status: 'En attente',
        subtotal,
        shipping,
        total,
        currency: 'FCFA',
        payment_method: paymentMethod,
        debit_phone: debitPhone,
        card_holder: cardHolder,
        items: resolvedItems,
        created_at: new Date().toISOString()
      }
    };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function setOrderPaymentToken(db, orderId, provider, token) {
  db.prepare(
    "UPDATE orders SET payment_provider = ?, payment_token = ?, updated_at = datetime('now') WHERE id = ?"
  ).run(String(provider || ''), String(token || ''), Number(orderId));
}

export function findOrderByPaymentRef(db, { txRef = '', orderNumber = '' } = {}) {
  const cleanRef = String(txRef || '').trim();
  const rawOrderNum = String(orderNumber || '').trim().toUpperCase();
  const derivedOrderNum =
    rawOrderNum ||
    ((cleanRef.match(/^(DZ221-\d+)/i) || [])[1] || '').toUpperCase();

  let target = cleanRef
    ? db.prepare('SELECT * FROM orders WHERE payment_token = ?').get(cleanRef)
    : null;
  if (!target && derivedOrderNum) {
    target = db.prepare('SELECT * FROM orders WHERE number = ?').get(derivedOrderNum);
  }
  return target || null;
}

export function applyDexpayPaymentResult(
  db,
  {
    reference = '',
    orderNumber = '',
    transactionId = '',
    operator = 'wave',
    status = 'pending',
    amount = 0,
    currency = '',
    source = 'dexpay-verify',
    reason = ''
  }
) {
  const initialTarget = findOrderByPaymentRef(db, { txRef: reference, orderNumber });
  if (!initialTarget) return null;

  const outcome = String(status || 'pending').trim().toLowerCase();
  const cleanRef = String(reference || '').trim();
  const cleanTxId = String(transactionId || '').trim();
  const cleanOperator = String(operator || 'wave').trim();
  const cleanCurrency = String(currency || '').trim().toUpperCase();
  const numericAmount = Number(amount || 0);
  const cleanActor = sanitizeText(source, 80) || 'dexpay';

  db.exec('BEGIN IMMEDIATE');
  try {
    const target = db.prepare('SELECT * FROM orders WHERE id = ?').get(initialTarget.id);
    if (!target) {
      db.exec('COMMIT');
      return null;
    }

    if (target.payment_status === 'Payée') {
      db.exec('COMMIT');
      return {
        ok: true,
        alreadyPaid: true,
        outcome: 'successful',
        order: target
      };
    }

    if (outcome === 'successful') {
      if (cleanCurrency !== 'XOF' || !Number.isFinite(numericAmount) || numericAmount < Number(target.total)) {
        const mismatchMsg = `Montant ou devise invalide (reçu: ${numericAmount} ${cleanCurrency || '?'}, attendu: ${target.total} XOF)`;
        db.prepare(
          "UPDATE orders SET payment_provider = 'dexpay', payment_last_error = ?, updated_at = datetime('now') WHERE id = ?"
        ).run(mismatchMsg.slice(0, 240), target.id);
        db.prepare(
          'INSERT INTO order_history (order_id, action, old_status, new_status, note, actor_email) VALUES (?, ?, ?, ?, ?, ?)'
        ).run(
          target.id,
          'Paiement DexPay rejeté (contrôle serveur)',
          target.status,
          target.status,
          mismatchMsg,
          cleanActor
        );
        db.exec('COMMIT');
        return {
          ok: false,
          alreadyPaid: false,
          amountMismatch: true,
          outcome: 'failed',
          error: mismatchMsg,
          order: db.prepare('SELECT * FROM orders WHERE id = ?').get(target.id)
        };
      }

      const nextStatus = target.status === 'En attente' ? 'Confirmée' : target.status;
      db.prepare(
        `UPDATE orders
         SET payment_provider = 'dexpay',
             payment_token = COALESCE(NULLIF(?, ''), payment_token),
             payment_tx_id = COALESCE(NULLIF(?, ''), payment_tx_id),
             payment_reference = COALESCE(NULLIF(?, ''), payment_reference),
             payment_last_error = '',
             payment_status = 'Payée',
             status = ?,
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(cleanRef, cleanTxId, cleanRef, nextStatus, target.id);

      const detailNote = `Transaction #${cleanTxId || '-'} · Réf ${cleanRef || '-'} (${cleanOperator})`;
      db.prepare(
        'INSERT INTO order_history (order_id, action, old_status, new_status, note, actor_email) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(
        target.id,
        'Paiement Wave confirmé via DexPay',
        target.status,
        nextStatus,
        detailNote,
        cleanActor
      );
      db.exec('COMMIT');
      return {
        ok: true,
        alreadyPaid: false,
        outcome: 'successful',
        order: db.prepare('SELECT * FROM orders WHERE id = ?').get(target.id)
      };
    }

    if (outcome === 'failed' || outcome === 'cancelled') {
      const nextPaymentStatus = outcome === 'cancelled' ? 'Annulée' : 'Échouée';
      const defaultMsg =
        outcome === 'cancelled'
          ? 'Paiement annulé lors du passage sur Wave / DexPay.'
          : 'Paiement refusé ou échoué sur Wave / DexPay.';
      const errMsg = sanitizeText(reason || defaultMsg, 240);

      db.prepare(
        `UPDATE orders
         SET payment_provider = 'dexpay',
             payment_tx_id = COALESCE(NULLIF(?, ''), payment_tx_id),
             payment_reference = COALESCE(NULLIF(?, ''), payment_reference),
             payment_last_error = ?,
             payment_status = ?,
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(cleanTxId, cleanRef, errMsg, nextPaymentStatus, target.id);

      if (target.payment_status !== nextPaymentStatus) {
        db.prepare(
          'INSERT INTO order_history (order_id, action, old_status, new_status, note, actor_email) VALUES (?, ?, ?, ?, ?, ?)'
        ).run(
          target.id,
          outcome === 'cancelled' ? 'Paiement DexPay annulé' : 'Paiement DexPay échoué',
          target.status,
          target.status,
          errMsg,
          cleanActor
        );
      }
      db.exec('COMMIT');
      return {
        ok: false,
        alreadyPaid: false,
        outcome,
        order: db.prepare('SELECT * FROM orders WHERE id = ?').get(target.id)
      };
    }

    // Statut en attente (pending)
    db.prepare(
      `UPDATE orders
       SET payment_provider = 'dexpay',
           payment_tx_id = COALESCE(NULLIF(?, ''), payment_tx_id),
           payment_status = 'En attente',
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(cleanTxId, target.id);

    db.exec('COMMIT');
    return {
      ok: false,
      alreadyPaid: false,
      outcome: 'pending',
      order: db.prepare('SELECT * FROM orders WHERE id = ?').get(target.id)
    };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function getOrderDetails(db, id) {
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(Number(id));
  if (!order) return null;
  const items = db.prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY id ASC').all(order.id);
  const history = db
    .prepare('SELECT * FROM order_history WHERE order_id = ? ORDER BY id DESC')
    .all(order.id);
  return { ...order, items, history };
}

export function updateOrderAdmin(db, id, patch, actorEmail) {
  const existing = getOrderDetails(db, id);
  if (!existing) throw new Error('Commande introuvable.');

  const newStatus = patch.status && ORDER_STATUSES.includes(patch.status) ? patch.status : existing.status;
  const newPaymentStatus = sanitizeText(patch.payment_status || existing.payment_status, 40);
  const newPaymentMethod = sanitizeText(patch.payment_method || existing.payment_method, 100);
  const newAddress = patch.address !== undefined ? sanitizeText(patch.address, 300) : existing.address;
  const newCity = patch.city !== undefined ? sanitizeText(patch.city, 80) : existing.city;
  const newDeliveryZone =
    patch.delivery_zone !== undefined ? sanitizeText(patch.delivery_zone, 120) : existing.delivery_zone;
  const newNote = patch.note !== undefined ? sanitizeText(patch.note, 600) : existing.note;

  const wasRestocked = RESTOCK_STATUSES.has(existing.status);
  const willRestock = RESTOCK_STATUSES.has(newStatus);

  db.exec('BEGIN IMMEDIATE');
  try {
    // Gestion exacte du stock lors des transitions Annulée / Remboursée <-> Active
    if (!wasRestocked && willRestock) {
      for (const it of existing.items) {
        if (it.variant_id) {
          db.prepare('UPDATE product_variants SET stock = stock + ? WHERE id = ?').run(it.quantity, it.variant_id);
        }
      }
    } else if (wasRestocked && !willRestock) {
      for (const it of existing.items) {
        if (it.variant_id) {
          const v = db.prepare('SELECT stock FROM product_variants WHERE id = ?').get(it.variant_id);
          if (!v || v.stock < it.quantity) {
            throw new Error(
              `Stock insuffisant pour rouvrir la commande : ${it.product_name} (${it.size}) — stock actuel ${v ? v.stock : 0}.`
            );
          }
          db.prepare('UPDATE product_variants SET stock = stock - ? WHERE id = ?').run(it.quantity, it.variant_id);
        }
      }
    }

    db.prepare(
      `UPDATE orders
       SET status = ?, payment_status = ?, payment_method = ?, address = ?, city = ?,
           delivery_zone = ?, note = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(newStatus, newPaymentStatus, newPaymentMethod, newAddress, newCity, newDeliveryZone, newNote, existing.id);

    const actions = [];
    if (newStatus !== existing.status) actions.push(`Statut : ${existing.status} → ${newStatus}`);
    if (newPaymentStatus !== existing.payment_status) actions.push(`Paiement : ${newPaymentStatus}`);
    if (newAddress !== existing.address) actions.push('Adresse modifiée');
    if (newNote !== existing.note && newNote) actions.push('Note mise à jour');

    db.prepare(
      'INSERT INTO order_history (order_id, action, old_status, new_status, note, actor_email) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(
      existing.id,
      actions.join(' · ') || 'Mise à jour commande',
      existing.status,
      newStatus,
      newNote,
      actorEmail
    );

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return getOrderDetails(db, existing.id);
}

export function deleteOrderAdmin(db, id) {
  const existing = getOrderDetails(db, id);
  if (!existing) throw new Error('Commande introuvable.');
  db.exec('BEGIN IMMEDIATE');
  try {
    // Si la commande n'était pas déjà annulée/remboursée, restituer le stock
    if (!RESTOCK_STATUSES.has(existing.status)) {
      for (const it of existing.items) {
        if (it.variant_id) {
          db.prepare('UPDATE product_variants SET stock = stock + ? WHERE id = ?').run(it.quantity, it.variant_id);
        }
      }
    }
    db.prepare('DELETE FROM orders WHERE id = ?').run(existing.id);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return true;
}

export function recordAudit(db, actor, action, targetType = '', targetId = '', details = {}) {
  db.prepare(
    'INSERT INTO audit_logs (actor_email, actor_role, action, target_type, target_id, details_json) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(
    actor?.email || 'système',
    actor?.role || 'system',
    action,
    targetType,
    String(targetId || ''),
    JSON.stringify(details || {})
  );
}

export function getDashboardData(db, period = 'day') {
  const revenueRow = db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN status NOT IN ('Annulée', 'Remboursée') THEN total ELSE 0 END), 0) AS revenue_active,
         COALESCE(SUM(CASE WHEN status = 'Livrée' OR payment_status = 'Payée' THEN total ELSE 0 END), 0) AS revenue_collected,
         COUNT(*) AS total_orders,
         SUM(CASE WHEN status = 'En attente' THEN 1 ELSE 0 END) AS pending_orders
       FROM orders`
    )
    .get();

  const statusRows = db
    .prepare('SELECT status, COUNT(*) AS count, COALESCE(SUM(total), 0) AS total FROM orders GROUP BY status')
    .all();

  const groupFmt =
    period === 'month' ? '%Y-%m' : period === 'week' ? '%Y-S%W' : '%Y-%m-%d';
  const chartRows = db
    .prepare(
      `SELECT strftime('${groupFmt}', created_at) AS label,
              COUNT(*) AS orders,
              COALESCE(SUM(total), 0) AS revenue
       FROM orders
       WHERE status NOT IN ('Annulée', 'Remboursée')
       GROUP BY label
       ORDER BY label ASC
       LIMIT 30`
    )
    .all();

  const topProducts = db
    .prepare(
      `SELECT oi.product_name,
              MAX(oi.image) AS image,
              SUM(oi.quantity) AS units,
              SUM(oi.line_total) AS revenue
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
       WHERE o.status NOT IN ('Annulée', 'Remboursée')
       GROUP BY oi.product_name
       ORDER BY revenue DESC
       LIMIT 6`
    )
    .all();

  const analyticsRows = db
    .prepare(
      `SELECT event_type, COUNT(*) AS count, COUNT(DISTINCT visitor_id) AS unique_visitors
       FROM analytics_events
       GROUP BY event_type`
    )
    .all();

  const byType = {};
  for (const r of analyticsRows) byType[r.event_type] = r;

  const visits = byType.visit?.count || 0;
  const uniqueVisitors =
    db.prepare("SELECT COUNT(DISTINCT visitor_id) AS c FROM analytics_events WHERE visitor_id != ''").get().c || 0;
  const productViews = byType.product_view?.count || 0;
  const addToCart = byType.add_to_cart?.count || 0;
  const checkoutStart = byType.checkout_start?.count || 0;
  const activeOrders =
    db.prepare("SELECT COUNT(*) AS c FROM orders WHERE status NOT IN ('Annulée', 'Remboursée')").get().c || 0;
  const conversionRate = visits > 0 ? Number(((activeOrders / visits) * 100).toFixed(2)) : 0;
  const abandonedCarts = Math.max(0, Math.max(addToCart, checkoutStart) - activeOrders);

  const unreadMessages = db.prepare('SELECT COUNT(*) AS c FROM messages WHERE is_read = 0').get().c || 0;
  const totalCustomers = db.prepare('SELECT COUNT(*) AS c FROM customers').get().c || 0;
  const totalProducts = db.prepare('SELECT COUNT(*) AS c FROM products WHERE active = 1').get().c || 0;

  return {
    kpis: {
      revenue_collected: revenueRow.revenue_collected || 0,
      revenue_active: revenueRow.revenue_active || 0,
      total_orders: revenueRow.total_orders || 0,
      pending_orders: revenueRow.pending_orders || 0,
      unread_messages: unreadMessages,
      total_customers: totalCustomers,
      active_products: totalProducts
    },
    orders_by_status: statusRows,
    sales_chart: chartRows,
    top_products: topProducts,
    analytics: {
      visits,
      unique_visitors: uniqueVisitors,
      product_views: productViews,
      add_to_cart: addToCart,
      conversion_rate: conversionRate,
      abandoned_carts: abandonedCarts
    }
  };
}

export function claimOrderPayout(db, orderId) {
  const r = db
    .prepare("UPDATE orders SET payout_status = 'En cours', payout_error = '' WHERE id = ? AND payment_status = 'Payée' AND payout_status IN ('', 'Erreur')")
    .run(Number(orderId));
  if (!r.changes) return null;
  return db.prepare('SELECT * FROM orders WHERE id = ?').get(Number(orderId));
}

export function finalizeOrderPayout(db, orderId, { ok, ref = '', error = '' }) {
  const cur = db.prepare('SELECT status FROM orders WHERE id = ?').get(Number(orderId));
  if (!cur) return;
  const errTxt = ok ? '' : String(error || '').slice(0, 240);
  db.prepare('UPDATE orders SET payout_status = ?, payout_ref = ?, payout_error = ? WHERE id = ?')
    .run(ok ? 'Envoyé' : 'Erreur', String(ref || ''), errTxt, Number(orderId));
  db.prepare('INSERT INTO order_history (order_id, action, old_status, new_status, note, actor_email) VALUES (?, ?, ?, ?, ?, ?)')
    .run(Number(orderId), ok ? 'Versement automatique vers mon Wave' : 'Échec versement vers mon Wave', cur.status, cur.status, ok ? 'Réf ' + ref : errTxt, 'système');
}
