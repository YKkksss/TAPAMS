// 相同类目、图位和 SKU 集合只生成一次；各店的后台 ID、定价、仓库都不参与分组。
export function deliveryLayout(p){
 return JSON.stringify([p.cid,p.template,p.chart||'',[...p.colors].sort(),[...p.sizes].sort()])
}
