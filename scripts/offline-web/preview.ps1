$ErrorActionPreference = 'Stop'
$url = 'http://127.0.0.1:4173/'
$types = @{
    '.html' = 'text/html; charset=utf-8'
    '.js' = 'text/javascript; charset=utf-8'
    '.css' = 'text/css; charset=utf-8'
    '.json' = 'application/json'
    '.png' = 'image/png'
    '.jpg' = 'image/jpeg'
    '.jpeg' = 'image/jpeg'
    '.webp' = 'image/webp'
    '.gif' = 'image/gif'
    '.mp4' = 'video/mp4'
    '.mp3' = 'audio/mpeg'
    '.wav' = 'audio/wav'
    '.svg' = 'image/svg+xml'
}

$listener = [System.Net.HttpListener]::new()
try {
    $listener.Prefixes.Add($url)
    $listener.Start()
    Write-Host "Kanshan offline demo: $url"
    Write-Host 'Close this window to stop the preview.'
    Start-Process $url -ErrorAction Continue
    while ($listener.IsListening) {
        $context = $listener.GetContext()
        $response = $context.Response
        try {
            $method = $context.Request.HttpMethod
            if ($method -ne 'GET' -and $method -ne 'HEAD') {
                $response.StatusCode = 405
                $response.Headers['Allow'] = 'GET, HEAD'
                continue
            }

            $path = [Uri]::UnescapeDataString($context.Request.Url.AbsolutePath)
            if ($path -eq '/') { $path = '/index.html' }
            if (($path -ne '/index.html' -and $path -cnotmatch '^/(assets|pet-sprites)(/[\w.-]+)+$') -or
                $path.Split('/') -contains '.' -or $path.Split('/') -contains '..') {
                $response.StatusCode = 404
                continue
            }

            $file = Join-Path $PSScriptRoot $path.TrimStart('/')
            $type = $types[[IO.Path]::GetExtension($file)]
            if (-not $type -or -not [IO.File]::Exists($file)) {
                $response.StatusCode = 404
                continue
            }
            $stream = [IO.File]::OpenRead($file)
            try {
                $response.ContentType = $type
                $response.ContentLength64 = $stream.Length
                if ($method -eq 'GET') { $stream.CopyTo($response.OutputStream) }
            } finally {
                $stream.Dispose()
            }
        } catch {
            Write-Warning $_.Exception.Message
        } finally {
            $response.Close()
        }
    }
} finally {
    $listener.Close()
}
