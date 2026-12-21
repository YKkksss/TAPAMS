// 仅由受信管理员在隔离环境运行。凭据写入私有文件，禁止写到日志。
package main

import (
	"flag"
	"github.com/google/uuid"
	"log"
	"os"
	"tapams/server/internal/identity"
)

func main() {
	org := flag.String("org", "", "组织 UUID")
	member := flag.String("member", "", "成员 UUID")
	out := flag.String("out", "", "新建的私有凭据文件")
	flag.Parse()
	o, e1 := uuid.Parse(*org)
	m, e2 := uuid.Parse(*member)
	if e1 != nil || e2 != nil || o == uuid.Nil || m == uuid.Nil || *out == "" {
		log.Fatal("请指定 -org、-member 和 -out")
	}
	key, err := identity.LoadKey()
	if err != nil {
		log.Fatal(err)
	}
	f, err := os.OpenFile(*out, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		log.Fatal("无法新建私有凭据文件")
	}
	_, err = f.WriteString(key.IssueCode(o, m))
	if f.Close() != nil || err != nil {
		log.Fatal("写入凭据失败，请安全清理文件")
	}
}
