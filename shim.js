/* 永山工程 App — Supabase 連線層（取代 Claude 平台的 db / assets / downloads） */
(function(){
const SB_URL='https://exauxtvqbpdidtrahocq.supabase.co';
const SB_KEY='sb_publishable_arAwGnxdI-99frfVb3pMaA_pDGdzi_f';
const BUCKET='files';
const sb=supabase.createClient(SB_URL,SB_KEY,{auth:{persistSession:true,autoRefreshToken:true}});
window.SB=sb;

/* ---------- 資料庫：docs(col,id,data) ---------- */
const chk=r=>{if(r.error)throw r.error;return r.data};
const key=r=>r.col+'/'+r.id,split=k=>{const i=k.indexOf('/');return[k.slice(0,i),k.slice(i+1)]};
/* 每次最多回 1000 筆，分頁一定要固定排序，否則資料多的時候會漏掉 */
async function pages(q){let all=[],from=0;for(;;){const d=chk(await q().order('col').order('id').range(from,from+999));all=all.concat(d);if(d.length<1000)return all;from+=1000}}
const db={
  /* 全部資料：[{k,data,ts}] */
  async all(){return(await pages(()=>sb.from('docs').select('col,id,data,updated_at'))).map(r=>({k:key(r),data:r.data,ts:r.updated_at}))},
  /* 只拿版本時間，用來判斷哪些資料被其他裝置改過 */
  async index(){return new Map((await pages(()=>sb.from('docs').select('col,id,updated_at'))).map(r=>[key(r),r.updated_at]))},
  async get(k){const [col,id]=split(k),d=chk(await sb.from('docs').select('data,updated_at').eq('col',col).eq('id',id).maybeSingle());return d?{k,data:d.data,ts:d.updated_at}:null},
  /* ts=上次讀到的版本。雲端版本已經不同就不寫入，回傳 {conflict:true}。ts===undefined 代表新資料 */
  async put(k,data,ts){const [col,id]=split(k),now=new Date().toISOString();
    if(ts===undefined){const r=await sb.from('docs').insert({col,id,data,updated_at:now}).select('updated_at');if(r.error&&r.error.code==='23505')return{conflict:true};const d=chk(r);return{ts:d[0]?d[0].updated_at:null}}
    let q=sb.from('docs').update({data,updated_at:now}).eq('col',col).eq('id',id);q=ts===null?q.is('updated_at',null):q.eq('updated_at',ts);
    const d=chk(await q.select('updated_at'));return d.length?{ts:d[0].updated_at}:{conflict:true}},
  async del(k){const [col,id]=split(k);chk(await sb.from('docs').delete().eq('col',col).eq('id',id))}
};

/* ---------- 檔案：Storage bucket "files"，用短效簽名網址顯示 ---------- */
const SU={};let suAt=0;
const hex=()=>[...crypto.getRandomValues(new Uint8Array(16))].map(b=>b.toString(16).padStart(2,'0')).join('');
async function sign(ids,force){ids=[...new Set(ids)].filter(i=>i&&(force||!SU[i]));const jobs=[];for(let k=0;k<ids.length;k+=200)jobs.push(sb.storage.from(BUCKET).createSignedUrls(ids.slice(k,k+200),7*86400));
  for(const r of await Promise.all(jobs))(r.data||[]).forEach(x=>{if(x.signedUrl&&!x.error)SU[x.path]=x.signedUrl})}
/* 只挑檔案編號；Notion 頁面編號長得一樣，先排除，免得白跑 */
const fids=st=>JSON.stringify(st||{},(k,v)=>k==='np'||k==='nid'||k==='ndel'||k==='nh'?undefined:v).match(/\b[0-9a-f]{32}\b/g)||[];
window.SIGNALL=async(st,force)=>{try{await sign(fids(st),force);if(force||!suAt)suAt=Date.now()}catch(x){}};
window.SURL=u=>SU[u]||'data:,';
let upN=0;window.UPBUSY=()=>upN>0;
const assets={
  async upload(blob,o){upN++;try{const id=hex(),type=(o&&o.type)||blob.type||'application/octet-stream';chk(await sb.storage.from(BUCKET).upload(id,blob,{contentType:type,upsert:false}));await sign([id]);return{id}}finally{upN--}},
  async delete(id){await sb.storage.from(BUCKET).remove([id]);delete SU[id]},
  async list(){let n=0,b=0,off=0;for(;;){const d=chk(await sb.storage.from(BUCKET).list('',{limit:1000,offset:off}));d.forEach(f=>{if(f.id){n++;b+=(f.metadata&&f.metadata.size)||0}});if(d.length<1000)break;off+=1000}return{usage:{bytes:b,maxBytes:1073741824,files:n,maxFiles:100000}}}
};

/* ---------- 下載 ---------- */
const downloads={async save({filename,data}){const bl=data instanceof Blob?data:new Blob([data],{type:'text/plain;charset=utf-8'}),u=URL.createObjectURL(bl),a=document.createElement('a');a.href=u;a.download=filename;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(u),4000)}};

/* ---------- Notion：透過 Supabase 雲端程式 notion 轉呼叫 ---------- */
const NDS0='0426695c-9862-45d8-b2df-bd4a2c6e1b09';
const mcp={async callTool(srv,tool,input){const {data}=await sb.auth.getSession();if(!data.session)throw{code:'unauthorized',message:'請重新登入'};
  let r;try{r=await fetch(SB_URL+'/functions/v1/notion',{method:'POST',headers:{'Content-Type':'application/json',apikey:SB_KEY,Authorization:'Bearer '+data.session.access_token},body:JSON.stringify({tool,input:Object.assign({},input,{ds:NDS0})})})}catch(x){throw{code:'server_unavailable',message:String(x)}}
  let j=null;try{j=await r.json()}catch(x){}
  if(r.status===404||!j)throw{code:'no_function',message:'notion 雲端程式尚未部署'};
  if(!j.ok)throw{code:j.code,message:j.message};return{payload:j.payload}}};
/* ---------- 產品照片：Supabase 雲端程式 photo（搜尋候選照片、代為下載圖片） ---------- */
window.PHOTOFN=async(body)=>{const {data}=await sb.auth.getSession();if(!data.session)throw new Error('請重新登入');
  let r;try{r=await fetch(SB_URL+'/functions/v1/clever-task',{method:'POST',headers:{'Content-Type':'application/json',apikey:SB_KEY,Authorization:'Bearer '+data.session.access_token},body:JSON.stringify(body)})}catch(x){throw new Error('連不到照片搜尋服務')}
  if(r.status===404)throw new Error('照片搜尋雲端程式（photo / clever-task）尚未部署');
  const ct=r.headers.get('content-type')||'';
  if(body.action==='img'&&r.ok&&ct.startsWith('image/'))return await r.blob();
  let j=null;try{j=await r.json()}catch(x){}
  if(!j||!j.ok)throw new Error((j&&j.message)||('照片服務錯誤 '+r.status));return j};
window.claude={use:async n=>{if(n==='db')return db;if(n==='assets')return assets;if(n==='downloads')return downloads;if(n==='mcp')return mcp;throw new Error('not available: '+n)}};

/* 簽名網址每 6 天更新一次（App 長時間開著時） */
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&suAt&&Date.now()-suAt>6*864e5&&window.R){SIGNALL(window.GS&&GS(),1).then(()=>window.BR&&BR())}});

/* ---------- 登入 + 首次匯入 ---------- */
const box=h=>{let o=document.getElementById('gate');if(!o){o=document.createElement('div');o.id='gate';document.body.appendChild(o)}o.innerHTML='<div class=gbox>'+h+'</div>';return o};
const css=document.createElement('style');css.textContent='#gate{position:fixed;inset:0;background:var(--bg);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px}#gate .gbox{background:var(--c);border-radius:10px;padding:24px;width:100%;max-width:360px;box-shadow:0 4px 24px #0002}#gate h2{margin:0 0 4px;font-size:20px}#gate input{width:100%;padding:10px;margin:6px 0;border:1px solid var(--l);border-radius:6px;font:inherit;background:var(--c);color:var(--t)}#gate button{width:100%;padding:11px;margin-top:10px;border:0;border-radius:6px;background:var(--a);color:#fff;font:inherit;cursor:pointer}#gate .er{color:var(--bad);min-height:1.4em;font-size:14px}';document.head.appendChild(css);

function login(){return new Promise(res=>{const o=box('<h2>永山工程</h2><div class=m style="margin-bottom:10px">請登入</div><form><input type=email name=e placeholder="Email" autocomplete=username required><input type=password name=p placeholder="密碼" autocomplete=current-password required><div class=er></div><button>登入</button></form>');
o.querySelector('form').onsubmit=async ev=>{ev.preventDefault();const f=ev.target,er=o.querySelector('.er');er.textContent='登入中…';const r=await sb.auth.signInWithPassword({email:f.e.value.trim(),password:f.p.value});if(r.error){er.textContent=/fetch|network|load failed/i.test(r.error.message||'')?'連不上網路，請稍後再試':'登入失敗：Email 或密碼不正確';return}o.remove();res()}})}

const IMP='gc_has_data',seen=()=>{try{return localStorage.getItem(IMP)}catch(x){return 0}},mark=()=>{try{localStorage.setItem(IMP,'1')}catch(x){}};
async function maybeImport(){if(seen())return;const r=await sb.from('docs').select('id',{count:'exact',head:true});if(r.error)return;if(r.count>0){mark();return}
await new Promise(res=>{const o=box('<h2>匯入舊資料</h2><div class=m>第一次使用：請選擇 Claude 傳給你的「工程管理-搬家資料.zip」。</div><input type=file accept=".zip"><div class=er></div><button id=skip style="background:#888">略過，從空白開始</button>');
o.querySelector('#skip').onclick=()=>{o.remove();res()};
o.querySelector('input').onchange=async ev=>{const er=o.querySelector('.er');try{er.textContent='讀取中…';await LIB('vendor/jszip-3.10.1.js');const z=await JSZip.loadAsync(ev.target.files[0]),data=JSON.parse(await z.file('data.json').async('string'));
const fs=Object.keys(z.files).filter(n=>n.startsWith('files/')&&!z.files[n].dir);let i=0;
for(const n of fs){i++;er.textContent='上傳檔案 '+i+' / '+fs.length;const id=n.slice(6).replace(/\.[^.]+$/,''),ty=n.endsWith('.pdf')?'application/pdf':n.match(/\.png$/)?'image/png':'image/jpeg';const u=await sb.storage.from(BUCKET).upload(id,await z.file(n).async('blob'),{contentType:ty,upsert:true});if(u.error)throw u.error}
for(let k=0;k<data.docs.length;k+=200){er.textContent='寫入資料 '+Math.min(k+200,data.docs.length)+' / '+data.docs.length;chk(await sb.from('docs').upsert(data.docs.slice(k,k+200).map(d=>({col:d.col,id:d.id,data:d.data}))))}
o.remove();res()}catch(x){er.textContent='匯入失敗：'+(x.message||x)}}})}

/* 用到才載入的函式庫 */
const libs={};window.LIB=src=>libs[src]||(libs[src]=new Promise((ok,no)=>{const t=document.createElement('script');t.src=src;t.onload=ok;t.onerror=()=>{delete libs[src];no(new Error('元件載入失敗，請檢查網路'))};document.head.append(t)}));
window.GATE=async()=>{const {data}=await sb.auth.getSession();if(!data.session)await login();await maybeImport()};
window.LOGOUT=async()=>{if(window.UNSAVED&&UNSAVED()&&!confirm('還有修改沒存到雲端，確定要登出嗎？'))return;await sb.auth.signOut();location.reload()};
})();
