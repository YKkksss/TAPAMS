// Package migrations 将数据库变更打进迁移程序，不依赖运行目录。
package migrations

import "embed"

//go:embed *.sql
var Files embed.FS
