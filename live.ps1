$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$key = Read-Host 'DeepSeek API Key (hidden, session only)' -AsSecureString
if ($key.Length -eq 0) { throw 'Missing API key' }
$env:DEEPSEEK_API_KEY = [Net.NetworkCredential]::new('', $key).Password
$env:PAPER_MOCK = '0'
$env:PORT = '18792'
try { node stack.mjs }
finally { Remove-Item Env:DEEPSEEK_API_KEY -ErrorAction SilentlyContinue; $key.Dispose() }
