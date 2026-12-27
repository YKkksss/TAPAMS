import type {MiaoshouCategoryNode} from '../model'
import {flag} from './tk'
export type MiaoshouCategoryOption = {
  cid:string; name:string; path:string; disabled:boolean; parents:string[]
}
function categoryIsLastLevel(node: MiaoshouCategoryNode): boolean {
  return node.isLastLevel === true || String(node.isLastLevel).toLowerCase() === 'true' || String(node.isLastLevel) === '1'
}
export function flattenMiaoshouCategoryTree(tree: Record<string, MiaoshouCategoryNode> | null, prefix = '', parents:string[] = []): MiaoshouCategoryOption[] {
  if (!tree) return []
  const result: MiaoshouCategoryOption[] = []
  for (const node of Object.values(tree)) {
    if (!node || node.cid === undefined || node.cid === null) continue
    const cid = String(node.cid)
    const name = node.nameChinese || node.name || cid
    const path = prefix ? `${prefix} / ${name}` : name
    const last = categoryIsLastLevel(node)
    // 按真实父级编号导航，不从可能含斜杠或重名的展示路径反推层级。
    result.push({cid, name, path, parents, disabled: flag(node.disabled) || !last || !Number.isSafeInteger(Number(node.cid)) || Number(node.cid)<=0})
    if (node.children && typeof node.children === 'object') result.push(...flattenMiaoshouCategoryTree(node.children, path, [...parents,cid]))
  }
  return result
}
export function unwrapMiaoshouCategoryTree(value: unknown): Record<string, MiaoshouCategoryNode> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const root = value as Record<string, unknown>
  const data = root.data && typeof root.data === 'object' && !Array.isArray(root.data) ? root.data as Record<string, unknown> : root
  const tree = data.cateTree && typeof data.cateTree === 'object' && !Array.isArray(data.cateTree) ? data.cateTree : {}
  return tree as Record<string, MiaoshouCategoryNode>
}
