/*
  青森・八戸 雪情報モニター - 画面処理
  作成日 : 2026-12-14
  更新日 : 2026-12-15
  バージョン : β1.3.0
*/
(() => {
  'use strict';

  const APP_VERSION = 'β1.3.0';
  // GAS（Webアプリ）の URL。デプロイ後に設定する
  const LIVE_API_URL = 'https://script.google.com/macros/s/AKfycbysc3VCDJBFmGnBBLh41xnXy9LLz76jzikC16V9uRd9xNjwBYPW7UonaD1Uiaxee8z4/exec';
  const HIDE_STATIONS = ['E11'];   // 表示しない観測点（三沢）
  const LIVE_TIMEOUT_MS = 25 * 1000;
  const AUTO_REFRESH_MS = 5 * 60 * 1000;   // 開いている間の自動再取得（5分）
  const DATA_OLD_MIN = 30;                  // データが古いと警告する分数
  const STORE_KEY = 'aomoriSnowMonitor.last'; // 前回取得データ（ブラウザ内に保存）

  const $ = (id) => document.getElementById(id);
  let data = null;
  let imageBust = null;

  // ---------- ユーティリティ ----------
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const minutesSince = (iso) => {
    if (!iso) return null;
    const t = Date.parse(iso);
    return Number.isNaN(t) ? null : Math.max(0, Math.round((Date.now() - t) / 60000));
  };
  const agoText = (min) => {
    if (min == null) return '';
    if (min < 1) return 'たった今';
    if (min < 60) return `${min}分前`;
    const h = Math.floor(min / 60);
    return h < 48 ? `${h}時間${min % 60 ? (min % 60) + '分' : ''}前` : `${Math.floor(h / 24)}日前`;
  };
  const fmt = (v, unit, digits = 0) => (v == null ? '—' : `${Number(v).toFixed(digits)}${unit}`);
  const withBust = (url, stamp) => (url ? `${url}${url.includes('?') ? '&' : '?'}t=${encodeURIComponent(stamp)}` : url);
  const toast = (msg, isError = false) => {
    const el = $('toast');
    el.textContent = msg;
    el.classList.toggle('error', isError);
    el.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { el.hidden = true; }, 3500);
  };

  // ---------- データ取得 ----------
  // ① ブラウザに保存した前回データを即表示 → ② GAS から最新を取得して差し替え
  async function load(manual = false) {
    const btn = $('reloadBtn');
    btn.classList.add('loading');
    btn.disabled = true;
    imageBust = manual ? Date.now() : null;
    try {
      if (!data) {
        try {
          const saved = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
          if (saved && saved.updated_at) { data = { ...saved, fromStore: true }; render(); }
        } catch (e) { /* 保存データが壊れていても無視 */ }
      }
      if (!LIVE_API_URL) {
        setLiveState('fail', 'GAS の URL が未設定です');
        if (!data) showEmpty('GAS の URL が未設定です（app.js の LIVE_API_URL）');
        return;
      }
      setLiveState('loading');
      const live = await fetchJson(`${LIVE_API_URL}${manual ? '?refresh=1' : ''}`, LIVE_TIMEOUT_MS);
      if (live.error || !Array.isArray(live.stations)) throw new Error(live.error || '応答の形式が不正です');
      data = live;
      try { localStorage.setItem(STORE_KEY, JSON.stringify(live)); } catch (e) { /* 容量不足等は無視 */ }
      render();
      setLiveState('ok');
      if (manual) toast('最新の情報に更新しました');
    } catch (e) {
      console.error(e);
      setLiveState('fail', e.message);
      if (data) {
        if (manual) toast('最新の取得に失敗しました。前回のデータを表示しています', true);
      } else {
        showEmpty(`データを取得できませんでした（${e.message}）`);
      }
    } finally {
      btn.classList.remove('loading');
      btn.disabled = false;
    }
  }

  async function fetchJson(url, timeoutMs) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { cache: 'no-store', signal: ctrl.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      throw new Error(e.name === 'AbortError' ? '応答がありません（タイムアウト）' : e.message);
    } finally {
      clearTimeout(timer);
    }
  }

  function setLiveState(state, msg = '') {
    const el = $('liveState');
    el.hidden = false;
    el.className = `live-state ${state}`;
    el.textContent = { loading: '最新を取得中…', ok: '公式から取得', fail: '前回データ表示中' }[state] || '';
    el.title = state === 'fail' ? `最新の取得に失敗しました：${msg}` : '';
  }

  function showEmpty(msg) {
    document.querySelectorAll('.forecast-tile').forEach((el) => { el.innerHTML = `<span class="fc-label">${esc(msg)}</span>`; });
  }

  // ---------- 描画 ----------
  function render() {
    $('updatedAt').textContent = data.updated_at_text || '—';
    $('updatedAt').dateTime = data.updated_at || '';
    updateAgo();
    renderForecast();
    renderCameras();
    renderStations();
    renderErrors();
  }

  function updateAgo() {
    if (!data) return;
    const min = minutesSince(data.updated_at);
    const old = min != null && min > DATA_OLD_MIN;
    const el = $('updatedAgo');
    el.textContent = min == null ? '' : `（${agoText(min)}）`;
    el.classList.toggle('old', old);
    const n = $('notice');
    n.hidden = !old;
    if (old) {
      n.textContent = `データが${agoText(min).replace('前', '')}古くなっています。カメラ画像は最新ですが、`
        + `予想・観測値と撮影時刻は ${data.updated_at_text || ''} 時点のものです。（「更新」ボタンで再取得できます）`;
    }
  }

  // 12時間予想降雪量の階級（気象庁の階級区分の上限値 cm）。
  // 配列の位置＋1 が注意レベル（1〜8）。30-40 以上はすべて最大レベル 8。予想 0cm・不明は 0（色なし）
  //   1:00-03  2:00-05  3:05-10  4:05-15  5:10-20  6:15-25  7:20-30  8:30-40以上
  const SNOW_LEVEL_MAX = [3, 5, 10, 15, 20, 25, 30];
  function snowLevel(a) {
    if (!a || a.max_cm == null || a.max_cm <= 0) return 0;
    const i = SNOW_LEVEL_MAX.findIndex((m) => a.max_cm <= m);
    return (i < 0 ? SNOW_LEVEL_MAX.length : i) + 1;
  }

  // 降雪量予想
  function renderForecast() {
    const f = data.forecast || {};
    document.querySelectorAll('.forecast-tile').forEach((el) => {
      const name = el.dataset.area;
      const a = (f.areas || []).find((x) => x.name === name);
      el.closest('.city').dataset.snowLevel = snowLevel(a);   // 地区の枠全体の色（style.css）
      let value;
      if (!a || a.min_cm == null) {
        value = '<div class="fc-value na">—</div>';
      } else {
        const txt = a.min_cm === a.max_cm ? `${a.min_cm}` : `${a.min_cm}〜${a.max_cm}`;
        value = `<div class="fc-value${a.max_cm > 0 ? ' snow' : ''}">${esc(txt)}<span class="unit">cm</span></div>`;
      }
      el.innerHTML = `
        <div>
          <div class="fc-label">降雪量予想（${esc(name)}）</div>
          <div class="fc-period">${esc(f.period_text || '期間不明')}</div>
        </div>
        ${value}`;
    });
    $('forecastMeta').innerHTML = `
      <span>${esc(f.issued_text || '降雪量予想：発表情報なし')}</span>
      <a class="btn" href="${esc(f.pdf_url || 'https://www.data.jma.go.jp/yoho/data/jishin/snow_jpda_latest.pdf')}" target="_blank" rel="noopener">青森県降雪量予想（PDF）</a>
      <a class="btn" href="${esc(f.map_url || 'https://www.jma.go.jp/bosai/snow/')}" target="_blank" rel="noopener">今後の雪（気象庁）</a>`;
  }

  // ライブカメラ
  function camImageUrl(c) {
    // 画像 URL は常に最新に差し替わるため、1分単位の値でキャッシュを回避
    return withBust(c.image_url, imageBust || Math.floor(Date.now() / 60000));
  }
  function camTimeText(c) {
    if (!c.captured_text) return '撮影時刻不明';
    return `${c.captured_text.slice(11)} 撮影`;
  }

  function renderCameras() {
    const cams = data.cameras || [];
    document.querySelectorAll('[data-cams]').forEach((grid) => {
      const list = cams.filter((c) => c.city === grid.dataset.cams);
      grid.innerHTML = list.length ? list.map((c) => `
        <article class="card camera-card">
          <button type="button" class="cam-thumb" data-cam="${esc(c.id)}" aria-label="${esc(c.name)} を拡大表示">
            <img src="${esc(camImageUrl(c))}" alt="${esc(c.name)} のライブカメラ画像" loading="lazy" decoding="async" width="640" height="480">
            <span class="cam-time" title="画像の更新時刻（データ取得時点）">${esc(camTimeText(c))}</span>
          </button>
          <div class="cam-info">
            <div class="cam-name">${esc(c.name)}</div>
            <div class="cam-road">${esc(c.road || '')}${c.interval ? `・${esc(c.interval)}更新` : ''}</div>
          </div>
        </article>`).join('') : '<div class="skeleton">カメラ情報がありません</div>';
      attachImageError(grid);
    });
  }

  function attachImageError(root) {
    root.querySelectorAll('img').forEach((img) => {
      img.addEventListener('error', () => {
        img.style.visibility = 'hidden';
        if (img.parentElement.querySelector('.no-image')) return;
        const span = document.createElement('span');
        span.className = 'no-image';
        span.textContent = '画像を取得できません';
        img.parentElement.appendChild(span);
      }, { once: true });
    });
  }

  // 気温による観測カードの色。0℃以下が対象で、基準点の間を補間して 0.1℃ ごとに連続的に変える
  //   最後の基準点（-12℃）より低い気温は同じ色
  const COLD_STOPS = [
    [0, [150, 222, 255]],     // 水色
    [-3, [58, 160, 236]],     // 青
    [-6, [20, 80, 192]],      // 濃い青
    [-9, [70, 44, 196]],      // 青紫
    [-12, [142, 30, 184]],    // 紫
  ];
  function coldColor(t) {
    if (t == null || t > 0) return null;
    const last = COLD_STOPS[COLD_STOPS.length - 1];
    const temp = Math.max(t, last[0]);
    const i = Math.max(1, COLD_STOPS.findIndex(([deg]) => temp >= deg));
    const [t0, c0] = COLD_STOPS[i - 1];
    const [t1, c1] = COLD_STOPS[i];
    const k = (t0 - temp) / (t0 - t1);
    const rgb = c0.map((v, n) => Math.round(v + (c1[n] - v) * k));
    // 背景の明るさ（WCAG 相対輝度）から、読みやすい文字色（濃色／白）を選ぶ
    const [r, g, b] = rgb.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
    const bright = 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.19;
    return { bg: `rgb(${rgb.join(',')})`, tone: bright ? 'light' : 'dark' };
  }

  // 観測
  function renderStations() {
    const list = (data.stations || []).filter(s => !HIDE_STATIONS.includes(s.id));
    if (!list.length) {
      $('stationGrid').innerHTML = '<div class="skeleton">観測データがありません</div>';
      return;
    }
    $('stationGrid').innerHTML = list.map((s) => {
      const L = s.latest || {};
      const S = s.stats || {};
      const fields = s.fields || [];
      const t = L.temp_val;
      const freeze = t != null && t <= 0;
      const cold = coldColor(t);
      const obsMin = minutesSince(L.time_iso);
      const rows = [];
      if (fields.includes('snow_depth')) rows.push(['積雪深', fmt(L.snow_depth_val, 'cm'), false]);
      if (fields.includes('snowfall')) {
        rows.push(['降雪(1h)', fmt(L.snowfall_val, 'cm'), (L.snowfall_val || 0) > 0]);
        rows.push(['降雪(3h)', fmt(S.snowfall_3h, 'cm'), (S.snowfall_3h || 0) > 0]);
        rows.push(['降雪(24h)', fmt(S.snowfall_24h, 'cm'), (S.snowfall_24h || 0) > 0]);
      }
      const chips = [`<span class="chip city">${s.city === 'hachinohe' ? '八戸方面' : '青森方面'}</span>`];
      if (freeze) chips.push('<span class="chip cold">凍結注意</span>');
      if ((L.snowfall_val || 0) > 0) chips.push('<span class="chip warn">降雪中</span>');
      return `
        <article class="card station-card"${cold ? ` data-cold="${cold.tone}" style="--cold-bg:${cold.bg}"` : ''}>
          <div class="st-head">
            <div>
              <div class="st-name">${esc(s.name)}</div>
              <div class="st-area">${esc(s.observer || '')}${fields.length === 1 ? '・気温のみ' : ''}</div>
            </div>
            <div>${chips.join(' ')}</div>
          </div>
          ${t == null
            ? '<div class="st-temp na">気温 —</div>'
            : `<div class="st-temp${freeze ? ' freeze' : ''}">${t.toFixed(1)}<span class="unit">℃</span></div>`}
          ${rows.length ? `<dl class="metrics">${rows.map(([k, v, hot]) => `<div><dt>${k}</dt><dd class="${hot ? 'hot' : ''}">${esc(v)}</dd></div>`).join('')}</dl>` : ''}
          ${chartsHtml(s)}
          <div class="st-foot">
            <span>観測 ${esc(L.time || '—')}${obsMin != null ? `（${agoText(obsMin)}）` : ''}</span>
            <a href="${esc(s.url)}" target="_blank" rel="noopener">元データ</a>
          </div>
        </article>`;
    }).join('');
  }

  function renderErrors() {
    const errs = data.errors || [];
    const el = $('fetchErrors');
    el.hidden = !errs.length;
    el.textContent = errs.length
      ? `取得時に ${errs.length} 件のエラー：` + errs.map((e) => `${e.section}（${e.message}）`).join('／')
      : '';
  }

  // ---------- 24時間グラフ（気温・積雪深を別々の小さな折れ線で表示） ----------
  const VB_W = 100, VB_H = 40, PAD_Y = 3;

  function chartsHtml(s) {
    const fields = s.fields || [];
    const hist = (s.history || []).slice().reverse();   // 古い順
    const pts = (key) => hist.map((r) => ({ t: (r.time || '').slice(-5), v: r[key + '_val'] ?? null }));
    const out = [];
    if (fields.includes('temp')) out.push(sparkHtml(pts('temp'), { key: 'temp', label: '気温', unit: '℃', digits: 1, zeroLine: true }));
    if (fields.includes('snow_depth')) out.push(sparkHtml(pts('snow_depth'), { key: 'snow', label: '積雪深', unit: 'cm', digits: 0, baseZero: true, area: true }));
    return out.length ? `<div class="sparks">${out.join('')}</div>` : '';
  }

  function sparkHtml(points, o) {
    const vals = points.map((p) => p.v).filter((v) => v != null);
    const head = (extra) => `
      <div class="spark-head">
        <span class="spark-title"><i class="swatch ${o.key}" aria-hidden="true"></i>${o.label}<small>24h</small></span>
        <span class="spark-range">${extra}</span>
      </div>`;
    if (vals.length < 2) return `<div class="spark">${head('')}<div class="spark-empty">データなし</div></div>`;
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    let lo, hi;
    if (o.baseZero) {
      lo = 0;
      hi = Math.max(max * 1.15, 5);
    } else {
      const pad = Math.max((max - min) * 0.15, 0.5);
      lo = min - pad;
      hi = max + pad;
    }
    const n = points.length;
    const x = (i) => (n === 1 ? VB_W / 2 : (i / (n - 1)) * VB_W);
    const y = (v) => VB_H - PAD_Y - ((v - lo) / (hi - lo)) * (VB_H - PAD_Y * 2);
    const segs = [];
    let cur = [];
    points.forEach((p, i) => {
      if (p.v == null) { if (cur.length) segs.push(cur); cur = []; return; }
      cur.push([x(i), y(p.v)]);
    });
    if (cur.length) segs.push(cur);
    const line = segs.map((sg) => 'M' + sg.map(([a, b]) => `${a.toFixed(2)},${b.toFixed(2)}`).join('L')).join('');
    const area = o.area
      ? segs.filter((sg) => sg.length > 1).map((sg) => `M${sg[0][0].toFixed(2)},${VB_H}`
        + sg.map(([a, b]) => `L${a.toFixed(2)},${b.toFixed(2)}`).join('') + `L${sg[sg.length - 1][0].toFixed(2)},${VB_H}Z`).join('')
      : '';
    const zero = o.zeroLine && lo < 0 && hi > 0
      ? `<line class="zero" x1="0" x2="${VB_W}" y1="${y(0).toFixed(2)}" y2="${y(0).toFixed(2)}" vector-effect="non-scaling-stroke"/>`
      : '';
    const f = (v) => `${Number(v).toFixed(o.digits)}${o.unit}`;
    const range = o.baseZero ? (max === min ? `変化なし ${f(max)}` : `最大 ${f(max)}`) : `最低 ${f(min)} / 最高 ${f(max)}`;
    const hover = points.map((p, i) => [p.t, p.v, +(x(i)).toFixed(2), p.v == null ? null : +((y(p.v) / VB_H) * 100).toFixed(2)]);
    const desc = `${o.label}の24時間推移。${points[0].t}から${points[n - 1].t}。${range}`;
    return `
      <div class="spark">
        ${head(range)}
        <div class="spark-plot ${o.key}" data-unit="${o.unit}" data-digits="${o.digits}" data-pts='${esc(JSON.stringify(hover))}' role="img" aria-label="${esc(desc)}">
          <svg viewBox="0 0 ${VB_W} ${VB_H}" preserveAspectRatio="none" aria-hidden="true">
            ${zero}
            ${area ? `<path class="area" d="${area}"/>` : ''}
            <path class="line" d="${line}" vector-effect="non-scaling-stroke"/>
          </svg>
          <span class="spark-cross" hidden></span>
          <span class="spark-dot" hidden></span>
          <span class="spark-tip" hidden></span>
        </div>
        <div class="spark-axis"><span>${esc(points[0].t)}</span>${zero ? '<span>点線＝0℃</span>' : ''}<span>${esc(points[n - 1].t)}</span></div>
      </div>`;
  }

  function sparkPointer(e) {
    const plot = e.target.closest('.spark-plot');
    if (!plot) return;
    const pts = JSON.parse(plot.dataset.pts);
    const r = plot.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * 100;
    let best = null;
    pts.forEach((p) => { if (p[1] != null && (best == null || Math.abs(p[2] - px) < Math.abs(best[2] - px))) best = p; });
    if (!best) return;
    const [t, v, bx, by] = best;
    const cross = plot.querySelector('.spark-cross');
    const dot = plot.querySelector('.spark-dot');
    const tip = plot.querySelector('.spark-tip');
    cross.style.left = dot.style.left = `${bx}%`;
    dot.style.top = `${by}%`;
    tip.textContent = `${t}  ${Number(v).toFixed(Number(plot.dataset.digits))}${plot.dataset.unit}`;
    tip.style.left = `${Math.min(Math.max(bx, 18), 82)}%`;
    cross.hidden = dot.hidden = tip.hidden = false;
  }
  $('stationGrid').addEventListener('pointermove', sparkPointer);
  $('stationGrid').addEventListener('pointerdown', sparkPointer);
  $('stationGrid').addEventListener('pointerout', (e) => {
    const plot = e.target.closest('.spark-plot');
    if (plot && (!e.relatedTarget || !plot.contains(e.relatedTarget))) {
      plot.querySelectorAll('.spark-cross,.spark-dot,.spark-tip').forEach((el) => { el.hidden = true; });
    }
  });

  // ---------- 拡大ビューア（ドラッグ移動・最小化・閉じる） ----------
  const viewer = $('viewer');

  function openViewer(c) {
    $('viewerTitle').textContent = `${c.name}（ライブカメラ）`;
    $('viewerBody').innerHTML = `
      <img src="${esc(withBust(c.image_url, Date.now()))}" alt="${esc(c.name)} のライブカメラ画像">
      <div class="meta">
        <span>${esc(c.road || '')}</span>
        <span>${esc(c.captured_text ? c.captured_text + ' 撮影（取得時点）' : '撮影時刻不明')}</span>
        <a href="${esc(c.page_url)}" target="_blank" rel="noopener">公式ページで見る</a>
      </div>`;
    attachImageError($('viewerBody'));
    viewer.classList.remove('minimized');
    viewer.querySelector('[data-act="min"]').textContent = '–';
    viewer.hidden = false;
  }

  document.querySelector('.cities').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-cam]');
    if (!btn || !data) return;
    const cam = (data.cameras || []).find((c) => c.id === btn.dataset.cam);
    if (cam) openViewer(cam);
  });

  viewer.querySelector('.win-btns').addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'close') viewer.hidden = true;
    if (act === 'min') {
      viewer.classList.toggle('minimized');
      e.target.textContent = viewer.classList.contains('minimized') ? '□' : '–';
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !viewer.hidden) viewer.hidden = true;
  });

  (function enableDrag() {
    const bar = $('viewerBar');
    let sx = 0, sy = 0, ox = 0, oy = 0, dragging = false;
    bar.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.win-btns')) return;
      const r = viewer.getBoundingClientRect();
      viewer.classList.add('moved');
      viewer.style.left = `${r.left}px`;
      viewer.style.top = `${r.top}px`;
      sx = e.clientX; sy = e.clientY; ox = r.left; oy = r.top;
      dragging = true;
      bar.setPointerCapture(e.pointerId);
    });
    bar.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const w = viewer.offsetWidth;
      viewer.style.left = `${Math.min(Math.max(ox + e.clientX - sx, 40 - w), window.innerWidth - 40)}px`;
      viewer.style.top = `${Math.min(Math.max(oy + e.clientY - sy, 0), window.innerHeight - 40)}px`;
    });
    const end = () => { dragging = false; };
    bar.addEventListener('pointerup', end);
    bar.addEventListener('pointercancel', end);
  })();

  // ---------- 起動 ----------
  $('appVersion').textContent = APP_VERSION;
  $('footVersion').textContent = APP_VERSION;
  $('reloadBtn').addEventListener('click', () => load(true));
  setInterval(() => load(false), AUTO_REFRESH_MS);
  setInterval(updateAgo, 60 * 1000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && data && minutesSince(data.updated_at) > 3) load(false);
  });
  load(false);
})();
