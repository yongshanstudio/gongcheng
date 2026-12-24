/* 永山工程 App — 多裝置同步核心（純函式，不碰畫面與網路；測試在 tests/sync.test.js） */
(function(root){
/* 固定鍵順序的 JSON：資料庫（jsonb）會重排欄位順序，直接比字串會誤判成「有修改」 */
function canon(v){
  if(v===undefined)return 'null';
  if(v===null||typeof v!=='object')return JSON.stringify(v);
  if(Array.isArray(v))return '['+v.map(canon).join(',')+']';
  return '{'+Object.keys(v).filter(k=>v[k]!==undefined).sort().map(k=>JSON.stringify(k)+':'+canon(v[k])).join(',')+'}';
}
const eq=(a,b)=>canon(a)===canon(b);
const isO=v=>!!v&&typeof v==='object'&&!Array.isArray(v);
// 編號有重複的舊清單不逐項合併，避免合併時漏掉項目
const byId=a=>Array.isArray(a)&&a.every(x=>isO(x)&&x.id!==undefined)&&new Set(a.map(x=>String(x.id))).size===a.length;
const flat=a=>Array.isArray(a)&&a.every(x=>x===null||typeof x!=='object');
/* 三方合併：base=上次同步的內容、mine=這台的內容、theirs=雲端現在的內容。
   兩邊改不同地方 → 都保留；改到同一個欄位 → 以這台剛改的為準。
   直接改在 mine 上（保留物件參考，進行中的上傳才不會寫到舊物件），並回傳結果。 */
function merge3(base,mine,theirs){
  if(eq(mine,theirs)||eq(base,theirs))return mine;
  if(isO(mine)&&isO(theirs)){
    const b=isO(base)?base:{};
    for(const k of new Set([...Object.keys(mine),...Object.keys(theirs)])){
      const inM=mine[k]!==undefined,inT=theirs[k]!==undefined,inB=b[k]!==undefined;
      if(inM&&inT)mine[k]=merge3(b[k],mine[k],theirs[k]);
      else if(inT){if(!inB||!eq(b[k],theirs[k]))mine[k]=theirs[k]}   // 對方新增，或我刪了但對方有改
      else if(inB&&eq(b[k],mine[k]))delete mine[k];                    // 對方刪除、我沒改
    }
    return mine;
  }
  if(byId(mine)&&byId(theirs)&&(mine.length||theirs.length)){
    const B=new Map((byId(base)?base:[]).map(x=>[String(x.id),x])),M=new Map(mine.map(x=>[String(x.id),x])),T=new Map(theirs.map(x=>[String(x.id),x])),out=[];
    for(const [id,t] of T){
      if(M.has(id))out.push(merge3(B.get(id),M.get(id),t));
      else if(!B.has(id)||!eq(B.get(id),t))out.push(t);
    }
    for(const [id,m] of M)if(!T.has(id)&&(!B.has(id)||!eq(B.get(id),m)))out.push(m);
    mine.splice(0,mine.length,...out);
    return mine;
  }
  if(flat(mine)&&flat(theirs)){
    const b=new Set(flat(base)?base:[]),m=new Set(mine),out=theirs.filter(x=>m.has(x)||!b.has(x));
    for(const x of mine)if(!b.has(x)&&!out.includes(x))out.push(x);
    mine.splice(0,mine.length,...out);
    return mine;
  }
  return eq(base,mine)?theirs:mine;
}
/* 不會重複的編號：同一毫秒連續新增也會遞增 */
let last=0;
const uid=()=>(last=Math.max(last+1,Date.now()));
const api={canon,merge3,uid};
if(typeof module!=='undefined'&&module.exports)module.exports=api;else root.GCSync=api;
})(typeof self!=='undefined'?self:this);
