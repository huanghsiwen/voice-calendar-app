param(
    [int]$Port = 8765,
    [switch]$NoBrowser
)

$ErrorActionPreference = "Stop"
$RootDir = [System.IO.Path]::GetFullPath((Split-Path -Parent $MyInvocation.MyCommand.Path))
$Url = "http://localhost:$Port/"

$MimeTypes = @{
    ".html"        = "text/html; charset=utf-8"
    ".css"         = "text/css; charset=utf-8"
    ".js"          = "application/javascript; charset=utf-8"
    ".mjs"         = "application/javascript; charset=utf-8"
    ".json"        = "application/json; charset=utf-8"
    ".webmanifest" = "application/manifest+json; charset=utf-8"
    ".svg"         = "image/svg+xml"
    ".png"         = "image/png"
    ".ico"         = "image/x-icon"
    ".txt"         = "text/plain; charset=utf-8"
}

function Send-HttpResponse {
    param(
        [System.Net.Sockets.NetworkStream]$Stream,
        [int]$StatusCode,
        [string]$StatusText,
        [string]$ContentType,
        [byte[]]$Body,
        [bool]$SendBody = $true
    )
    $headerText = "HTTP/1.1 $StatusCode $StatusText`r`n" +
                  "Content-Type: $ContentType`r`n" +
                  "Content-Length: $($Body.Length)`r`n" +
                  "Cache-Control: no-cache`r`n" +
                  "Connection: close`r`n`r`n"
    $headerBytes = [System.Text.Encoding]::ASCII.GetBytes($headerText)
    $Stream.Write($headerBytes, 0, $headerBytes.Length)
    if ($SendBody -and $Body.Length -gt 0) {
        $Stream.Write($Body, 0, $Body.Length)
    }
    $Stream.Flush()
}

$Listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, $Port)

try {
    $Listener.Start()
} catch {
    Write-Host "Failed to start local server on $Url" -ForegroundColor Red
    Write-Host "Port $Port may already be in use. Try: .\start.ps1 -Port 8766" -ForegroundColor Yellow
    Write-Host $_.Exception.Message -ForegroundColor DarkGray
    exit 1
}

Write-Host ""
Write-Host "==============================================" -ForegroundColor Cyan
Write-Host "  VoiceCal Local Server Started" -ForegroundColor Green
Write-Host "  URL: $Url" -ForegroundColor White
Write-Host "  Press Ctrl + C to stop" -ForegroundColor DarkGray
Write-Host "==============================================" -ForegroundColor Cyan
Write-Host ""

if (-not $NoBrowser) {
    Start-Process $Url
}

try {
    while ($true) {
        if (-not $Listener.Pending()) {
            Start-Sleep -Milliseconds 40
            continue
        }

        $Client = $Listener.AcceptTcpClient()
        try {
            $Client.ReceiveTimeout = 3000
            $Client.SendTimeout = 5000
            $Stream = $Client.GetStream()
            $Reader = New-Object System.IO.StreamReader($Stream, [System.Text.Encoding]::ASCII, $false, 4096, $true)
            $RequestLine = $Reader.ReadLine()

            if ([string]::IsNullOrWhiteSpace($RequestLine)) {
                continue
            }

            while ($true) {
                $line = $Reader.ReadLine()
                if ([string]::IsNullOrEmpty($line)) { break }
            }

            $Parts = $RequestLine.Split(" ")
            $Method = if ($Parts.Length -ge 1) { $Parts[0].ToUpperInvariant() } else { "GET" }
            $RawTarget = if ($Parts.Length -ge 2) { $Parts[1] } else { "/" }

            if ($Method -ne "GET" -and $Method -ne "HEAD") {
                $Body = [System.Text.Encoding]::UTF8.GetBytes("Method Not Allowed")
                Send-HttpResponse -Stream $Stream -StatusCode 405 -StatusText "Method Not Allowed" -ContentType "text/plain; charset=utf-8" -Body $Body
                continue
            }

            $PathOnly = $RawTarget.Split("?")[0]
            $DecodedPath = [System.Uri]::UnescapeDataString($PathOnly)
            if ($DecodedPath -eq "/" -or [string]::IsNullOrWhiteSpace($DecodedPath)) {
                $DecodedPath = "/index.html"
            }

            $RelativePath = $DecodedPath.TrimStart("/").Replace("/", [System.IO.Path]::DirectorySeparatorChar)
            $FullPath = [System.IO.Path]::GetFullPath((Join-Path $RootDir $RelativePath))

            if (-not $FullPath.StartsWith($RootDir, [System.StringComparison]::OrdinalIgnoreCase)) {
                $Body = [System.Text.Encoding]::UTF8.GetBytes("Forbidden")
                Send-HttpResponse -Stream $Stream -StatusCode 403 -StatusText "Forbidden" -ContentType "text/plain; charset=utf-8" -Body $Body -SendBody ($Method -ne "HEAD")
            } elseif (Test-Path -LiteralPath $FullPath -PathType Leaf) {
                $Ext = [System.IO.Path]::GetExtension($FullPath).ToLowerInvariant()
                $ContentType = if ($MimeTypes.ContainsKey($Ext)) { $MimeTypes[$Ext] } else { "application/octet-stream" }
                $FileBytes = [System.IO.File]::ReadAllBytes($FullPath)
                Send-HttpResponse -Stream $Stream -StatusCode 200 -StatusText "OK" -ContentType $ContentType -Body $FileBytes -SendBody ($Method -ne "HEAD")
            } else {
                $Body = [System.Text.Encoding]::UTF8.GetBytes("404 Not Found")
                Send-HttpResponse -Stream $Stream -StatusCode 404 -StatusText "Not Found" -ContentType "text/plain; charset=utf-8" -Body $Body -SendBody ($Method -ne "HEAD")
            }
        } catch {
            # Ignore client disconnect or malformed request
        } finally {
            $Client.Close()
        }
    }
} finally {
    $Listener.Stop()
    Write-Host "`nVoiceCal server stopped." -ForegroundColor Yellow
}
