// 输入为缩小到 96 × 96 的四通道像素；只比较通道差值，支持 BGRA 和 RGBA。
function classify(pixels, aspect = 1) {
  const n = 96;
  if (pixels.length !== n*n*4) throw Error('integrity');
  const rgb = [], border = [];
  let transparent = 0;
  for (let i=0;i<n*n;i++) {
    const x=i%n, y=Math.floor(i/n), a=pixels[4*i+3];
    if (a<100) transparent++;
    rgb.push([pixels[i*4],pixels[i*4+1],pixels[i*4+2]]);
    if (x<3 || y<3 || x>=n-3 || y>=n-3) border.push(i);
  }
  const mid = [0,1,2].map(k=>border.map(i=>rgb[i][k]).sort((a,b)=>a-b)[border.length/2]);
  const diff = (a,b)=>Math.max(...a.map((v,k)=>Math.abs(v-b[k])));
  const alpha = transparent>n*n*.05;
  const mask = rgb.map((v,i)=>alpha ? pixels[4*i+3]>100 : diff(v,mid)>32);
  const edge = border.filter(i=>mask[i]).length/border.length;
  let texture=0, flat=0, area=0;
  const spans=[];
  for (let y=0;y<n;y++) {
    let left=n, right=-1, fill=0;
    for (let x=0;x<n;x++) {
      const i=y*n+x;
      if (!mask[i]) continue;
      area++;
      if (x>0 && mask[i-1]) {
        const d=diff(rgb[i],rgb[i-1]);
        if (d>=3 && d<=28) texture++;
        if (d<3) flat++;
      }
      left=Math.min(left,x);
      right=x;
      fill++;
    }
    if (fill>4) spans.push({width:right-left+1,fill,center:mask[y*n+48],left,right});
  }
  // 比较肩袖到衣摆的收缩、腰部和分开的裤腿，避免将白底商品照直接判成印花。
  const band=(a,b)=>spans.slice(Math.floor(a*spans.length),Math.ceil(b*spans.length));
  const avg=(rows,key)=>rows.reduce((sum,r)=>sum+r[key],0)/Math.max(1,rows.length);
  const upper=band(.13,.4), lower=band(.58,.9);
  const shoulder=avg(upper,'width'), hem=avg(lower,'width');
  const solid=avg(lower,'fill')/Math.max(1,hem);
  const waist=avg(upper,'fill')/Math.max(1,shoulder);
  const symmetry=avg(spans,'right')+avg(spans,'left');
  const centered=Math.abs(symmetry-n)<12;
  const pants=centered && waist>.84 && lower.length>7 && lower.filter(r=>!r.center).length>lower.length*.72
    && solid>.36 && solid<.96 && aspect<1.3;
  const shirt=centered && shoulder>hem*1.17 && hem>22 && solid>.77 && waist>.75
    && avg(band(.87,.96),'width')>hem*.8;
  const grain=texture/Math.max(1,area);
  const photo=grain>.31 && flat<area*.55;
  const occupied=area/(n*n);
  const prediction=(auto_category,confidence)=>({auto_category,confidence});
  if (area<100) return prediction('print',54);
  if (pants || shirt) return prediction('garment',photo?88:76);
  if (alpha) return prediction('print',photo?65:90);
  if (edge>.28 && photo) return prediction('garment',aspect<.96?84:69);
  if (photo && occupied>.35 && (aspect<.96 || occupied>.56)) return prediction('garment',68);
  if (edge<.12) return prediction('print',photo?58:82);
  return prediction('print',56);
}

function analyze(data,meta) {
  if (!(meta.width_px>0 && meta.height_px>0 && meta.width_px*meta.height_px<=32000000)) {
    const error = Error('dimension_limit');
    error.code = 'dimension_limit';
    throw error;
  }
  const image=require('electron').nativeImage.createFromBuffer(data);
  if (image.isEmpty()) {
    const error = Error('invalid_image');
    error.code = 'invalid_image';
    throw error;
  }
  const small=image.resize({width:96,height:96,quality:'good'});
  return {prediction:classify(small.toBitmap(),meta.width_px/meta.height_px),image};
}

function preview(image,size) {
  const {width,height}=image.getSize();
  return (Math.max(width,height)<=size ? image :
    image.resize(width>=height ? {width:size}:{height:size})).toDataURL();
}
module.exports={classify,analyze,preview};
