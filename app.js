/* CSSモザイクメーカー
 * モザイクの見た目は CSS(backdrop-filter) だけで作る。
 * このファイルの役割:
 *   1. 画像の読み込み(ドロップ / 選択 / 貼り付け)
 *   2. マウスで選んだ矩形を .mosaic > p のHTMLにして、左のHTMLエディタに追記する
 *   3. HTMLエディタ / CSSエディタの内容を、そのまま画面に反映する
 *   4. PNGで保存(CSSの見た目は画像にできないので canvas で再現する)
 */
(() => {
  const $ = (id) => document.getElementById(id);
  const stage = $('stage'), viewport = $('viewport'), base = $('base'), layer = $('layer'), selbox = $('selbox');
  const note = $('note'), sizeEl = $('size'), sizeOut = $('sizeOut');
  const btn = { open: $('open'), undo: $('undo'), save: $('save') };
  const fileEl = $('file');
  const liveCss = $('live-css'), cssEditor = $('cssEditor'), htmlEditor = $('htmlEditor');
  const MAX_TILES = 1200;   // backdrop-filter は1枚ずつ重いので、1範囲あたりの上限

  // HTMLエディタの初期状態。この下に書いたHTMLが写真の上に重なる
  const EMPTY_HTML = `<!--
  【このHTML欄の使い方】
  ・写真の上をマウスでドラッグして囲むと、モザイク用のHTMLが
    この下に app.js が自動で追加します。
  ・ここに書いたものは、真ん中の写真の上に重ねて表示されます。
  ・数字を書き換えると、すぐ写真に反映されます。

  【style="…" の中の数字の意味】（単位は px）
    --x : 写真の左端から、モザイクの左端までの距離
    --y : 写真の上端から、モザイクの上端までの距離
    --w : モザイクをかける範囲の幅
    --h : モザイクをかける範囲の高さ
    --b : モザイク1マスの大きさ（正方形の1辺の長さ）
          大きくすると粗いモザイク、
          小さくすると細かいモザイク

  【<p></p> について】
    <p></p> 1つが、モザイクの1マスです。
-->
`;

  let natural = null;       // {w, h} 元画像のサイズ
  let scale = 1;            // 表示倍率(表示px / 元画像px)。写真を読み込んだ時点で決める
  let baseName = 'image';
  let objectUrl = null;
  let history = [];         // 元に戻す用: 変更前のHTMLの控え
  let drag = null;

  const setNote = (t = '') => { note.textContent = t; };

  function syncButtons() {
    btn.undo.disabled = history.length === 0;
    btn.save.disabled = !natural;
  }

  /* ---------- エディタ(左: HTML / 右: CSS) ---------- */
  const DEFAULT_CSS = liveCss.textContent.replace(/^\n/, '').replace(/\s+$/, '') + '\n';
  cssEditor.value = DEFAULT_CSS;          // ← <style> の中身をそのまま表示
  // コメント部分を <span class="cm"> で囲んで、後ろの色付き表示(.hl)に入れる
  const COMMENT = { css: /\/\*[\s\S]*?(?:\*\/|$)/g, html: /<!--[\s\S]*?(?:-->|$)/g };
  const escape = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const syncScroll = (ed, hl) => { hl.style.transform = `translate(${-ed.scrollLeft}px, ${-ed.scrollTop}px)`; };
  function highlight(ed, hl, re) {
    let out = '', last = 0;
    for (const m of ed.value.matchAll(re)) {
      out += escape(ed.value.slice(last, m.index)) + '<span class="cm">' + escape(m[0]) + '</span>';
      last = m.index + m[0].length;
    }
    hl.innerHTML = out + escape(ed.value.slice(last)) + '\n';
    syncScroll(ed, hl);
  }
  const cssHl = $('cssHl'), htmlHl = $('htmlHl');
  cssEditor.addEventListener('scroll', () => syncScroll(cssEditor, cssHl));
  htmlEditor.addEventListener('scroll', () => syncScroll(htmlEditor, htmlHl));

  const applyCss = () => { liveCss.textContent = '\n' + cssEditor.value + '\n'; highlight(cssEditor, cssHl, COMMENT.css); };
  const applyHtml = () => { layer.innerHTML = htmlEditor.value; highlight(htmlEditor, htmlHl, COMMENT.html); syncButtons(); };

  // HTMLを書き換える(元に戻せるよう、変更前を控えておく)
  function setHtml(text) {
    if (text === htmlEditor.value) return;
    history.push(htmlEditor.value);
    htmlEditor.value = text;
    applyHtml();
  }

  for (const [ed, apply] of [[cssEditor, applyCss], [htmlEditor, applyHtml]]) {
    ed.addEventListener('input', apply);
    ed.addEventListener('keydown', (e) => {      // Tabキーで字下げ
      if (e.key !== 'Tab') return;
      e.preventDefault();
      ed.setRangeText('  ', ed.selectionStart, ed.selectionEnd, 'end');
      apply();
    });
  }
  // 手で編集し始めた時点の内容を、元に戻す用に控える
  htmlEditor.addEventListener('focus', () => { htmlEditor.dataset.before = htmlEditor.value; });
  htmlEditor.addEventListener('blur', () => {
    const before = htmlEditor.dataset.before;
    if (before !== undefined && before !== htmlEditor.value) { history.push(before); syncButtons(); }
    delete htmlEditor.dataset.before;
  });
  $('cssReset').addEventListener('click', () => { cssEditor.value = DEFAULT_CSS; applyCss(); });

  document.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', async () => {
    const ed = b.dataset.copy === 'css' ? cssEditor : htmlEditor;
    const label = b.getAttribute('aria-label');
    try {
      await navigator.clipboard.writeText(ed.value);
      b.classList.add('is-done');               // 数秒だけチェックマークに変える
      b.title = 'コピーしました';
      setTimeout(() => { b.classList.remove('is-done'); b.title = label; }, 1500);
    } catch {
      ed.focus(); ed.select();
      setNote('自動でコピーできませんでした。選択された状態なので、Ctrl/⌘+C でコピーしてください。');
    }
  }));

  // 選択範囲1つぶんのHTML。<p> はマス1行ぶんを1行に並べる
  function mosaicHtml({ x, y, w, h, b }) {
    const cols = Math.ceil(w / b), rows = Math.ceil(h / b);
    const row = '  ' + '<p></p>'.repeat(cols);
    return `<div class="mosaic" style="--x:${x}; --y:${y}; --w:${w}; --h:${h}; --b:${b}">\n` +
           Array(rows).fill(row).join('\n') + '\n</div>\n';
  }

  /* ---------- 表示 ---------- */
  function layout() {
    if (!natural) return;
    const availW = stage.clientWidth - 24, availH = stage.clientHeight - 24;
    scale = Math.min(1, availW / natural.w, availH / natural.h);
    viewport.style.setProperty('--vw', Math.round(natural.w * scale));
    viewport.style.setProperty('--vh', Math.round(natural.h * scale));
  }
  // HTMLの座標は表示pxで書かれているため、モザイクを置いた後は表示倍率を変えない
  new ResizeObserver(() => { if (htmlEditor.value === EMPTY_HTML) layout(); }).observe(stage);

  /* ---------- 読み込み ---------- */
  function load(file) {
    if (!file || !file.type.startsWith('image/')) { setNote('画像ファイルを選んでください。'); return; }
    const url = URL.createObjectURL(file);
    const probe = new Image();
    probe.onload = () => {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl = url;
      natural = { w: probe.naturalWidth, h: probe.naturalHeight };
      baseName = (file.name || 'image').replace(/\.[^.]+$/, '') || 'image';
      base.src = url;
      history = [];
      htmlEditor.value = EMPTY_HTML;
      applyHtml();
      layout();
      // 粗さ(= --b)の初期値。画面に表示された写真の大きさに合わせる
      sizeEl.value = Math.min(64, Math.max(4, 2 * Math.round(Math.max(natural.w, natural.h) * scale / 120)));
      sizeEl.dispatchEvent(new Event('input'));
      setNote(`${natural.w} × ${natural.h}px（表示 ${Math.round(scale * 100)}%）　ドラッグして範囲を囲むと、離した時点でモザイクがかかります。`);
    };
    probe.onerror = () => { URL.revokeObjectURL(url); setNote('この画像は読み込めませんでした。'); };
    probe.src = url;
  }

  for (const t of ['dragenter', 'dragover']) stage.addEventListener(t, (e) => { e.preventDefault(); stage.classList.add('is-over'); });
  for (const t of ['dragleave', 'drop']) stage.addEventListener(t, (e) => { e.preventDefault(); stage.classList.remove('is-over'); });
  stage.addEventListener('drop', (e) => load(e.dataTransfer.files[0]));
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => e.preventDefault());
  btn.open.addEventListener('click', () => fileEl.click());
  fileEl.addEventListener('change', () => { load(fileEl.files[0]); fileEl.value = ''; });
  const isEditor = (el) => el === cssEditor || el === htmlEditor;
  window.addEventListener('paste', (e) => {
    if (isEditor(e.target)) return;
    // エクスプローラーでコピーした画像ファイルも、画面のコピー(スクリーンショット)も受け付ける
    const files = [...(e.clipboardData?.files ?? [])];
    for (const it of e.clipboardData?.items ?? []) if (it.kind === 'file') files.push(it.getAsFile());
    const f = files.find((f) => f && f.type.startsWith('image/'));
    if (f) { e.preventDefault(); load(f); }
    else setNote('貼り付けたものに画像が見つかりませんでした。写真をコピーしてから、もう一度 Ctrl/⌘+V を押してください。');
  });

  /* ---------- 矩形選択 ---------- */
  const pos = (e) => {
    const r = viewport.getBoundingClientRect();
    return [
      Math.min(r.width,  Math.max(0, e.clientX - r.left)),
      Math.min(r.height, Math.max(0, e.clientY - r.top)),
    ];
  };
  function drawSel() {
    const x = Math.min(drag.x0, drag.x1), y = Math.min(drag.y0, drag.y1);
    selbox.style.cssText = `--x:${x};--y:${y};--w:${Math.abs(drag.x1 - drag.x0)};--h:${Math.abs(drag.y1 - drag.y0)}`;
    selbox.classList.add('is-active');
  }
  viewport.addEventListener('pointerdown', (e) => {
    if (!natural || e.button > 0) return;
    viewport.setPointerCapture(e.pointerId);
    const [x, y] = pos(e);
    drag = { x0: x, y0: y, x1: x, y1: y };
    drawSel();
  });
  viewport.addEventListener('pointermove', (e) => {
    if (!drag) return;
    [drag.x1, drag.y1] = pos(e);
    drawSel();
  });
  viewport.addEventListener('pointerup', (e) => {
    if (!drag) return;
    [drag.x1, drag.y1] = pos(e);
    const d = drag; drag = null;
    selbox.classList.remove('is-active');
    const x = Math.round(Math.min(d.x0, d.x1)), y = Math.round(Math.min(d.y0, d.y1));
    const w = Math.round(Math.max(d.x0, d.x1)) - x, h = Math.round(Math.max(d.y0, d.y1)) - y;
    if (w < 4 || h < 4) return;
    // マスの大きさ(--b)は粗さスライダーの値そのまま。マスが多すぎる場合は大きくする
    let b = +sizeEl.value;
    const need = Math.ceil(Math.sqrt((w * h) / MAX_TILES));
    if (b < need) { b = need; setNote('範囲が広いため、動作を軽くするためにマスを大きくしました。'); }
    else setNote('');
    let text = htmlEditor.value;
    if (text && !text.endsWith('\n')) text += '\n';
    setHtml(text + mosaicHtml({ x, y, w, h, b }));
    htmlEditor.scrollTop = htmlEditor.scrollHeight;
  });
  viewport.addEventListener('pointercancel', () => { drag = null; selbox.classList.remove('is-active'); });

  /* ---------- 元に戻す ---------- */
  sizeEl.addEventListener('input', () => { sizeOut.textContent = `${sizeEl.value}px`; });
  const undo = () => {
    if (!history.length) return;
    htmlEditor.value = history.pop();
    applyHtml();
  };
  btn.undo.addEventListener('click', undo);
  window.addEventListener('keydown', (e) => {
    if (isEditor(e.target)) return;   // エディタ内の Ctrl+Z は文字入力の取り消し
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); }
  });

  /* ---------- PNGで保存 ----------
   * CSSの結果は画像として取り出せないため、画面上で backdrop-filter が
   * かかっている要素(=マス)の位置を読み取り、その範囲を平均色で塗る。
   * HTML/CSSで変えたマスの位置・大きさは反映されるが、ぼかしの強さなどは反映されない。 */
  btn.save.addEventListener('click', () => {
    const cv = document.createElement('canvas');
    cv.width = natural.w; cv.height = natural.h;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(base, 0, 0, natural.w, natural.h);
    const vr = viewport.getBoundingClientRect();
    const sx = natural.w / vr.width, sy = natural.h / vr.height;
    let n = 0;
    for (const el of layer.querySelectorAll('*')) {
      const bf = getComputedStyle(el).backdropFilter;
      if (!bf || bf === 'none') continue;
      const r = el.getBoundingClientRect();
      const x0 = Math.max(0, Math.round((r.left - vr.left) * sx)), x1 = Math.min(natural.w, Math.round((r.right - vr.left) * sx));
      const y0 = Math.max(0, Math.round((r.top - vr.top) * sy)),  y1 = Math.min(natural.h, Math.round((r.bottom - vr.top) * sy));
      if (x1 <= x0 || y1 <= y0) continue;
      const { data } = ctx.getImageData(x0, y0, x1 - x0, y1 - y0);   // 重なりがあっても直前の見た目を使う
      let rr = 0, g = 0, bl = 0;
      for (let k = 0; k < data.length; k += 4) { rr += data[k]; g += data[k + 1]; bl += data[k + 2]; }
      const px = data.length / 4;
      ctx.fillStyle = `rgb(${Math.round(rr / px)},${Math.round(g / px)},${Math.round(bl / px)})`;
      ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
      n++;
    }
    cv.toBlob((blob) => {
      if (!blob) { setNote('画像の保存に失敗しました。'); return; }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${baseName}-mosaic.png`;
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      setNote(`PNGをこのパソコンに保存しました（モザイク ${n} マス）。ふだんは「ダウンロード」フォルダに入ります。`);
    }, 'image/png');
  });

  sizeEl.dispatchEvent(new Event('input'));
  htmlEditor.value = EMPTY_HTML;
  applyHtml();
  applyCss();
})();
