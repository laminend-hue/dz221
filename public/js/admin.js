const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

const ORDER_STATUSES = [
  'En attente',
  'Confirmée',
  'En préparation',
  'Expédiée',
  'Livrée',
  'Annulée',
  'Remboursée'
];
const PAYMENT_STATUSES = ['En attente', 'Payée', 'Remboursée'];
const CATEGORIES = ['Vêtements', 'Sneakers', 'Accessoires'];

const TAB_LABELS = {
  dashboard: 'Tableau de bord',
  orders: 'Commandes',
  products: 'Produits',
  messages: 'Messages',
  customers: 'Clients',
  emails: 'Emails & Gmail',
  settings: 'Paramètres',
  users: 'Accès & rôles',
  audit: 'Journal d’activité'
};

const STATUS_TO_TEMPLATE = {
  'En attente': 'order_confirm',
  'Confirmée': 'order_confirm',
  'En préparation': 'order_preparing',
  'Expédiée': 'order_shipped',
  'Livrée': 'order_delivered',
  'Annulée': 'order_cancelled',
  'Remboursée': 'order_refunded'
};

const app = {
  admin: null,
  csrfToken: '',
  tab: 'dashboard',
  period: 'day',
  templates: [],
  settings: {},
  ordersTimer: null,
  orderFilters: { q: '', status: '', from: '', to: '' },
  customerSearch: ''
};

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtPrice(v) {
  const cur = app.settings.currency || 'FCFA';
  return `${Math.round(Number(v) || 0).toLocaleString('fr-FR')} ${cur}`;
}

function fmtDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso.includes('T') ? iso : iso.replace(' ', 'T') + 'Z');
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function statusClass(st) {
  const map = {
    'En attente': 'st-pending',
    'Confirmée': 'st-confirmed',
    'En préparation': 'st-preparing',
    'Expédiée': 'st-shipped',
    'Livrée': 'st-delivered',
    'Annulée': 'st-cancelled',
    'Remboursée': 'st-refunded'
  };
  return map[st] || 'st-pending';
}

function toast(msg) {
  const el = $('#admin-toast');
  el.textContent = msg;
  el.classList.add('is-visible');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove('is-visible'), 2800);
}

async function api(url, opts = {}) {
  const method = opts.method || 'GET';
  const headers = { ...(opts.headers || {}) };
  if (method !== 'GET' && method !== 'HEAD') {
    headers['X-CSRF-Token'] = app.csrfToken;
    if (!(opts.body instanceof ArrayBuffer) && !(opts.body instanceof Uint8Array) && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
  }
  const res = await fetch(url, { ...opts, method, headers });
  if (res.status === 401) {
    stopAutoRefresh();
    window.location.href = '/admin/login';
    throw new Error('Session expirée.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Erreur HTTP ${res.status}`);
  return data;
}

/* =========================================================
   MOTEUR GMAIL EN 1 CLIC + LOGO TRANSPARENT EN IMAGE HTML
   ========================================================= */
const PUBLIC_GITHUB_LOGO_URL =
  'https://raw.githubusercontent.com/laminend-hue/dz221/main/public/img/logo-email-transparent.png';

function getEmailLogoUrl() {
  const isLocal = /^(localhost|127\.0\.0\.1|0\.0\.0\.0)$/i.test(window.location.hostname);
  if (!isLocal && window.location.protocol === 'https:') {
    return `${window.location.origin}/img/logo-email-transparent.png`;
  }
  return PUBLIC_GITHUB_LOGO_URL;
}

function buildLuxuryEmailHtml(subject, plainBody) {
  const brand = esc(app.settings.brand_name || 'DRIP ZONE 221');
  const city = esc(app.settings.city || 'Dakar, Sénégal');
  const email = esc(app.settings.email || 'owele60@gmail.com');
  const logoUrl = getEmailLogoUrl();
  const formattedBody = esc(plainBody || '').replace(/\n/g, '<br/>');

  return `
<div style="font-family:Arial,'Helvetica Neue',sans-serif;color:#171714;max-width:600px;margin:0 auto;padding:24px 20px;background:#ffffff;">
  <div style="text-align:center;padding-bottom:18px;border-bottom:1px solid #e6e6e2;margin-bottom:22px;">
    <img src="${logoUrl}" alt="${brand}" width="150" style="display:block;margin:0 auto;max-width:150px;height:auto;border:0;background:transparent;" />
  </div>
  <div style="font-size:14px;line-height:1.7;color:#171714;">
    ${formattedBody}
  </div>
  <div style="margin-top:26px;padding-top:14px;border-top:1px solid #e6e6e2;font-size:11px;color:#77776e;text-align:center;letter-spacing:0.06em;text-transform:uppercase;">
    ${brand} · Maison de Luxe · ${city} · ${email}
  </div>
</div>`.trim();
}

async function copyHtmlEmailToClipboard(subject, plainBody) {
  const html = buildLuxuryEmailHtml(subject, plainBody);
  try {
    if (navigator.clipboard && window.ClipboardItem) {
      const item = new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([plainBody || ''], { type: 'text/plain' })
      });
      await navigator.clipboard.write([item]);
      return true;
    }
  } catch { /* fallback below */ }
  return false;
}

function buildGmailComposeUrl(to, subject, body) {
  const params = new URLSearchParams({
    view: 'cm',
    fs: '1',
    to: to || '',
    su: subject || ''
  });
  if (body) params.set('body', body);
  return `https://mail.google.com/mail/?${params.toString()}`;
}

async function openGmailWithLogo(to, subject, plainBody) {
  const copied = await copyHtmlEmailToClipboard(subject, plainBody);
  if (copied) {
    toast('Logo transparent + email HTML copiés ✓ Faites Ctrl+V dans Gmail');
    window.open(buildGmailComposeUrl(to, subject, ''), '_blank', 'noopener,noreferrer');
  } else {
    window.open(buildGmailComposeUrl(to, subject, plainBody), '_blank', 'noopener,noreferrer');
  }
}

function renderTemplateText(tplStr, vars) {
  return String(tplStr || '').replace(/\{\{(\w+)\}\}/g, (_, k) => (vars[k] !== undefined ? String(vars[k]) : ''));
}

function getTemplateByKey(key) {
  return app.templates.find((t) => t.key === key) || {
    subject: 'DRIP ZONE 221 — Commande {{number}}',
    body: 'Bonjour {{customer_name}},\n\nVotre commande {{number}} ({{total}}) a été mise à jour.\n{{note}}'
  };
}

function orderToTemplateVars(order, overrideNote) {
  const itemsText = (order.items || [])
    .map((it) => `• ${it.product_name} (${it.color_name || 'Std'}, ${it.size || 'TU'}) × ${it.quantity} — ${fmtPrice(it.line_total)}`)
    .join('\n');
  const noteVal = overrideNote !== undefined ? overrideNote : order.note || '';
  return {
    number: order.number,
    total: fmtPrice(order.total),
    subtotal: fmtPrice(order.subtotal),
    shipping: order.shipping === 0 ? 'Offerte' : fmtPrice(order.shipping),
    customer_name: order.customer_name,
    items: itemsText || '—',
    address: `${order.address}${order.delivery_zone ? ` (${order.delivery_zone})` : ''}`,
    payment_method: order.payment_method,
    note: noteVal ? `\nNote : ${noteVal}` : ''
  };
}

function getOrderEmailPayload(order, statusOverride, noteOverride, templateKeyOverride = null) {
  const tplKey = templateKeyOverride || STATUS_TO_TEMPLATE[statusOverride || order.status] || 'order_confirm';
  const tpl = getTemplateByKey(tplKey);
  const vars = orderToTemplateVars(order, noteOverride);
  return {
    to: order.customer_email,
    subject: renderTemplateText(tpl.subject, vars),
    body: renderTemplateText(tpl.body, vars)
  };
}

function buildOrderGmailUrl(order, statusOverride, noteOverride, templateKeyOverride = null) {
  const p = getOrderEmailPayload(order, statusOverride, noteOverride, templateKeyOverride);
  return buildGmailComposeUrl(p.to, p.subject, p.body);
}

function openOrderGmailWithLogo(order, statusOverride, noteOverride, templateKeyOverride = null) {
  const p = getOrderEmailPayload(order, statusOverride, noteOverride, templateKeyOverride);
  return openGmailWithLogo(p.to, p.subject, p.body);
}

/* =========================================================
   MODALE & AUTO-REFRESH
   ========================================================= */
function openModal(title, html) {
  $('#modal-title').textContent = title;
  $('#modal-body').innerHTML = html;
  const m = $('#admin-modal');
  m.classList.add('is-open');
  m.setAttribute('aria-hidden', 'false');
}

function closeModal() {
  const m = $('#admin-modal');
  m.classList.remove('is-open');
  m.setAttribute('aria-hidden', 'true');
  $('#modal-body').innerHTML = '';
}

function stopAutoRefresh() {
  if (app.ordersTimer) {
    clearInterval(app.ordersTimer);
    app.ordersTimer = null;
  }
}

function syncOrdersTimer() {
  stopAutoRefresh();
  if (app.tab === 'orders') {
    app.ordersTimer = setInterval(() => {
      if (app.tab === 'orders' && !$('#admin-modal').classList.contains('is-open')) {
        renderOrdersTab(true);
        refreshBadges();
      }
    }, 15000);
  }
}

async function refreshBadges() {
  try {
    const me = await api('/api/admin/me');
    const bOrd = $('#badge-orders');
    const bMsg = $('#badge-messages');
    bOrd.textContent = String(me.badges.pending_orders || 0);
    bOrd.hidden = !me.badges.pending_orders;
    bMsg.textContent = String(me.badges.unread_messages || 0);
    bMsg.hidden = !me.badges.unread_messages;
  } catch { /* ignore */ }
}

async function logout() {
  stopAutoRefresh();
  try { await api('/api/admin/logout', { method: 'POST', body: '{}' }); } catch { /* ignore */ }
  window.location.href = '/admin/login';
}

/* =========================================================
   ONGLET 1 : TABLEAU DE BORD + ANALYTICS
   ========================================================= */
function buildAreaSvg(rows) {
  if (!rows.length) {
    return '<div class="mono-label" style="padding:40px;text-align:center;color:var(--muted)">Aucune donnée sur cette période</div>';
  }
  const w = 640;
  const h = 210;
  const padX = 32;
  const padY = 24;
  const maxVal = Math.max(...rows.map((r) => r.revenue), 1);
  const pts = rows.map((r, i) => {
    const x = rows.length === 1 ? w / 2 : padX + (i / (rows.length - 1)) * (w - padX * 2);
    const y = h - padY - (r.revenue / maxVal) * (h - padY * 2);
    return { x, y, ...r };
  });
  const lineD = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
  const areaD = `${lineD} L ${pts[pts.length - 1].x.toFixed(1)} ${h - padY} L ${pts[0].x.toFixed(1)} ${h - padY} Z`;

  return `
    <svg viewBox="0 0 ${w} ${h}" class="svg-chart" role="img" aria-label="Courbe des ventes">
      <defs>
        <linearGradient id="limeArea" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#c4ef62" stop-opacity="0.62"/>
          <stop offset="100%" stop-color="#c4ef62" stop-opacity="0.03"/>
        </linearGradient>
      </defs>
      <path d="${areaD}" fill="url(#limeArea)" />
      <path d="${lineD}" fill="none" stroke="#171714" stroke-width="2.5" stroke-linejoin="round" />
      ${pts.map((p) => `
        <circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="4.5" fill="#c4ef62" stroke="#171714" stroke-width="2">
          <title>${esc(p.label)} : ${fmtPrice(p.revenue)} (${p.orders} cmd)</title>
        </circle>
        <text x="${p.x.toFixed(1)}" y="${h - 6}" text-anchor="middle" font-size="9" fill="#77776e" font-family="DM Mono">${esc(p.label.slice(-5))}</text>
      `).join('')}
    </svg>
  `;
}

async function renderDashboardTab() {
  const data = await api(`/api/admin/dashboard?period=${encodeURIComponent(app.period)}`);
  const { kpis, orders_by_status, sales_chart, top_products, analytics } = data;
  const maxTop = Math.max(...top_products.map((t) => t.revenue), 1);

  $('#admin-view').innerHTML = `
    <div class="brand-banner">
      <div>
        <span class="mono-label">DRIP ZONE 221 · CONSOLE DIRECTION</span>
        <h1>Vue d’ensemble de la maison.</h1>
      </div>
      <div class="actions-row">
        <button type="button" class="btn-pill btn-lime" id="dash-new-product">+ Nouvelle pièce</button>
        <button type="button" class="btn-pill btn-outline" id="dash-go-orders">Voir commandes</button>
      </div>
    </div>

    <div class="kpi-grid">
      <div class="kpi-card">
        <span class="mono-label kpi-label">CA ENCAISSÉ</span>
        <div class="kpi-val">${fmtPrice(kpis.revenue_collected)}</div>
        <div class="kpi-sub">Volume actif : ${fmtPrice(kpis.revenue_active)}</div>
      </div>
      <div class="kpi-card">
        <span class="mono-label kpi-label">COMMANDES</span>
        <div class="kpi-val">${kpis.total_orders}</div>
        <div class="kpi-sub">${kpis.pending_orders} en attente de validation</div>
      </div>
      <div class="kpi-card">
        <span class="mono-label kpi-label">CLIENTS &amp; CATALOGUE</span>
        <div class="kpi-val">${kpis.total_customers}</div>
        <div class="kpi-sub">${kpis.active_products} pièces actives en boutique</div>
      </div>
      <div class="kpi-card">
        <span class="mono-label kpi-label">MESSAGES NON LUS</span>
        <div class="kpi-val">${kpis.unread_messages}</div>
        <div class="kpi-sub">Conciergerie · ${esc(app.settings.email || 'owele60@gmail.com')}</div>
      </div>
    </div>

    <div class="grid-2">
      <div class="card">
        <div class="card-head">
          <h2>Évolution des ventes</h2>
          <div class="actions-row">
            ${['day', 'week', 'month'].map((p) => `
              <button type="button" class="btn-pill btn-sm ${app.period === p ? 'btn-dark' : 'btn-outline'} js-period" data-p="${p}">
                ${p === 'day' ? 'Jour' : p === 'week' ? 'Semaine' : 'Mois'}
              </button>
            `).join('')}
          </div>
        </div>
        ${buildAreaSvg(sales_chart)}
      </div>

      <div class="card">
        <div class="card-head"><h2>Commandes par statut</h2></div>
        ${orders_by_status.length ? orders_by_status.map((s) => `
          <div class="bar-row">
            <div class="bar-label">
              <span class="status-pill ${statusClass(s.status)}">${esc(s.status)}</span>
              <span class="mono-label">${s.count} · ${fmtPrice(s.total)}</span>
            </div>
            <div class="bar-track"><div class="bar-fill" style="width:${Math.min(100, Math.round((s.count / Math.max(kpis.total_orders, 1)) * 100))}%"></div></div>
          </div>
        `).join('') : '<p class="mono-label" style="color:var(--muted)">Aucune commande enregistrée.</p>'}
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <h2>Meilleures ventes (hors annulées / remboursées)</h2>
      </div>
      ${top_products.length ? top_products.map((tp) => `
        <div class="bar-row">
          <div class="bar-label">
            <strong>${esc(tp.product_name)}</strong>
            <span class="mono-label">${tp.units} unité(s) · ${fmtPrice(tp.revenue)}</span>
          </div>
          <div class="bar-track"><div class="bar-fill" style="background:var(--lime);width:${Math.round((tp.revenue / maxTop) * 100)}%"></div></div>
        </div>
      `).join('') : '<p class="mono-label" style="color:var(--muted)">Aucune vente comptabilisée.</p>'}
    </div>

    <div class="card">
      <div class="card-head">
        <h2>Analytics boutique en temps réel</h2>
        <button type="button" id="reset-analytics-btn" class="btn-pill btn-danger btn-sm">Réinitialiser les stats</button>
      </div>
      <div class="analytics-grid">
        <div class="mini-stat"><span class="mono-label">Visites</span><strong>${analytics.visits}</strong></div>
        <div class="mini-stat"><span class="mono-label">Visiteurs uniques</span><strong>${analytics.unique_visitors}</strong></div>
        <div class="mini-stat"><span class="mono-label">Vues produits</span><strong>${analytics.product_views}</strong></div>
        <div class="mini-stat"><span class="mono-label">Ajouts panier</span><strong>${analytics.add_to_cart}</strong></div>
        <div class="mini-stat"><span class="mono-label">Conversion</span><strong>${analytics.conversion_rate} %</strong></div>
        <div class="mini-stat"><span class="mono-label">Paniers abandonnés</span><strong>${analytics.abandoned_carts}</strong></div>
      </div>
    </div>
  `;

  $$('.js-period').forEach((b) => b.addEventListener('click', () => {
    app.period = b.dataset.p;
    renderDashboardTab();
  }));
  $('#dash-new-product').addEventListener('click', () => switchTab('products', () => openProductModal(null)));
  $('#dash-go-orders').addEventListener('click', () => switchTab('orders'));
  $('#reset-analytics-btn').addEventListener('click', async () => {
    if (!confirm('Réinitialiser toutes les statistiques de visites et conversions ?')) return;
    await api('/api/admin/analytics/reset', { method: 'POST', body: '{}' });
    toast('Statistiques réinitialisées ✓');
    renderDashboardTab();
  });
}

/* =========================================================
   ONGLET 2 : COMMANDES + GMAIL EN 1 CLIC
   ========================================================= */
async function renderOrdersTab(silent = false) {
  const qs = new URLSearchParams();
  if (app.orderFilters.q) qs.set('q', app.orderFilters.q);
  if (app.orderFilters.status) qs.set('status', app.orderFilters.status);
  if (app.orderFilters.from) qs.set('from', app.orderFilters.from);
  if (app.orderFilters.to) qs.set('to', app.orderFilters.to);

  const { orders } = await api(`/api/admin/orders?${qs.toString()}`);

  const rowsHtml = orders.length
    ? orders.map((o) => `
      <tr>
        <td><strong>${esc(o.number)}</strong><br/><span class="mono-label" style="color:var(--muted)">${fmtDate(o.created_at)}</span></td>
        <td><strong>${esc(o.customer_name)}</strong><br/><span style="color:var(--muted);font-size:12px">${esc(o.customer_email)}</span></td>
        <td><span class="status-pill ${statusClass(o.status)}">${esc(o.status)}</span></td>
        <td>
          <span class="mono-label">${esc(o.payment_status)}</span>
          ${o.disburse_status === 'Effectué'
            ? '<br/><span class="status-pill st-delivered" style="margin-top:4px">Retrait Wave ✓</span>'
            : o.disburse_status === 'Erreur'
              ? '<br/><span class="status-pill st-cancelled" style="margin-top:4px">Retrait erreur</span>'
              : ''}
        </td>
        <td><strong>${fmtPrice(o.total)}</strong></td>
        <td>
          <div class="actions-row">
            ${o.status === 'En attente' ? `<button type="button" class="btn-pill btn-lime btn-sm js-validate-gmail" data-id="${o.id}">✓ Valider &amp; ouvrir Gmail ↗</button>` : ''}
            <button type="button" class="btn-pill btn-dark btn-sm js-order-detail" data-id="${o.id}">Détails</button>
            <button type="button" class="btn-pill btn-outline btn-sm js-order-gmail-direct" data-id="${o.id}">Gmail ↗</button>
          </div>
        </td>
      </tr>
    `).join('')
    : '<tr><td colspan="6" style="text-align:center;color:var(--muted);padding:28px">Aucune commande trouvée.</td></tr>';

  if (silent && $('#orders-tbody')) {
    $('#orders-tbody').innerHTML = rowsHtml;
    bindOrderRowEvents(orders);
    return;
  }

  $('#admin-view').innerHTML = `
    <div class="card">
      <div class="card-head">
        <h2>Commandes (actualisation auto 15 s)</h2>
        <button type="button" class="btn-pill btn-outline btn-sm" id="orders-refresh-btn">Actualiser</button>
      </div>
      <div class="toolbar">
        <input id="ord-q" type="search" placeholder="Rechercher n°, nom, email, tél…" value="${esc(app.orderFilters.q)}" />
        <select id="ord-status">
          <option value="">Tous les statuts</option>
          ${ORDER_STATUSES.map((s) => `<option value="${esc(s)}" ${app.orderFilters.status === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}
        </select>
        <input id="ord-from" type="date" value="${esc(app.orderFilters.from)}" />
        <input id="ord-to" type="date" value="${esc(app.orderFilters.to)}" />
        <button type="button" id="ord-filter-btn" class="btn-pill btn-dark btn-sm">Filtrer</button>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Commande</th>
              <th>Client</th>
              <th>Statut</th>
              <th>Paiement</th>
              <th>Total</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody id="orders-tbody">${rowsHtml}</tbody>
        </table>
      </div>
    </div>
  `;

  $('#orders-refresh-btn').addEventListener('click', () => renderOrdersTab(false));
  $('#ord-filter-btn').addEventListener('click', () => {
    app.orderFilters = {
      q: $('#ord-q').value.trim(),
      status: $('#ord-status').value,
      from: $('#ord-from').value,
      to: $('#ord-to').value
    };
    renderOrdersTab(false);
  });
  bindOrderRowEvents(orders);
}

function bindOrderRowEvents(orders = []) {
  $$('.js-order-detail').forEach((b) => b.addEventListener('click', () => openOrderModal(Number(b.dataset.id))));
  $$('.js-order-gmail-direct').forEach((b) => b.addEventListener('click', () => {
    const o = orders.find((x) => x.id === Number(b.dataset.id));
    if (o) openOrderGmailWithLogo(o);
  }));
  $$('.js-validate-gmail').forEach((b) => b.addEventListener('click', async () => {
    const id = Number(b.dataset.id);
    try {
      const { order } = await api(`/api/admin/orders/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'Confirmée' })
      });
      await openOrderGmailWithLogo(order, 'Confirmée');
      renderOrdersTab(false);
      refreshBadges();
    } catch (err) {
      toast(err.message);
    }
  }));
}

async function openOrderModal(orderId) {
  const { order } = await api(`/api/admin/orders/${orderId}`);

  const html = `
    <div class="form-grid-2" style="margin-bottom:16px">
      <div>
        <span class="mono-label" style="color:var(--muted)">CLIENT</span>
        <p style="margin:6px 0"><strong>${esc(order.customer_name)}</strong><br/>${esc(order.customer_email)}<br/>${esc(order.customer_phone)}</p>
      </div>
      <div>
        <span class="mono-label" style="color:var(--muted)">MONTANTS &amp; RETRAIT WAVE</span>
        <p style="margin:6px 0">
          Sous-total : ${fmtPrice(order.subtotal)}<br/>
          Livraison : ${fmtPrice(order.shipping)}<br/>
          <strong>Total : ${fmtPrice(order.total)}</strong><br/>
          <span class="mono-label" style="color:var(--muted)">Retrait PayDunya → Wave :</span>
          <strong>${esc(order.disburse_status || 'Non déclenché')}</strong>
          ${order.disburse_token ? `<br/><span class="mono-label" style="color:var(--muted)">${esc(order.disburse_token)}</span>` : ''}
          ${order.disburse_error ? `<br/><span style="color:#b42318;font-size:11px">${esc(order.disburse_error)}</span>` : ''}
        </p>
      </div>
    </div>

    <div class="table-wrap" style="margin-bottom:16px">
      <table>
        <thead><tr><th>Pièce</th><th>Variante / SKU</th><th>Qté</th><th>Total</th></tr></thead>
        <tbody>
          ${order.items.map((it) => `
            <tr>
              <td style="display:flex;align-items:center;gap:10px">
                <img class="thumb-sm" src="${esc(it.image || '/img/balaclava-hoodie-noir.png')}" alt="" />
                <strong>${esc(it.product_name)}</strong>
              </td>
              <td>${esc(it.color_name)} · ${esc(it.size)}<br/><span class="mono-label" style="color:var(--muted)">${esc(it.sku)}</span></td>
              <td>${it.quantity}</td>
              <td><strong>${fmtPrice(it.line_total)}</strong></td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>

    <form id="order-edit-form" style="display:flex;flex-direction:column;gap:12px">
      <div class="form-grid-3">
        <div class="field">
          <label class="mono-label">STATUT</label>
          <select id="oe-status" name="status">
            ${ORDER_STATUSES.map((s) => `<option value="${esc(s)}" ${order.status === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label class="mono-label">PAIEMENT</label>
          <select id="oe-pay-status" name="payment_status">
            ${PAYMENT_STATUSES.map((s) => `<option value="${esc(s)}" ${order.payment_status === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label class="mono-label">MODE PAIEMENT</label>
          <input name="payment_method" value="Wave (via PayDunya)" readonly />
        </div>
      </div>

      <div class="form-grid-2">
        <div class="field">
          <label class="mono-label">ADRESSE</label>
          <input name="address" value="${esc(order.address)}" />
        </div>
        <div class="field">
          <label class="mono-label">ZONE</label>
          <input name="delivery_zone" value="${esc(order.delivery_zone)}" />
        </div>
      </div>

      <div class="field">
        <label class="mono-label">NOTE / MESSAGE CLIENT (INCLUS DANS GMAIL)</label>
        <textarea id="oe-note" name="note" rows="2">${esc(order.note)}</textarea>
      </div>

      <div class="actions-row" style="justify-content:space-between;margin-top:6px">
        <div class="actions-row">
          <button type="submit" class="btn-pill btn-dark">Enregistrer &amp; ouvrir Gmail ↗</button>
          <button type="button" id="oe-gmail-direct" class="btn-pill btn-lime">Envoyer dans Gmail (avec logo) ↗</button>
          <button type="button" id="oe-gmail-info" class="btn-pill btn-outline">Demander une info (Gmail) ↗</button>
          ${order.disburse_status !== 'Effectué' ? `<button type="button" id="oe-disburse-btn" class="btn-pill btn-outline">Retirer vers mon Wave ↗</button>` : ''}
        </div>
        <button type="button" id="oe-delete" class="btn-pill btn-danger btn-sm">Supprimer</button>
      </div>
    </form>

    <div style="margin-top:20px;padding-top:16px;border-top:1px solid var(--border)">
      <span class="mono-label" style="color:var(--muted)">HISTORIQUE</span>
      <ul style="padding-left:18px;font-size:12px;color:var(--muted)">
        ${(order.history || []).map((h) => `<li><strong>${esc(h.action)}</strong> — ${esc(h.actor_email)} (${fmtDate(h.created_at)}) ${h.note ? `· ${esc(h.note)}` : ''}</li>`).join('')}
      </ul>
    </div>
  `;

  openModal(`Commande ${order.number}`, html);

  $('#oe-gmail-direct').addEventListener('click', () => {
    openOrderGmailWithLogo(order, $('#oe-status').value, $('#oe-note').value);
  });
  $('#oe-gmail-info').addEventListener('click', () => {
    openOrderGmailWithLogo(order, $('#oe-status').value, $('#oe-note').value, 'order_info_request');
  });
  const disbBtn = $('#oe-disburse-btn');
  if (disbBtn) {
    disbBtn.addEventListener('click', async () => {
      disbBtn.disabled = true;
      try {
        await api(`/api/admin/orders/${order.id}/disburse`, { method: 'POST', body: '{}' });
        toast('Retrait Wave PayDunya déclenché ✓');
        closeModal();
        renderOrdersTab(false);
      } catch (err) {
        toast(err.message);
        disbBtn.disabled = false;
      }
    });
  }

  $('#order-edit-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const payload = {
      status: fd.get('status'),
      payment_status: fd.get('payment_status'),
      payment_method: fd.get('payment_method'),
      address: fd.get('address'),
      delivery_zone: fd.get('delivery_zone'),
      note: fd.get('note')
    };
    const statusOrPayChanged = payload.status !== order.status || payload.payment_status !== order.payment_status;
    try {
      const { order: updated } = await api(`/api/admin/orders/${order.id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload)
      });
      if (statusOrPayChanged) {
        await openOrderGmailWithLogo(updated, updated.status, updated.note);
      } else {
        toast('Commande mise à jour ✓');
      }
      closeModal();
      renderOrdersTab(false);
      refreshBadges();
    } catch (err) {
      toast(err.message);
    }
  });

  $('#oe-delete').addEventListener('click', async () => {
    if (!confirm(`Supprimer définitivement la commande ${order.number} ?`)) return;
    try {
      await api(`/api/admin/orders/${order.id}`, { method: 'DELETE', body: '{}' });
      toast('Commande supprimée');
      closeModal();
      renderOrdersTab(false);
      refreshBadges();
    } catch (err) {
      toast(err.message);
    }
  });
}

/* =========================================================
   ONGLET 3 : PRODUITS (MULTI-COULEURS / TAILLES / UPLOAD)
   ========================================================= */
async function renderProductsTab() {
  const { products } = await api('/api/admin/products');
  $('#admin-view').innerHTML = `
    <div class="card">
      <div class="card-head">
        <h2>Catalogue produits (${products.length})</h2>
        <button type="button" id="add-product-btn" class="btn-pill btn-lime">+ Ajouter une pièce</button>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Pièce</th>
              <th>Catégorie</th>
              <th>Prix</th>
              <th>Stock total</th>
              <th>Statut</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${products.map((p) => `
              <tr>
                <td style="display:flex;align-items:center;gap:12px">
                  <img class="thumb-sm" src="${esc(p.primary_image)}" alt="" />
                  <div>
                    <strong>${esc(p.name)}</strong><br/>
                    <span class="mono-label" style="color:var(--muted)">${p.colors.length} couleur(s)</span>
                  </div>
                </td>
                <td><span class="mono-label">${esc(p.category)}</span></td>
                <td>
                  <strong>${fmtPrice(p.price)}</strong>
                  ${p.compare_at_price ? `<br/><span style="text-decoration:line-through;color:var(--muted);font-size:11px">${fmtPrice(p.compare_at_price)}</span>` : ''}
                </td>
                <td><strong>${p.total_stock}</strong></td>
                <td><span class="status-pill ${p.active ? 'st-delivered' : 'st-cancelled'}">${p.active ? 'Actif' : 'Masqué'}</span></td>
                <td>
                  <div class="actions-row">
                    <button type="button" class="btn-pill btn-dark btn-sm js-p-edit" data-id="${p.id}">Modifier</button>
                    <button type="button" class="btn-pill btn-outline btn-sm js-p-toggle" data-id="${p.id}" data-active="${p.active ? 1 : 0}">${p.active ? 'Désactiver' : 'Activer'}</button>
                    <button type="button" class="btn-pill btn-outline btn-sm js-p-dup" data-id="${p.id}">Dupliquer</button>
                    <button type="button" class="btn-pill btn-danger btn-sm js-p-del" data-id="${p.id}">Supprimer</button>
                  </div>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  $('#add-product-btn').addEventListener('click', () => openProductModal(null));
  $$('.js-p-edit').forEach((b) => b.addEventListener('click', () => {
    const prod = products.find((x) => x.id === Number(b.dataset.id));
    openProductModal(prod);
  }));
  $$('.js-p-toggle').forEach((b) => b.addEventListener('click', async () => {
    const id = Number(b.dataset.id);
    const active = b.dataset.active === '1' ? false : true;
    await api(`/api/admin/products/${id}`, { method: 'PUT', body: JSON.stringify({ active }) });
    toast(active ? 'Produit activé ✓' : 'Produit masqué');
    renderProductsTab();
  }));
  $$('.js-p-dup').forEach((b) => b.addEventListener('click', async () => {
    await api(`/api/admin/products/${Number(b.dataset.id)}/duplicate`, { method: 'POST', body: '{}' });
    toast('Produit dupliqué ✓');
    renderProductsTab();
  }));
  $$('.js-p-del').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Supprimer définitivement ce produit et nettoyer ses photos orphelines ?')) return;
    await api(`/api/admin/products/${Number(b.dataset.id)}`, { method: 'DELETE', body: '{}' });
    toast('Produit supprimé ✓');
    renderProductsTab();
  }));
}

function openProductModal(prod) {
  const colors = prod?.colors?.length
    ? JSON.parse(JSON.stringify(prod.colors))
    : [{ name: 'Noir Obsidienne', hex: '#171714', images: ['/img/balaclava-hoodie-noir.png'], variants: [{ size: 'M', stock: 5, sku: '' }, { size: 'L', stock: 5, sku: '' }] }];

  const renderForm = () => {
    const colorsHtml = colors.map((c, ci) => `
      <div class="color-group-box" data-ci="${ci}">
        <div class="form-grid-3" style="margin-bottom:10px">
          <div class="field"><label class="mono-label">COULEUR</label><input class="js-c-name" value="${esc(c.name)}" /></div>
          <div class="field"><label class="mono-label">HEX</label><input type="color" class="js-c-hex" value="${esc(c.hex || '#171714')}" style="height:42px;padding:4px" /></div>
          <div class="field" style="justify-content:flex-end">
            ${colors.length > 1 ? `<button type="button" class="btn-pill btn-danger btn-sm js-c-remove" data-ci="${ci}">Retirer couleur</button>` : ''}
          </div>
        </div>
        <div class="field" style="margin-bottom:10px">
          <label class="mono-label">IMAGES (URLs SÉPARÉES PAR VIRGULE OU UPLOAD JPEG/PNG/WEBP)</label>
          <div style="display:flex;gap:8px;align-items:center">
            <input class="js-c-images" value="${esc((c.images || []).join(', '))}" />
            <label class="btn-pill btn-outline btn-sm" style="cursor:pointer">
              Upload
              <input type="file" accept="image/jpeg,image/png,image/webp" class="js-c-upload" data-ci="${ci}" hidden />
            </label>
          </div>
        </div>
        <div class="field">
          <label class="mono-label">TAILLES &amp; STOCKS (FORMAT : S:5, M:8, L:6 OU 41:4, 42:6)</label>
          <input class="js-c-sizes" value="${esc((c.variants || []).map((v) => `${v.size}:${v.stock}`).join(', '))}" />
        </div>
      </div>
    `).join('');

    openModal(prod ? `Modifier · ${prod.name}` : 'Nouvelle pièce', `
      <form id="prod-form" style="display:flex;flex-direction:column;gap:14px">
        <div class="form-grid-2">
          <div class="field"><label class="mono-label">NOM *</label><input name="name" required value="${esc(prod?.name || '')}" /></div>
          <div class="field">
            <label class="mono-label">CATÉGORIE *</label>
            <select name="category">
              ${CATEGORIES.map((cat) => `<option value="${esc(cat)}" ${prod?.category === cat ? 'selected' : ''}>${esc(cat)}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="form-grid-3">
          <div class="field"><label class="mono-label">PRIX (${esc(app.settings.currency || 'FCFA')}) *</label><input name="price" type="number" min="1" required value="${esc(prod?.price || 85000)}" /></div>
          <div class="field"><label class="mono-label">PRIX BARRÉ (PROMO)</label><input name="compare_at_price" type="number" min="0" value="${esc(prod?.compare_at_price || '')}" placeholder="Optionnel" /></div>
          <div class="field"><label class="mono-label">ORDRE</label><input name="sort_order" type="number" min="0" value="${esc(prod?.sort_order ?? 10)}" /></div>
        </div>
        <div class="field"><label class="mono-label">DESCRIPTION</label><textarea name="description" rows="3">${esc(prod?.description || '')}</textarea></div>
        <label style="display:inline-flex;align-items:center;gap:8px;font-size:13px">
          <input type="checkbox" name="active" ${prod ? (prod.active ? 'checked' : '') : 'checked'} /> Visible dans la boutique
        </label>

        <div>
          <div class="card-head" style="margin-bottom:10px">
            <span class="mono-label">GROUPES COULEURS &amp; TAILLES</span>
            <button type="button" id="add-color-group" class="btn-pill btn-outline btn-sm">+ Ajouter couleur</button>
          </div>
          <div id="color-groups-wrap">${colorsHtml}</div>
        </div>

        <div class="actions-row" style="justify-content:flex-end">
          <button type="button" class="btn-pill btn-outline" id="prod-cancel">Annuler</button>
          <button type="submit" class="btn-pill btn-dark">Enregistrer la pièce ✓</button>
        </div>
      </form>
    `);

    const syncColorsFromDom = () => {
      $$('.color-group-box').forEach((box, idx) => {
        colors[idx].name = box.querySelector('.js-c-name').value.trim() || `Couleur ${idx + 1}`;
        colors[idx].hex = box.querySelector('.js-c-hex').value;
        colors[idx].images = box.querySelector('.js-c-images').value.split(',').map((s) => s.trim()).filter(Boolean);
        colors[idx].variants = box.querySelector('.js-c-sizes').value
          .split(',')
          .map((part) => {
            const [sz, st] = part.split(':').map((x) => x.trim());
            return sz ? { size: sz.toUpperCase(), stock: Math.max(0, Number(st) || 0), sku: '' } : null;
          })
          .filter(Boolean);
      });
    };

    $('#add-color-group').addEventListener('click', () => {
      syncColorsFromDom();
      colors.push({ name: 'Nouvelle couleur', hex: '#d8d8d0', images: [], variants: [{ size: 'M', stock: 3, sku: '' }] });
      renderForm();
    });
    $$('.js-c-remove').forEach((b) => b.addEventListener('click', () => {
      syncColorsFromDom();
      colors.splice(Number(b.dataset.ci), 1);
      renderForm();
    }));
    $$('.js-c-upload').forEach((inp) => inp.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      syncColorsFromDom();
      const ci = Number(inp.dataset.ci);
      try {
        const buf = await file.arrayBuffer();
        const res = await api('/api/admin/uploads', {
          method: 'POST',
          headers: { 'Content-Type': file.type || 'application/octet-stream' },
          body: buf
        });
        colors[ci].images.push(res.url);
        toast('Image uploadée & vérifiée ✓');
        renderForm();
      } catch (err) {
        toast(err.message);
      }
    }));

    $('#prod-cancel').addEventListener('click', closeModal);
    $('#prod-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      syncColorsFromDom();
      const fd = new FormData(e.target);
      const payload = {
        name: fd.get('name'),
        category: fd.get('category'),
        price: Number(fd.get('price')),
        compare_at_price: fd.get('compare_at_price') ? Number(fd.get('compare_at_price')) : null,
        sort_order: Number(fd.get('sort_order') || 0),
        description: fd.get('description'),
        active: fd.get('active') === 'on',
        colors
      };
      try {
        if (prod) {
          await api(`/api/admin/products/${prod.id}`, { method: 'PUT', body: JSON.stringify(payload) });
          toast('Produit mis à jour ✓');
        } else {
          await api('/api/admin/products', { method: 'POST', body: JSON.stringify(payload) });
          toast('Produit créé ✓');
        }
        closeModal();
        renderProductsTab();
      } catch (err) {
        toast(err.message);
      }
    });
  };

  renderForm();
}

/* =========================================================
   ONGLET 4 : MESSAGES + RÉPONDRE DANS GMAIL ↗
   ========================================================= */
async function renderMessagesTab() {
  const { messages } = await api('/api/admin/messages');
  $('#admin-view').innerHTML = `
    <div class="card">
      <div class="card-head"><h2>Messages clients (${messages.length})</h2></div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Statut</th><th>Expéditeur</th><th>Objet &amp; Message</th><th>Date</th><th>Actions</th></tr></thead>
          <tbody>
            ${messages.length ? messages.map((m) => `
              <tr>
                <td><span class="status-pill ${m.is_read ? 'st-delivered' : 'st-pending'}">${m.is_read ? 'Lu' : 'Non lu'}</span></td>
                <td><strong>${esc(m.name)}</strong><br/><span style="font-size:12px;color:var(--muted)">${esc(m.email)}</span>${m.phone ? `<br/><span style="font-size:11px;color:var(--muted)">${esc(m.phone)}</span>` : ''}</td>
                <td style="max-width:360px"><strong>${esc(m.subject)}</strong><br/><span style="color:#444;font-size:12px">${esc(m.body)}</span></td>
                <td><span class="mono-label">${fmtDate(m.created_at)}</span></td>
                <td>
                  <div class="actions-row">
                    <button type="button" class="btn-pill btn-lime btn-sm js-msg-gmail" data-id="${m.id}">Répondre dans Gmail ↗</button>
                    <button type="button" class="btn-pill btn-outline btn-sm js-msg-toggle" data-id="${m.id}" data-read="${m.is_read}">${m.is_read ? 'Marquer non lu' : 'Marquer lu'}</button>
                    <button type="button" class="btn-pill btn-danger btn-sm js-msg-del" data-id="${m.id}">Supprimer</button>
                  </div>
                </td>
              </tr>
            `).join('') : '<tr><td colspan="5" style="text-align:center;color:var(--muted);padding:28px">Aucun message reçu.</td></tr>'}
          </tbody>
        </table>
      </div>
    </div>
  `;

  $$('.js-msg-gmail').forEach((b) => b.addEventListener('click', async () => {
    const m = messages.find((x) => x.id === Number(b.dataset.id));
    if (!m) return;
    const body = `Bonjour ${m.name},\n\nMerci pour votre message.\n\n---\nVotre message :\n> ${m.body}\n---\n\nCordialement,\nDRIP ZONE 221 · Dakar`;
    await openGmailWithLogo(m.email, `Re: ${m.subject || 'DRIP ZONE 221'}`, body);
    if (!m.is_read) {
      await api(`/api/admin/messages/${m.id}`, { method: 'PATCH', body: JSON.stringify({ is_read: true }) });
      renderMessagesTab();
      refreshBadges();
    }
  }));
  $$('.js-msg-toggle').forEach((b) => b.addEventListener('click', async () => {
    const nextRead = b.dataset.read !== '1';
    await api(`/api/admin/messages/${Number(b.dataset.id)}`, { method: 'PATCH', body: JSON.stringify({ is_read: nextRead }) });
    renderMessagesTab();
    refreshBadges();
  }));
  $$('.js-msg-del').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Supprimer ce message ?')) return;
    await api(`/api/admin/messages/${Number(b.dataset.id)}`, { method: 'DELETE', body: '{}' });
    toast('Message supprimé');
    renderMessagesTab();
    refreshBadges();
  }));
}

/* =========================================================
   ONGLET 5 : CLIENTS + GMAIL ↗
   ========================================================= */
async function renderCustomersTab() {
  const { customers } = await api(`/api/admin/customers?q=${encodeURIComponent(app.customerSearch)}`);
  $('#admin-view').innerHTML = `
    <div class="card">
      <div class="card-head"><h2>Clients (${customers.length})</h2></div>
      <div class="toolbar">
        <input id="cust-q" type="search" placeholder="Rechercher nom, email, tél…" value="${esc(app.customerSearch)}" />
        <button type="button" id="cust-search-btn" class="btn-pill btn-dark btn-sm">Rechercher</button>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Client</th><th>Contact</th><th>Commandes</th><th>Total dépensé</th><th>Actions</th></tr></thead>
          <tbody>
            ${customers.length ? customers.map((c) => `
              <tr>
                <td><strong>${esc(c.name)}</strong><br/><span style="font-size:12px;color:var(--muted)">${esc(c.address || '—')}</span></td>
                <td>${esc(c.email)}<br/><span style="font-size:12px;color:var(--muted)">${esc(c.phone || '—')}</span></td>
                <td><strong>${c.orders_count}</strong></td>
                <td><strong>${fmtPrice(c.total_spent)}</strong></td>
                <td>
                  <div class="actions-row">
                    <button type="button" class="btn-pill btn-lime btn-sm js-c-gmail" data-id="${c.id}">Gmail ↗</button>
                    <button type="button" class="btn-pill btn-outline btn-sm js-c-edit" data-id="${c.id}">Modifier</button>
                    <button type="button" class="btn-pill btn-danger btn-sm js-c-del" data-id="${c.id}">Supprimer</button>
                  </div>
                </td>
              </tr>
            `).join('') : '<tr><td colspan="5" style="text-align:center;color:var(--muted);padding:28px">Aucun client.</td></tr>'}
          </tbody>
        </table>
      </div>
    </div>
  `;

  $('#cust-search-btn').addEventListener('click', () => {
    app.customerSearch = $('#cust-q').value.trim();
    renderCustomersTab();
  });
  $$('.js-c-gmail').forEach((b) => b.addEventListener('click', () => {
    const c = customers.find((x) => x.id === Number(b.dataset.id));
    if (c) openGmailWithLogo(c.email, 'DRIP ZONE 221 — Conciergerie privée', `Bonjour ${c.name},\n\n`);
  }));
  $$('.js-c-edit').forEach((b) => b.addEventListener('click', () => {
    const c = customers.find((x) => x.id === Number(b.dataset.id));
    openModal(`Modifier client · ${c.name}`, `
      <form id="cust-form" style="display:flex;flex-direction:column;gap:12px">
        <div class="form-grid-2">
          <div class="field"><label class="mono-label">NOM</label><input name="name" required value="${esc(c.name)}" /></div>
          <div class="field"><label class="mono-label">EMAIL</label><input name="email" type="email" required value="${esc(c.email)}" /></div>
        </div>
        <div class="form-grid-2">
          <div class="field"><label class="mono-label">TÉLÉPHONE</label><input name="phone" value="${esc(c.phone)}" /></div>
          <div class="field"><label class="mono-label">VILLE</label><input name="city" value="${esc(c.city)}" /></div>
        </div>
        <div class="field"><label class="mono-label">ADRESSE</label><input name="address" value="${esc(c.address)}" /></div>
        <div class="field"><label class="mono-label">NOTES</label><textarea name="notes" rows="2">${esc(c.notes)}</textarea></div>
        <div class="actions-row" style="justify-content:flex-end">
          <button type="submit" class="btn-pill btn-dark">Enregistrer ✓</button>
        </div>
      </form>
    `);
    $('#cust-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        await api(`/api/admin/customers/${c.id}`, { method: 'PUT', body: JSON.stringify(Object.fromEntries(fd)) });
        toast('Client mis à jour ✓');
        closeModal();
        renderCustomersTab();
      } catch (err) { toast(err.message); }
    });
  }));
  $$('.js-c-del').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Supprimer ce client ?')) return;
    try {
      await api(`/api/admin/customers/${Number(b.dataset.id)}`, { method: 'DELETE', body: '{}' });
      toast('Client supprimé');
      renderCustomersTab();
    } catch (err) { toast(err.message); }
  }));
}

/* =========================================================
   ONGLET 6 : EMAILS & GMAIL (MODÈLES + TEST GMAIL + SMTP)
   ========================================================= */
async function renderEmailsTab() {
  const { templates } = await api('/api/admin/templates');
  app.templates = templates;
  const sampleVars = {
    number: 'DZ221-20261213-4821',
    total: fmtPrice(147500),
    subtotal: fmtPrice(145000),
    shipping: fmtPrice(2500),
    customer_name: 'Aminata Ndiaye',
    items: '• Sneaker Dakar Runner 01 (Noir Carbone, 42) × 1 — 145 000 FCFA',
    address: 'Almadies, Route de Ngor, Dakar',
    payment_method: 'Wave (via PayDunya)',
    note: '\nNote : Livraison prévue à 16h.'
  };

  $('#admin-view').innerHTML = `
    <div class="card">
      <div class="card-head">
        <h2>Logo officiel inclus dans chaque email (fond transparent)</h2>
        <span class="mono-label" style="color:var(--muted)">Copié automatiquement en HTML → Ctrl+V dans Gmail</span>
      </div>
      <div style="display:flex;align-items:center;gap:20px;flex-wrap:wrap;padding:16px;border-radius:14px;background:#ffffff;border:1px solid var(--border)">
        <img src="/img/logo-email-transparent.png" alt="DRIP ZONE 221" style="height:64px;width:auto;display:block;background:transparent" />
        <div style="font-size:13px;color:var(--muted);line-height:1.6">
          À chaque clic sur un bouton <strong>Gmail ↗</strong> (confirmation de commande, expédition, réponse client, test…), votre email complet avec ce <strong>logo sans arrière-plan</strong> est copié au format HTML : il suffit d’appuyer sur <strong>Ctrl+V</strong> dans la fenêtre Gmail qui s’ouvre pour insérer l’image du logo en en-tête.
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <h2>Modèles d’emails &amp; Envoi 1-clic Gmail</h2>
        <span class="mono-label" style="color:var(--muted)">Variables : {{number}}, {{total}}, {{subtotal}}, {{shipping}}, {{customer_name}}, {{items}}, {{address}}, {{payment_method}}, {{note}}</span>
      </div>
      ${templates.map((t) => `
        <form class="color-group-box js-tpl-form" data-key="${esc(t.key)}" style="display:flex;flex-direction:column;gap:10px">
          <div class="card-head" style="margin:0">
            <strong>${esc(t.name)} <span class="mono-label" style="color:var(--muted)">(${esc(t.key)})</span></strong>
            <div class="actions-row">
              <button type="button" class="btn-pill btn-outline btn-sm js-tpl-copy">Copier HTML + logo</button>
              <button type="button" class="btn-pill btn-lime btn-sm js-tpl-test">Tester dans Gmail ↗</button>
              <button type="submit" class="btn-pill btn-dark btn-sm">Enregistrer</button>
            </div>
          </div>
          <div class="field"><label class="mono-label">OBJET</label><input name="subject" value="${esc(t.subject)}" /></div>
          <div class="field"><label class="mono-label">MESSAGE</label><textarea name="body" rows="5">${esc(t.body)}</textarea></div>
        </form>
      `).join('')}
    </div>

    <div class="card">
      <div class="card-head"><h2>SMTP optionnel (non requis avec Gmail 1-clic)</h2></div>
      <form id="smtp-form" class="form-grid-2">
        <div class="field"><label class="mono-label">HÔTE SMTP</label><input name="smtp_host" value="${esc(app.settings.smtp_host || '')}" placeholder="smtp.gmail.com" /></div>
        <div class="field"><label class="mono-label">PORT</label><input name="smtp_port" type="number" value="${esc(app.settings.smtp_port || 587)}" /></div>
        <div class="field"><label class="mono-label">UTILISATEUR</label><input name="smtp_user" value="${esc(app.settings.smtp_user || 'owele60@gmail.com')}" /></div>
        <div class="field" style="justify-content:flex-end"><button type="submit" class="btn-pill btn-dark">Sauvegarder SMTP</button></div>
      </form>
    </div>
  `;

  $$('.js-tpl-form').forEach((form) => {
    form.querySelector('.js-tpl-copy').addEventListener('click', async () => {
      const su = renderTemplateText(form.subject.value, sampleVars);
      const bo = renderTemplateText(form.body.value, sampleVars);
      await copyHtmlEmailToClipboard(su, bo);
      toast('Email HTML + logo transparent copiés ✓');
    });
    form.querySelector('.js-tpl-test').addEventListener('click', () => {
      const su = renderTemplateText(form.subject.value, sampleVars);
      const bo = renderTemplateText(form.body.value, sampleVars);
      openGmailWithLogo(app.settings.email || 'owele60@gmail.com', su, bo);
    });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      await api(`/api/admin/templates/${form.dataset.key}`, {
        method: 'PUT',
        body: JSON.stringify({ subject: form.subject.value, body: form.body.value })
      });
      toast('Modèle enregistré ✓');
      const latest = await api('/api/admin/templates');
      app.templates = latest.templates;
    });
  });

  $('#smtp-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const { settings } = await api('/api/admin/settings', {
      method: 'PUT',
      body: JSON.stringify({
        smtp_host: fd.get('smtp_host'),
        smtp_port: Number(fd.get('smtp_port') || 587),
        smtp_user: fd.get('smtp_user')
      })
    });
    app.settings = settings;
    toast('Configuration SMTP enregistrée ✓');
  });
}

/* =========================================================
   ONGLET 7 : PARAMÈTRES GLOBAUX
   ========================================================= */
async function renderSettingsTab() {
  const { settings } = await api('/api/admin/settings');
  app.settings = settings;

  $('#admin-view').innerHTML = `
    <form id="settings-form">
      <div class="card">
        <div class="card-head">
          <h2>Identité &amp; Coordonnées</h2>
          <button type="submit" class="btn-pill btn-lime">Enregistrer tous les paramètres ✓</button>
        </div>
        <div class="form-grid-3">
          <div class="field"><label class="mono-label">NOM DE LA MARQUE</label><input name="brand_name" value="${esc(settings.brand_name)}" /></div>
          <div class="field"><label class="mono-label">SLOGAN</label><input name="slogan" value="${esc(settings.slogan)}" /></div>
          <div class="field"><label class="mono-label">VILLE / PAYS</label><input name="city" value="${esc(settings.city)}" /></div>
          <div class="field"><label class="mono-label">EMAIL BOUTIQUE (GMAIL)</label><input name="email" type="email" value="${esc(settings.email)}" /></div>
          <div class="field"><label class="mono-label">WHATSAPP</label><input name="whatsapp" value="${esc(settings.whatsapp)}" /></div>
          <div class="field"><label class="mono-label">SNAPCHAT (PSEUDO OU LIEN)</label><input name="snapchat" value="${esc(settings.snapchat || 'https://snapchat.com/t/gUw4tlYd')}" placeholder="https://snapchat.com/t/..." /></div>
          <div class="field"><label class="mono-label">TIKTOK (PSEUDO OU LIEN)</label><input name="tiktok" value="${esc(settings.tiktok || 'https://www.tiktok.com/@dripezone?_r=1&_t=ZS-9CCmrqxwpF6')}" placeholder="https://www.tiktok.com/@..." /></div>
          <div class="field"><label class="mono-label">DEVISE</label><input name="currency" value="${esc(settings.currency)}" /></div>
          <div class="field"><label class="mono-label">FRAIS FORFAITAIRES</label><input name="flat_shipping" type="number" value="${esc(settings.flat_shipping)}" /></div>
          <div class="field"><label class="mono-label">LIVRAISON OFFERTE DÈS</label><input name="free_shipping_threshold" type="number" value="${esc(settings.free_shipping_threshold)}" /></div>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <h2>Paiement &amp; Retrait automatique Wave via PayDunya</h2>
          <span class="status-pill ${settings.paydunya_master_key && settings.paydunya_private_key && settings.paydunya_token ? 'st-delivered' : 'st-pending'}">
            ${settings.paydunya_master_key && settings.paydunya_private_key && settings.paydunya_token ? `Actif · ${(settings.paydunya_mode || 'sandbox').toUpperCase()}` : 'Clés à renseigner'}
          </span>
        </div>
        <div class="form-grid-3">
          <div class="field">
            <label class="mono-label">MODE PAYDUNYA</label>
            <select name="paydunya_mode">
              <option value="sandbox" ${(settings.paydunya_mode || 'sandbox') === 'sandbox' ? 'selected' : ''}>Sandbox (Test)</option>
              <option value="live" ${settings.paydunya_mode === 'live' ? 'selected' : ''}>Production (Live)</option>
            </select>
          </div>
          <div class="field">
            <label class="mono-label">NUMÉRO WAVE PROPRIÉTAIRE (RETRAIT AUTO)</label>
            <input name="paydunya_withdraw_phone" value="${esc(settings.paydunya_withdraw_phone || '')}" placeholder="+221 77 000 00 00" />
          </div>
          <div class="field">
            <label class="mono-label">URL PUBLIQUE DU SITE (HTTPS)</label>
            <input name="public_base_url" value="${esc(settings.public_base_url || '')}" placeholder="https://votre-domaine.com" />
          </div>
          <div class="field"><label class="mono-label">PAYDUNYA MASTER KEY</label><input name="paydunya_master_key" type="password" value="${esc(settings.paydunya_master_key || '')}" placeholder="Clé principale (Master Key)" /></div>
          <div class="field"><label class="mono-label">PAYDUNYA PRIVATE KEY</label><input name="paydunya_private_key" type="password" value="${esc(settings.paydunya_private_key || '')}" placeholder="test_private_... ou live_private_..." /></div>
          <div class="field"><label class="mono-label">PAYDUNYA TOKEN</label><input name="paydunya_token" type="password" value="${esc(settings.paydunya_token || '')}" placeholder="Token d'application PayDunya" /></div>
        </div>
        <div style="margin-top:14px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px">
          <label style="display:inline-flex;align-items:center;gap:8px;font-size:13px;cursor:pointer">
            <input type="checkbox" name="paydunya_auto_withdraw" ${settings.paydunya_auto_withdraw !== false ? 'checked' : ''} />
            Déclencher automatiquement le retrait PayDunya vers mon Wave dès que la commande est validée
          </label>
          <span class="mono-label" style="color:var(--muted)">IPN : ${esc((settings.public_base_url || window.location.origin).replace(/\/+$/, ''))}/api/payments/paydunya/ipn</span>
        </div>
      </div>

      <div class="card">
        <div class="card-head"><h2>Zones de livraison &amp; Conditions</h2></div>
        <div class="field">
          <label class="mono-label">ZONES DE LIVRAISON (JSON)</label>
          <textarea name="delivery_zones" rows="6">${esc(JSON.stringify(settings.delivery_zones || [], null, 2))}</textarea>
        </div>
        <div class="field" style="margin-top:12px">
          <label class="mono-label">CONDITIONS DE VENTE / ÉCHANGE</label>
          <textarea name="terms" rows="2">${esc(settings.terms)}</textarea>
        </div>
      </div>

      <div class="card">
        <div class="card-head"><h2>Textes Éditoriaux (Hero, Manifeste, Histoire)</h2></div>
        <div class="form-grid-2">
          <div class="field"><label class="mono-label">HERO SURTITRE</label><input name="hero_kicker" value="${esc(settings.hero_kicker)}" /></div>
          <div class="field"><label class="mono-label">HERO TITRE</label><input name="hero_title" value="${esc(settings.hero_title)}" /></div>
          <div class="field"><label class="mono-label">HERO SOUS-TITRE</label><textarea name="hero_subtitle" rows="2">${esc(settings.hero_subtitle)}</textarea></div>
          <div class="field"><label class="mono-label">HERO BOUTON CTA</label><input name="hero_cta" value="${esc(settings.hero_cta)}" /></div>
          <div class="field"><label class="mono-label">MANIFESTE TITRE</label><input name="manifesto_title" value="${esc(settings.manifesto_title)}" /></div>
          <div class="field"><label class="mono-label">MANIFESTE TEXTE</label><textarea name="manifesto_body" rows="2">${esc(settings.manifesto_body)}</textarea></div>
          <div class="field"><label class="mono-label">HISTOIRE TITRE</label><input name="story_title" value="${esc(settings.story_title)}" /></div>
          <div class="field"><label class="mono-label">HISTOIRE TEXTE</label><textarea name="story_body" rows="2">${esc(settings.story_body)}</textarea></div>
        </div>
      </div>
    </form>
  `;

  $('#settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const payload = {
        brand_name: fd.get('brand_name'),
        slogan: fd.get('slogan'),
        city: fd.get('city'),
        email: fd.get('email'),
        whatsapp: fd.get('whatsapp'),
        snapchat: fd.get('snapchat'),
        tiktok: fd.get('tiktok'),
        currency: fd.get('currency'),
        flat_shipping: Number(fd.get('flat_shipping') || 0),
        free_shipping_threshold: Number(fd.get('free_shipping_threshold') || 0),
        delivery_zones: JSON.parse(fd.get('delivery_zones') || '[]'),
        payment_methods: [
          {
            id: 'paydunya_wave',
            label: 'Wave (via PayDunya)',
            enabled: true,
            instructions:
              'Paiement unique, instantané et sécurisé par Wave Sénégal via PayDunya. Vous serez redirigé vers Wave / PayDunya pour confirmer.'
          }
        ],
        paydunya_mode: fd.get('paydunya_mode') || 'sandbox',
        paydunya_auto_withdraw: fd.get('paydunya_auto_withdraw') === 'on',
        paydunya_withdraw_phone: fd.get('paydunya_withdraw_phone') || '',
        public_base_url: fd.get('public_base_url') || '',
        paydunya_master_key: fd.get('paydunya_master_key') || '',
        paydunya_private_key: fd.get('paydunya_private_key') || '',
        paydunya_token: fd.get('paydunya_token') || '',
        terms: fd.get('terms'),
        hero_kicker: fd.get('hero_kicker'),
        hero_title: fd.get('hero_title'),
        hero_subtitle: fd.get('hero_subtitle'),
        hero_cta: fd.get('hero_cta'),
        manifesto_title: fd.get('manifesto_title'),
        manifesto_body: fd.get('manifesto_body'),
        story_title: fd.get('story_title'),
        story_body: fd.get('story_body')
      };
      const res = await api('/api/admin/settings', { method: 'PUT', body: JSON.stringify(payload) });
      app.settings = res.settings;
      toast('Paramètres sauvegardés ✓');
    } catch (err) {
      toast(`Erreur : ${err.message}`);
    }
  });
}

/* =========================================================
   ONGLET 8 : ACCÈS & RÔLES
   ========================================================= */
async function renderUsersTab() {
  try {
    const { users } = await api('/api/admin/users');
    $('#admin-view').innerHTML = `
      <div class="card">
        <div class="card-head">
          <h2>Équipe &amp; Rôles (Owner / Admin / Manager / Fulfillment)</h2>
          <button type="button" id="add-user-btn" class="btn-pill btn-lime">+ Ajouter un accès</button>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Nom</th><th>Email</th><th>Rôle</th><th>Statut</th><th>Dernière connexion</th><th>Actions</th></tr></thead>
            <tbody>
              ${users.map((u) => `
                <tr>
                  <td><strong>${esc(u.name)}</strong></td>
                  <td>${esc(u.email)}</td>
                  <td><span class="status-pill st-confirmed">${esc(u.role)}</span></td>
                  <td><span class="status-pill ${u.active ? 'st-delivered' : 'st-cancelled'}">${u.active ? 'Actif' : 'Désactivé'}</span></td>
                  <td><span class="mono-label">${fmtDate(u.last_login_at)}</span></td>
                  <td>
                    ${u.id !== app.admin.id ? `<button type="button" class="btn-pill btn-danger btn-sm js-u-del" data-id="${u.id}">Supprimer</button>` : '<span class="mono-label" style="color:var(--muted)">Vous</span>'}
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;

    $('#add-user-btn').addEventListener('click', () => {
      openModal('Créer un accès admin', `
        <form id="user-create-form" style="display:flex;flex-direction:column;gap:12px">
          <div class="field"><label class="mono-label">NOM</label><input name="name" required /></div>
          <div class="field"><label class="mono-label">EMAIL</label><input name="email" type="email" required /></div>
          <div class="field"><label class="mono-label">RÔLE</label>
            <select name="role">
              <option value="admin">Admin</option>
              <option value="manager">Manager</option>
              <option value="fulfillment">Fulfillment</option>
              <option value="owner">Owner</option>
            </select>
          </div>
          <div class="field"><label class="mono-label">MOT DE PASSE (8+ CAR.)</label><input name="password" type="password" minlength="8" required /></div>
          <button type="submit" class="btn-pill btn-dark">Créer l’accès ✓</button>
        </form>
      `);
      $('#user-create-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          await api('/api/admin/users', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(e.target))) });
          toast('Accès créé ✓');
          closeModal();
          renderUsersTab();
        } catch (err) { toast(err.message); }
      });
    });

    $$('.js-u-del').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm('Supprimer cet utilisateur ?')) return;
      try {
        await api(`/api/admin/users/${Number(b.dataset.id)}`, { method: 'DELETE', body: '{}' });
        toast('Accès supprimé');
        renderUsersTab();
      } catch (err) { toast(err.message); }
    }));
  } catch (err) {
    $('#admin-view').innerHTML = `<div class="card"><p>${esc(err.message)}</p></div>`;
  }
}

/* =========================================================
   ONGLET 9 : JOURNAL D'ACTIVITÉ (AUDIT LOG)
   ========================================================= */
async function renderAuditTab() {
  const { logs } = await api('/api/admin/audit');
  $('#admin-view').innerHTML = `
    <div class="card">
      <div class="card-head"><h2>Journal d’activité (${logs.length})</h2></div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Date</th><th>Acteur</th><th>Rôle</th><th>Action</th><th>Cible</th></tr></thead>
          <tbody>
            ${logs.map((l) => `
              <tr>
                <td><span class="mono-label">${fmtDate(l.created_at)}</span></td>
                <td>${esc(l.actor_email)}</td>
                <td><span class="mono-label">${esc(l.actor_role)}</span></td>
                <td><strong>${esc(l.action)}</strong></td>
                <td><span class="mono-label">${esc(l.target_type)} ${esc(l.target_id)}</span></td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

/* =========================================================
   NAVIGATION & INITIALISATION
   ========================================================= */
async function switchTab(tab, afterRender = null) {
  app.tab = tab;
  $('#breadcrumb').textContent = TAB_LABELS[tab] || tab;
  $$('.nav-tab').forEach((b) => b.classList.toggle('is-active', b.dataset.tab === tab));
  $('#sidebar').classList.remove('is-open');
  syncOrdersTimer();

  const map = {
    dashboard: renderDashboardTab,
    orders: () => renderOrdersTab(false),
    products: renderProductsTab,
    messages: renderMessagesTab,
    customers: renderCustomersTab,
    emails: renderEmailsTab,
    settings: renderSettingsTab,
    users: renderUsersTab,
    audit: renderAuditTab
  };
  await (map[tab] || renderDashboardTab)();
  if (typeof afterRender === 'function') afterRender();
}

function openPasswordModal() {
  openModal('Changer mon mot de passe', `
    <form id="pw-form" style="display:flex;flex-direction:column;gap:12px">
      <div class="field"><label class="mono-label">MOT DE PASSE ACTUEL</label><input name="current_password" type="password" required /></div>
      <div class="field"><label class="mono-label">NOUVEAU MOT DE PASSE (8+ CAR.)</label><input name="new_password" type="password" minlength="8" required /></div>
      <button type="submit" class="btn-pill btn-dark">Mettre à jour ✓</button>
    </form>
  `);
  $('#pw-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/admin/password', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(e.target))) });
      toast('Mot de passe modifié ✓');
      closeModal();
    } catch (err) { toast(err.message); }
  });
}

async function boot() {
  const me = await api('/api/admin/me');
  app.admin = me.admin;
  app.csrfToken = me.csrf_token;

  $('#profile-email').textContent = app.admin.email;
  $('#profile-avatar').textContent = (app.admin.name || 'DZ').slice(0, 2).toUpperCase();

  const [tplRes, setRes] = await Promise.all([api('/api/admin/templates'), api('/api/admin/settings')]);
  app.templates = tplRes.templates || [];
  app.settings = setRes.settings || {};

  await refreshBadges();

  $$('.nav-tab').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));
  $('#sidebar-logout-btn').addEventListener('click', logout);
  $('#topbar-logout-btn').addEventListener('click', logout);
  $('#profile-pill-btn').addEventListener('click', openPasswordModal);
  $('#mobile-sidebar-btn').addEventListener('click', () => $('#sidebar').classList.toggle('is-open'));
  $('#modal-close').addEventListener('click', closeModal);
  $('#modal-backdrop').addEventListener('click', closeModal);

  await switchTab('dashboard');
}

boot();
