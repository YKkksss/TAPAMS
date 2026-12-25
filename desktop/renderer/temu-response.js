// 妙手网页接口与开放平台文档的列表响应结构不同，统一在进入业务逻辑前归一化。
/** @param {unknown} value @returns {Record<string, unknown>[]} */
export function readCollectionList(value) {
  const response = value && typeof value === 'object' ? value : {};
  if (Array.isArray(response.detailList)) return response.detailList;
  if (response.data && typeof response.data === 'object' && Array.isArray(response.data.detailList)) {
    return response.data.detailList;
  }
  return [];
}
