$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$key = Read-Host 'DeepSeek API Key (hidden, evaluation only)' -AsSecureString
if ($key.Length -eq 0) { throw 'Missing API key' }
$env:DEEPSEEK_API_KEY = [Net.NetworkCredential]::new('', $key).Password
try { node --import tsx test/comparison.mts --live } finally { Remove-Item Env:DEEPSEEK_API_KEY -ErrorAction SilentlyContinue; $key.Dispose() }
