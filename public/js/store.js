const CART_KEY = 'dz221_cart_v1';
const VISITOR_KEY = 'dz221_visitor_v1';

const state = {
  settings: {},
  allProducts: [],
  filteredProducts: [],
  activeCategory: 'Tout',
  index: 0,
  prevOffsets: new Map(),
  rollPos: 0,
  cart: [],
  sheetProduct: null,
  sheetColorIdx: 0,
  sheetVariantId: null,
  sheetQty: 1,
  checkoutIdemKey: null
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

function getVisitorId() {
  let id = localStorage.getItem(VISITOR_KEY);
  if (!id) {
    id = 'v_' + Math.random().toString(36).slice(2) + Date.now().toString(36);
    localStorage.setItem(VISITOR_KEY, id);
  }
  return id;
}

function trackEvent(eventType, productId = null, meta = {}) {
  fetch('/api/analytics', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      event_type: eventType,
      visitor_id: getVisitorId(),
      product_id: productId,
      meta
    }),
    keepalive: true
  }).catch(() => {});
}

function formatPrice(amount) {
  const cur = state.settings.currency || 'FCFA';
  return `${Math.round(Number(amount) || 0).toLocaleString('fr-FR')} ${cur}`;
}

function showToast(msg) {
  const el = $('#store-toast');
  el.textContent = msg;
  el.classList.add('is-visible');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.remove('is-visible'), 2800);
}

function buildGmailUrl(to, subject = '', body = '') {
  const params = new URLSearchParams({ view: 'cm', fs: '1', to });
  if (subject) params.set('su', subject);
  if (body) params.set('body', body);
  return `https://mail.google.com/mail/?${params.toString()}`;
}

/* =========================================================
   1. INTRO CINÉMATIQUE + LOADER LUMINEUX (2,6 s)
   ========================================================= */
function initIntroAndLoader() {
  const introEl = $('#intro-film');
  const video = $('#intro-video');
  const skipBtn = $('#skip-intro');
  const loaderEl = $('#loader');
  const lettersWrap = $('#loader-letters');
  const pctEl = $('#loader-pct');
  const barEl = $('#loader-bar');

  const brandStr = 'DRIP ZONE 221';
  lettersWrap.innerHTML = '';
  [...brandStr].forEach((ch, idx) => {
    const sp = document.createElement('span');
    sp.textContent = ch === ' ' ? '\u00A0' : ch;
    sp.style.animationDelay = `${idx * 65}ms`;
    lettersWrap.appendChild(sp);
  });

  let introDone = false;
  let loaderStarted = false;

  const startLoader = () => {
    if (loaderStarted) return;
    loaderStarted = true;
    const duration = 2600;
    const start = performance.now();
    const tick = (now) => {
      const p = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      const pct = Math.round(eased * 100);
      pctEl.textContent = `${pct} %`;
      barEl.style.width = `${pct}%`;
      if (p < 1) {
        requestAnimationFrame(tick);
      } else {
        setTimeout(() => {
          loaderEl.classList.add('is-hidden');
          $('#hero').classList.add('is-ready');
        }, 180);
      }
    };
    requestAnimationFrame(tick);
  };

  const closeIntro = () => {
    if (introDone) return;
    introDone = true;
    try { video.pause(); } catch { /* ignore */ }
    introEl.classList.add('is-hidden');
    startLoader();
  };

  skipBtn.addEventListener('click', closeIntro);
  video.addEventListener('ended', closeIntro);
  video.addEventListener('error', closeIntro);

  // Sécurité anti-blocage automatique après 2,8 s si la vidéo ne démarre pas
  let playing = false;
  video.addEventListener('playing', () => { playing = true; });
  setTimeout(() => {
    if (!playing && !introDone) closeIntro();
  }, 2800);

  const playPromise = video.play();
  if (playPromise && typeof playPromise.catch === 'function') {
    playPromise.catch(() => {
      // Si l'autoplay est bloqué par le navigateur, fermeture fluide après court délai
      setTimeout(() => { if (!playing) closeIntro(); }, 900);
    });
  }
}

/* =========================================================
   2. CURSEUR PERSONNALISÉ + NAVIGATION + PARALLAXE
   ========================================================= */
function initChromeEffects() {
  const cursor = $('#custom-cursor');
  if (window.matchMedia('(pointer: fine)').matches && cursor) {
    window.addEventListener('mousemove', (e) => {
      cursor.classList.add('is-visible');
      cursor.style.transform = `translate3d(${e.clientX}px, ${e.clientY}px, 0) translate(-50%, -50%)`;
    }, { passive: true });

    document.addEventListener('mouseover', (e) => {
      if (e.target.closest('a, button, .product, .roller-wheel, input, select, textarea')) {
        cursor.classList.add('is-hover');
      } else {
        cursor.classList.remove('is-hover');
      }
    });
  }

  const nav = $('#site-nav');
  const storyImg = $('#story-parallax-img');
  const onScroll = () => {
    nav.classList.toggle('is-scrolled', window.scrollY > 40);
    if (storyImg) {
      const rect = storyImg.parentElement.getBoundingClientRect();
      const vh = window.innerHeight;
      if (rect.top < vh && rect.bottom > 0) {
        const progress = (vh - rect.top) / (vh + rect.height);
        const shift = (progress - 0.5) * 14;
        storyImg.style.transform = `translateY(${shift}%)`;
      }
    }
  };
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  // Flash couleur à chaque appui sur un bouton gris/neutre
  document.addEventListener('pointerdown', (e) => {
    const btn = e.target.closest('.dock-btn, .stage-arrow-btn, .size-btn, .direct-pill, .nav-cart-btn, .sheet-close, .qty-stepper button, .cart-qty-mini button');
    if (btn && !btn.disabled) {
      btn.classList.add('is-pressed');
      clearTimeout(btn._pressTimer);
      btn._pressTimer = setTimeout(() => btn.classList.remove('is-pressed'), 320);
    }

    // Révéler la couleur d'origine d'une image quand on appuie dessus
    const imgTarget = e.target.closest('.product, .gallery-slide, .thumb-btn, .related-card, .story-image-frame, .cart-item-img');
    if (imgTarget) {
      imgTarget.classList.toggle('is-color');
    }
  });

  // Burger menu mobile
  const burger = $('#burger-btn');
  const menu = $('#mobile-menu');
  const toggleMenu = (force) => {
    const open = force !== undefined ? force : !menu.classList.contains('is-open');
    menu.classList.toggle('is-open', open);
    menu.setAttribute('aria-hidden', String(!open));
    burger.setAttribute('aria-expanded', String(open));
    document.body.classList.toggle('no-scroll', open);
  };
  burger.addEventListener('click', () => toggleMenu());
  $$('.mobile-nav-link').forEach((a) => a.addEventListener('click', () => toggleMenu(false)));
  $('#mobile-cart-btn').addEventListener('click', () => {
    toggleMenu(false);
    openCartOverlay();
  });
}

function renderHeroTitle(text) {
  const h1 = $('#hero-title');
  h1.innerHTML = '';
  let charIdx = 0;
  String(text || 'DRIP ZONE 221')
    .trim()
    .split(/\s+/)
    .forEach((word) => {
      const wSpan = document.createElement('span');
      wSpan.className = 'hero-word';
      [...word].forEach((ch) => {
        const span = document.createElement('span');
        span.className = 'hero-char';
        span.textContent = ch;
        span.style.animationDelay = `0s, ${(charIdx++ * 0.16).toFixed(2)}s`;
        wSpan.appendChild(span);
      });
      h1.appendChild(wSpan);
    });
}

function applySettingsToDom(s) {
  const brand = s.brand_name || 'DRIP ZONE 221';
  const city = s.city || 'Dakar, Sénégal';
  const email = s.email || 'owele60@gmail.com';
  const slogan = s.slogan || 'Maison de Luxe · Depuis 2026';

  $('#nav-brand-name').textContent = brand;
  $('#nav-city').textContent = city;
  $('#hero-kicker').textContent = s.hero_kicker || `${city.toUpperCase()} · ${slogan.toUpperCase()}`;
  renderHeroTitle(s.hero_title || brand);
  $('#hero-subtitle').textContent = s.hero_subtitle || '';
  $('#hero-cta-label').textContent = s.hero_cta || 'EXPLORER LA COLLECTION';
  $('#hero-index').textContent = s.hero_index || '01 — 04 / NOUVELLE SAISON';

  $('#manifesto-kicker').textContent = s.manifesto_kicker || 'MANIFESTE · 221';
  $('#manifesto-title').textContent = s.manifesto_title || '';
  $('#manifesto-body').textContent = s.manifesto_body || '';

  $('#story-kicker').textContent = s.story_kicker || 'NOTRE UNIVERS';
  $('#story-title').textContent = s.story_title || '';
  $('#story-body').textContent = s.story_body || '';
  $('#story-tag').textContent = s.story_tag || 'ATELIER DAKAR';

  $('#footer-brand').textContent = brand;
  $('#footer-sub').textContent = `${slogan} · ${city}`;

  const gmailLink = $('#contact-gmail-link');
  gmailLink.href = buildGmailUrl(email, `${brand} — Demande conciergerie`, `Bonjour ${brand},\n\n`);
  gmailLink.querySelector('span').textContent = `Gmail · ${email}`;

  const waDigits = String(s.whatsapp || '+221770000000').replace(/[^\d]/g, '');
  $('#contact-whatsapp-link').href = `https://wa.me/${waDigits}?text=${encodeURIComponent(`Bonjour ${brand}, je souhaite des informations sur la collection.`)}`;

  const snapRaw = String(s.snapchat || 'https://snapchat.com/t/gUw4tlYd').trim();
  const snapLink = $('#contact-snapchat-link');
  if (snapLink) {
    const isFullUrl = /^https?:\/\//i.test(snapRaw);
    const snapHandle = snapRaw.replace(/^@/, '');
    snapLink.href = isFullUrl ? snapRaw : `https://www.snapchat.com/add/${encodeURIComponent(snapHandle)}`;
    snapLink.querySelector('span').textContent = isFullUrl ? 'Snapchat' : `Snapchat · @${snapHandle}`;
  }

  const tiktokRaw = String(s.tiktok || 'https://www.tiktok.com/@dripezone?_r=1&_t=ZS-9CCmrqxwpF6').trim();
  const tiktokLink = $('#contact-tiktok-link');
  if (tiktokLink) {
    const isFullUrl = /^https?:\/\//i.test(tiktokRaw);
    const tkHandle = tiktokRaw.replace(/^@/, '');
    tiktokLink.href = isFullUrl ? tiktokRaw : `https://www.tiktok.com/@${encodeURIComponent(tkHandle)}`;
    const matchHandle = /@([a-zA-Z0-9._]+)/.exec(tiktokRaw);
    tiktokLink.querySelector('span').textContent = matchHandle ? `TikTok · @${matchHandle[1]}` : 'TikTok';
  }
}

/* =========================================================
   3. CARROUSEL 3D DIAGONAL SANS CADRE + ROULETTE MOLETÉE
   ========================================================= */
function cyclicOffset(i, index, n) {
  if (n <= 0) return 0;
  let d = (i - index) % n;
  if (d > n / 2) d -= n;
  if (d < -n / 2) d += n;
  return d;
}

function buildStageDom() {
  const stage = $('#stage-3d');
  stage.innerHTML = '';
  state.prevOffsets.clear();

  const items = state.filteredProducts;
  if (!items.length) {
    stage.innerHTML = '<div class="cart-empty mono-label">Aucune pièce dans cette catégorie pour le moment.</div>';
    $('#stage-product-name').textContent = 'AUCUNE PIÈCE';
    $('#stage-price').textContent = '—';
    $('#stage-counter').textContent = '00 / 00';
    return;
  }

  items.forEach((prod, i) => {
    const el = document.createElement('div');
    el.className = 'product';
    el.dataset.idx = String(i);
    el.dataset.id = String(prod.id);

    const floatWrap = document.createElement('div');
    floatWrap.className = 'product-float';

    const img = document.createElement('img');
    img.src = prod.primary_image;
    img.alt = prod.name;
    img.draggable = false;

    floatWrap.appendChild(img);
    el.appendChild(floatWrap);

    el.addEventListener('click', () => {
      if (stage._didDrag) return;
      if (i === state.index) {
        openProductSheet(prod.id);
      } else {
        goToIndex(i);
      }
    });

    stage.appendChild(el);
  });

  state.index = 0;
  layoutStage(true);
}

function layoutStage(instant = false) {
  const stage = $('#stage-3d');
  const items = state.filteredProducts;
  const n = items.length;
  if (!n) return;

  const w = stage.clientWidth || window.innerWidth;
  const h = stage.clientHeight || 560;
  const baseX = Math.min(340, Math.max(150, w * 0.25));
  const baseY = Math.min(145, Math.max(72, h * 0.22));

  const nodes = stage.querySelectorAll('.product');
  nodes.forEach((node, i) => {
    const d = cyclicOffset(i, state.index, n);
    const prevD = state.prevOffsets.get(i);
    const wrapped = !instant && prevD !== undefined && Math.abs(d - prevD) > n / 2;

    if (instant || wrapped) {
      node.classList.add('no-anim');
    } else {
      node.classList.remove('no-anim');
    }

    const ad = Math.abs(d);
    const sign = Math.sign(d);

    const x = sign * baseX * Math.pow(ad, 0.84);
    const y = -sign * baseY * Math.pow(ad, 0.86);
    const z = 70 - ad * 190;
    const scale = ad === 0 ? 1.06 : Math.max(0.24, Math.pow(0.60, ad) * 1.04);
    const rotateY = -d * 18;
    const rotateX = d * 6;
    const rotateZ = -d * 3;

    node.style.transform = `translate(-50%,-50%) perspective(1600px) translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, ${z.toFixed(1)}px) rotateY(${rotateY.toFixed(2)}deg) rotateX(${rotateX.toFixed(2)}deg) rotateZ(${rotateZ.toFixed(2)}deg) scale(${scale.toFixed(3)})`;

    const visible = ad <= 2.35;
    const opacity = !visible ? 0 : ad === 0 ? 1 : Math.max(0.42, 1 - ad * 0.26);
    node.style.opacity = String(opacity.toFixed(3));
    node.style.zIndex = String(Math.round(50 - ad * 10));
    node.style.pointerEvents = visible ? 'auto' : 'none';
    node.classList.toggle('is-center', ad === 0);

    if (wrapped) {
      // Force reflow puis réactive la transition fluide sans flash
      void node.offsetWidth;
      node.classList.remove('no-anim');
    }
    state.prevOffsets.set(i, d);
  });

  // Mise à jour #stage-info + compteur
  const active = items[state.index];
  if (active) {
    $('#stage-cat-badge').textContent = active.category;
    $('#stage-product-name').textContent = active.name;
    $('#stage-price').textContent = formatPrice(active.price);

    const hasPromo = Boolean(active.compare_at_price && active.compare_at_price > active.price);
    $('#stage-promo-badge').hidden = !hasPromo;
    const cmpEl = $('#stage-compare-price');
    cmpEl.hidden = !hasPromo;
    if (hasPromo) cmpEl.textContent = formatPrice(active.compare_at_price);

    const pad = (v) => String(v).padStart(2, '0');
    $('#stage-counter').textContent = `${pad(state.index + 1)} / ${pad(n)}`;
  }
}

function goToIndex(nextIdx, rollDelta = 0) {
  const n = state.filteredProducts.length;
  if (!n) return;
  const normalized = ((nextIdx % n) + n) % n;
  const diff = cyclicOffset(normalized, state.index, n);
  state.index = normalized;
  state.rollPos += rollDelta || diff * 36;
  $('#roller-wheel').style.setProperty('--roll', String(state.rollPos));
  layoutStage(false);
}

function stepStage(delta) {
  goToIndex(state.index + delta, delta * 38);
}

function initStageInteractions() {
  const stage = $('#stage-3d');
  const roller = $('#roller-wheel');

  $('#prev-btn').addEventListener('click', () => stepStage(-1));
  $('#next-btn').addEventListener('click', () => stepStage(1));
  $('#stage-open-btn').addEventListener('click', () => {
    const p = state.filteredProducts[state.index];
    if (p) openProductSheet(p.id);
  });

  // Inclinaison 3D à la souris (--tx et --ty entre -1 et 1)
  stage.addEventListener('mousemove', (e) => {
    const rect = stage.getBoundingClientRect();
    const tx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const ty = ((e.clientY - rect.top) / rect.height) * 2 - 1;
    stage.style.setProperty('--tx', tx.toFixed(3));
    stage.style.setProperty('--ty', ty.toFixed(3));
  });
  stage.addEventListener('mouseleave', () => {
    stage.style.setProperty('--tx', '0');
    stage.style.setProperty('--ty', '0');
  });

  // Molette sur la scène
  let wheelLock = 0;
  stage.addEventListener('wheel', (e) => {
    const absX = Math.abs(e.deltaX);
    const absY = Math.abs(e.deltaY);
    if (absX > absY || e.shiftKey) {
      e.preventDefault();
      const now = Date.now();
      if (now - wheelLock < 220) return;
      wheelLock = now;
      stepStage((e.deltaX || e.deltaY) > 0 ? 1 : -1);
    }
  }, { passive: false });

  // Glisser-déposer sur la scène (souris + tactile)
  let dragStartX = null;
  stage._didDrag = false;
  stage.addEventListener('pointerdown', (e) => {
    dragStartX = e.clientX;
    stage._didDrag = false;
  });
  stage.addEventListener('pointermove', (e) => {
    if (dragStartX === null) return;
    const dx = e.clientX - dragStartX;
    if (Math.abs(dx) > 48) {
      stage._didDrag = true;
      stepStage(dx < 0 ? 1 : -1);
      dragStartX = e.clientX;
    }
  });
  window.addEventListener('pointerup', () => {
    dragStartX = null;
    setTimeout(() => { stage._didDrag = false; }, 50);
  });

  // Roulette moletée métallique interactive
  let rollerStartX = null;
  let rollerAccum = 0;
  roller.addEventListener('pointerdown', (e) => {
    roller.setPointerCapture(e.pointerId);
    rollerStartX = e.clientX;
    rollerAccum = 0;
  });
  roller.addEventListener('pointermove', (e) => {
    if (rollerStartX === null) return;
    const dx = e.clientX - rollerStartX;
    rollerStartX = e.clientX;
    rollerAccum += dx;
    state.rollPos += dx * 1.4;
    roller.style.setProperty('--roll', String(state.rollPos));
    if (Math.abs(rollerAccum) >= 44) {
      stepStage(rollerAccum > 0 ? -1 : 1);
      rollerAccum = 0;
    }
  });
  roller.addEventListener('pointerup', () => { rollerStartX = null; });
  roller.addEventListener('wheel', (e) => {
    e.preventDefault();
    stepStage(e.deltaY + e.deltaX > 0 ? 1 : -1);
  }, { passive: false });

  // Clavier
  window.addEventListener('keydown', (e) => {
    if ($('#product-overlay').classList.contains('is-open') || $('#cart-overlay').classList.contains('is-open')) {
      if (e.key === 'Escape') {
        closeOverlay('product');
        closeOverlay('cart');
      }
      return;
    }
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
    if (e.key === 'ArrowRight') stepStage(1);
    if (e.key === 'ArrowLeft') stepStage(-1);
  });

  window.addEventListener('resize', () => layoutStage(true));

  // Dock flottant catégories + flash lumineux + scroll vers #collection
  $$('#category-dock .dock-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cat = btn.dataset.category;
      if (cat === state.activeCategory) {
        $('#collection').scrollIntoView({ behavior: 'smooth' });
        return;
      }
      state.activeCategory = cat;
      $$('#category-dock .dock-btn').forEach((b) => b.classList.toggle('is-active', b === btn));

      const wash = $('#transition-wash');
      wash.classList.add('is-active');
      setTimeout(() => wash.classList.remove('is-active'), 360);

      state.filteredProducts = cat === 'Tout'
        ? [...state.allProducts]
        : state.allProducts.filter((p) => p.category === cat);
      buildStageDom();
      $('#collection').scrollIntoView({ behavior: 'smooth' });
    });
  });
}

/* =========================================================
   4. FICHE PRODUIT OVERLAY
   ========================================================= */
async function openProductSheet(productId) {
  let product = state.allProducts.find((p) => p.id === productId);
  let related = state.allProducts.filter((p) => p.id !== productId).slice(0, 4);

  try {
    const res = await fetch(`/api/products/${productId}`);
    if (res.ok) {
      const data = await res.json();
      product = data.product;
      related = data.related || related;
    }
  } catch { /* fallback local */ }

  if (!product) return;
  trackEvent('product_view', product.id, { category: product.category });

  state.sheetProduct = product;
  state.sheetColorIdx = 0;
  state.sheetQty = 1;

  $('#sheet-cat').textContent = product.category;
  $('#sheet-title').textContent = product.name;
  $('#sheet-price').textContent = formatPrice(product.price);
  const hasPromo = Boolean(product.compare_at_price && product.compare_at_price > product.price);
  $('#sheet-promo').hidden = !hasPromo;
  $('#sheet-compare').hidden = !hasPromo;
  if (hasPromo) $('#sheet-compare').textContent = formatPrice(product.compare_at_price);
  $('#sheet-desc').textContent = product.description || '';

  const isShoes = /sneaker|chaussure/i.test(product.category);
  $('#sheet-size-label').textContent = isShoes ? 'POINTURE' : 'TAILLE';

  renderSheetColorSwatches();
  selectSheetColor(0);
  renderRelatedProducts(related);

  openOverlay('product');
}

function renderSheetColorSwatches() {
  const wrap = $('#sheet-colors');
  wrap.innerHTML = '';
  (state.sheetProduct.colors || []).forEach((c, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'swatch-btn' + (idx === state.sheetColorIdx ? ' is-active' : '');
    btn.style.background = c.hex || '#171714';
    btn.title = c.name;
    btn.setAttribute('aria-label', c.name);
    btn.addEventListener('click', () => selectSheetColor(idx));
    wrap.appendChild(btn);
  });
}

function selectSheetColor(idx) {
  const p = state.sheetProduct;
  if (!p || !p.colors?.[idx]) return;
  state.sheetColorIdx = idx;
  const color = p.colors[idx];
  $('#sheet-color-name').textContent = color.name;
  $$('#sheet-colors .swatch-btn').forEach((b, i) => b.classList.toggle('is-active', i === idx));

  // Galerie scroll-snap + miniatures synchronisées + clic zoom 1.65
  const gallery = $('#sheet-gallery');
  const thumbs = $('#sheet-thumbs');
  const imgs = color.images?.length ? color.images : [p.primary_image];
  gallery.innerHTML = '';
  thumbs.innerHTML = '';

  imgs.forEach((src, i) => {
    const slide = document.createElement('div');
    slide.className = 'gallery-slide';
    const img = document.createElement('img');
    img.src = src;
    img.alt = `${p.name} - ${color.name}`;
    slide.appendChild(img);
    slide.addEventListener('click', () => slide.classList.toggle('is-zoomed'));
    gallery.appendChild(slide);

    const tb = document.createElement('button');
    tb.type = 'button';
    tb.className = 'thumb-btn' + (i === 0 ? ' is-active' : '');
    tb.innerHTML = `<img src="${src}" alt="" />`;
    tb.addEventListener('click', () => {
      gallery.scrollTo({ left: slide.offsetLeft, behavior: 'smooth' });
      $$('#sheet-thumbs .thumb-btn').forEach((x, j) => x.classList.toggle('is-active', j === i));
    });
    thumbs.appendChild(tb);
  });

  gallery.onscroll = () => {
    const idxVis = Math.round(gallery.scrollLeft / (gallery.clientWidth || 1));
    $$('#sheet-thumbs .thumb-btn').forEach((x, j) => x.classList.toggle('is-active', j === idxVis));
  };

  // Tailles / Pointures
  const sizesWrap = $('#sheet-sizes');
  sizesWrap.innerHTML = '';
  const variants = color.variants || [];
  const firstAvail = variants.find((v) => v.stock > 0) || variants[0];
  state.sheetVariantId = firstAvail ? firstAvail.id : null;

  variants.forEach((v) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'size-btn' + (v.id === state.sheetVariantId ? ' is-active' : '');
    b.textContent = v.size;
    b.disabled = v.stock <= 0;
    b.addEventListener('click', () => selectSheetVariant(v.id));
    sizesWrap.appendChild(b);
  });

  updateSheetVariantUi();
}

function getSelectedSheetVariant() {
  const color = state.sheetProduct?.colors?.[state.sheetColorIdx];
  return color?.variants?.find((v) => v.id === state.sheetVariantId) || null;
}

function selectSheetVariant(variantId) {
  state.sheetVariantId = variantId;
  state.sheetQty = 1;
  const color = state.sheetProduct?.colors?.[state.sheetColorIdx];
  $$('#sheet-sizes .size-btn').forEach((b, i) => {
    const v = color?.variants?.[i];
    b.classList.toggle('is-active', v && v.id === variantId);
  });
  updateSheetVariantUi();
}

function updateSheetVariantUi() {
  const v = getSelectedSheetVariant();
  const badge = $('#sheet-stock-badge');
  const skuEl = $('#sheet-sku');
  const addBtn = $('#sheet-add-cart');
  const buyBtn = $('#sheet-buy-now');

  if (!v || v.stock <= 0) {
    badge.textContent = 'ÉPUISÉ';
    badge.classList.add('is-out');
    skuEl.textContent = v?.sku || '';
    state.sheetQty = 1;
    $('#sheet-qty-val').textContent = '0';
    addBtn.disabled = true;
    buyBtn.disabled = true;
    return;
  }

  state.sheetQty = Math.min(Math.max(1, state.sheetQty), v.stock);
  badge.textContent = v.stock <= 3 ? `DERNIÈRES PIÈCES (${v.stock})` : `EN STOCK (${v.stock})`;
  badge.classList.remove('is-out');
  skuEl.textContent = v.sku;
  $('#sheet-qty-val').textContent = String(state.sheetQty);
  addBtn.disabled = false;
  buyBtn.disabled = false;
}

function renderRelatedProducts(list) {
  const grid = $('#related-grid');
  grid.innerHTML = '';
  list.forEach((p) => {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'related-card';
    card.innerHTML = `
      <img src="${p.primary_image}" alt="${p.name}" loading="lazy" />
      <h4>${p.name}</h4>
      <span>${formatPrice(p.price)}</span>
    `;
    card.addEventListener('click', () => openProductSheet(p.id));
    grid.appendChild(card);
  });
}

/* =========================================================
   5. PANIER LOCALSTORAGE & CHECKOUT 2 ÉTAPES
   ========================================================= */
function loadCart() {
  try {
    const raw = JSON.parse(localStorage.getItem(CART_KEY) || '[]');
    state.cart = Array.isArray(raw) ? raw : [];
  } catch {
    state.cart = [];
  }
}

function saveCart() {
  localStorage.setItem(CART_KEY, JSON.stringify(state.cart));
  const totalQty = state.cart.reduce((s, it) => s + (it.quantity || 0), 0);
  $('#nav-cart-count').textContent = `(${totalQty})`;
}

function findVariantInfo(variantId) {
  for (const p of state.allProducts) {
    for (const c of p.colors || []) {
      for (const v of c.variants || []) {
        if (v.id === variantId) {
          return { product: p, color: c, variant: v };
        }
      }
    }
  }
  return null;
}

function reconcileCart() {
  const merged = new Map();
  let noticeParts = [];
  let removedOut = 0;
  let adjustedQty = 0;

  for (const item of state.cart) {
    const info = findVariantInfo(Number(item.variant_id));
    if (!info || !info.product.active || info.variant.stock <= 0) {
      removedOut++;
      continue;
    }
    const prev = merged.get(info.variant.id) || 0;
    merged.set(info.variant.id, prev + Math.max(1, Number(item.quantity) || 1));
  }

  const nextCart = [];
  for (const [vid, qty] of merged.entries()) {
    const info = findVariantInfo(vid);
    const capped = Math.min(qty, info.variant.stock);
    if (capped < qty) adjustedQty++;
    nextCart.push({
      product_id: info.product.id,
      variant_id: vid,
      quantity: capped
    });
  }

  state.cart = nextCart;
  saveCart();

  if (removedOut > 0) noticeParts.push(`${removedOut} article(s) épuisé(s) retiré(s) automatiquement.`);
  if (adjustedQty > 0) noticeParts.push(`${adjustedQty} quantité(s) ajustée(s) au stock réel.`);
  return noticeParts.join(' ');
}

function addToCart(productId, variantId, quantity) {
  const info = findVariantInfo(variantId);
  if (!info || info.variant.stock <= 0) {
    showToast('Cet article est épuisé.');
    return false;
  }
  const existing = state.cart.find((i) => i.variant_id === variantId);
  if (existing) {
    existing.quantity = Math.min(info.variant.stock, existing.quantity + quantity);
  } else {
    state.cart.push({ product_id: productId, variant_id: variantId, quantity: Math.min(info.variant.stock, quantity) });
  }
  saveCart();
  trackEvent('add_to_cart', productId, { variant_id: variantId, quantity });
  showToast(`Ajouté au panier · ${info.product.name}`);
  return true;
}

function getCartSubtotal() {
  return state.cart.reduce((sum, it) => {
    const info = findVariantInfo(it.variant_id);
    return sum + (info ? info.product.price * it.quantity : 0);
  }, 0);
}

function openCartOverlay(step = 1) {
  const notice = reconcileCart();
  const noticeEl = $('#cart-notice');
  if (notice) {
    noticeEl.textContent = notice;
    noticeEl.hidden = false;
  } else {
    noticeEl.hidden = true;
  }
  renderCartItems();
  setCartStep(step);
  openOverlay('cart');
}

function setCartStep(step) {
  $('#cart-step-1').hidden = step !== 1;
  $('#cart-step-2').hidden = step !== 2;
  $('#cart-step-3').hidden = step !== 3;
  if (step === 1) {
    $('#cart-step-label').textContent = 'ÉTAPE 01 / 02 · PANIER';
    $('#cart-title').textContent = 'Votre sélection';
  } else if (step === 2) {
    $('#cart-step-label').textContent = 'ÉTAPE 02 / 02 · LIVRAISON & PAIEMENT';
    $('#cart-title').textContent = 'Finaliser la commande';
    state.checkoutIdemKey = 'idem_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
    trackEvent('checkout_start', null, { items: state.cart.length });
    renderCheckoutOptions();
    updateCheckoutTotals();
  } else {
    $('#cart-step-label').textContent = 'CONFIRMATION';
    $('#cart-title').textContent = 'Merci pour votre commande';
  }
}

function renderCartItems() {
  const list = $('#cart-items-list');
  const summary = $('#cart-summary-box');
  list.innerHTML = '';

  if (!state.cart.length) {
    list.innerHTML = '<div class="cart-empty">Votre panier est vide. Explorez le showroom 3D pour sélectionner vos pièces.</div>';
    summary.hidden = true;
    return;
  }
  summary.hidden = false;

  state.cart.forEach((item, idx) => {
    const info = findVariantInfo(item.variant_id);
    if (!info) return;
    const { product, color, variant } = info;
    const row = document.createElement('div');
    row.className = 'cart-item';

    const colorOpts = product.colors
      .map((c) => `<option value="${c.id}" ${c.id === color.id ? 'selected' : ''}>${c.name}</option>`)
      .join('');
    const sizeOpts = color.variants
      .filter((v) => v.stock > 0 || v.id === variant.id)
      .map((v) => `<option value="${v.id}" ${v.id === variant.id ? 'selected' : ''}>${v.size} (${v.stock})</option>`)
      .join('');

    row.innerHTML = `
      <img class="cart-item-img" src="${color.images?.[0] || product.primary_image}" alt="${product.name}" />
      <div>
        <div class="cart-item-top">
          <h4 class="cart-item-title">${product.name}</h4>
          <button type="button" class="cart-remove-btn" aria-label="Retirer">✕</button>
        </div>
        <div class="cart-item-controls">
          <select class="cart-mini-select js-cart-color" aria-label="Couleur">${colorOpts}</select>
          <select class="cart-mini-select js-cart-size" aria-label="Taille">${sizeOpts}</select>
          <div class="cart-qty-mini">
            <button type="button" class="js-qty-dec">−</button>
            <span>${item.quantity}</span>
            <button type="button" class="js-qty-inc">+</button>
          </div>
          <span class="cart-item-price">${formatPrice(product.price * item.quantity)}</span>
        </div>
      </div>
    `;

    row.querySelector('.cart-remove-btn').addEventListener('click', () => {
      state.cart.splice(idx, 1);
      saveCart();
      renderCartItems();
    });

    row.querySelector('.js-cart-color').addEventListener('change', (e) => {
      const nextColor = product.colors.find((c) => c.id === Number(e.target.value));
      const nextVar = nextColor?.variants.find((v) => v.size === variant.size && v.stock > 0)
        || nextColor?.variants.find((v) => v.stock > 0);
      if (nextVar) {
        item.variant_id = nextVar.id;
        reconcileCart();
        renderCartItems();
      }
    });

    row.querySelector('.js-cart-size').addEventListener('change', (e) => {
      item.variant_id = Number(e.target.value);
      reconcileCart();
      renderCartItems();
    });

    row.querySelector('.js-qty-dec').addEventListener('click', () => {
      if (item.quantity > 1) {
        item.quantity -= 1;
      } else {
        state.cart.splice(idx, 1);
      }
      saveCart();
      renderCartItems();
    });

    row.querySelector('.js-qty-inc').addEventListener('click', () => {
      if (item.quantity < variant.stock) {
        item.quantity += 1;
        saveCart();
        renderCartItems();
      } else {
        showToast(`Stock maximum atteint (${variant.stock}).`);
      }
    });

    list.appendChild(row);
  });

  $('#cart-subtotal').textContent = formatPrice(getCartSubtotal());
  const freeThresh = Number(state.settings.free_shipping_threshold || 0);
  if (freeThresh > 0 && getCartSubtotal() >= freeThresh) {
    $('#cart-shipping-hint').textContent = 'Offerte !';
  } else {
    $('#cart-shipping-hint').textContent = 'Selon votre zone de livraison';
  }
}

function renderCheckoutOptions() {
  const zoneSelect = $('#co-zone');
  const zones = Array.isArray(state.settings.delivery_zones) ? state.settings.delivery_zones : [];
  zoneSelect.innerHTML = zones
    .map((z) => `<option value="${z.name}" data-fee="${z.fee}">${z.name} — ${formatPrice(z.fee)} (${z.delay || '24h'})</option>`)
    .join('') || `<option value="Dakar" data-fee="${state.settings.flat_shipping || 0}">Dakar — ${formatPrice(state.settings.flat_shipping || 0)}</option>`;

  const dexConfigured = state.settings?.dexpay_configured !== false;
  const dexMode = String(state.settings?.dexpay_mode || 'sandbox').toUpperCase();
  const modeTag = dexMode === 'SANDBOX' ? ' (mode TEST)' : '';

  const pmHidden = $('#co-payment-method-input');
  const momoPanel = $('#pay-panel-momo');
  const cardPanel = $('#pay-panel-card');
  const debitPhoneEl = $('#co-debit-phone');
  const debitPhoneLabel = $('#co-debit-phone-label');
  const momoHintEl = $('#co-momo-hint');
  const cardHolderEl = $('#co-card-holder');
  const cardPhoneEl = $('#co-card-phone');
  const contactPhoneEl = $('#co-phone');
  const contactNameEl = $('#co-name');
  const submitBtn = $('#checkout-submit-btn');

  const syncPaymentUi = () => {
    const activeTab = $('.pay-channel-tab.is-active')?.dataset.payChannel || 'mobile_money';
    const activeOp = $('.momo-op-btn.is-active')?.dataset.operator || 'Wave';

    if (activeTab === 'card') {
      pmHidden.value = 'Carte bancaire';
      momoPanel.hidden = true;
      cardPanel.hidden = false;
      debitPhoneEl.required = false;
      cardHolderEl.required = true;
      cardPhoneEl.required = true;
      if (!cardHolderEl.dataset.touched && contactNameEl?.value) {
        cardHolderEl.value = contactNameEl.value.toUpperCase();
      }
      if (!cardPhoneEl.dataset.touched && contactPhoneEl?.value) {
        cardPhoneEl.value = contactPhoneEl.value;
      }
      submitBtn.textContent = 'SAISIR MA CARTE & PAYER ↗';
      $('#co-payment-instructions').textContent = dexConfigured
        ? `Paiement par Carte Bancaire Visa / Mastercard${modeTag} sécurisé en 3D-Secure via DexPay.`
        : 'Le paiement par carte est momentanément indisponible.';
    } else {
      pmHidden.value = activeOp;
      momoPanel.hidden = false;
      cardPanel.hidden = true;
      debitPhoneEl.required = true;
      cardHolderEl.required = false;
      cardPhoneEl.required = false;
      if (!debitPhoneEl.dataset.touched && contactPhoneEl?.value) {
        debitPhoneEl.value = contactPhoneEl.value;
      }
      const upperOp = activeOp.toUpperCase();
      debitPhoneLabel.textContent = `NUMÉRO ${upperOp} À DÉBITER *`;
      momoHintEl.textContent =
        activeOp === 'Wave'
          ? 'Débit direct Wave lancé sur ce numéro — confirmation dans votre application Wave.'
          : activeOp === 'Orange Money'
            ? 'Débit direct Orange Money lancé sur ce numéro — validation par code / Max It.'
            : 'Débit direct Free Money / Mixx lancé sur ce numéro — validation sur votre téléphone.';
      submitBtn.textContent = `PAYER AVEC ${upperOp} ↗`;
      $('#co-payment-instructions').textContent = dexConfigured
        ? `Paiement Mobile Money (${activeOp})${modeTag} : le numéro renseigné ci-dessus sera débité pour régler la commande.`
        : 'Le paiement Mobile Money est momentanément indisponible.';
    }
  };

  if (momoPanel && !momoPanel.dataset.bound) {
    momoPanel.dataset.bound = '1';
    $$('.pay-channel-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        $$('.pay-channel-tab').forEach((t) => t.classList.toggle('is-active', t === tab));
        syncPaymentUi();
      });
    });
    $$('.momo-op-btn').forEach((btnOp) => {
      btnOp.addEventListener('click', () => {
        $$('.momo-op-btn').forEach((b) => b.classList.toggle('is-active', b === btnOp));
        syncPaymentUi();
      });
    });
    contactPhoneEl?.addEventListener('input', () => {
      if (debitPhoneEl && !debitPhoneEl.dataset.touched) debitPhoneEl.value = contactPhoneEl.value;
      if (cardPhoneEl && !cardPhoneEl.dataset.touched) cardPhoneEl.value = contactPhoneEl.value;
    });
    contactNameEl?.addEventListener('input', () => {
      if (cardHolderEl && !cardHolderEl.dataset.touched) {
        cardHolderEl.value = contactNameEl.value.toUpperCase();
      }
    });
    debitPhoneEl?.addEventListener('input', () => { debitPhoneEl.dataset.touched = '1'; });
    cardPhoneEl?.addEventListener('input', () => { cardPhoneEl.dataset.touched = '1'; });
    cardHolderEl?.addEventListener('input', () => { cardHolderEl.dataset.touched = '1'; });
  }

  syncPaymentUi();
  zoneSelect.onchange = updateCheckoutTotals;
}

function updateCheckoutTotals() {
  const subtotal = getCartSubtotal();
  const zoneOpt = $('#co-zone').selectedOptions[0];
  const baseFee = Number(zoneOpt?.dataset.fee || state.settings.flat_shipping || 0);
  const freeThresh = Number(state.settings.free_shipping_threshold || 0);
  const shipping = freeThresh > 0 && subtotal >= freeThresh ? 0 : baseFee;
  const total = subtotal + shipping;

  $('#co-subtotal').textContent = formatPrice(subtotal);
  $('#co-shipping').textContent = shipping === 0 ? 'Offerte' : formatPrice(shipping);
  $('#co-total').textContent = formatPrice(total);
}

function openOverlay(type) {
  const el = type === 'product' ? $('#product-overlay') : $('#cart-overlay');
  el.classList.add('is-open');
  el.setAttribute('aria-hidden', 'false');
  document.body.classList.add('no-scroll');
}

function closeOverlay(type) {
  const el = type === 'product' ? $('#product-overlay') : $('#cart-overlay');
  el.classList.remove('is-open');
  el.setAttribute('aria-hidden', 'true');
  if (!$('#product-overlay').classList.contains('is-open') && !$('#cart-overlay').classList.contains('is-open')) {
    document.body.classList.remove('no-scroll');
  }
}

function initFormsAndOverlays() {
  $$('[data-close]').forEach((el) => {
    el.addEventListener('click', () => closeOverlay(el.dataset.close));
  });

  $('#open-cart-btn').addEventListener('click', () => openCartOverlay(1));
  $('#go-checkout-btn').addEventListener('click', () => {
    if (!state.cart.length) return;
    setCartStep(2);
  });
  $('#back-to-cart-btn').addEventListener('click', () => setCartStep(1));

  $('#sheet-qty-minus').addEventListener('click', () => {
    state.sheetQty = Math.max(1, state.sheetQty - 1);
    updateSheetVariantUi();
  });
  $('#sheet-qty-plus').addEventListener('click', () => {
    const v = getSelectedSheetVariant();
    if (v) {
      state.sheetQty = Math.min(v.stock, state.sheetQty + 1);
      updateSheetVariantUi();
    }
  });

  $('#sheet-add-cart').addEventListener('click', () => {
    if (!state.sheetProduct || !state.sheetVariantId) return;
    addToCart(state.sheetProduct.id, state.sheetVariantId, state.sheetQty);
  });
  $('#sheet-buy-now').addEventListener('click', () => {
    if (!state.sheetProduct || !state.sheetVariantId) return;
    if (addToCart(state.sheetProduct.id, state.sheetVariantId, state.sheetQty)) {
      closeOverlay('product');
      openCartOverlay(2);
    }
  });

  // Soumission Checkout avec Idempotency-Key
  $('#checkout-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('#checkout-error');
    errEl.hidden = true;
    const btn = $('#checkout-submit-btn');
    btn.disabled = true;

    const fd = new FormData(e.target);
    const chosenPm = fd.get('payment_method') || 'Wave';
    const chosenDebitPhone =
      chosenPm === 'Carte bancaire'
        ? ($('#co-card-phone')?.value || fd.get('customer_phone'))
        : (fd.get('debit_phone') || fd.get('customer_phone'));
    const payload = {
      customer_name: fd.get('customer_name'),
      customer_email: fd.get('customer_email'),
      customer_phone: fd.get('customer_phone'),
      debit_phone: chosenDebitPhone,
      card_holder: chosenPm === 'Carte bancaire' ? ($('#co-card-holder')?.value || fd.get('customer_name')) : '',
      delivery_zone: fd.get('delivery_zone'),
      address: fd.get('address'),
      city: state.settings.city || 'Dakar',
      payment_method: chosenPm,
      note: fd.get('note'),
      items: state.cart.map((i) => ({ variant_id: i.variant_id, quantity: i.quantity }))
    };

    try {
      const res = await fetch('/api/orders', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': state.checkoutIdemKey || ''
        },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erreur lors de la commande.');

      trackEvent('purchase', null, { order_number: data.order.number, total: data.order.total });
      state.cart = [];
      saveCart();

      // Cas 1 : Redirection directe vers le terminal Carte 3D-Secure ou l'application Mobile Money (Wave, etc.)
      if (data.payment_url) {
        showToast(
          chosenPm === 'Carte bancaire'
            ? 'Ouverture du terminal Carte Bancaire 3D-Secure…'
            : `Redirection vers ${chosenPm}…`
        );
        window.location.href = data.payment_url;
        return;
      }

      await loadStorefront(false);

      const gatewayBtn = $('#confirm-open-gateway-btn');
      if (gatewayBtn) gatewayBtn.hidden = true;
      $('#confirm-retry-btn').hidden = true;
      $('#confirm-number').textContent = data.order.number;
      $('#confirm-total').textContent = `TOTAL : ${formatPrice(data.order.total)}`;

      // Cas 2 : Push USSD direct envoyé sur le téléphone Mobile Money du client (sans quitter la page)
      if (data.direct_push && data.reference) {
        $('#confirm-badge').textContent = '📲';
        $('#confirm-kicker').textContent = `DÉBIT ${String(chosenPm).toUpperCase()} ENVOYÉ SUR VOTRE TÉLÉPHONE`;
        $('#confirm-text').textContent = `Confirmez le débit sur le numéro ${chosenDebitPhone} depuis votre téléphone. La commande se validera automatiquement dès votre confirmation.`;
        if (gatewayBtn && data.fallback_payment_url) {
          gatewayBtn.href = data.fallback_payment_url;
          gatewayBtn.hidden = false;
        }
        setCartStep(3);
        startDirectPushPolling(data.order.number, data.reference);
        return;
      }

      $('#confirm-badge').textContent = '✓';
      $('#confirm-kicker').textContent = 'COMMANDE ENREGISTRÉE';
      e.target.reset();
      setCartStep(3);
    } catch (err) {
      errEl.textContent = err.message;
      errEl.hidden = false;
    } finally {
      btn.disabled = false;
    }
  });

  // Formulaire Contact
  $('#contact-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const statusEl = $('#contact-status');
    const btn = $('#contact-submit-btn');
    statusEl.textContent = 'Envoi en cours…';
    btn.disabled = true;

    const fd = new FormData(e.target);
    try {
      const res = await fetch('/api/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: fd.get('name'),
          email: fd.get('email'),
          phone: fd.get('phone'),
          subject: fd.get('subject'),
          body: fd.get('body'),
          website: fd.get('website')
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erreur d’envoi.');
      statusEl.textContent = 'Message envoyé ✓ Nous vous répondrons rapidement.';
      e.target.reset();
      showToast('Message reçu par la conciergerie ✓');
    } catch (err) {
      statusEl.textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  });
}

async function loadStorefront(rebuildStage = true) {
  const res = await fetch('/api/storefront');
  const data = await res.json();
  state.settings = data.settings || {};
  state.allProducts = data.products || [];
  state.filteredProducts = state.activeCategory === 'Tout'
    ? [...state.allProducts]
    : state.allProducts.filter((p) => p.category === state.activeCategory);

  applySettingsToDom(state.settings);
  reconcileCart();
  if (rebuildStage) buildStageDom();
}

let pushPollTimer = null;
function startDirectPushPolling(orderNum, ref) {
  if (pushPollTimer) clearInterval(pushPollTimer);
  let attempts = 0;
  pushPollTimer = setInterval(async () => {
    attempts++;
    if (attempts > 30 || $('#cart-overlay')?.hidden) {
      clearInterval(pushPollTimer);
      pushPollTimer = null;
      return;
    }
    try {
      const qs = new URLSearchParams({ order: orderNum, ref });
      const res = await fetch(`/api/payments/dexpay/verify?${qs.toString()}`);
      if (!res.ok) return;
      const data = await res.json();
      if (data.paid || data.outcome === 'successful') {
        clearInterval(pushPollTimer);
        pushPollTimer = null;
        $('#confirm-badge').textContent = '✓';
        $('#confirm-kicker').textContent = 'PAIEMENT CONFIRMÉ';
        $('#confirm-text').textContent =
          'Votre paiement est confirmé ✓ Votre commande DRIP ZONE 221 est validée.';
        const gwBtn = $('#confirm-open-gateway-btn');
        if (gwBtn) gwBtn.hidden = true;
        await loadStorefront(false);
      } else if (data.outcome === 'failed' || data.outcome === 'cancelled') {
        clearInterval(pushPollTimer);
        pushPollTimer = null;
        $('#confirm-badge').textContent = '✕';
        $('#confirm-kicker').textContent = 'PAIEMENT NON ABOUTI';
        $('#confirm-text').textContent =
          'La confirmation sur votre téléphone a expiré ou a été refusée. Vous pouvez relancer le paiement.';
      }
    } catch {
      // Continuer le polling silencieux
    }
  }, 4000);
}

async function handleDexpayReturn() {
  const params = new URLSearchParams(window.location.search);
  const statusParam = (params.get('status') || '').trim().toLowerCase();
  const orderNum = (params.get('order') || '').trim();
  const ref = (params.get('ref') || params.get('reference') || params.get('tx_ref') || '').trim();
  const sessionId = (params.get('session_id') || params.get('transaction_id') || '').trim();
  const isReturnRoute = window.location.pathname.startsWith('/payment/return');

  if (!isReturnRoute && !statusParam && !ref && !sessionId) return;

  window.history.replaceState({}, '', '/');

  if (!orderNum && !ref && !sessionId) {
    showToast('Retour Wave détecté sans référence de transaction.');
    return;
  }

  try {
    const qs = new URLSearchParams();
    if (orderNum) qs.set('order', orderNum);
    if (ref) qs.set('ref', ref);
    if (sessionId) qs.set('session_id', sessionId);
    if (statusParam) qs.set('status', statusParam);

    const res = await fetch(`/api/payments/dexpay/verify?${qs.toString()}`);
    const data = await res.json();
    if (!res.ok) {
      showToast(data.error || 'Impossible de vérifier le paiement.');
      return;
    }

    const badgeEl = $('#confirm-badge');
    const kickerEl = $('#confirm-kicker');
    const numEl = $('#confirm-number');
    const textEl = $('#confirm-text');
    const totalEl = $('#confirm-total');
    const retryBtn = $('#confirm-retry-btn');

    numEl.textContent = data.order_number || orderNum || 'COMMANDE';
    totalEl.textContent = `TOTAL : ${formatPrice(data.total || 0)}`;
    retryBtn.hidden = true;
    retryBtn.onclick = null;

    if (data.paid || data.outcome === 'successful') {
      badgeEl.textContent = '✓';
      kickerEl.textContent = 'PAIEMENT WAVE CONFIRMÉ';
      textEl.textContent =
        'Votre paiement Wave est confirmé ✓ Votre commande DRIP ZONE 221 est validée.';
      await loadStorefront(false);
    } else if (data.outcome === 'cancelled') {
      badgeEl.textContent = '!';
      kickerEl.textContent = 'PAIEMENT ANNULÉ';
      textEl.textContent =
        'Le paiement a été annulé avant confirmation sur Wave. Vous pouvez relancer le règlement ci-dessous.';
    } else if (data.outcome === 'failed' || data.amount_mismatch) {
      badgeEl.textContent = '✕';
      kickerEl.textContent = 'PAIEMENT ÉCHOUÉ';
      textEl.textContent = data.amount_mismatch
        ? 'La vérification serveur a détecté un écart de montant ou de devise. Le paiement n’a pas été validé.'
        : 'Le paiement Wave n’a pas abouti. Vous pouvez réessayer ci-dessous.';
    } else {
      badgeEl.textContent = '⏳';
      kickerEl.textContent = 'PAIEMENT EN ATTENTE';
      textEl.textContent =
        'Votre paiement Wave est en cours de validation. Dès confirmation du réseau, votre commande sera validée.';
    }

    const activeRef = data.reference || data.tx_ref;
    if (!data.paid && data.can_retry && activeRef) {
      retryBtn.hidden = false;
      retryBtn.disabled = false;
      retryBtn.onclick = async () => {
        retryBtn.disabled = true;
        try {
          const retryRes = await fetch('/api/payments/dexpay/create', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              order_number: data.order_number,
              reference: activeRef
            })
          });
          const retryData = await retryRes.json();
          if (!retryRes.ok || !retryData.payment_url) {
            throw new Error(retryData.error || 'Impossible de relancer le paiement.');
          }
          showToast('Redirection vers Wave…');
          window.location.href = retryData.payment_url;
        } catch (err) {
          showToast(err.message);
          retryBtn.disabled = false;
        }
      };
    }

    setCartStep(3);
    openOverlay('cart');
  } catch {
    showToast('Erreur lors de la vérification du paiement Wave.');
  }
}

async function boot() {
  loadCart();
  initIntroAndLoader();
  initChromeEffects();
  initStageInteractions();
  initFormsAndOverlays();
  await loadStorefront(true);
  await handleDexpayReturn();
  trackEvent('visit');
}

boot();
