# Purpose: v0.1-5 - remove the Codex attachment manager on Windows in one line; also the way back when Codex cannot
# connect because the plugin was removed without turning it off in the panel first:
#   irm https://github.com/chipfighter/context-attachment-manager/releases/latest/download/uninstall.ps1 | iex
# Takes out only the marked blocks this tool wrote to config.toml and .env (config.toml is backed up first), then removes
# the plugin and its marketplace with Codex's own command line. Needs neither Node nor any of the plugin's files.
# Input: CODEX_HOME, CAM_DATA_DIR, CODEX_CLI_PATH. Output: config.toml, .env, Codex's plugin cache.
# ASCII only, and in its own scope (see install.ps1).

& {
  $ErrorActionPreference = 'Stop'
  $name = 'codex-attachment-manager'
  $plugin = "$name@$name"
  $proxy = '# >>> codex-attachment-manager: managed proxy setting, remove it with the tool >>>'
  $mcp = '# >>> codex-attachment-manager: managed MCP server, remove it with the tool >>>'
  $upstream = '# >>> codex-attachment-manager: managed upstream setting >>>'
  $endMarker = '# <<< codex-attachment-manager <<<'

  # Match the single-line endpoint syntax written by codexconfig.ts. Repeated named
  # captures keep dots and '=' inside a quoted provider name part of that key.
  $json = '"(?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[0-9A-Fa-f]{4}))*"'
  $quoted = "(?:$json|'[^']*')"
  $key = "(?<key>[A-Za-z0-9_-]+|$quoted)"
  $assignment = [regex]"^\s*$key(?:\s*\.\s*$key)*\s*=\s*(?<value>$quoted)\s*(?:#.*)?\z"
  $routePrefix = '^http://(?:localhost|127\.0\.0\.1|\[::1\]):[0-9]+/__cam/routes/'
  $route = $routePrefix + '[a-f0-9]{32}\z'
  $defaultUrl = '^http://localhost:\d+/backend-api/codex$'

  function Read-Token([string]$Token) {
    if ($Token[0] -eq "'") { return $Token.Substring(1, $Token.Length - 2) }
    if ($Token[0] -ne '"') { return $Token }
    # Prefix the payload so ConvertFrom-Json cannot turn an ISO date key into a DateTime.
    $decoded = ConvertFrom-Json -InputObject ('"_' + $Token.Substring(1))
    return $decoded.Substring(1)
  }

  function Get-Endpoint([string]$Line) {
    $match = $assignment.Match($Line)
    if (-not $match.Success) { return $null }
    $keys = @(
      foreach ($part in $match.Groups['key'].Captures) { Read-Token $part.Value }
    )
    $top = $keys.Count -eq 1 -and $keys[0] -ceq 'openai_base_url'
    $provider = $keys[-1] -ceq 'base_url' -and ($keys.Count -le 2 -or ($keys.Count -eq 3 -and $keys[0] -ceq 'model_providers'))
    if (!$top -and !$provider) { return $null }
    return [pscustomobject]@{
      Key = -join $(foreach ($part in $keys) { "$($part.Length):$part" })
      Top = $top
      Value = Read-Token $match.Groups['value'].Value
    }
  }

  function Read-Upstream([string]$Original, [string]$Managed) {
    if ($Original -cnotmatch "^# original: $json\z" -or $Managed -cnotmatch "^# managed: $json\z") {
      throw 'Invalid upstream metadata.'
    }
    $line = Read-Token $Original.Substring('# original: '.Length)
    $local = Read-Token $Managed.Substring('# managed: '.Length)
    if ($line -match '[\x00-\x08\x0a-\x1f\x7f]' -or $local -match '[\x00-\x08\x0a-\x1f\x7f]') { throw 'Invalid upstream line.' }
    $before = Get-Endpoint $line
    $expected = Get-Endpoint $local
    if (!$before -or !$expected -or !$before.Key.Equals($expected.Key) -or
        $before.Value.Trim() -notmatch '^https?://' -or $before.Value.Trim() -match $routePrefix -or $expected.Value -cnotmatch $route) {
      throw 'Invalid upstream setting.'
    }
    return [pscustomobject]@{ Line = $line; Key = $expected.Key; Value = $expected.Value }
  }

  # A marker inside a multiline TOML string is user text. Ignore comments and
  # single-line strings when looking for an opening triple quote.
  $tokens = [regex]('#|"""|''{3}|"(?:\\.|[^"\\])*"|''[^'']*''')
  $basicEnd = [regex]'\\.|"{3,5}'
  $literalEnd = [regex]"'{3,5}"
  function Get-Multiline([string]$Line, [string]$Quote) {
    $at = 0
    while ($at -lt $Line.Length) {
      if ($Quote) {
        $pattern = if ($Quote -eq '"') { $basicEnd } else { $literalEnd }
        $token = $pattern.Match($Line, $at)
        if (!$token.Success) { break }
        if ($token.Value[0] -ne '\') { $Quote = '' }
      } else {
        $token = $tokens.Match($Line, $at)
        if (!$token.Success -or $token.Value -eq '#') { break }
        if ($token.Value -eq '"""' -or $token.Value -eq "'''") { $Quote = $token.Value[0] }
      }
      $at = $token.Index + $token.Length
    }
    return $Quote
  }

  function Remove-ManagedBlocks([string]$Path, [switch]$DotEnv) {
    if (-not (Test-Path -LiteralPath $Path)) { return $null }
    $bytes = [IO.File]::ReadAllBytes($Path)
    $bom = $bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF
    $skip = if ($bom) { 3 } else { 0 }
    $body = [Text.UTF8Encoding]::new($false, $true).GetString($bytes, $skip, $bytes.Length - $skip)
    # Each line owns its terminator. The upstream end marker borrowed the original one.
    $lines = [regex]::Split($body, '(?<=\n)(?!\z)')
    $kept = New-Object System.Collections.Generic.List[string]
    $invalid = "Invalid or incomplete CAM block in $Path. No files were changed."
    $block = ''
    $quote = ''
    $changed = $false
    for ($i = 0; $i -lt $lines.Length; $i++) {
      $raw = $lines[$i]
      $line = $raw -creplace '\r?\n\z', ''
      $inside = [bool]$quote
      if (!$DotEnv) { $quote = Get-Multiline $line $quote }
      $marker = $line.Trim()
      if (!$inside -and $marker -match '^#\s*(?:>+|<+)\s*codex-attachment-manager\b') {
        if ($marker -ceq $endMarker) {
          if (!$block) { throw $invalid }
          if ($block -eq $upstream -and $kept.Count -gt $start) {
            $kept[-1] = ($kept[-1] -creplace '\r?\n\z', '') + $raw.Substring($line.Length)
          }
          if ($block -eq $proxy -and $kept.Count -and !$raw.EndsWith("`n")) {
            $kept[-1] = $kept[-1] -creplace '\r?\n\z', ''
          }
          if ($block -ne $upstream -and !$kept.Count -and $i + 1 -lt $lines.Length -and $lines[$i + 1] -match '^\r?\n\z') { $i++ }
          $block = ''
          $changed = $true
        } else {
          if ($block -or $marker -cnotin @($proxy, $mcp, $upstream) -or ($DotEnv -and $marker -ne $proxy)) { throw $invalid }
          $block = $marker
          $start = $kept.Count
          if ($block -eq $upstream) {
            try { $saved = Read-Upstream $lines[$i + 1].TrimEnd() $lines[$i + 2].TrimEnd() }
            catch { throw $invalid }
            $i += 2
          }
        }
        continue
      }
      if ($block -eq $mcp) { continue }
      if (!$inside -and $block -eq $proxy) {
        if ($DotEnv) {
          if ($line -cmatch '^NO_PROXY=') { continue }
        } else {
          if ($line -cmatch '^\s*(?:features\.)?respect_system_proxy\s*=\s*true\s*(?:#.*)?$') { continue }
          $actual = Get-Endpoint $line
          if ($actual -and $actual.Top -and $actual.Value -cmatch $defaultUrl) { continue }
        }
      }
      # Only an exact match can be restored. A route moved outside its block
      # or edited in place would otherwise outlive the plugin.
      if (!$inside -and !$DotEnv -and ($block -eq $upstream -or $line -match '/__cam/routes/')) {
        $actual = Get-Endpoint $line
        if ($block -eq $upstream -and $actual -and $actual.Key.Equals($saved.Key) -and $actual.Value.Equals($saved.Value)) {
          $raw = $saved.Line + $raw.Substring($line.Length)
        } elseif ($actual -and $actual.Value.Trim() -match $routePrefix) {
          throw $invalid
        }
      }
      $kept.Add($raw)
    }
    if ($block -or ($quote -and $body.Contains($name))) { throw $invalid }
    if (-not $changed) { return $null }
    return [pscustomobject]@{ Bom = $bom; Text = [string]::Join('', $kept.ToArray()) }
  }

  function Save-Text([string]$Path, $Result) {
    $out = [Text.Encoding]::UTF8.GetBytes($Result.Text)
    if ($Result.Bom) { $out = [byte[]]((0xEF, 0xBB, 0xBF) + $out) }
    # Stage beside the original. A failed write must not truncate config.toml or .env.
    $temp = $Path + '.cam-' + [IO.Path]::GetRandomFileName()
    $file = [IO.File]::Open($temp, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    try {
      try { $file.Write($out, 0, $out.Length) } finally { $file.Dispose() }
      [IO.File]::Replace($temp, $Path, [NullString]::Value)
    } finally {
      if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) }
    }
  }

  $codexHome = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $HOME '.codex' }
  $dataDir = if ($env:CAM_DATA_DIR) { $env:CAM_DATA_DIR } else { Join-Path $env:USERPROFILE ('.' + $name) }
  $config = Join-Path $codexHome 'config.toml'
  $dotenv = Join-Path $codexHome '.env'

  # Validate both files before writing either or calling Codex.
  $result = Remove-ManagedBlocks $config
  $envResult = Remove-ManagedBlocks $dotenv -DotEnv
  if ($result) {
    $backups = Join-Path $dataDir 'config-backup'
    New-Item -ItemType Directory -Force -Path $backups | Out-Null
    Copy-Item -LiteralPath $config -Destination (Join-Path $backups ('config.toml.' + (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH-mm-ss.fffZ')))
    Save-Text $config $result
    Write-Host 'Removed the managed CAM blocks from config.toml.'
  } else {
    Write-Host 'config.toml holds no proxy settings of this tool.'
  }
  if ($envResult) {
    # A .env that held nothing but this block is deleted rather than left empty.
    if ($envResult.Text.Trim() -eq '') { Remove-Item -LiteralPath $dotenv } else { Save-Text $dotenv $envResult }
    Write-Host 'The NO_PROXY block was taken out of .env.'
  }

  $codex = $null
  if ($env:CODEX_CLI_PATH -and (Test-Path -LiteralPath $env:CODEX_CLI_PATH)) { $codex = $env:CODEX_CLI_PATH }
  if (-not $codex) {
    $bin = Join-Path $env:LOCALAPPDATA 'OpenAI\Codex\bin'
    if (Test-Path -LiteralPath $bin) {
      $codex = Get-ChildItem -LiteralPath $bin -Directory | ForEach-Object { Join-Path $_.FullName 'codex.exe' } |
        Where-Object { Test-Path -LiteralPath $_ } | Sort-Object { (Get-Item -LiteralPath $_).LastWriteTime } -Descending | Select-Object -First 1
    }
  }
  if (-not $codex) { $codex = (Get-Command codex -All -ErrorAction SilentlyContinue | Where-Object { $_.Source -match '\.(exe|cmd)$' } | Select-Object -First 1).Source }
  if ($codex) {
    $ErrorActionPreference = 'Continue'
    & $codex plugin remove $plugin 2>&1 | Out-Null
    $removed = $LASTEXITCODE -eq 0
    & $codex plugin marketplace remove $name 2>&1 | Out-Null
    $ErrorActionPreference = 'Stop'
    if ($removed -and $LASTEXITCODE -eq 0) {
      Write-Host 'The plugin and its marketplace were removed from Codex.'
    } else {
      Write-Host 'Codex could not confirm plugin removal. Check the Plugins page in Codex.'
    }
  } else {
    Write-Host 'Codex command line not found: remove the plugin on the Plugins page in Codex.'
  }
  Write-Host ''
  Write-Host "Done. Restart Codex. Selections and logs stay in $dataDir; delete that folder if you do not need them."
}
