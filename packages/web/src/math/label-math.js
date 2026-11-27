// 画布标签里的公式：笔记正文用 HTML + KaTeX 排版，但节点名是画布纹理，塞不进 DOM，
// 所以这里把「含 $...$ 的标签」先用 KaTeX 排好版，再让 html2canvas 拍成一张透明位图，
// 交给 Pixi 当纹理贴到节点上。普通文本不走这条路，避免多余开销。
import katex from 'katex';

const FONT =
  '"Segoe UI Variable Text","Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",system-ui,sans-serif';
const STROKE = '#030812';

/** 标签再长也不值得为它排公式，超长直接按纯文本处理。 */
const MAX_LABEL_LEN = 200;
/** 位图宽度上限，超过说明这条名字已经不适合画在节点旁边了。 */
const MAX_CANVAS_W = 4096;

/** key -> canvas；value 为 null 表示渲染失败过，别再反复重试。 */
const cache = new Map();
const pending = new Set();
let html2canvasReady = null;

function loadHtml2Canvas() {
  if (!html2canvasReady) {
    html2canvasReady = import('html2canvas').then((mod) => mod.default || mod);
  }
  return html2canvasReady;
}

function waitFonts() {
  if (!document.fonts || !document.fonts.ready) return Promise.resolve();
  return document.fonts.ready.catch(() => undefined);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"]/g, (ch) => (
    ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : '&quot;'
  ));
}

/** 这条标签里有没有 `$...$` 公式。 */
export function hasMathLabel(text) {
  const source = String(text == null ? '' : text);
  if (!source || source.length > MAX_LABEL_LEN) return false;
  return /\$[^$\n]+\$/.test(source);
}

/** 去掉公式定界符但保留原文：`$a_{ij}$` → `a_{ij}`，给还没拍好位图时占位用。 */
export function stripMathDelimiters(text) {
  return String(text == null ? '' : text).replace(/\$([^$\n]+)\$/g, '$1');
}

/** 缓存 key 里的颜色统一成 `#rrggbb`：调用方可能传数字 tint，也可能传 CSS 字符串。 */
export function tintColor(tint) {
  if (typeof tint === 'number') return `#${(tint >>> 0).toString(16).padStart(6, '0')}`;
  return String(tint || '#ffffff');
}

export function mathLabelKey(text, size, weight, color) {
  return `${Math.round(size * 2) / 2}|${weight}|${tintColor(color)}|${text}`;
}

/** 已渲染好的位图；没有就返回 null，调用方先用占位文本顶上。 */
export function mathLabelOf(text, size, weight, color) {
  return cache.get(mathLabelKey(text, size, weight, color)) || null;
}

function renderFormula(tex, source) {
  try {
    const html = katex.renderToString(tex, {
      displayMode: false,
      throwOnError: true,
      strict: false,
      trust: false,
      output: 'html'
    });
    return `<span class="rt-math">${html}</span>`;
  } catch {
    // 公式写错时安静地退回原文，不要在一屏标签里留下显眼的报错块。
    return `<span class="rt-math">${escapeHtml(source)}</span>`;
  }
}

/** 把整条文本拆成「普通文字 + 公式」的 HTML。 */
function buildHtml(text) {
  let html = '';
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf('$', i);
    if (open < 0) {
      html += escapeHtml(text.slice(i));
      break;
    }
    html += escapeHtml(text.slice(i, open));
    const close = text.indexOf('$', open + 1);
    if (close < 0) {
      html += escapeHtml(text.slice(open));
      break;
    }
    html += renderFormula(text.slice(open + 1, close), text.slice(open, close + 1));
    i = close + 1;
  }
  return html;
}

/**
 * 渲染一条公式标签。返回 canvas（尺寸是设备像素，附带 __cssWidth/__cssHeight 两个显示尺寸），
 * 失败返回 null。同一组参数只会真正渲染一次。
 */
export async function renderLabelCanvas(text, opts) {
  const source = String(text == null ? '' : text);
  if (!hasMathLabel(source)) return null;
  const { size = 12, weight = '400', color = '#ffffff' } = opts || {};
  const key = mathLabelKey(source, size, weight, color);
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  // 同一帧里反复调用时只排一次队。
  if (pending.has(key)) return null;
  pending.add(key);

  let host = null;
  try {
    const html2canvas = await loadHtml2Canvas();
    await waitFonts();
    const dpr = Math.max(2, Math.ceil(window.devicePixelRatio || 1));

    host = document.createElement('div');
    host.className = 'starmap-math-label';
    host.style.cssText = [
      'position:fixed',
      'left:-20000px',
      'top:0',
      'display:inline-block',
      'white-space:nowrap',
      'pointer-events:none',
      'line-height:1.28',
      `font-family:${FONT}`,
      `font-size:${size}px`,
      `font-weight:${weight}`,
      `color:${color}`,
      // 和 Pixi 文字的深色描边保持同样的观感。
      `text-shadow:0 0 3px ${STROKE},0 0 2px ${STROKE},0 0 1px ${STROKE}`
    ].join(';');
    host.innerHTML = buildHtml(source);
    document.body.appendChild(host);

    // 等一帧，让 KaTeX 的体积与行高在真实布局里落定。
    await new Promise((resolve) => requestAnimationFrame(() => resolve()));

    const width = Math.ceil(host.offsetWidth);
    const height = Math.ceil(host.offsetHeight);
    if (!width || !height || width > MAX_CANVAS_W) {
      cache.set(key, null);
      return null;
    }

    const canvas = await html2canvas(host, {
      backgroundColor: null,
      scale: dpr,
      logging: false,
      width,
      height
    });
    canvas.__cssWidth = width;
    canvas.__cssHeight = height;
    cache.set(key, canvas);
    return canvas;
  } catch (err) {
    // 拍图失败就退回纯文本标签，不影响节点本身。
    console.warn('[label-math] 公式标签渲染失败，回退纯文本', err);
    cache.set(key, null);
    return null;
  } finally {
    if (host && host.parentNode) host.parentNode.removeChild(host);
    pending.delete(key);
  }
}
