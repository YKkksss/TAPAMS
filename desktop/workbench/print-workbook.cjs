const fs = require('node:fs/promises');
const path = require('node:path');
const sharp = require('sharp');
const {uuid} = require('./executor.cjs');
const {createFiles} = require('./files.cjs');
const {productionParts}=require('./print-parts.mjs');
const {productionPair} = require('./composition-layout.mjs');

const headers = ['商品图', '印花', '编号', '位置宽度', '全球商品ID'];
const relations = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const drawing = 'http://schemas.openxmlformats.org/drawingml/2006';
const rels = entries => '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  entries.map(({type,target},i)=>`<Relationship Id="rId${i+1}" Type="${relations}/${type}" Target="${target}"/>`).join('') +
  '</Relationships>';

// 一套占一行，双面在同一个单元格里从左到右排列。Excel 的绘图坐标以 EMU 为单位。
function anchor(id, col, row, index, count) {
  const size = count===2 ? 68 : 140;
  const left = 6 + index*72;
  const top = (152-size)/2;
  return `<xdr:oneCellAnchor>
    <xdr:from><xdr:col>${col}</xdr:col><xdr:colOff>${left*9525}</xdr:colOff><xdr:row>${row}</xdr:row><xdr:rowOff>${top*9525}</xdr:rowOff></xdr:from>
    <xdr:ext cx="${size*9525}" cy="${size*9525}"/>
    <xdr:pic>
      <xdr:nvPicPr><xdr:cNvPr id="${id}" name="${headers[col]} ${id}"/><xdr:cNvPicPr/></xdr:nvPicPr>
      <xdr:blipFill><a:blip r:embed="rId${id}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>
      <xdr:spPr><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr>
    </xdr:pic><xdr:clientData/>
  </xdr:oneCellAnchor>`;
}

function workbook(rows) {
  const {utils,write,CFB} = require('xlsx');
  const book = utils.book_new();
  const sheet = utils.aoa_to_sheet([headers,...rows.map(row=>[null,null,row.code||null,null,null])]);
  sheet['!cols'] = [26,26,18,20,24].map(wch=>({wch}));
  sheet['!rows'] = [{hpt:24},...rows.map(()=>({hpt:114}))];
  utils.book_append_sheet(book,sheet,'印花数据');

  // 在现有工作簿中补充标准 DrawingML 图片关系，文件内只嵌入图片，不保留下载地址。
  const zip = CFB.read(write(book,{type:'buffer',bookType:'xlsx'}),{type:'buffer'});
  const add = (name,content)=>CFB.utils.cfb_add(zip,'/'+name,Buffer.isBuffer(content)?content:Buffer.from(content));
  function insert(name,end,xml) {
    const content = CFB.find(zip,'/'+name).content.toString('utf8');
    if (!content.includes(end)) throw Error('workbook');
    add(name,content.replace(end,xml+end));
  }
  const links = [], shapes = [];
  for (const [i,row] of rows.entries()) {
    for (const [col,images] of [row.products,row.prints].entries()) {
      images.forEach((data,index)=>{
        const id = links.length+1;
        add('xl/media/image'+id+'.png',data);
        links.push({type:'image',target:'../media/image'+id+'.png'});
        shapes.push(anchor(id,col,i+1,index,images.length));
      });
    }
  }
  insert('[Content_Types].xml','</Types>',
    '<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>');
  insert('xl/worksheets/sheet1.xml','</worksheet>','<drawing r:id="rId1"/>');
  add('xl/worksheets/_rels/sheet1.xml.rels',rels([{type:'drawing',target:'../drawings/drawing1.xml'}]));
  add('xl/drawings/_rels/drawing1.xml.rels',rels(links));
  add('xl/drawings/drawing1.xml',`<xdr:wsDr xmlns:xdr="${drawing}/spreadsheetDrawing" xmlns:a="${drawing}/main" xmlns:r="${relations}">${shapes.join('')}</xdr:wsDr>`);
  return CFB.write(zip,{type:'buffer',fileType:'zip'});
}

async function thumbnail(options,meta,signal) {
  if (!uuid.test(meta?.id)) throw Error('image');
  const receive = createFiles({...options,source:{preview:true,job:{id:meta.id,meta}}});
  const bytes = await receive(signal);
  return sharp(bytes).rotate().resize(320,320,{fit:'contain',background:'#00000000'}).png().toBuffer();
}

async function productImages(options,design,signal,cache) {
  if (!['extracted','ai_extraction'].includes(design.origin)) return [];
  // AI 抠图的首个来源是生成记录，后续来源才是抠图引用的原商品。普通提取直接引用商品。
  const ids = [...new Set(design.source_ids||[])].filter(id=>id!==design.source_id);
  if (!ids.length || (design.face_mode==='pair' && ids.length===1 &&
      new Set(design.faces.map(f=>f.reference_image_id)).size===2)) ids.unshift(design.source_id);
  if (ids.length>2) throw Error('source');
  const images = [];
  for (const id of ids) {
    if (!uuid.test(id)) throw Error('source');
    if (!cache.has(id)) {
      const source = await options.api('/sources/'+id,'GET',undefined,{signal});
      if (source.id!==id) throw Error('source');
      cache.set(id,await thumbnail(options,{...source,id:source.asset_id},signal));
    }
    images.push(cache.get(id));
  }
  return images;
}

async function savePrintWorkbook(options,target,items,signal,progress) {
  if (path.extname(target).toLowerCase()!=='.xlsx') throw Error('write');
  const designs = await options.api('/designs','GET',undefined,{signal});
  const versions = new Map(designs.map(d=>[d.version_id,d]));
  const rows = [], cache = new Map();
  for (const item of items) {
    signal.throwIfAborted();
    const d = versions.get(item.id);
    if (!d || d.state==='rejected' || (productionPair(d)||productionParts(d))) throw Error('changed');
    const code = d.state==='approved' && d.review_decision==='approve' && /^\d+$/.test(d.print_code||'') ? d.print_code : '';
    if (code!==item.code) throw Error('changed');
    const sides = d.face_mode==='pair' ? ['front','back'] : [d.face_mode];
    const prints = [];
    for (const side of sides) {
      const face = d.faces.find(f=>f.side===side);
      const meta = face?.art_asset;
      if (!meta || meta.id!==face.art_asset_id || meta.state!=='ready') throw Error('changed');
      prints.push(await thumbnail(options,meta,signal));
    }
    const products = await productImages(options,d,signal,cache).catch(()=>{throw Error('source');});
    rows.push({products,prints,code});
    progress(Math.floor(rows.length*95/items.length));
  }
  signal.throwIfAborted();
  const data = workbook(rows);
  // 只写入本次独占创建的文件；取消或写入失败时不留下半份表格。
  let file;
  try {
    file = await fs.open(target,'wx');
    try { await file.writeFile(data,{signal}); } finally { await file.close(); }
  } catch (error) {
    if (file) await fs.unlink(target);
    if (error.code==='EEXIST') throw error;
    throw Error('write');
  }
}

module.exports = {savePrintWorkbook};
