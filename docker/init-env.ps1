#requires -Version 7.2
param([switch]$Remote)

$ErrorActionPreference = 'Stop'
$file = Join-Path $PSScriptRoot '.env'
if (-not $Remote -and (Test-Path -LiteralPath $file)) {
    Write-Host '已存在 docker/.env，保留现有配置。'
    return
}

$template = Get-Content -LiteralPath (Join-Path $PSScriptRoot '.env.example') -Encoding utf8
$lines = foreach ($line in $template) {
    if ($line -cmatch '^([A-Z_]+_PASSWORD|TAPAMS_AUTH_KEY|TAPAMS_CREDENTIAL_KEY)=$') {
        $line + [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
    } else {
        $line
    }
}
if ($Remote) {
    # 通过 SSH 标准输入传递新密码，不读取本机 .env，不覆盖已有服务器配置。
    $lines += @(
        'HTTP_BIND=0.0.0.0'
        'S3_BIND=0.0.0.0'
        'OBJECT_STORAGE_PUBLIC_ENDPOINT=http://191.40.41.139:19000'
        'PGDATA_SOURCE=../data/postgres'
        'REDIS_SOURCE=../data/redis'
        'OBJECTS_SOURCE=../data/objects'
    )
    $sshArgs = @('-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'KexAlgorithms=curve25519-sha256,ecdh-sha2-nistp256', 'root@191.40.41.139')
    $lines | ssh @sshArgs 'mkdir -p /opt/tapams/docker; dd of=/opt/tapams/docker/.env conv=excl status=none'
    if ($LASTEXITCODE) { throw '服务器环境初始化失败，已有文件不会被覆盖。' }
    ssh @sshArgs 'chmod 600 /opt/tapams/docker/.env'
    if ($LASTEXITCODE) { throw '未能限制服务器环境文件权限。' }
    return
}
$lines | Out-File -LiteralPath $file -Encoding utf8NoBOM -NoClobber
Write-Host '已生成 docker/.env，请妥善保管，勿提交或分享。'
