# DRIP ZONE 221 — Maison de Luxe · Dakar, Sénégal

Boutique e-commerce 3D complète + Panneau d’administration + Envoi Gmail en 1 clic.  
Stack **Node.js 24+ natif zéro dépendance** (`node:http`, `node:sqlite` en WAL, `node:crypto`) + HTML/CSS/JS vanilla.

## Démarrage rapide (dans Antigravity ou en local)

1. **Cloner le dépôt** :
   ```bash
   git clone https://github.com/<votre-compte>/dz221.git
   cd dz221
   ```
2. **Lancer le serveur** (Windows PowerShell) :
   ```powershell
   .\start-local.ps1
   ```
   Ou sur macOS / Linux / Windows :
   ```bash
   npm start
   ```
3. **Accéder au site** :
   - Boutique : `http://127.0.0.1:3000`
   - Administration : `http://127.0.0.1:3000/admin/login`
   - Identifiants initiaux : `owele60@gmail.com` / `2212429391`

> Au premier démarrage, la base SQLite (`data/dripzone221.sqlite`) est créée et remplie automatiquement depuis `outputs/seed/seed.json` avec les 10 modèles (23 coloris en PNG transparents, tous à 30 000 FCFA).

## Tests automatisés

```bash
npm test
```

## Publication en ligne

Consultez [DEPLOYMENT.md](./DEPLOYMENT.md) pour déployer avec **Docker** (`Dockerfile` non-root inclus, compatible Railway, Render, Fly.io, Coolify ou VPS).

## Transférer ce dépôt GitHub au propriétaire

Sur GitHub : **Settings → General → Danger Zone → Transfer ownership** → saisissez le nom d’utilisateur GitHub du propriétaire puis validez. Le propriétaire pourra ensuite ouvrir le dépôt directement dans son **Antigravity** et le publier.
