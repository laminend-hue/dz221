# DRIP ZONE 221 — Démarrage local (Node.js 24+ natif zéro dépendance)
$ErrorActionPreference = "Stop"

$Port = if ($env:PORT) { $env:PORT } else { "3000" }
$env:PORT = $Port
$env:HOST = if ($env:HOST) { $env:HOST } else { "127.0.0.1" }

Write-Host "=================================================" -ForegroundColor DarkGray
Write-Host "  DRIP ZONE 221 — Maison de Luxe · Dakar, Sénégal" -ForegroundColor Green
Write-Host "  Boutique : http://$($env:HOST):$Port" -ForegroundColor White
Write-Host "  Admin    : http://$($env:HOST):$Port/admin/login" -ForegroundColor White
Write-Host "  Email    : owele60@gmail.com" -ForegroundColor Gray
Write-Host "=================================================" -ForegroundColor DarkGray

node "$PSScriptRoot\src\server.mjs"
