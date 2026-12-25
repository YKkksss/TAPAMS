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

const imageKeyPattern = /(?:img|image|images|thumbnail|thumb|picture|pic|gallery)/i;
const imageHostPattern = /(?:^|\.)(?:kwcdn\.com|img\.|image\.)/i;
const imageExtensionPattern = /\.(?:png|jpe?g|webp|avif|gif)(?:[?#]|$)/i;

function isImageUrl(value, key = '') {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value.trim())) return false;
  if (/video/i.test(key)) return false;
  if (imageKeyPattern.test(key) || imageExtensionPattern.test(value)) return true;
  try { return imageHostPattern.test(new URL(value).hostname); } catch { return false; }
}

/** 妙手详情中的图片字段名称不固定，统一提取图片 CDN 地址。 */
export function collectTemuImageUrls(value, output = [], key = '') {
  if (isImageUrl(value, key)) output.push(value.trim());
  else if (Array.isArray(value)) value.forEach(item => collectTemuImageUrls(item, output, key));
  else if (value && typeof value === 'object') {
    Object.entries(value).forEach(([childKey, childValue]) => collectTemuImageUrls(childValue, output, childKey));
  }
  return [...new Set(output)];
}

/** @param {unknown} value @returns {Record<string, unknown> & {image_urls: string[]}} */
export function normalizeTemuItem(value) {
  const item = value && typeof value === 'object' ? value : {};
  // 后端会把对象存储图片转换成签名 URL，这类 URL 不一定带图片后缀或 CDN 域名，不能再按来源域名过滤。
  const storedImages = Array.isArray(item.image_urls)
    ? item.image_urls.filter(image => typeof image === 'string' && /^https?:\/\//i.test(image.trim())).map(image => image.trim())
    : [];
  // 后端已经返回对象存储签名地址时，只使用这组地址。详情里的旧 CDN 地址
  // 可能已过期或被防盗链拦截，混入后会造成重复图片和首图加载失败。
  const imageUrls = storedImages.length
    ? [...new Set(storedImages)]
    : collectTemuImageUrls([item.detail, item.payload]);
  return {...item, image_urls: imageUrls};
}
