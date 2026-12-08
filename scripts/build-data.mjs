// Steamの売れ筋ゲームを集計して public/games.json を作る。1日1回実行する想定。
//   node scripts/build-data.mjs            （既定: 売れ筋ランキング全部）
//   PAGES=5 node scripts/build-data.mjs    （上位500本だけ。試すとき用）
import { readFile, writeFile, mkdir } from 'node:fs/promises';

const PAGES = +(process.env.PAGES || 100); // 1ページ100本。ランキングの最後まで来たら止まる
const MIN_REVIEWS = +(process.env.MIN_REVIEWS || 300);
const OUT = new URL('../public/games.json', import.meta.url);
const CACHE = new URL('../data/image-cache.json', import.meta.url);
const UA = { 'User-Agent': 'steam-game-pack/1.0', 'Accept-Language': 'ja' };
const CDN = 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps';
// 成人向けの内容記述子（1=一部ヌード/性的, 3=成人向け性的, 4=頻繁なヌード）は除外
const BLOCK_DESC = new Set([1, 3, 4]);

// パック（タグID）。名前はSteamの日本語タグ名と揃えている
const PACKS = [
  { k: 'action', n: 'アクション', tags: [19] },
  { k: 'rpg', n: 'RPG', tags: [122] },
  { k: 'shooter', n: 'シューティング', tags: [1774, 1663] },
  { k: 'survival', n: 'サバイバル', tags: [1662] },
  { k: 'strategy', n: 'ストラテジー', tags: [9] },
  { k: 'sim', n: 'シミュレーション', tags: [599] },
  { k: 'indie', n: 'インディー', tags: [492] },
  { k: 'horror', n: 'ホラー', tags: [1667] },
  { k: 'coop', n: '協力プレイ', tags: [1685] },
  { k: 'rogue', n: 'ローグライク', tags: [1716, 3959] },
];
// レア度はレビュー件数の順位で決める（上位から何%か）
const TIERS = [['LR', 0.01], ['UR', 0.04], ['SSR', 0.12], ['SR', 0.30], ['R', 0.60], ['N', 1]];

const sleep = ms => new Promise(r => setTimeout(r, ms));
const decode = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&amp;/g, '&');
const ids = s => (s ? s.split(',').filter(Boolean).map(Number) : []);
const yen = s => +String(s || '').replace(/[^\d]/g, '') || 0;

async function getJSON(url, tries = 4) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: UA });
      if (r.status === 429) { await sleep(30000); continue; }
      if (!r.ok) throw new Error(r.status + ' ' + url);
      return await r.json();
    } catch (e) { if (i === tries - 1) throw e; await sleep(3000 * (i + 1)); }
  }
}

// 英語の評価ラベル → 日本語
const RD = { 'Overwhelmingly Positive': '圧倒的に好評', 'Very Positive': '非常に好評', 'Positive': '好評', 'Mostly Positive': 'やや好評', 'Mixed': '賛否両論', 'Mostly Negative': 'やや不評', 'Negative': '不評', 'Very Negative': '非常に不評', 'Overwhelmingly Negative': '圧倒的に不評' };
// カードに出さないタグ（ジャンルではないもの）
const HIDE_TAG = new Set(['血', 'ゴア', '暴力的', 'ヌード', '性的なコンテンツ', '成人向け', 'シングルプレイヤー', 'マルチプレイヤー', 'オンライン協力プレイ', '2D', '3D', '素晴らしいサウンドトラック', '雰囲気', 'カラフル', 'かわいい', 'ペースの速い', '早期アクセス', '一人称視点', '三人称視点', 'コントローラー', 'PvP', 'PvE', 'ファミリー向け', 'リラックス', 'ストーリー重視', '女性主人公', 'アニメ', 'ピクセルグラフィック', 'スタイライズ', 'リアル', 'カートゥーン調', '難しい', 'ダーク', 'ミーム', 'ファニー', 'リプレイ性', 'オープンワールド・サバイバル・クラフト']);

// 英語ページの件数（英語レビュー）。日本語ページの件数と足して人気の目安にする
function parseReviews(html) {
  const m = new Map();
  for (const blk of html.split('<a href="https://store.steampowered.com/app/').slice(1)) {
    const id = (blk.match(/data-ds-appid="(\d+)"/) || [])[1];
    const tip = decode((blk.match(/data-tooltip-html="([^"]*)"/) || [])[1] || '');
    const n = tip.match(/([\d,]+) user reviews/), pct = tip.match(/(\d+)% of the/);
    if (id && n && pct) m.set(id, { rev: +n[1].replace(/,/g, ''), pos: +pct[1], rd: RD[tip.split('<br>')[0].trim()] || '' });
  }
  return m;
}

function parsePage(html) {
  const out = [];
  for (const blk of html.split('<a href="https://store.steampowered.com/app/').slice(1)) {
    const id = (blk.match(/data-ds-appid="(\d+)"/) || [])[1];
    if (!id) continue; // バンドル等
    const desc = ids((blk.match(/data-ds-descids="\[([\d,]*)\]"/) || [])[1]);
    if (desc.some(d => BLOCK_DESC.has(d))) continue;
    const tip = decode((blk.match(/data-tooltip-html="([^"]*)"/) || [])[1] || '');
    const rv = tip.match(/([\d,]+)\s*件中\s*(\d+)%/);
    if (!rv) continue;
    const final = +(blk.match(/data-price-final="(\d+)"/) || [])[1] / 100;
    if (Number.isNaN(final)) continue; // 販売していない
    const disc = +(blk.match(/data-discount="(\d+)"/) || [0, 0])[1];
    const orig = yen((blk.match(/discount_original_price">([^<]+)</) || [])[1]);
    out.push({
      id,
      t: decode((blk.match(/<span class="title">([\s\S]*?)<\/span>/) || [])[1] || '').trim(),
      tags: ids((blk.match(/data-ds-tagids="\[([\d,]*)\]"/) || [])[1]),
      y: (blk.match(/search_released[^>]*>\s*(\d{4})/) || [])[1] || '',
      rev: +rv[1].replace(/,/g, ''),
      pos: +rv[2],
      rd: tip.split('<br>')[0].trim(),
      price: final,
      orig: disc ? (orig || Math.round(final / (1 - disc / 100))) : final,
      disc,
      cap: (blk.match(/<img src="([^"]+)"/) || [])[1] || '',
    });
  }
  return out;
}

async function imageOK(url) {
  try { const r = await fetch(url, { method: 'HEAD', headers: UA }); return r.ok; } catch { return false; }
}

async function main() {
  const t0 = Date.now();
  const tagList = await getJSON('https://store.steampowered.com/tagdata/populartags/japanese');
  const tagName = new Map(tagList.map(t => [t.tagid, t.name]));

  // 1) 売れ筋リスト（日本ストア、日本円）
  const seen = new Map();
  for (let p = 0; p < PAGES; p++) {
    const url = `https://store.steampowered.com/search/results/?query=&start=${p * 100}&count=100&filter=topsellers&category1=998&cc=jp&l=japanese&infinite=1`;
    const j = await getJSON(url);
    await sleep(800);
    const en = parseReviews((await getJSON(url.replace('l=japanese', 'l=english'))).results_html || '');
    const list = parsePage(j.results_html || '');
    for (const g of list) { const e = en.get(g.id); if (e) { const ja = g.rev; g.pos = Math.round((e.pos * e.rev + g.pos * ja) / (e.rev + ja)); g.rev = e.rev + ja; g.rd = e.rd || g.rd; } }
    for (const g of list) if (!seen.has(g.id)) seen.set(g.id, g);
    const total = j.total_count || 0;
    console.log(`page ${p + 1}/${Math.min(PAGES, Math.ceil(total / 100))}: +${list.length} (total ${seen.size})`);
    if ((p + 1) * 100 >= total) break;
    await sleep(1200);
  }
  let games = [...seen.values()].filter(g => g.rev >= MIN_REVIEWS && g.t);

  // 2) 画像：縦長ライブラリ画像があるか確認（結果はキャッシュ）
  let cache = {};
  try { cache = JSON.parse(await readFile(CACHE, 'utf8')); } catch {}
  const todo = games.filter(g => cache[g.id] === undefined);
  console.log(`image check: ${todo.length} new / ${games.length}`);
  for (let i = 0; i < todo.length; i += 12) {
    await Promise.all(todo.slice(i, i + 12).map(async g => {
      const lib = await imageOK(`${CDN}/${g.id}/library_600x900.jpg`);
      const head = lib || await imageOK(`${CDN}/${g.id}/header.jpg`);
      cache[g.id] = { lib, head };
    }));
  }
  await mkdir(new URL('../data/', import.meta.url), { recursive: true });
  await writeFile(CACHE, JSON.stringify(cache));

  // 3) レア度（レビュー件数の順位）
  games.sort((a, b) => b.rev - a.rev);
  games.forEach((g, i) => { const q = (i + 1) / games.length; g.r = TIERS.find(([, c]) => q <= c)[0]; });

  // スマホでも軽く読めるよう、繰り返す文字列（タグ名・評価・画像URL）は表やフラグにして小さくする
  const tagTable = [], rdTable = [];
  const idx = (tbl, v) => { let i = tbl.indexOf(v); if (i < 0) { i = tbl.length; tbl.push(v); } return i; };
  const out = games.map(g => {
    const c = cache[g.id] || {};
    const o = {
      id: g.id, t: g.t, r: g.r, y: g.y, rev: g.rev, pos: g.pos, rd: idx(rdTable, g.rd),
      g: g.tags.map(t => tagName.get(t)).filter(n => n && !HIDE_TAG.has(n)).slice(0, 3).map(n => idx(tagTable, n)),
      p: PACKS.map((pk, i) => (pk.tags.some(t => g.tags.includes(t)) ? i : -1)).filter(i => i >= 0),
      price: g.price,
    };
    if (g.disc) { o.disc = g.disc; o.orig = g.orig; }
    if (c.lib) o.im = 1; // 縦長画像 {cdn}/{id}/library_600x900.jpg がある
    if (c.head) o.hd = 1; // ヘッダー画像 {cdn}/{id}/header.jpg がある
    else o.cap = g.cap; // どちらもない新作は検索結果の小さい画像
    return o;
  });
  const counts = Object.fromEntries(TIERS.map(([r]) => [r, out.filter(g => g.r === r).length]));
  await mkdir(new URL('../public/', import.meta.url), { recursive: true });
  await writeFile(OUT, JSON.stringify({
    updated: new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Tokyo' }).slice(0, 16),
    cdn: CDN,
    tags: tagTable,
    rd: rdTable,
    packs: PACKS.map(({ k, n }, i) => ({ k, n, count: out.filter(g => g.p.includes(i)).length })),
    tiers: counts,
    games: out,
  }));
  console.log(`done: ${out.length} games`, counts, `${Math.round((Date.now() - t0) / 1000)}s`);
}
main().catch(e => { console.error(e); process.exit(1); });
