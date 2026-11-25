// 大纲里的轻量富文本：`反引号` 行内代码、$...$ 与 $$...$$ 行内公式。
// 只在非编辑态渲染；用户点进条目时由调用方切回纯文本，避免把 KaTeX 的复杂
// DOM 塞进 contenteditable 后光标、选区和输入行为出问题。
import katex from 'katex';
import 'katex/dist/katex.min.css';

const MAX_LEN = 4000;
const MAX_LATEX = 400;
const RICH_MARKUP = /[$`]/;
const MONEY_SAFE = /[\s$]/;

export function hasRichText(text) {
  return RICH_MARKUP.test(String(text == null ? '' : text));
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// 找到与起始反引号配对的闭合反引号；允许用 \` 转义。
function findCodeEnd(text, start) {
  for (let i = start + 1; i < text.length; i += 1) {
    if (text[i] === '\\') {
      i += 1;
      continue;
    }
    if (text[i] === '`') return i;
  }
  return -1;
}

// 找到公式的结束位置。行内 $...$ 要求收尾 $ 前面不是空白（避免把 “$5 和 $6” 当公式），
// 块级 $$...$$ 直接找成对的 $$。
function findMathEnd(text, start, display) {
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (display) {
      if (ch === '$' && text[i + 1] === '$') return i;
      continue;
    }
    if (ch === '$' && i > start && !MONEY_SAFE.test(text[i - 1])) return i;
  }
  return -1;
}

function renderMath(latex, source) {
  try {
    const html = katex.renderToString(latex, {
      displayMode: false,
      throwOnError: true,
      strict: false,
      trust: false,
      output: 'htmlAndMathml'
    });
    return `<span class="rt-math" data-tex="${escapeHtml(latex)}">${html}</span>`;
  } catch (err) {
    // 公式写错时安静地退回原文，不要在大纲里留下显眼的报错块。
    const message = err && err.message ? err.message : '公式无法解析';
    return `<span class="rt-math rt-math-error" title="${escapeHtml(message)}">${escapeHtml(source)}</span>`;
  }
}

/** 把笔记条目里的富文本渲染成 HTML；普通文本按原样转义。 */
export function renderRichText(text) {
  const source = String(text == null ? '' : text).slice(0, MAX_LEN);
  if (!hasRichText(source)) return escapeHtml(source);

  let html = '';
  let plain = '';
  const flushPlain = () => {
    if (!plain) return;
    html += escapeHtml(plain);
    plain = '';
  };

  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '\\' && i + 1 < source.length) {
      const next = source[i + 1];
      if (next === '$' || next === '`' || next === '\\') {
        plain += next;
        i += 2;
        continue;
      }
      plain += ch;
      i += 1;
      continue;
    }
    if (ch === '`') {
      const end = findCodeEnd(source, i);
      if (end > i + 1) {
        flushPlain();
        html += `<code class="rt-code">${escapeHtml(source.slice(i + 1, end))}</code>`;
        i = end + 1;
        continue;
      }
      plain += ch;
      i += 1;
      continue;
    }
    if (ch === '$') {
      const display = source[i + 1] === '$';
      const bodyStart = i + (display ? 2 : 1);
      const body = source.slice(bodyStart, bodyStart + 1);
      if (!display && (bodyStart >= source.length || MONEY_SAFE.test(body))) {
        // 单个 $ 后面紧跟空白或另一个 $：不是行内公式的写法，按普通字符处理。
        plain += ch;
        i += 1;
        continue;
      }
      const end = findMathEnd(source, bodyStart, display);
      if (end > bodyStart && end - bodyStart <= MAX_LATEX) {
        const latex = source.slice(bodyStart, end);
        if (latex.trim()) {
          flushPlain();
          html += renderMath(latex, source.slice(i, end + (display ? 2 : 1)));
          i = end + (display ? 2 : 1);
          continue;
        }
      }
      plain += ch;
      i += 1;
      continue;
    }
    plain += ch;
    i += 1;
  }
  flushPlain();
  return html;
}

/**
 * 把光标放到视口坐标对应的位置；渲染态刚切回纯文本时用它把光标放回点击处。
 * 失败时退化为内容末尾，保证用户至少能接着输入。
 */
export function placeCaretFromPoint(textEl, x, y) {
  if (!textEl) return;
  let range = null;
  try {
    if (document.caretRangeFromPoint) range = document.caretRangeFromPoint(x, y);
  } catch (err) {
    range = null;
  }
  if (!range && document.caretPositionFromPoint) {
    try {
      const pos = document.caretPositionFromPoint(x, y);
      if (pos && pos.offsetNode) {
        range = document.createRange();
        range.setStart(pos.offsetNode, pos.offset);
        range.collapse(true);
      }
    } catch (err) {
      range = null;
    }
  }
  const sel = window.getSelection();
  if (!sel) return;
  if (!range || !textEl.contains(range.startContainer)) {
    range = document.createRange();
    range.selectNodeContents(textEl);
    range.collapse(false);
  }
  sel.removeAllRanges();
  sel.addRange(range);
}
