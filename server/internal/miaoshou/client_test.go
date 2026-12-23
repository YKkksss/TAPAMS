package miaoshou

import (
 "context"
 "encoding/json"
 "net/http"
 "net/http/httptest"
 "strings"
 "testing"
)

func TestListShopsSignsAndPaginates(t *testing.T){
 calls:=0
 server:=httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){
  calls++
  if r.Method!="POST"||r.URL.Path!=shopListPath||r.Header.Get("x-app-key")!="ak-test"||r.Header.Get("x-sign")==""||r.Header.Get("x-timestamp")==""{t.Fatal("签名请求头或路径缺失")}
  var body map[string]any
  if json.NewDecoder(r.Body).Decode(&body)!=nil||body["platform"]!="pddkj"||body["site"]!="PDDKJ"{t.Fatal("请求参数错误")}
  page:=int(body["pageNo"].(float64))
  if page==1 { w.WriteHeader(200); _,_=w.Write([]byte(`{"result":"success","code":"success","data":{"shopList":[{"shopId":123,"site":"PDDKJ","platform":"pddkj","platformShopName":"全托主店","status":"active"}]}}`)); return }
  _,_=w.Write([]byte(`{"result":"success","code":"success","data":{"shopList":[]}}`))
 }))
 defer server.Close()
 shops,err:=(Client{AppKey:"ak-test",AppSecret:"secret",BaseURL:server.URL}).ListShops(context.Background(),"pddkj","PDDKJ")
 if err!=nil||len(shops)!=1||shops[0].ExternalID!="123"||calls!=1{t.Fatalf("结果不符: %v %#v calls=%d",err,shops,calls)}
}
func TestListShopsDoesNotExposeProviderBody(t *testing.T){
 server:=httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){w.WriteHeader(401);_,_=w.Write([]byte(`{"message":"ak-test secret"}`))}))
 defer server.Close()
 _,err:=(Client{AppKey:"ak-test",AppSecret:"secret",BaseURL:server.URL}).ListShops(context.Background(),"pddkj","PDDKJ")
 if err==nil||strings.Contains(err.Error(),"secret")||strings.Contains(err.Error(),"ak-test"){t.Fatalf("错误泄漏凭据: %v",err)}
}
