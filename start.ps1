# Starts the Marketing Terminal server, then open http://127.0.0.1:8787
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = "$env:USERPROFILE\Downloads\TRITORC_backend\node\node-v26.13.0-win-x64\node.exe" }
Set-Location "$here\server"
& $node --env-file=.env server.js
