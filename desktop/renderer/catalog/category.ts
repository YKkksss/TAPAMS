import type {MiaoshouCategoryNode} from '../model'
import {flag} from './tk'
type MiaoshouCategoryOption = {cid:string;label:string;path:string;disabled:boolean}
function categoryIsLastLevel(node: MiaoshouCategoryNode): boolean {
  return node.isLastLevel === true || String(node.isLastLevel).toLowerCase() === 'true' || String(node.isLastLevel) === '1'
}
export function flattenMiaoshouCategoryTree(tree: Record<string, MiaoshouCategoryNode> | null, prefix = ''): MiaoshouCategoryOption[] {
  if (!tree) return []
  const result: MiaoshouCategoryOption[] = []
  for (const node of Object.values(tree)) {
    if (!node || node.cid === undefined || node.cid === null) continue
    const name = node.nameChinese || node.name || String(node.cid)
    const path = prefix ? `${prefix} / ${name}` : name
    const last = categoryIsLastLevel(node)
    result.push({cid: String(node.cid), label: `${path}${last ? '' : '（请选择下级类目）'}`, path, disabled: flag(node.disabled) || !last || !Number.isSafeInteger(Number(node.cid)) || Number(node.cid)<=0})
    if (node.children && typeof node.children === 'object') result.push(...flattenMiaoshouCategoryTree(node.children, path))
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
