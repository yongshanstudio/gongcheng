// 永山工程 App — Notion 同步雲端程式（Supabase Edge Function：notion）
// Notion Token 存在 Supabase 的 Secrets（NOTION_TOKEN），不會出現在網頁裡。
const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SB_KEY = "sb_publishable_arAwGnxdI-99frfVb3pMaA_pDGdzi_f";
const OWNER = "thesubconscious7@gmail.com";
const NV = "2025-09-03";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const out = (o: unknown, s = 200) =>
  new Response(JSON.stringify(o), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });

class TE extends Error { code: string; constructor(code: string, m: string) { super(m); this.code = code; } }

let TOKEN = "";
async function N(method: string, path: string, body?: unknown, tries = 0): Promise<any> {
  const r = await fetch("https://api.notion.com/v1" + path, {
    method,
    headers: { Authorization: "Bearer " + TOKEN, "Notion-Version": NV, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.status === 429 && tries < 4) {
    await new Promise((z) => setTimeout(z, 1000 * (Number(r.headers.get("retry-after")) || 1)));
    return N(method, path, body, tries + 1);
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (r.status === 401) throw new TE("bad_token", "Notion Token 無效，請重新複製整合的 Token 貼到 Supabase Secrets。");
    if (r.status === 404 && /data_sources/.test(path)) throw new TE("not_shared", "整合還沒取得「每日記錄」的權限，請在 Notion 把「每日記錄」分享給整合。");
    throw new TE("tool_error", (j.message || r.statusText || "Notion error") + "");
  }
  return j;
}

// ---------- 資料庫欄位 ----------
let SCHEMA: Record<string, any> | null = null;
async function schema(ds: string) {
  if (SCHEMA) return SCHEMA;
  const d = await N("GET", "/data_sources/" + ds);
  SCHEMA = d.properties || {};
  return SCHEMA!;
}
const titleKey = (s: Record<string, any>) => Object.keys(s).find((k) => s[k].type === "title") || "Name";
const plain = (a: any[]) => (a || []).map((x) => x.plain_text || "").join("");

function rowOf(p: any) {
  const o: Record<string, unknown> = { url: p.url };
  for (const [k, v] of Object.entries<any>(p.properties || {})) {
    if (v.type === "title") o.Name = plain(v.title);
    else if (v.type === "date" && k === "Date") {
      const d = v.date;
      o["date:Date:start"] = d?.start || null;
      o["date:Date:end"] = d?.end || null;
      o["date:Date:is_datetime"] = d?.start && d.start.length > 10 ? 1 : 0;
    } else if (v.type === "status") o[k] = v.status?.name || null;
    else if (v.type === "select") o[k] = v.select?.name || null;
    else if (v.type === "rich_text") o[k] = plain(v.rich_text);
    else if (v.type === "number") o[k] = v.number == null ? null : String(v.number);
  }
  return o;
}

async function propsOf(ds: string, p: Record<string, any>) {
  const s = await schema(ds), o: Record<string, any> = {};
  if ("Name" in p) o[titleKey(s)] = { title: [{ text: { content: String(p.Name || "").slice(0, 2000) } }] };
  if ("date:Date:start" in p) {
    const st = p["date:Date:start"], en = p["date:Date:end"];
    o.Date = { date: st ? { start: String(st).slice(0, 10), end: en ? String(en).slice(0, 10) : null } : null };
  }
  for (const k of Object.keys(p)) {
    if (k === "Name" || k.startsWith("date:")) continue;
    const t = s[k]?.type, v = p[k];
    if (!t) continue;
    if (t === "status") o[k] = { status: v ? { name: v } : null };
    else if (t === "select") o[k] = { select: v ? { name: v } : null };
    else if (t === "rich_text") o[k] = { rich_text: v ? [{ text: { content: String(v) } }] : [] };
    else if (t === "number") o[k] = { number: v == null || v === "" ? null : Number(v) };
    else if (t === "title") o[k] = { title: [{ text: { content: String(v) } }] };
  }
  return o;
}

// ---------- 簡易 Markdown → Notion 區塊 ----------
const unesc = (s: string) => s.replace(/\\([\\*_`#\[\]<>|~])/g, "$1");
function rich(s: string) {
  const r: any[] = [];
  s.split(/(\*\*[^*]+\*\*)/).forEach((seg) => {
    if (!seg) return;
    const b = /^\*\*[^*]+\*\*$/.test(seg);
    const t = unesc(b ? seg.slice(2, -2) : seg);
    for (let i = 0; i < t.length; i += 1900) r.push({ type: "text", text: { content: t.slice(i, i + 1900) }, annotations: { bold: b } });
  });
  return r.length ? r : [{ type: "text", text: { content: "" } }];
}
function blocks(md: string) {
  const out: any[] = [];
  let para: string[] = [];
  const flush = () => { if (para.length) { out.push({ type: "paragraph", paragraph: { rich_text: rich(para.join("\n")) } }); para = []; } };
  for (const raw of md.split("\n")) {
    const l = raw.replace(/ {2}$/, "");
    let m;
    if (!l.trim()) { flush(); continue; }
    if ((m = l.match(/^## (.*)$/))) { flush(); out.push({ type: "heading_2", heading_2: { rich_text: rich(m[1]) } }); }
    else if ((m = l.match(/^> (.*)$/))) { flush(); out.push({ type: "quote", quote: { rich_text: rich(m[1]) } }); }
    else if ((m = l.match(/^- \[( |x)\] (.*)$/))) { flush(); out.push({ type: "to_do", to_do: { rich_text: rich(m[2]), checked: m[1] === "x" } }); }
    else para.push(l);
  }
  flush();
  return out;
}
async function replaceContent(id: string, md: string) {
  let cur: string | undefined;
  const ids: string[] = [];
  do {
    const r = await N("GET", `/blocks/${id}/children?page_size=100${cur ? "&start_cursor=" + cur : ""}`);
    r.results.forEach((b: any) => ids.push(b.id));
    cur = r.has_more ? r.next_cursor : undefined;
  } while (cur);
  for (const b of ids) await N("DELETE", "/blocks/" + b);
  const bl = blocks(md);
  for (let i = 0; i < bl.length; i += 100) await N("PATCH", `/blocks/${id}/children`, { children: bl.slice(i, i + 100) });
}

// ---------- 對應 App 用到的四個動作 ----------
// ---------- 經驗庫建議：Notion「經驗庫建議（App 同步用）」⇄ App 待審核 ----------
const KBDS = "42f09bdf-d37a-8144-9465-000ba285f9bf";
const rt = (v: unknown) => ({ rich_text: v ? [{ text: { content: String(v).slice(0, 1900) } }] : [] });
const pt = (p: any, k: string) => { const v = p.properties?.[k]; if (!v) return ""; if (v.type === "title") return plain(v.title); if (v.type === "rich_text") return plain(v.rich_text); if (v.type === "select") return v.select?.name || ""; if (v.type === "date") return v.date?.start || ""; return ""; };
async function kbNotion(tool: string, input: any) {
  if (tool === "kb-inbox") {
    const items: any[] = [];
    let cur: string | undefined;
    do {
      const r = await N("POST", `/data_sources/${KBDS}/query`, { page_size: 100, ...(cur ? { start_cursor: cur } : {}), filter: { property: "狀態", select: { equals: "待匯入" } } });
      for (const p of r.results) items.push({ nid: p.id, t: pt(p, "標題"), w: pt(p, "工種"), k: pt(p, "關鍵字"), sol: pt(p, "做法"), src: pt(p, "來源"), at: pt(p, "建立日") });
      cur = r.has_more ? r.next_cursor : undefined;
    } while (cur && items.length < 300);
    for (const it of items) await N("PATCH", "/pages/" + it.nid, { properties: { "狀態": { select: { name: "已匯入" } } } });
    return { items };
  }
  if (tool === "kb-status") {
    for (const it of (input.items || []).slice(0, 100)) {
      if (!it.nid) continue;
      try { await N("PATCH", "/pages/" + it.nid, { properties: { "狀態": { select: { name: it.st === "rejected" ? "已拒絕" : "已採用" } }, "AppID": rt(it.id) } }); } catch (_) { /* 頁面已刪就略過 */ }
    }
    return { ok: true };
  }
  if (tool === "kb-mirror") {
    const out: any[] = [];
    for (const it of (input.items || []).slice(0, 50)) {
      const r = await N("POST", "/pages", { parent: { type: "data_source_id", data_source_id: KBDS }, properties: { "標題": { title: [{ text: { content: String(it.t || "（無標題）").slice(0, 200) } }] }, "工種": rt(it.w), "關鍵字": rt(it.k), "做法": rt(it.sol), "來源": rt(it.src || "App 經驗庫"), "狀態": { select: { name: it.st === "rejected" ? "已拒絕" : "已採用" } }, "AppID": rt(it.id) } });
      out.push({ id: it.id, nid: r.id });
    }
    return { items: out };
  }
  throw new TE("tool_error", "unknown tool " + tool);
}

async function run(tool: string, input: any) {
  if (tool.startsWith("kb-")) return kbNotion(tool, input);
  if (tool === "notion-query-data-sources") {
    const d = input.data || {};
    const ds = d.data_source_id || input.ds;
    const since = new Date(Date.now() - 150 * 864e5).toISOString().slice(0, 10);
    const r = await N("POST", `/data_sources/${ds}/query`, {
      page_size: Math.min(d.page_size || 100, 100),
      ...(d.start_cursor ? { start_cursor: d.start_cursor } : {}),
      filter: { property: "Date", date: { on_or_after: since } },
    });
    return { results: r.results.map(rowOf), has_more: r.has_more, next_cursor: r.next_cursor };
  }
  if (tool === "notion-create-pages") {
    const ds = input.parent.data_source_id, pages = [];
    for (const p of input.pages) {
      const r = await N("POST", "/pages", { parent: { type: "data_source_id", data_source_id: ds }, properties: await propsOf(ds, p.properties) });
      pages.push({ id: r.id, url: r.url });
    }
    return { pages };
  }
  if (tool === "notion-update-page") {
    if (input.command === "update_properties") {
      await N("PATCH", "/pages/" + input.page_id, { properties: await propsOf(input.ds, input.properties) });
      return { ok: true };
    }
    if (input.command === "replace_content") { await replaceContent(input.page_id, input.new_str || ""); return { ok: true }; }
  }
  if (tool === "notion-delete-pages") {
    for (const id of input.page_ids) {
      try { await N("PATCH", "/pages/" + id, { in_trash: true }); }
      catch (x) { if ((x as TE).code === "tool_error") await N("PATCH", "/pages/" + id, { archived: true }); else throw x; }
    }
    return { ok: true };
  }
  throw new TE("tool_error", "unknown tool " + tool);
}


// ---------- Siri 捷徑：說一句話 → 新增工程任務 ----------
const WD = "日一二三四五六";
const CN: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0 };
const tw = () => new Date(Date.now() + 8 * 3600e3);
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const addD = (d: Date, n: number) => new Date(d.getTime() + n * 864e5);
function parseDate(t: string): { d: string; rest: string } {
  const now = tw();
  const rules: [RegExp, (m: RegExpMatchArray) => Date | null][] = [
    [/大後天/, () => addD(now, 3)],
    [/後天/, () => addD(now, 2)],
    [/明天|明日/, () => addD(now, 1)],
    [/今天|今日/, () => now],
    [/(下)?(?:個)?(?:週|周|星期|禮拜)([一二三四五六日天])/, (m) => {
      const want = CN[m[2]], cur = now.getUTCDay();
      let diff = (want - cur + 7) % 7;
      if (m[1]) diff = ((want || 7) - (cur || 7)) + 7; // 下週X：下一週的那天（週一為一週開始）
      return addD(now, diff);
    }],
    [/(\d{1,2})\s*[\/月]\s*(\d{1,2})\s*[日號号]?/, (m) => {
      let d = new Date(Date.UTC(now.getUTCFullYear(), +m[1] - 1, +m[2]));
      if (ymd(d) < ymd(addD(now, -60))) d = new Date(Date.UTC(now.getUTCFullYear() + 1, +m[1] - 1, +m[2]));
      return d;
    }],
    [/(\d{1,2})\s*[日號号]/, (m) => {
      let d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), +m[1]));
      if (ymd(d) < ymd(now)) d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, +m[1]));
      return d;
    }],
  ];
  for (const [re, f] of rules) {
    const m = t.match(re);
    if (m) { const d = f(m); if (d) return { d: ymd(d), rest: t.replace(m[0], " ") }; }
  }
  return { d: ymd(now), rest: t };
}
// 依任務文字判斷工種（與 App 的 guessW 相同規則）
const WGUESS: [string, RegExp][] = [["拆除", /拆除|打牆|敲除|拆舊/], ["保護", /保護|鋪保護|防護/], ["泥作", /泥作|打底|粉光|填縫|玻璃磚|止水墩|砌磚|水泥|貼磚|抹平|泥水/], ["磁磚", /磁磚|地磚|壁磚|拋光石英/], ["水電", /水電|配管|配線|插座|開關|電線|配電|給水|排水|弱電|網路線|迴路/], ["空調", /冷氣|空調|吊隱|分離式|室外機|冷媒/], ["木作", /木作|天花|封板|角材|夾板|隔間|木皮|門框|線板/], ["系統櫃", /系統櫃|系統板|衣櫃|鞋櫃|收納櫃/], ["廚具", /廚具|檯面|流理台|抽油煙|爐具|廚房櫃/], ["油漆", /油漆|批土|補土|上漆|噴漆|乳膠漆|塗料|面漆/], ["燈具", /燈具|嵌燈|筒燈|吊燈|燈條|軌道燈|燈/], ["衛浴", /衛浴|馬桶|面盆|浴櫃|龍頭|淋浴|浴缸|乾濕分離/], ["玻璃", /玻璃|鏡子|淋浴拉門/], ["鋁窗", /鋁窗|氣密窗|窗框|紗窗/], ["大門", /大門|玄關門|防盜門/], ["地板", /地板|超耐磨|SPC|木地板/], ["鐵工", /鐵工|鐵件|欄杆|鐵窗/], ["清潔", /清潔|細清|粗清/], ["驗收", /驗收|點交|交屋/], ["設計", /設計|丈量|圖面|3D|提案|報價/]];
function guessW(t: string) {
  const t2 = t.replace(/玻璃磚/g, "");
  for (const [w] of WGUESS) if (t2.includes(w)) return w;
  const h = WGUESS.find(([w, re]) => re.test(t) && !(w === "玻璃" && /玻璃磚/.test(t)) && !(w === "燈具" && /燈箱/.test(t)));
  return h ? h[0] : "";
}
function dbKey() {
  try { const j = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}"); const v = Object.values(j)[0]; if (v) return String(v); } catch (_) { /* */ }
  return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
}
async function rest(method: string, path: string, body?: unknown) {
  const k = dbKey();
  const h: Record<string, string> = { apikey: k, "Content-Type": "application/json", Prefer: "resolution=merge-duplicates" };
  if (k.startsWith("eyJ")) h.Authorization = "Bearer " + k;
  const r = await fetch(SB_URL + "/rest/v1/" + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) throw new TE("tool_error", "資料庫寫入失敗：" + (await r.text()).slice(0, 200));
  return method === "GET" ? r.json() : null;
}
async function siri(text: string) {
  text = String(text || "").trim();
  if (!text) return "沒有聽到內容，請再說一次。";
  // 開頭說「現場紀錄／紀錄一下」→ 存成今天的現場紀錄（App 打開時自動整理、抽出經驗句）
  const vm = text.match(/^\s*(?:現場[紀記]錄|[紀記]錄一下)[\s,，。:：、]*/);
  if (vm) return await siriLog(text.slice(vm[0].length).trim());
  const { d, rest: r0 } = parseDate(text);
  const cases: any[] = (await rest("GET", "docs?col=eq.cases&select=data")).map((x: any) => x.data).filter((c: any) => c.id >= 100);
  const flat = (x: string) => x.replace(/\s+/g, "");
  let hit: any = null, used = "";
  for (const c of cases.sort((a, b) => b.id - a.id)) {
    const full = flat(c.name || "");
    const parts = [full, ...String(c.name || "").split(/\s+/)].filter((p) => p.length >= 2);
    const p = parts.find((p) => flat(r0).includes(p));
    if (p) { hit = c; used = p; break; }
  }
  let name = r0;
  if (used) name = flat(name).replace(used, "");
  name = name.replace(/^[\s,，。、的要去把幫我提醒]+|[\s,，。、]+$/g, "").replace(/\s+/g, " ").trim() || text;
  const id = Date.now();
  const t: Record<string, unknown> = { id, c: hit ? hit.id : 0, n: name, w: guessW(name), s: d, e: d, st: "todo", sub: [] };
  // 同步建立 Notion 行事曆頁面
  try {
    TOKEN = Deno.env.get("NOTION_TOKEN") || "";
    if (TOKEN) {
      const ds = "0426695c-9862-45d8-b2df-bd4a2c6e1b09";
      const nn = name + (hit ? "｜" + hit.name : "");
      const r: any = await run("notion-create-pages", { parent: { data_source_id: ds }, pages: [{ properties: { Name: nn, "date:Date:start": d, "date:Date:end": null, "date:Date:is_datetime": 0, "狀態": "未開始", AppID: String(id) } }] });
      const m = String(r.pages[0].url).match(/([0-9a-f]{32})/);
      if (m) { t.np = m[1]; t.nh = JSON.stringify([nn, d, d, "未開始"]); }
    }
  } catch (_) { /* Notion 失敗時，App 打開後會自動補同步 */ }
  await rest("POST", "docs", { col: "tasks", id: String(id), data: t });
  const dd = new Date(d + "T00:00:00Z");
  return `已加入 ${dd.getUTCMonth() + 1}/${dd.getUTCDate()}（${WD[dd.getUTCDay()]}）：${name}${hit ? "，案件 " + hit.name : "，其他行程"}`;
}

async function siriLog(raw: string) {
  if (!raw) return "現場紀錄沒有內容，請說「現場紀錄」後接著說今天的狀況。";
  const cases: any[] = (await rest("GET", "docs?col=eq.cases&select=data")).map((x: any) => x.data).filter((c: any) => c.id >= 100);
  const flat = (x: string) => x.replace(/\s+/g, "");
  let hit: any = null;
  for (const c of [...cases].sort((a, b) => b.id - a.id)) {
    const parts = [flat(c.name || ""), ...String(c.name || "").split(/\s+/)].filter((p) => p.length >= 2);
    if (parts.some((p) => flat(raw).includes(p))) { hit = c; break; }
  }
  // 沒講案名 → 用最近一個施工中的案件
  const guess = !hit;
  if (!hit) hit = cases.filter((c) => c.st === "施工").sort((a, b) => b.id - a.id)[0] || cases.sort((a, b) => b.id - a.id)[0] || null;
  const id = Date.now(), d = ymd(tw());
  await rest("POST", "docs", { col: "vlog", id: String(id), data: { id, c: hit ? hit.id : 0, d, raw, at: new Date().toISOString(), st: "siri" } });
  const dd = tw();
  return `已存入 ${dd.getUTCMonth() + 1}/${dd.getUTCDate()} 現場紀錄${hit ? "，案件 " + hit.name + (guess ? "（沒聽到案名，先放最近施工中的案件）" : "") : ""}。打開 App 會自動整理。`;
}

// ---------- 工程日誌：每晚由 Claude 排程把「待整理」的語音回報拆成欄位 ----------
const vh = (x: string) => { let h = 5381; for (let i = 0; i < x.length; i++) h = (h * 33 + x.charCodeAt(i)) | 0; return String(h); };
async function vlogApi(b: any) {
  if (b.action === "vlog-pending") {
    const rows: any[] = (await rest("GET", "docs?col=eq.vlog&select=data")).map((x: any) => x.data);
    const cases: any[] = (await rest("GET", "docs?col=eq.cases&select=data")).map((x: any) => x.data);
    const nm = (c: number) => (cases.find((k) => k.id == c) || {}).name || "";
    return { items: rows.filter((x) => x.st === "raw").map((x) => ({ id: x.id, h: vh(String(x.raw || "")), case: nm(x.c), d: x.d, raw: x.raw })) };
  }
  if (b.action === "vlog-parse") {
    const res: any[] = [];
    const s = (v: unknown, n: number) => String(v ?? "").trim().slice(0, n);
    for (const it of (Array.isArray(b.items) ? b.items : []).slice(0, 100)) {
      const got: any[] = await rest("GET", `docs?col=eq.vlog&id=eq.${encodeURIComponent(String(it.id))}&select=data`);
      const x = got[0]?.data;
      // 已刪除、已手動整理、或原文在這之後被改過 → 跳過，不覆蓋老闆的內容
      if (!x) { res.push({ id: it.id, result: "deleted" }); continue; }
      if (x.st !== "raw") { res.push({ id: it.id, result: "not_pending" }); continue; }
      if (vh(String(x.raw || "")) !== String(it.h)) { res.push({ id: it.id, result: "changed" }); continue; }
      const f = it.f || {};
      x.f = { crew: s(f.crew, 200), prog: s(f.prog, 1500), issue: s(f.issue, 1500), todo: s(f.todo, 1500), stat: ["正常", "延誤", "待確認"].includes(f.stat) ? f.stat : "正常", own: f.own ? 1 : 0, ok: 0 };
      x.st = "ai";
      x.pa = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
      await rest("POST", "docs", { col: "vlog", id: String(x.id), data: x, updated_at: new Date().toISOString() });
      res.push({ id: it.id, result: "ok" });
    }
    return { results: res };
  }
  if (b.action === "vlog-note") {
    for (const it of (Array.isArray(b.items) ? b.items : []).slice(0, 100)) {
      const got: any[] = await rest("GET", `docs?col=eq.vlog&id=eq.${encodeURIComponent(String(it.id))}&select=data`);
      const x = got[0]?.data;
      if (!x) continue;
      x.np = String(it.np || "").slice(0, 300);
      await rest("POST", "docs", { col: "vlog", id: String(x.id), data: x, updated_at: new Date().toISOString() });
    }
    return { ok: true };
  }
  return null;
}

// ---------- 經驗庫每日建議（Claude 排程任務用） ----------
async function kbApi(b: any) {
  if (String(b.action || "").startsWith("vlog-")) { const v = await vlogApi(b); if (v) return v; }
  const all: any[] = (await rest("GET", "docs?col=eq.kb&select=data")).map((x: any) => x.data);
  if (b.action === "list") {
    return { items: all.map((k) => ({ t: k.t, w: k.w || "", k: k.k || "", sol: String(k.sol || "").slice(0, 400), status: k.rj ? "rejected" : k.pd ? "pending" : "approved", at: k.at || "" })) };
  }
  if (b.action === "add") {
    const items = (Array.isArray(b.items) ? b.items : []).slice(0, 5);
    const have = new Set(all.map((k) => String(k.t || "").replace(/\s/g, "")));
    const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
    let n = 0;
    for (const [i, it] of items.entries()) {
      const t = String(it.t || "").trim().slice(0, 80), sol = String(it.sol || "").trim().slice(0, 1500);
      if (!t || !sol || have.has(t.replace(/\s/g, ""))) continue;
      const id = Date.now() + i;
      await rest("POST", "docs", { col: "kb", id: String(id), data: { id, t, w: String(it.w || "").slice(0, 20), k: String(it.k || "").slice(0, 80), sol, src: String(it.src || "Claude 每日建議").slice(0, 200), at: today, pd: 1 } });
      n++;
    }
    return { added: n };
  }
  throw new TE("tool_error", "unknown action");
}

// ---------- 常用商品：貼網址自動抓商品資料 ----------
const NE: Record<string, string> = { Oslash: "Ø", oslash: "ø", deg: "°", times: "×", plusmn: "±", sup2: "²", sup3: "³", middot: "·", hellip: "…", mdash: "—", ndash: "–", le: "≤", ge: "≥", micro: "µ", copy: "©", reg: "®", trade: "™" };
const ent = (x: string) => x.replace(/&([A-Za-z]+\d?);/g, (m, k) => NE[k] ?? m).replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#0?39;|&#8217;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)));
const txt = (h: string) => ent(h.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, " ")).replace(/[ \t ]+/g, " ").replace(/\s*\n\s*/g, "\n").trim();
async function scrape(url: string) {
  let u: URL;
  try { u = new URL(String(url || "").trim()); } catch (_) { throw new TE("tool_error", "網址格式不正確"); }
  if (!/^https?:$/.test(u.protocol) || /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|\[|0\.)/.test(u.hostname) || /supabase\.co$/.test(u.hostname)) throw new TE("tool_error", "這個網址無法讀取");
  const r = await fetch(u.toString(), { redirect: "follow", headers: { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36", "Accept-Language": "zh-TW,zh;q=0.9,en;q=0.6" } });
  if (!r.ok) throw new TE("tool_error", "網站回應 " + r.status + "，無法讀取");
  const html = (await r.text()).slice(0, 1500000);
  const meta = (k: string) => { const m = html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${k}["'][^>]*content=["']([^"']*)["']`, "i")) || html.match(new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${k}["']`, "i")); return m ? ent(m[1]).trim() : ""; };
  const out: Record<string, string> = { url: u.toString() };
  // JSON-LD Product
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const j = JSON.parse(m[1]); const arr = ([] as any[]).concat(j["@graph"] || j);
      const p = arr.find((x) => x && /Product/.test(String(x["@type"])));
      if (p) {
        out.n = out.n || String(p.name || "");
        out.br = out.br || String((p.brand && (p.brand.name || p.brand)) || "");
        out.md = out.md || String(p.sku || p.mpn || p.model || "");
        const img = Array.isArray(p.image) ? p.image[0] : p.image; out.img = out.img || String((img && (img.url || img)) || "");
        const of = ([] as any[]).concat(p.offers || [])[0] || {};
        const lo = of.lowPrice || of.price, hi = of.highPrice;
        if (lo) out.pr = "NT$" + Number(lo).toLocaleString() + (hi && hi != lo ? "–" + Number(hi).toLocaleString() : "");
        if (p.description) out.ds = txt(String(p.description)).slice(0, 600);
      }
    } catch (_) { /* */ }
  }
  out.n = out.n || meta("og:title") || txt((html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) || [])[1] || "") || txt((html.match(/<title>([\s\S]*?)<\/title>/i) || [])[1] || "");
  out.img = out.img || meta("og:image") || meta("twitter:image");
  if (!out.img) {
    // 沒有 og:image 時，從網頁圖片挑第一張像商品圖的（略過 logo、分享鈕、縮圖）
    const bad = /logo|icon|share|banner|btn|button|arrow|social|facebook|line|qr|loading|blank|sprite|avatar|flag|pixel|spacer|\.svg|\.gif/i;
    const cand: string[] = [];
    for (const m of html.matchAll(/<img\b[^>]*>/gi)) {
      const t = m[0], src = (t.match(/\b(?:data-src|data-lazy-src|data-original|src)=["']([^"']+)["']/i) || [])[1] || "";
      if (!src || src.startsWith("data:") || bad.test(src)) continue;
      const w = +((t.match(/\bwidth=["']?(\d+)/i) || [])[1] || 0);
      if (w && w < 150) continue;
      cand.push(src);
    }
    out.img = cand.find((x) => /upload|product|goods|item|media|pic|photo|wp-content/i.test(x) && !/\/t_|thumb|_s\./i.test(x)) || cand[0] || "";
  }
  out.ds = out.ds || meta("og:description") || meta("description");
  if (!out.pr) { const pm = html.match(/class=["'][^"']*(?:price|amount)[^"']*["'][^>]*>([\s\S]{0,300}?)<\/(?:p|span|div)>/i); const t = pm ? txt(pm[1]) : ""; if (/\d/.test(t)) out.pr = t.replace(/\s+/g, " ").slice(0, 60); }
  // 規格表：th/td 或 兩欄 td
  const rows: string[] = []; const seen = new Set<string>();
  for (const m of html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...m[1].matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((c) => txt(c[1]).replace(/\n/g, " ")).filter(Boolean);
    if (cells.length >= 2 && cells.join("").length < 300) { const line = cells.length == 2 ? cells[0] + "：" + cells[1] : cells.join("｜"); if (!seen.has(line)) { seen.add(line); rows.push(line); } }
    if (rows.length >= 40) break;
  }
  for (const m of html.matchAll(/<dt[^>]*>([\s\S]*?)<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/gi)) { const line = txt(m[1]) + "：" + txt(m[2]); if (line.length < 200 && !seen.has(line)) { seen.add(line); rows.push(line); } if (rows.length >= 40) break; }
  out.sp = rows.join("\n");
  if (out.img) { try { out.img = new URL(out.img, u).toString(); } catch (_) { /* */ } }
  out.site = meta("og:site_name") || u.hostname;
  for (const k of Object.keys(out)) out[k] = String(out[k] || "").slice(0, k == "sp" ? 3000 : 800);
  return out;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const kk = req.headers.get("x-kb-key");
  if (kk !== null) {
    const want = Deno.env.get("KB_KEY") || "";
    if (!want || kk !== want) return new Response(JSON.stringify({ ok: false, message: "bad key" }), { status: 401, headers: { "Content-Type": "application/json" } });
    try { return new Response(JSON.stringify({ ok: true, ...(await kbApi(await req.json())) }), { headers: { "Content-Type": "application/json; charset=utf-8" } }); }
    catch (x) { return new Response(JSON.stringify({ ok: false, message: String((x as Error).message || x).slice(0, 200) }), { status: 500, headers: { "Content-Type": "application/json" } }); }
  }
  const sk = req.headers.get("x-siri-key");
  if (sk !== null) {
    const want = Deno.env.get("SIRI_KEY") || "";
    if (!want || sk !== want) return new Response("密碼不正確，請檢查捷徑設定。", { status: 401 });
    try {
      SCHEMA = null;
      // 捷徑送來的格式不一定：JSON、表單或純文字都接受；欄位名稱大小寫不拘
      const ct = req.headers.get("content-type") || "", raw = await req.text();
      let said = "";
      try {
        const b = JSON.parse(raw);
        if (typeof b === "string") said = b;
        else if (b && typeof b === "object") {
          const k = Object.keys(b).find((x) => x.trim().toLowerCase() === "text");
          const v = k ? b[k] : Object.values(b).find((x) => typeof x === "string");
          said = typeof v === "string" ? v : v && typeof v === "object" ? String(v.text || v.string || v.value || "") : String(v ?? "");
        }
      } catch (_) {
        if (/x-www-form-urlencoded/.test(ct)) said = new URLSearchParams(raw).get("text") || "";
        else if (/multipart/.test(ct)) { const m = raw.match(/name="text"\r?\n\r?\n([\s\S]*?)\r?\n--/); said = m ? m[1] : ""; }
        else said = raw;
      }
      console.log("siri", ct, "len", raw.length, "said", said.length);
      return new Response(await siri(said), { headers: { "Content-Type": "text/plain; charset=utf-8" } });
    } catch (x) { console.error("siri error", String((x as Error).message || x).slice(0, 300)); return new Response("新增失敗：" + String((x as Error).message || x).slice(0, 150), { status: 500 }); }
  }
  try {
    const auth = req.headers.get("Authorization") || "";
    const u = await fetch(SB_URL + "/auth/v1/user", { headers: { Authorization: auth, apikey: SB_KEY } });
    const user = u.ok ? await u.json() : null;
    if (!user || user.email !== OWNER) return out({ ok: false, code: "unauthorized", message: "請重新登入 App。" }, 401);
    const { tool, input } = await req.json();
    if (tool === "scrape-url") return out({ ok: true, payload: await scrape((input || {}).url) });
    TOKEN = Deno.env.get("NOTION_TOKEN") || "";
    if (!TOKEN) return out({ ok: false, code: "no_token", message: "Supabase 還沒設定 NOTION_TOKEN。" });
    SCHEMA = null;
    return out({ ok: true, payload: await run(tool, input || {}) });
  } catch (x) {
    const e = x as TE;
    return out({ ok: false, code: e.code || "tool_error", message: String(e.message || x).slice(0, 300) });
  }
});
