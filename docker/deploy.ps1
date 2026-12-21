#requires -Version 7.4
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$connection = @('-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=10', 'yks@192.168.110.86')
$remote = '/home/yks/workspace/projects/tapams'
$compose = "docker compose --project-directory $remote/docker -f $remote/docker/compose.yaml"

# 只发送构建和编排所需的文件。本机的 .env、桌面端、客户资料不参与部署。
$files = @(
    'docker/compose.yaml', 'docker/miaoshou-secrets.sh', 'docker/nginx', 'docker/postgres', 'docker/.env.example', 'docker/README.md',
    'server/.dockerignore', 'server/deploy/Dockerfile', 'server/go.mod', 'server/go.sum',
    'server/cmd', 'server/internal', 'server/db', 'server/tests'
)
ssh @connection "test -s $remote/docker/.env"
tar.exe -czf - -C (Split-Path $PSScriptRoot) --exclude=.env --exclude=.git @files |
    ssh @connection "tar -xzf - --no-same-owner -C $remote"
ssh @connection "bash $remote/docker/miaoshou-secrets.sh --init"
ssh @connection "$compose config --quiet"
ssh @connection "$compose up --build -d --wait --wait-timeout 120"
ssh @connection "$compose exec -T nginx nginx -t"
ssh @connection "$compose exec -T nginx nginx -s reload"
Invoke-RestMethod -Uri 'http://192.168.110.86:18080/readyz' -TimeoutSec 10 -NoProxy
