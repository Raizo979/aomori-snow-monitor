/**
 * 青森・八戸 雪情報モニター - リアルタイム取得用 GAS（Webアプリ）
 *
 * 作成日 : 2026-12-14
 * 更新日 : 2026-12-14
 * バージョン : β1.0.0
 *
 * 画面（GitHub Pages）から呼ばれたときに、以下を取得して JSON で返す中継役。
 *   ・降雪量予想（気象庁 PDF）から 青森・八戸 の値
 *   ・積雪/降雪/気温の観測（青森みち情報 yukijyoho.cgi / yukijyoho2.cgi）
 *   ・ライブカメラの撮影時刻（画像の更新時刻 Last-Modified。国交省の .txt は一部更新停止のため不使用）
 *
 * ・公式サイトへの負荷を抑えるため、結果は CacheService で 3 分間使い回す
 * ・?refresh=1 でも、前回取得から 60 秒以内なら使い回す（連打対策）
 * ・全リクエストを UrlFetchApp.fetchAll で並列取得
 *
 * デプロイ：デプロイ → 新しいデプロイ → 種類「ウェブアプリ」
 *           実行ユーザー「自分」／アクセスできるユーザー「全員」
 * コード修正後：デプロイ → デプロイを管理 → 編集 → バージョン「新バージョン」（URL は変わらない）
 */

var VERSION = 'β1.0.0';
var CACHE_KEY = 'snow_data_v1';
var CACHE_SEC = 180;
var MIN_REFRESH_SEC = 60;
var UA = 'Mozilla/5.0 (compatible; AomoriSnowMonitor-GAS/1.0; personal dashboard)';

var KOUTSU = 'https://www.koutsu-aomori.com';
var FORECAST_PDF = 'https://www.data.jma.go.jp/yoho/data/jishin/snow_jpda_latest.pdf';
var FORECAST_AREAS = ['青森', '八戸'];

// 観測地点（url の種類で表の形式が違う：yukijyoho2.cgi は気温のみ）
var STATIONS = [
  { id: 'A01', name: '青森', city: 'aomori', url: KOUTSU + '/Road/yukijyoho.cgi/A01' },
  { id: 'E01', name: '野辺地', city: 'aomori', url: KOUTSU + '/Road/yukijyoho.cgi/E01' },
  { id: 'E16', name: '十和田', city: 'hachinohe', url: KOUTSU + '/Road/yukijyoho.cgi/E16' },
  { id: 'E11', name: '三沢', city: 'hachinohe', url: KOUTSU + '/Road/yukijyoho2.cgi/E11' },
  { id: 'C20', name: '八戸', city: 'hachinohe', url: KOUTSU + '/Road/yukijyoho.cgi/C20' }
];

// ライブカメラ（撮影時刻は画像の Last-Modified から取得）
//   ※国交省の時刻ファイル（0xx.txt）は 056/057 で中身が 2023年のまま更新されていないため使わない
var CAMERAS = [
  { id: 'oono', city: 'aomori', name: '中央大橋通り 大野付近', road: '荒川方面向き',
    image: 'https://aomori.cc/pc/live/img/oonocam.jpg', page: 'https://aomori.cc/pc/live/oonocam.html', interval: '30秒ごと' },
  { id: '019', city: 'aomori', name: '古川跨線橋', road: '国道7号',
    image: 'https://www2.thr.mlit.go.jp/aomori/roadcctv/019.jpg', page: 'https://www.thr.mlit.go.jp/aomori/road/cctv/019.html', interval: '約5分ごと' },
  { id: '056', city: 'hachinohe', name: '柏崎', road: '国道45号',
    image: 'https://www2.thr.mlit.go.jp/aomori/roadcctv/056.jpg', page: 'https://www.thr.mlit.go.jp/aomori/road/cctv/056.html', interval: '約5分ごと' },
  { id: '057', city: 'hachinohe', name: '八戸防災ステーション', road: '国道45号',
    image: 'https://www2.thr.mlit.go.jp/aomori/roadcctv/057.jpg', page: 'https://www.thr.mlit.go.jp/aomori/road/cctv/057.html', interval: '約5分ごと' }
];

// 見えない文字は直接書かず文字コードで扱う（貼り付け時の不具合防止）
var ZEN_SPACE = String.fromCharCode(0x3000);

// ---------------------------------------------------------------------------
// エントリポイント
// ---------------------------------------------------------------------------
function doGet(e) {
  var refresh = e && e.parameter && e.parameter.refresh === '1';
  var cache = CacheService.getScriptCache();
  var cached = cache.get(CACHE_KEY);

  if (cached) {
    var age = (Date.now() - Date.parse(JSON.parse(cached).updated_at)) / 1000;
    if (!refresh || age < MIN_REFRESH_SEC) return json_(cached);
  }

  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    var again = cache.get(CACHE_KEY);
    if (again && again !== cached) return json_(again);

    var data = buildData_();
    var text = JSON.stringify(data);
    if (data.stations.length || data.cameras.length) {
      try { cache.put(CACHE_KEY, text, CACHE_SEC); } catch (err) { /* サイズ超過時は保存しない */ }
    }
    return json_(text);
  } catch (err) {
    if (cached) return json_(cached);
    return json_(JSON.stringify({ error: String(err), version: VERSION }));
  } finally {
    try { lock.releaseLock(); } catch (err) { /* 未取得なら無視 */ }
  }
}

function json_(text) {
  return ContentService.createTextOutput(text).setMimeType(ContentService.MimeType.JSON);
}

// エディタから実行して動作確認する用
function testFetch() {
  var d = buildData_();
  Logger.log('更新: %s / エラー: %s', d.updated_at_text, JSON.stringify(d.errors));
  var f = d.forecast;
  Logger.log('降雪予想: %s / %s', f.issued_text, f.period_text);
  f.areas.forEach(function (a) { Logger.log('  %s %s', a.name, a.label); });
  d.stations.forEach(function (s) { Logger.log('観測 %s %s 気温%s 積雪%s', s.name, s.latest.time, s.latest.temp, s.latest.snow_depth); });
  d.cameras.forEach(function (c) { Logger.log('カメラ %s %s', c.name, c.captured_text); });
  Logger.log('JSON %s bytes', JSON.stringify(d).length);
}

// ---------------------------------------------------------------------------
// 取得と組み立て
// ---------------------------------------------------------------------------
function buildData_() {
  var now = new Date();
  var errors = [];
  var opt = function (url, extraHeaders) {
    var h = { 'User-Agent': UA };
    for (var k in (extraHeaders || {})) h[k] = extraHeaders[k];
    return { url: url, muteHttpExceptions: true, followRedirects: true, headers: h };
  };

  var reqs = [opt(FORECAST_PDF)];
  STATIONS.forEach(function (s) { reqs.push(opt(s.url)); });
  CAMERAS.forEach(function (c) {
    // 画像全体は不要（ヘッダの更新時刻だけ欲しい）ので先頭 1 バイトだけ要求
    reqs.push(opt(c.image, { Range: 'bytes=0-0' }));
  });
  var res = UrlFetchApp.fetchAll(reqs);
  var idx = 0;
  var next = function (label) {
    var r = res[idx++];
    var code = r.getResponseCode();
    if (code !== 200 && code !== 206) throw new Error(label + ': HTTP ' + code);
    return r;
  };

  // 1. 降雪量予想（PDF）
  var forecast;
  try {
    forecast = parseForecastPdf_(next('降雪予想').getContent());
  } catch (err) {
    errors.push({ section: '降雪予想', message: String(err.message || err) });
    forecast = { areas: [], all_areas: [], issued_text: null, period_text: null };
  }
  forecast.pdf_url = FORECAST_PDF;
  forecast.map_url = 'https://www.jma.go.jp/bosai/snow/#zoom:8/lat:40.874065/lon:141.028748/colordepth:normal/elements:snowd';

  // 2. 観測地点
  var stations = [];
  STATIONS.forEach(function (conf) {
    try {
      var st = parseStation_(next('観測:' + conf.name).getContentText('Windows-31J'), conf);
      stations.push(st);
    } catch (err) {
      errors.push({ section: '観測:' + conf.name, message: String(err.message || err) });
    }
  });

  // 3. カメラ
  var cameras = [];
  CAMERAS.forEach(function (conf) {
    var cam = {
      id: conf.id, city: conf.city, name: conf.name, road: conf.road,
      image_url: conf.image, page_url: conf.page, interval: conf.interval,
      captured_at: null, captured_text: null
    };
    try {
      var r = next('カメラ:' + conf.name);
      var h = r.getHeaders();
      var lm = h['Last-Modified'] || h['last-modified'];
      var dt = lm ? new Date(lm) : null;
      if (dt && !isNaN(dt.getTime())) {
        cam.captured_at = isoJst_(dt);
        cam.captured_text = Utilities.formatDate(dt, 'Asia/Tokyo', 'yyyy/MM/dd HH:mm');
      }
    } catch (err) {
      errors.push({ section: 'カメラ:' + conf.name, message: String(err.message || err) });
    }
    cameras.push(cam);  // 時刻が取れなくても画像は表示できるので必ず返す
  });

  return {
    version: VERSION,
    live: true,
    updated_at: isoJst_(now),
    updated_at_text: Utilities.formatDate(now, 'Asia/Tokyo', 'yyyy/MM/dd HH:mm'),
    forecast: forecast,
    stations: stations,
    cameras: cameras,
    errors: errors
  };
}

// ---------------------------------------------------------------------------
// 共通
// ---------------------------------------------------------------------------
function isoJst_(d) {
  return Utilities.formatDate(d, 'Asia/Tokyo', "yyyy-MM-dd'T'HH:mm:ss") + '+09:00';
}
function pad2_(n) { return ('0' + n).slice(-2); }

// 全角数字・全角空白を半角に
function toHalf_(s) {
  var out = '';
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i);
    if (c >= 0xFF10 && c <= 0xFF19) out += String.fromCharCode(c - 0xFF10 + 48);
    else if (c === 0x3000) out += ' ';
    else out += s.charAt(i);
  }
  return out;
}

function clean_(s) { return toHalf_(String(s || '')).replace(/\s+/g, ' ').trim(); }
function flat_(s) { return toHalf_(String(s || '')).replace(/\s+/g, ''); }

function num_(s) {
  if (s == null) return null;
  var m = String(s).replace(/[－−]/g, '-').match(/-?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : null;
}

// ---------------------------------------------------------------------------
// 観測（yukijyoho.cgi / yukijyoho2.cgi）
// ---------------------------------------------------------------------------
var HEADER_KEYS = { '観測時刻': 'time', '積雪量': 'snow_depth', '積雪': 'snow_depth', '降雪量': 'snowfall', '気温': 'temp' };
var NUMERIC_KEYS = { snow_depth: 1, snowfall: 1, temp: 1 };

function rows_(html) {
  var body = html.replace(/<!--[\s\S]*?-->/g, '');
  return body.split(/<tr\b[^>]*>/i).slice(1).map(function (chunk) {
    return chunk.split(/<t[dh]\b[^>]*>/i).slice(1).map(function (c) {
      c = c.split(/<\/t[dh]>/i)[0];
      return c.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
    });
  });
}

function toIso_(t) {
  var m = String(t || '').match(/(\d{4})\/(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2})/);
  if (!m) return null;
  return m[1] + '-' + pad2_(m[2]) + '-' + pad2_(m[3]) + 'T' + pad2_(m[4]) + ':' + m[5] + ':00+09:00';
}

function parseStation_(html, conf) {
  var rs = rows_(html);
  var hi = -1;
  for (var k = 0; k < rs.length; k++) {
    if (rs[k].some(function (c) { return flat_(c) === '観測時刻'; })) { hi = k; break; }
  }
  if (hi < 0) throw new Error('「観測時刻」ヘッダが見つかりません（構造変更の可能性）');

  var name = conf.name, observer = '';
  for (var j = hi - 1; j >= 0; j--) {
    if (rs[j].length >= 2) {
      var n0 = clean_(rs[j][0]);
      if (n0 && n0 !== '-') name = n0;
      observer = clean_(rs[j][1]);
      break;
    }
  }

  var keys = rs[hi].map(function (c) { var f = flat_(c); return HEADER_KEYS[f] || f; });
  var rows = [];
  rs.slice(hi + 1).forEach(function (tr) {
    if (tr.length !== keys.length) return;
    var row = {};
    keys.forEach(function (key, i) {
      var v = clean_(tr[i]);
      if (key === 'time') {
        row.time = (v && v !== '-') ? v : null;
        row.time_iso = toIso_(v);
      } else {
        row[key] = (v && v !== '-') ? v : null;
        if (NUMERIC_KEYS[key]) row[key + '_val'] = num_(v);
      }
    });
    rows.push(row);
  });
  if (!rows.length) throw new Error('観測データ行が0件です');

  var vals = function (key, n) {
    return rows.slice(0, n || rows.length).map(function (r) { return r[key + '_val']; })
      .filter(function (v) { return v != null; });
  };
  var sum = function (a) { return Math.round(a.reduce(function (x, y) { return x + y; }, 0) * 10) / 10; };
  var sf3 = vals('snowfall', 3), sf24 = vals('snowfall'), temps = vals('temp');

  return {
    id: conf.id,
    name: name,
    city: conf.city,
    observer: observer,
    url: conf.url,
    fields: keys.filter(function (x) { return x !== 'time'; }),
    latest: rows[0],
    stats: {
      snowfall_3h: sf3.length ? sum(sf3) : null,
      snowfall_24h: sf24.length ? sum(sf24) : null,
      temp_min_24h: temps.length ? Math.min.apply(null, temps) : null,
      temp_max_24h: temps.length ? Math.max.apply(null, temps) : null
    },
    history: rows.slice(0, 24)
  };
}

// ---------------------------------------------------------------------------
// 降雪量予想 PDF の解析
//   PDF 内の圧縮ストリーム（FlateDecode）を展開し、ToUnicode 対応表で文字に戻す。
//   文字は「地域名 → 値（00-03 等）」の順に並んでいる。
// ---------------------------------------------------------------------------
function parseForecastPdf_(bytes) {
  // Java の byte（-128〜127）→ 0〜255 の文字列（latin1）
  var u8 = new Array(bytes.length);
  for (var i = 0; i < bytes.length; i++) u8[i] = bytes[i] & 0xFF;
  var bin = '';
  for (var p = 0; p < u8.length; p += 8192) bin += String.fromCharCode.apply(null, u8.slice(p, p + 8192));
  if (bin.slice(0, 5) !== '%PDF-') throw new Error('PDF ではありません');

  // ストリームを列挙して展開（画像は除外）
  var streams = [];
  var re = /\d+\s+0\s+obj([\s\S]*?)stream\r?\n/g, m;
  while ((m = re.exec(bin))) {
    var dict = m[1];
    var start = re.lastIndex;
    var end = bin.indexOf('endstream', start);
    if (end < 0) break;
    re.lastIndex = end;
    if (dict.indexOf('/Image') >= 0 || dict.indexOf('/FlateDecode') < 0) continue;
    try {
      var out = inflateZlib_(u8.slice(start, end));
      var s = '';
      for (var q = 0; q < out.length; q += 8192) s += String.fromCharCode.apply(null, out.slice(q, q + 8192));
      streams.push(s);
    } catch (err) { /* フォント本体など展開不要なものは無視 */ }
  }

  // ToUnicode（bfchar / bfrange）
  var cmap = {};
  streams.filter(function (s) { return s.indexOf('begincmap') >= 0; }).forEach(function (s) {
    var hexToStr = function (h) {
      var r = '';
      for (var k = 0; k + 4 <= h.length; k += 4) r += String.fromCharCode(parseInt(h.substr(k, 4), 16));
      return r;
    };
    var blk, pr;
    var reChar = /beginbfchar([\s\S]*?)endbfchar/g;
    while ((blk = reChar.exec(s))) {
      var rp = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g;
      while ((pr = rp.exec(blk[1]))) cmap[parseInt(pr[1], 16)] = hexToStr(pr[2]);
    }
    var reRange = /beginbfrange([\s\S]*?)endbfrange/g;
    while ((blk = reRange.exec(s))) {
      var rr = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g;
      while ((pr = rr.exec(blk[1]))) {
        var lo = parseInt(pr[1], 16), hi = parseInt(pr[2], 16), base = parseInt(pr[3], 16);
        for (var c = lo; c <= hi; c++) cmap[c] = String.fromCharCode(base + (c - lo));
      }
    }
  });
  if (!Object.keys(cmap).length) throw new Error('PDF の文字対応表が見つかりません');

  // 本文（BT〜ET 内の TJ / Tj の16進文字列）を出現順に文字へ
  var texts = [];
  streams.filter(function (s) { return /\bBT\b/.test(s) && s.indexOf('begincmap') < 0; }).forEach(function (s) {
    var rt = /\[([^\]]*)\]\s*TJ|<([0-9A-Fa-f]+)>\s*Tj/g, t;
    while ((t = rt.exec(s))) {
      var hexes = t[1] != null ? (t[1].match(/<[0-9A-Fa-f]+>/g) || []).map(function (x) { return x.slice(1, -1); }) : [t[2]];
      var str = '';
      hexes.forEach(function (h) {
        for (var k = 0; k + 4 <= h.length; k += 4) str += cmap[parseInt(h.substr(k, 4), 16)] || '';
      });
      str = clean_(str);
      if (str) texts.push(str);
    }
  });
  if (!texts.length) throw new Error('PDF から文字を取り出せませんでした');

  // 地域名 → 次の数値
  var valueRe = /^(\d{1,3})(?:-(\d{1,3}))?$/;
  var allAreas = [];
  for (var a = 0; a < texts.length - 1; a++) {
    var v = texts[a + 1].replace(/\s/g, '').match(valueRe);
    if (v && !valueRe.test(texts[a]) && texts[a].length <= 6) {
      var lo2 = Number(v[1]), hi2 = v[2] != null ? Number(v[2]) : null;
      allAreas.push({
        name: texts[a],
        raw: texts[a + 1],
        min_cm: lo2,
        max_cm: hi2 != null ? hi2 : lo2,
        label: hi2 != null ? (lo2 + '〜' + hi2 + 'cm') : (lo2 + 'cm')
      });
    }
  }
  var areas = FORECAST_AREAS.map(function (n) {
    return allAreas.filter(function (x) { return x.name === n; })[0] || { name: n, raw: null, label: '—', min_cm: null, max_cm: null };
  });

  var issued = texts.filter(function (x) { return x.indexOf('発表') >= 0; })[0] || null;
  var periodRaw = texts.filter(function (x) { return x.indexOf('から') >= 0 && x.indexOf('降雪量') >= 0; })[0] || null;
  var issuedIso = null;
  if (issued) {
    var im = issued.match(/令和\s*(\d+)年\s*(\d+)月\s*(\d+)日\s*(\d+)時/);
    if (im) {
      issuedIso = (2018 + Number(im[1])) + '-' + pad2_(im[2]) + '-' + pad2_(im[3]) + 'T' + pad2_(im[4]) + ':00:00+09:00';
    }
  }
  return {
    issued_text: issued,
    issued_at: issuedIso,
    period_text: periodRaw ? periodRaw.replace(/の降雪量$/, '').replace('から', '〜') : null,
    areas: areas,
    all_areas: allAreas
  };
}

// ---------------------------------------------------------------------------
// zlib（RFC1950/1951）展開。GAS には生 deflate の展開機能がないため自作。
//   in_ : 0〜255 の数値配列 → 戻り値：0〜255 の数値配列
// ---------------------------------------------------------------------------
function inflateZlib_(in_) {
  if ((in_[0] & 0x0F) !== 8) throw new Error('zlib 形式ではありません');
  var pos = 2, bitbuf = 0, bitcnt = 0, out = [];

  function bits(need) {
    var val = bitbuf;
    while (bitcnt < need) {
      if (pos >= in_.length) throw new Error('inflate: データ不足');
      val |= in_[pos++] << bitcnt;
      bitcnt += 8;
    }
    bitbuf = val >>> need;
    bitcnt -= need;
    return val & ((1 << need) - 1);
  }

  function build(lengths) {
    var count = [], symbol = [], offs = [], len, sym;
    for (len = 0; len <= 15; len++) count[len] = 0;
    for (sym = 0; sym < lengths.length; sym++) count[lengths[sym]]++;
    offs[1] = 0;
    for (len = 1; len < 15; len++) offs[len + 1] = offs[len] + count[len];
    for (sym = 0; sym < lengths.length; sym++) if (lengths[sym]) symbol[offs[lengths[sym]]++] = sym;
    return { count: count, symbol: symbol };
  }

  function decode(h) {
    var code = 0, first = 0, index = 0;
    for (var len = 1; len <= 15; len++) {
      code |= bits(1);
      var count = h.count[len];
      if (code - count < first) return h.symbol[index + (code - first)];
      index += count;
      first += count;
      first <<= 1;
      code <<= 1;
    }
    throw new Error('inflate: 不正な符号');
  }

  var LBASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
  var LEXT = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
  var DBASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
  var DEXT = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];

  function codes(lencode, distcode) {
    for (;;) {
      var sym = decode(lencode);
      if (sym < 256) { out.push(sym); continue; }
      if (sym === 256) return;
      sym -= 257;
      if (sym >= 29) throw new Error('inflate: 不正な長さ');
      var len = LBASE[sym] + bits(LEXT[sym]);
      var ds = decode(distcode);
      if (ds >= 30) throw new Error('inflate: 不正な距離');
      var dist = DBASE[ds] + bits(DEXT[ds]);
      if (dist > out.length) throw new Error('inflate: 距離が範囲外');
      for (var k = 0; k < len; k++) out.push(out[out.length - dist]);
    }
  }

  var fixedL = null, fixedD = null;
  var ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
  var last;
  do {
    last = bits(1);
    var type = bits(2);
    if (type === 0) {
      bitbuf = 0; bitcnt = 0;
      var n = in_[pos] | (in_[pos + 1] << 8);
      pos += 4;
      for (var s = 0; s < n; s++) out.push(in_[pos++]);
    } else if (type === 1) {
      if (!fixedL) {
        var l = [], d = [], i;
        for (i = 0; i < 144; i++) l[i] = 8;
        for (; i < 256; i++) l[i] = 9;
        for (; i < 280; i++) l[i] = 7;
        for (; i < 288; i++) l[i] = 8;
        for (i = 0; i < 30; i++) d[i] = 5;
        fixedL = build(l); fixedD = build(d);
      }
      codes(fixedL, fixedD);
    } else if (type === 2) {
      var nlen = bits(5) + 257, ndist = bits(5) + 1, ncode = bits(4) + 4;
      var lengths = [], idx;
      for (idx = 0; idx < 19; idx++) lengths[idx] = 0;
      for (idx = 0; idx < ncode; idx++) lengths[ORDER[idx]] = bits(3);
      var lencode = build(lengths);
      var all = [];
      idx = 0;
      while (idx < nlen + ndist) {
        var sym = decode(lencode);
        if (sym < 16) { all[idx++] = sym; continue; }
        var rep, val = 0;
        if (sym === 16) {
          if (idx === 0) throw new Error('inflate: 繰り返し元がありません');
          val = all[idx - 1];
          rep = 3 + bits(2);
        } else if (sym === 17) rep = 3 + bits(3);
        else rep = 11 + bits(7);
        while (rep--) all[idx++] = val;
      }
      codes(build(all.slice(0, nlen)), build(all.slice(nlen, nlen + ndist)));
    } else {
      throw new Error('inflate: 不正なブロック');
    }
  } while (!last);
  return out;
}
