function text(value) {
  return String(value ?? '').replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

export function variantControls(variants) {
  return variants.map(({kind,values}) => `<div><span><span class="ant-select-selection-item">${text(kind)}</span></span>
    <div><div class="theme-value-add"></div>${values.map(value => `<span class="theme-value-text">${text(value)}</span>`).join('')}</div></div>`).join('');
}

// 每行单独声明真实存在的组合，不根据两个规格的可选值补行。
export function variantTable(variants, rows) {
  const columns = {variationSku:'SKU', price:'价格', skuLength:'包裹长', skuWidth:'包裹宽', skuHeight:'包裹高', weight:'重量', stock:'库存', identifierCode:'识别码'};
  const headers = [...variants.map(v => v.kind), ...Object.values(columns), 'SKU 图片'];
  return `<table id="skuMatrix"><thead><tr>${headers.map(header => `<th>${text(header)}</th>`).join('')}</tr></thead>
    <tbody>${rows.map(({specs,fields,preview}) => `<tr>
      ${specs.map(value => `<td data-spec>${text(value)}</td>`).join('')}
      ${Object.keys(columns).map(key => `<td><input name="${key}" value="${text(fields[key])}"></td>`).join('')}
      <td><div class="sku-image">${preview ? `<img src="${text(preview)}">` : ''}</div></td></tr>`).join('')}</tbody></table>`;
}
