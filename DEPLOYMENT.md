# Déploiement — DRIP ZONE 221

Application e-commerce 100 % native **Node.js 24+** (`node:http`, `node:sqlite` en WAL, `node:crypto`), sans aucune dépendance npm externe.

## 1. Démarrage local (Windows / PowerShell)

```powershell
.\start-local.ps1
```

Ou directement :

```powershell
npm start
```

- **Boutique** : `http://127.0.0.1:3000`
- **Admin** : `http://127.0.0.1:3000/admin/login`
- **Compte initial** : `owele60@gmail.com` / `2212429391` *(modifiable à tout moment en cliquant sur votre pilule profil en haut à droite)*

## 2. Variables d'environnement recommandées en production

| Variable | Défaut | Description |
|---|---|---|
| `NODE_ENV` | `development` | Mettre `production` pour activer `Secure` sur les cookies de session |
| `HOST` | `127.0.0.1` | Mettre `0.0.0.0` dans un conteneur Docker |
| `PORT` | `3000` | Port d'écoute HTTP |
| `DATA_DIR` | `./data` | Dossier de persistance SQLite |
| `DB_PATH` | `./data/dripzone221.sqlite` | Chemin du fichier SQLite (WAL) |
| `UPLOADS_DIR` | `./uploads` | Dossier des images uploadées (servies avec CSP `sandbox`) |
| `ADMIN_EMAIL` | `owele60@gmail.com` | Email du compte Owner créé au premier démarrage |
| `ADMIN_PASSWORD` | `2212429391` | Mot de passe initial Owner (utilisé uniquement si la table `admins` est vide) |
| `FLW_ENV` | `test` | `test` (par défaut) ou `live` pour Flutterwave Checkout |
| `FLW_PUBLIC_KEY` | *(vide)* | Clé publique Flutterwave (`FLWPUBK_TEST-...` en test) |
| `FLW_SECRET_KEY` | *(vide)* | Clé secrète Flutterwave côté serveur uniquement (`FLWSECK_TEST-...` en test) |
| `FLW_WEBHOOK_SECRET_HASH` | *(vide)* | Secret Hash webhook configuré dans Flutterwave (vérifié via `verif-hash`) |
| `PUBLIC_BASE_URL` | `http://127.0.0.1:3000` | URL publique du site utilisée pour `redirect_url` (`/payment/return`) et le webhook `/api/payments/flutterwave/webhook` |

## 3. Déploiement Docker (non-root + volume `/data` + HEALTHCHECK)

```bash
docker build -t drip-zone-221 .
docker run -d \
  --name drip-zone-221 \
  -p 3000:3000 \
  -v dripzone221_data:/data \
  -e ADMIN_EMAIL="owele60@gmail.com" \
  -e ADMIN_PASSWORD="ChoisissezUnMotDePasseFort!" \
  --restart unless-stopped \
  drip-zone-221
```

Placez un reverse-proxy HTTPS (Caddy, Nginx ou Cloudflare) devant le port `3000` avec l'en-tête `X-Forwarded-Proto: https`.

## 4. Tests automatisés E2E

Les tests tournent sur une base SQLite temporaire jetable (sans toucher vos données) :

```bash
npm test
```

## 5. Sauvegarde

Sauvegardez simplement le volume `/data` (contenant `dripzone221.sqlite` et `uploads/`).
