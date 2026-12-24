// 永山工程 App — 產品照片自動搜尋（Supabase Edge Function：photo）
// 完工小手冊用：依「品牌＋型號」或產品頁網址找候選照片，並代為下載圖片給 App。
// 只接受已登入 App 的使用者；若在 Secrets 設了 OWNER_EMAIL，則只接受該帳號。
// 圖片下載後由 App 壓縮，再存進 Storage（跟手動上傳同一流程）。
const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SB_KEY = "sb_publishable_arAwGnxdI-99frfVb3pMaA_pDGdzi_f";
const OWNER = (Deno.env.get("OWNER_EMAIL") || "").trim().toLowerCase();
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const out = (o: unknown, s = 200) =>
  new Response(JSON.stringify(o), { status: s, headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" } });

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const HDR = { "User-Agent": UA, "Accept-Language": "zh-TW,zh;q=0.9,en;q=0.8" };

// 只允許公開網站：擋內部網路位址、非標準埠，轉址後也會再檢查一次
const PRIV = /^(localhost|0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[)|\.(internal|local|localhost)$|(^|\.)supabase\.(co|in)$/i;
function safeUrl(u: string, base?: string) {
  let x: URL;
  try { x = new URL(u, base); } catch (_) { throw new Error("網址格式不正確"); }
  if (!/^https?:$/.test(x.protocol) || (x.port && !["80", "443"].includes(x.port)) || PRIV.test(x.hostname) || !x.hostname.includes(".")) throw new Error("不允許的網址");
  return x;
}
async function get(url: string, ms = 8000, extra: Record<string, string> = {}) {
  let u = safeUrl(url);
  const signal = AbortSignal.timeout(ms); // 含下載內容的時間
  for (let i = 0; i < 6; i++) {
    const r = await fetch(u, { headers: { ...HDR, ...extra }, redirect: "manual", signal });
    const to = r.status >= 300 && r.status < 400 ? r.headers.get("location") : null;
    if (!to) return r;
    await r.body?.cancel();
    u = safeUrl(to, u.href);
  }
  throw new Error("轉址次數過多");
}
async function html(url: string, ms = 8000) {
  try {
    const r = await get(url, ms, { Accept: "text/html,application/xhtml+xml" });
    if (!r.ok || !/html/i.test(r.headers.get("content-type") || "")) return "";
    return (await r.text()).slice(0, 1_500_000);
  } catch (_) {
    return "";
  }
}
const unent = (s: string) =>
  s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&#x2F;/gi, "/").replace(/\\u002F/gi, "/").replace(/\\\//g, "/");
const abs = (u: string, base: string) => {
  try {
    const x = new URL(unent(u.trim()), base);
    return /^https?:$/.test(x.protocol) ? x.href : "";
  } catch (_) {
    return "";
  }
};
const host = (u: string) => {
  try {
    return new URL(u).hostname.replace(/^www\./, "");
  } catch (_) {
    return "";
  }
};
// 型號比對：去掉空白與符號、不分大小寫
const norm = (s: string) => (s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const BAD = /(logo|icon|sprite|banner|favicon|placeholder|loading|blank|avatar|qrcode|badge|flag|arrow|btn|button)/i;

// ---------- 從產品頁抓圖 ----------
function pageImages(h: string, base: string, model: string) {
  const r: string[] = [];
  const push = (u: string) => {
    const a = abs(u, base);
    if (a && !BAD.test(a) && !/\.(svg|gif)(\?|$)/i.test(a)) r.push(a);
  };
  for (const m of h.matchAll(/<meta[^>]+(?:property|name)=["'](?:og:image(?::secure_url)?|twitter:image(?::src)?)["'][^>]*>/gi)) {
    const c = m[0].match(/content=["']([^"']+)["']/i);
    if (c) push(c[1]);
  }
  for (const m of h.matchAll(/<link[^>]+rel=["']image_src["'][^>]*>/gi)) {
    const c = m[0].match(/href=["']([^"']+)["']/i);
    if (c) push(c[1]);
  }
  for (const m of h.matchAll(/"image"\s*:\s*(\[[^\]]*\]|"[^"]+")/g)) {
    for (const u of m[1].matchAll(/"(https?:[^"]+)"/g)) push(u[1]);
  }
  // 檔名或 alt 含型號的 <img>
  const nm = norm(model);
  if (nm.length >= 4) {
    for (const m of h.matchAll(/<img[^>]+>/gi)) {
      const tag = m[0];
      const src = (tag.match(/(?:data-src|data-original|data-lazy-src|src)=["']([^"']+)["']/i) || [])[1];
      const alt = (tag.match(/alt=["']([^"']*)["']/i) || [])[1] || "";
      if (src && (norm(src).includes(nm) || norm(alt).includes(nm))) push(src);
    }
  }
  return [...new Set(r)];
}

// ---------- 搜尋 ----------
async function bingImages(q: string) {
  const h = await html("https://www.bing.com/images/search?form=HDRSC2&first=1&q=" + encodeURIComponent(q), 9000);
  const r: { img: string; page: string }[] = [];
  for (const m of h.matchAll(/\sm=["']([^"']+)["']/g)) {
    try {
      const j = JSON.parse(unent(m[1]));
      if (j.murl) r.push({ img: j.murl, page: j.purl || "" });
    } catch (_) { /* skip */ }
    if (r.length >= 12) break;
  }
  return r;
}
async function webLinks(q: string) {
  let links: string[] = [];
  const d = await html("https://html.duckduckgo.com/html/?kl=tw-tzh&q=" + encodeURIComponent(q), 8000);
  for (const m of d.matchAll(/class="result__a"[^>]+href="([^"]+)"/g)) {
    const u = unent(m[1]);
    const uddg = u.match(/[?&]uddg=([^&]+)/);
    links.push(uddg ? decodeURIComponent(uddg[1]) : u);
  }
  if (!links.length) {
    const b = await html("https://www.bing.com/search?setlang=zh-hant&q=" + encodeURIComponent(q), 8000);
    for (const m of b.matchAll(/<li class="b_algo"[\s\S]*?<a[^>]+href="(https?:[^"]+)"/g)) links.push(unent(m[1]));
  }
  links = links.filter((u) => /^https?:/.test(u) && !/(youtube|facebook|instagram|pinterest|dcard|ptt\.cc|mobile01)\./.test(u));
  return [...new Set(links)].slice(0, 4);
}

async function find(q: string, url: string, model: string) {
  const cand: { img: string; page: string; from: string }[] = [];
  const add = (img: string, page: string, from: string) => {
    if (img && !cand.some((c) => c.img === img)) cand.push({ img, page, from });
  };
  // 1) 指定的產品頁（Claude 補資料時填入，最準）
  if (url) {
    const h = await html(url, 10000);
    pageImages(h, url, model).slice(0, 6).forEach((i) => add(i, url, "page"));
  }
  // 2) 搜尋：圖片搜尋 + 前幾個網頁的主圖，同時進行
  if (q && cand.length < 8) {
    const [imgs, links] = await Promise.all([bingImages(q), webLinks(q)]);
    const pages = await Promise.all(links.map(async (l) => ({ l, h: await html(l, 7000) })));
    const fromPages: { img: string; page: string }[] = [];
    for (const p of pages) pageImages(p.h, p.l, model).slice(0, 2).forEach((i) => fromPages.push({ img: i, page: p.l }));
    // 網址裡有型號的排前面
    const nm = norm(model);
    const score = (x: { img: string; page: string }) =>
      nm.length >= 4 && (norm(x.img).includes(nm) || norm(x.page).includes(nm)) ? 2 : 0;
    [...fromPages.map((x) => ({ ...x, from: "web" })), ...imgs.map((x) => ({ ...x, from: "image" }))]
      .sort((a, b) => score(b) - score(a))
      .forEach((x) => add(x.img, x.page, x.from));
  }
  return cand.slice(0, 9).map((c) => ({ ...c, host: host(c.page || c.img) }));
}

// ---------- 代為下載圖片（避開廠商網站的跨網域限制） ----------
async function img(u: string) {
  const r = await get(u, 12000, { Accept: "image/avif,image/webp,image/*,*/*;q=0.8", Referer: new URL(u).origin + "/" });
  const ct = r.headers.get("content-type") || "";
  if (!r.ok) throw new Error("對方網站回應 " + r.status);
  if (!/^image\//i.test(ct)) throw new Error("這個網址不是圖片");
  if (Number(r.headers.get("content-length") || 0) > 12 * 1048576) throw new Error("圖片太大（超過 12MB）");
  const b = await r.arrayBuffer();
  if (b.byteLength > 12 * 1048576) throw new Error("圖片太大（超過 12MB）");
  return new Response(b, { headers: { ...CORS, "Content-Type": ct, "Cache-Control": "no-store" } });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const auth = req.headers.get("Authorization") || "";
    const u = await fetch(SB_URL + "/auth/v1/user", { headers: { Authorization: auth, apikey: SB_KEY } });
    const user = u.ok ? await u.json() : null;
    if (!user || !user.id || (OWNER && String(user.email || "").toLowerCase() !== OWNER))
      return out({ ok: false, code: "unauthorized", message: "請重新登入 App。" }, 401);
    const b = await req.json().catch(() => ({}));
    if (b.action === "img") {
      try {
        return await img(String(b.u || ""));
      } catch (x) {
        return out({ ok: false, message: String((x as Error).message || x) }, 400);
      }
    }
    if (b.action === "find") {
      const q = String(b.q || "").trim().slice(0, 200), url = String(b.url || "").trim(), model = String(b.m || "");
      if (!q && !url) return out({ ok: false, message: "請先填品牌和型號" }, 400);
      return out({ ok: true, cands: await find(q, url, model) });
    }
    return out({ ok: false, message: "unknown action" }, 400);
  } catch (x) {
    return out({ ok: false, message: String((x as Error).message || x).slice(0, 200) }, 500);
  }
});
