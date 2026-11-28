// 全项目大纲：把所有课程的笔记树放进一份可滚动的大文档。
// 左侧小圆点可拖动条目；拖到条目之间是移动，拖到条目中间是合并为子级，
// 拖到某门课程标题/底部投放区是归入该课程。
import {
  addCategory,
  appendRootBlock,
  countNote,
  findBlockOwner,
  indentBlock,
  isBlockDescendant,
  mergeBlockBackward,
  moveNoteBlock,
  nameTaken,
  outdentBlock,
  pasteIntoNote,
  removeBlock,
  removeCategory,
  renameCategory,
  splitBlock,
  toggleBlock
} from '@starmap/core';
import { el, esc } from '../lib/dom.js';
import { ui } from '../state.js';
import { data, index, reindex, saveNow, scheduleSave } from '../store.js';
import { toast } from './feedback.js';
import { getEntity, getOutline, pathOf, refreshOutline, topicEdgesFor, topicKey } from '../outline.js';
import { rebuildFocus } from '../focus.js';
import { toggleMastery, blockMasteryRatio, isLeafBlock } from '../mastery.js';
import { enterLocal } from '../navigation.js';
import { isNodeCollapsed, setAllCollapsed, setBlockCollapsed, setNodeCollapsed } from './fold-prefs.js';
import { hasRichText, placeCaretFromPoint, renderRichText } from '../math/rich-text.js';
import { refreshCategoryDatalist } from './datalist.js';
import { askConfirm, isConfirmOpen } from './confirm.js';
import * as sfx from '../audio/sfx.js';
import { renderRelations, wireRelEditor } from './relation-editor.js';
import { saveNodeData, deleteSelected } from '../actions.js';
import { selectNode } from './dock.js';

const NOTE_LIMIT = 2000;
// 分类下拉里的特殊项：选中它就打开分类管理，不再单独放「管理」按钮。
const MANAGE_TAG = '＋ 管理分类…';
let isOpen = false;
let dragState = null;
let dropTarget = null;
// 按住的位置是否落在正文里：落在正文里是「选字」，不该拖整行。
let pressOnText = false;

function categoryName(id) {
  return (data.categories || []).find((c) => c.id === id)?.name || '未分类';
}

function blockRow(block, nodeId, parentId, index, depth) {
  const kids = block.children || [];
  const hasKids = kids.length > 0;
  const children = hasKids
    ? `<div class="doc-children"${block.collapsed ? ' hidden' : ''}>${kids
        .map((child, i) => blockRow(child, nodeId, block.id, i, depth + 1))
        .join('')}</div>`
    : '';
  // 根条目是章节，掌握状态按下属知识点比例计算；只有最深层的叶子条目可以单独打勾。
  const leaf = depth > 0 && isLeafBlock(block);
  const mastered = leaf && !!(data.mastery && data.mastery[block.id]);
  const masteryButton = depth > 0
    ? (leaf
        ? `<button class="doc-mastery${mastered ? ' on' : ''}" type="button" data-mastery="${esc(block.id)}"
        aria-pressed="${mastered}" aria-label="${mastered ? '取消掌握' : '标记为已掌握'}"
        title="${mastered ? '取消掌握' : '标记为已掌握'}"><span class="doc-mastery-box" aria-hidden="true">${mastered ? '✓' : ''}</span></button>`
        : `<span class="doc-mastery-ratio" data-ratio="${esc(block.id)}" title="这一条包含子条目，掌握度按子级汇总">${Math.round(blockMasteryRatio(block) * 100)}%</span>`)
    : '';
  return `
    <div class="doc-row${depth === 0 ? ' is-root' : ''}" data-nid="${esc(block.id)}"
      data-node="${esc(nodeId)}" data-parent="${esc(parentId || '')}" data-index="${index}"
      data-depth="${depth}" style="--depth:${depth}">
      <button class="doc-handle" type="button" aria-label="拖动条目"></button>
      ${hasKids
        ? `<button class="doc-fold" type="button" data-fold="${esc(block.id)}" aria-label="${block.collapsed ? '展开' : '折叠'}">${block.collapsed ? '▸' : '▾'}</button>`
        : '<span class="doc-fold is-leaf"></span>'}
      <div class="doc-text${hasRichText(block.text) ? ' is-rich' : ''}" contenteditable="true" spellcheck="false" role="textbox"
        aria-label="大纲条目"${hasRichText(block.text) ? ' data-rich="1"' : ''}>${hasRichText(block.text) ? renderRichText(block.text) : esc(block.text)}</div>
      ${masteryButton}
      <button class="doc-rel" type="button" data-topic-rel="${esc(block.id)}" title="跨层级关系" aria-label="跨层级关系">⌁</button>
    </div>${children}`;
}

function nodeSection(node) {
  const note = node.note || [];
  const collapsed = isNodeCollapsed(node.id);
  const rows = note.map((block, i) => blockRow(block, node.id, null, i, 0)).join('');
  return `
    <section class="doc-node${collapsed ? ' is-collapsed' : ''}" data-node-id="${esc(node.id)}">
      <header class="doc-node-head" data-drop-section="${esc(node.id)}" title="拖动调整课程顺序 · 双击改名或改标签">
        <button class="doc-node-fold" type="button" data-fold-node="${esc(node.id)}"
          aria-label="${collapsed ? '展开' : '折叠'}「${esc(node.name)}」" aria-expanded="${!collapsed}">${collapsed ? '▸' : '▾'}</button>
        <div class="doc-node-copy">
          <span class="doc-node-cat">${esc(categoryName(node.cat))}</span>
          <h3>${esc(node.name)}</h3>
          <span class="doc-node-count">${countNote(note)} 条</span>
          <span class="doc-node-mastery" title="课程掌握度：已掌握的知识点占比">${Math.round(courseMasteryRatio(node) * 100)}%</span>
        </div>
        <button class="link-btn doc-node-add" type="button" data-add-node="${esc(node.id)}">＋ 添加条目</button>
      </header>
      <div class="doc-node-drop" data-drop-section="${esc(node.id)}">拖到这里，归入「${esc(node.name)}」</div>
      ${rows ? `<div class="doc-tree">${rows}</div>` : '<p class="doc-empty">这门课程还没有章节。</p>'}
      <div class="doc-node-tail" data-drop-section="${esc(node.id)}"></div>
    </section>`;
}

// 课程整体掌握度：叶子（知识点）条目里已打勾的比例。
function courseMasteryRatio(node) {
  let total = 0;
  let done = 0;
  const walk = (list) => {
    for (const block of list || []) {
      if (block.children && block.children.length) walk(block.children);
      else {
        total += 1;
        if (data.mastery && data.mastery[block.id]) done += 1;
      }
    }
  };
  walk(node.note || []);
  return total ? done / total : 0;
}

function updateCourseMastery(nodeId) {
  const section = nodeSectionEl(nodeId);
  const label = section && section.querySelector('.doc-node-mastery');
  if (!label) return;
  const node = data.nodes.find((n) => n.id === nodeId);
  if (!node) return;
  label.textContent = `${Math.round(courseMasteryRatio(node) * 100)}%`;
}

function render(focusId = null, caret = 'end') {
  if (!el.docBody) return;
  const scroll = el.docBody.scrollTop;
  el.docBody.innerHTML = (data.nodes || []).map(nodeSection).join('');
  el.docBody.scrollTop = scroll;
  if (focusId) requestAnimationFrame(() => focusBlock(focusId, caret));
}

// 渲染态与编辑态的切换：条目里出现 $公式$ 或 `代码` 时，非编辑态显示渲染结果；
// 点进来先换回纯文本（含 Markdown 标记），否则 contenteditable 里的 KaTeX DOM 会
// 让光标、选区和输入都不可控。离开时再按最新文本重新渲染。
function enterTextEdit(textEl, owner) {
  if (!textEl || !textEl.dataset.rich || !owner) return false;
  textEl.textContent = owner.block.text;
  textEl.classList.remove('is-rich');
  delete textEl.dataset.rich;
  return true;
}

function renderTextState(textEl, owner) {
  if (!textEl || !owner) return;
  const text = owner.block.text == null ? '' : owner.block.text;
  if (hasRichText(text)) {
    textEl.innerHTML = renderRichText(text);
    textEl.dataset.rich = '1';
    textEl.classList.add('is-rich');
  } else {
    textEl.textContent = text;
    delete textEl.dataset.rich;
    textEl.classList.remove('is-rich');
  }
}

function onRichPointerDown(event) {
  const textEl = event.target.closest ? event.target.closest('.doc-text') : null;
  if (!textEl || !textEl.dataset.rich) return;
  const owner = ownerOf(textEl.closest('.doc-row')?.dataset.nid);
  if (!owner) return;
  event.preventDefault();
  enterTextEdit(textEl, owner);
  textEl.focus({ preventScroll: true });
  placeCaretFromPoint(textEl, event.clientX, event.clientY);
}

function onRichFocusOut(event) {
  const textEl = event.target.closest ? event.target.closest('.doc-text') : null;
  if (!textEl || textEl.dataset.rich || !textEl.isConnected) return;
  const owner = ownerOf(textEl.closest('.doc-row')?.dataset.nid);
  if (!owner) return;
  owner.block.text = currentText(textEl).slice(0, NOTE_LIMIT);
  renderTextState(textEl, owner);
}

// 把 DOM 里的当前文本写回数据层。结构操作（回车/缩进/合并/粘贴）都会触发整块重绘，
// 而重绘只认 block.text，所以动手改结构之前必须先 flush，否则还没同步进数据的字会消失。
function writeBackText(textEl, owner) {
  if (!textEl || !owner) return;
  owner.block.text = currentText(textEl).slice(0, NOTE_LIMIT);
}

// position 可以是 'end' / 'start'，也可以是一个字符偏移（结构操作后保持光标位置用）。
function focusBlock(id, position = 'end') {
  const row = el.docBody.querySelector(`.doc-row[data-nid="${cssEscape(id)}"]`);
  const text = row?.querySelector('.doc-text');
  if (!text) return;
  const owner = ownerOf(id);
  enterTextEdit(text, owner);
  text.focus({ preventScroll: true });
  if (typeof position === 'number') setCaretOffset(text, position);
  else {
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(text);
    range.collapse(position === 'start');
    sel.removeAllRanges();
    sel.addRange(range);
  }
  row.scrollIntoView({ block: 'nearest' });
}

// 按字符偏移落光标（跨多个文本节点时逐个节点扣减）。
function setCaretOffset(textEl, offset) {
  const target = Math.max(0, Math.min(currentText(textEl).length, offset || 0));
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  const walker = document.createTreeWalker(textEl, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  let left = target;
  let placed = false;
  while (node) {
    const len = node.nodeValue.length;
    if (left <= len) {
      range.setStart(node, left);
      placed = true;
      break;
    }
    left -= len;
    node = walker.nextNode();
  }
  if (!placed) {
    range.selectNodeContents(textEl);
    range.collapse(false);
  } else {
    range.collapse(true);
  }
  sel.removeAllRanges();
  sel.addRange(range);
}

function cssEscape(value) {
  if (window.CSS && typeof window.CSS.escape === 'function') return window.CSS.escape(value);
  return String(value).replace(/["\\]/g, '\\$&');
}

function ownerOf(id) {
  return findBlockOwner(data.nodes, id);
}

function refreshAfterStructure() {
  reindex();
  refreshOutline();
  if (ui.focusGraph && ui.focusId) rebuildFocus();
  // 结构操作各自留一个撤销点，否则会被 store 的 700ms 合并窗口并进上一次打字。
  scheduleSave({ force: true });
}

function setStatus(message) {
  if (el.docStatus) el.docStatus.textContent = message || '';
}

function clearDropMarks() {
  el.docBody.querySelectorAll('.drop-before,.drop-after,.drop-into,.drop-section').forEach((row) => {
    row.classList.remove('drop-before', 'drop-after', 'drop-into', 'drop-section');
  });
  dropTarget = null;
}

function currentText(textEl) {
  return String(textEl.textContent || '').replace(/\u00a0/g, ' ');
}

function caretOffset(textEl) {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return currentText(textEl).length;
  const range = sel.getRangeAt(0).cloneRange();
  const pre = range.cloneRange();
  pre.selectNodeContents(textEl);
  pre.setEnd(range.endContainer, range.endOffset);
  return pre.toString().length;
}

function toggleFold(id) {
  const owner = ownerOf(id);
  if (!owner) return;
  // toggleBlock 返回切换后的 collapsed 布尔值（无子块时返回 null），
  // 注意不能用真假判断返回值：展开后是 false，会被误当成失败而跳过重绘。
  const collapsed = toggleBlock(owner.node.note, id);
  if (collapsed === null) return;
  // 折叠状态另存为本机 UI 偏好，重启后保持。
  setBlockCollapsed(id, collapsed);
  sfx.docFold(!collapsed);
  // 折叠只是视图状态，不点亮「未保存」提示，也不记撤销。
  scheduleSave({ silent: true });
  render();
}

function addBlock(nodeId) {
  const node = data.nodes.find((n) => n.id === nodeId);
  if (!node) return;
  const block = appendRootBlock(node.note || (node.note = []));
  setNodeCollapsed(nodeId, false);
  refreshAfterStructure();
  render(block.id, 'end');
  sfx.docAdd();
  setStatus('已添加条目');
}

function toggleNodeFold(nodeId) {
  const wasCollapsed = isNodeCollapsed(nodeId);
  setNodeCollapsed(nodeId, !wasCollapsed);
  sfx.docFold(wasCollapsed);
  render();
}

/* ---------------------- 课程管理（拖动排序 / 双击编辑） ---------------------- */

function nodeSectionEl(nodeId) {
  return el.docBody.querySelector(`.doc-node[data-node-id="${cssEscape(nodeId)}"]`);
}

// 课程顺序以 data.nodes 为准：把 sourceId 插到 targetId 前面或后面（同级，不改变层级）。
function moveCourseRelative(sourceId, targetId, mode) {
  const list = data.nodes || [];
  if (sourceId === targetId) return false;
  const from = list.findIndex((node) => node.id === sourceId);
  if (from < 0) return false;
  const [node] = list.splice(from, 1);
  const to = list.findIndex((item) => item.id === targetId);
  if (to < 0) {
    list.splice(from, 0, node);
    return false;
  }
  list.splice(mode === 'after' ? to + 1 : to, 0, node);
  refreshAfterStructure();
  render();
  const section = nodeSectionEl(sourceId);
  if (section) section.scrollIntoView({ block: 'nearest' });
  return true;
}

let nodePop = null;

function closeNodePop() {
  if (!nodePop) return;
  nodePop.remove();
  nodePop = null;
}

let topicPop = null;

function closeTopicPop() {
  if (!topicPop) return;
  topicPop.remove();
  topicPop = null;
}

function courseLabel(entity) {
  const path = pathOf(entity.id);
  if (path && path.length) return path.map((item) => item.name).join(' · ');
  return entity.name;
}

/** 树里的一层：先画自己，再把子级缩进一层，保留任意深的层级。 */
function relChildrenHtml(entity, excludeId) {
  const kids = (entity.children || []).map((id) => getEntity(id)).filter(Boolean);
  const parts = [];
  for (const kid of kids) {
    const children = relChildrenHtml(kid, excludeId);
    const isSelf = kid.id === excludeId;
    const row = `<div class="doc-rel-node">
      ${
        children
          ? '<button class="doc-rel-toggle" type="button" data-rel-toggle aria-label="展开">▸</button>'
          : '<span class="doc-rel-toggle is-empty"></span>'
      }
      ${
        isSelf
          ? `<span class="doc-rel-caption is-muted">${esc(kid.name || '未命名')}（当前条目）</span>`
          : `<button class="doc-rel-pick" type="button" data-target="${esc(kid.id)}">${esc(kid.name || '未命名')}</button>`
      }
    </div>`;
    parts.push(row);
    if (children) parts.push(`<div class="doc-rel-children" hidden>${children}</div>`);
  }
  return parts.join('');
}

/** 目标选择：课程 → 章节 → 知识点逐层展开，点条目名即选中。 */
function relTreeHtml(entity) {
  const parts = [];
  for (const course of getOutline().courses || []) {
    const children = relChildrenHtml(course, entity.id);
    if (!children) continue;
    parts.push(`<div class="doc-rel-node is-course">
      <button class="doc-rel-toggle" type="button" data-rel-toggle aria-label="展开">▸</button>
      <span class="doc-rel-caption">${esc(course.name)}</span>
    </div>
    <div class="doc-rel-children" hidden>${children}</div>`);
  }
  return parts.join('') || '<div class="doc-rel-empty">还没有可连的条目</div>';
}

// 章节/知识点行上的「⌁」：编辑它与别的章节、知识点之间的跨层级关系。
function openTopicPop(blockId) {
  const entity = getEntity(`h:${blockId}`);
  if (!entity || !el.docLayer) return;
  const row = el.docBody.querySelector(`.doc-row[data-nid="${cssEscape(blockId)}"]`);
  if (!row) return;
  closeNodePop();
  closeTopicPop();
  const edges = topicEdgesFor(entity.id) || [];
  const pop = document.createElement('div');
  pop.className = 'doc-node-pop is-wide';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', '跨层级关系');
  pop.innerHTML = `
    <div class="doc-pop-head">跨层级关系</div>
    <p class="doc-pop-note">「${esc(entity.name)}」和其他章节、知识点之间的连线。点课程名展开，点章节名连接整章，点知识点名连接该条目。</p>
    <div class="doc-pop-rels">${
      edges.length
        ? edges
            .map((edge) => {
              const otherId = edge.a === entity.id ? edge.b : edge.a;
              const other = getEntity(otherId);
              return `<div class="doc-rel-row">
                <span class="doc-rel-name">${esc(other ? courseLabel(other) : otherId)}</span>
                <span class="doc-rel-tag">${esc(edge.label || '相关')}</span>
                <button class="doc-rel-x" type="button" data-del-edge="${esc(edge.a)}|${esc(edge.b)}" title="删除这条关系">×</button>
              </div>`;
            })
            .join('')
        : '<div class="doc-rel-empty">还没有跨层级关系</div>'
    }</div>
    <div class="doc-pop-field">
      <span>连到</span>
      <input type="hidden" class="doc-rel-target" value="">
      <div class="doc-rel-tree" role="tree">${relTreeHtml(entity)}</div>
      <div class="doc-rel-picked">尚未选择目标</div>
    </div>
    <label class="doc-pop-field">
      <span>说明</span>
      <input class="doc-rel-label-input" type="text" maxlength="12" placeholder="例如：前置 / 相关 / 对比">
    </label>
    <div class="doc-pop-actions">
      <button class="doc-pop-cancel" type="button" data-topic-cancel>关闭</button>
      <button class="doc-pop-save" type="button" data-topic-add>建立关系</button>
    </div>`;
  el.docLayer.appendChild(pop);
  topicPop = pop;
  positionNodePop(pop, row);
  const tree = pop.querySelector('.doc-rel-tree');
  if (tree) {
    tree.addEventListener('click', (event) => {
      const toggle = event.target.closest('[data-rel-toggle]');
      if (toggle) {
        const box = toggle.closest('.doc-rel-node')?.nextElementSibling;
        if (box && box.classList.contains('doc-rel-children')) {
          box.hidden = !box.hidden;
          toggle.classList.toggle('is-open', !box.hidden);
        }
        return;
      }
      const pick = event.target.closest('.doc-rel-pick');
      if (!pick) return;
      event.preventDefault();
      tree.querySelectorAll('.doc-rel-pick.is-picked').forEach((node) => node.classList.remove('is-picked'));
      pick.classList.add('is-picked');
      pop.querySelector('.doc-rel-target').value = pick.dataset.target;
      const path = pathOf(pick.dataset.target);
      const picked = pop.querySelector('.doc-rel-picked');
      if (picked) {
        picked.textContent = `已选：${path.length ? path.map((item) => item.name).join(' · ') : pick.textContent}`;
      }
    });
  }
  pop.querySelector('[data-topic-cancel]').addEventListener('click', closeTopicPop);
  pop.querySelector('[data-topic-add]').addEventListener('click', () => addTopicRel(entity.id, pop));
  pop.addEventListener('click', (event) => {
    const del = event.target.closest('[data-del-edge]');
    if (!del) return;
    const [a, b] = del.dataset.delEdge.split('|');
    data.topicEdges = (data.topicEdges || []).filter((edge) => !(edge.a === a && edge.b === b));
    afterTopicEdit(entity.id);
    openTopicPop(blockId);
  });
  pop.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.target.closest('.doc-rel-tree')) return;
    event.preventDefault();
    addTopicRel(entity.id, pop);
  });
}

function addTopicRel(entityId, pop) {
  const target = pop.querySelector('.doc-rel-target')?.value;
  const label = (pop.querySelector('.doc-rel-label-input')?.value || '').trim().slice(0, 12);
  if (!target || target === entityId) {
    toast('先在「连到」里点选一个目标');
    return;
  }
  const key = topicKey(entityId, target);
  if ((data.topicEdges || []).some((edge) => topicKey(edge.a, edge.b) === key)) {
    toast('这两条已经连过了');
    return;
  }
  data.topicEdges = data.topicEdges || [];
  data.topicEdges.push({ a: entityId, b: target, label: label || '相关' });
  afterTopicEdit(entityId);
  const blockId = getEntity(entityId)?.blockId;
  if (blockId) openTopicPop(blockId);
  toast('已建立关系 · 按 Ctrl+S 保存');
  setStatus('已建立关系');
}

function afterTopicEdit() {
  refreshOutline();
  if (ui.focusGraph && ui.focusId) rebuildFocus();
  scheduleSave();
  refreshGlobalDoc();
  setStatus('关系已更新');
}

// 双击课程标题：弹一个小浮层，改名称、分类、简介、关联课程，也可以删除。
function openNodePop(nodeId) {
  closeNodePop();
  const node = data.nodes.find((n) => n.id === nodeId);
  const head = nodeSectionEl(nodeId)?.querySelector('.doc-node-head');
  if (!node || !head || !el.docLayer) return;
  const currentTag = node.cat && node.cat !== 'misc' ? categoryName(node.cat) : '';
  const pop = document.createElement('div');
  pop.className = 'doc-node-pop is-wide';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', '编辑课程');
  pop.innerHTML = `
    <div class="doc-pop-head">编辑课程</div>
    <label class="doc-pop-field">
      <span>名称</span>
      <input class="doc-pop-name" type="text" maxlength="60" value="${esc(node.name)}" spellcheck="false">
    </label>
    <div class="doc-pop-field">
      <span>分类</span>
      <div class="doc-pop-tag-row">
        <input class="doc-pop-tag" type="text" maxlength="16" list="popCatOptions" value="${esc(currentTag)}" placeholder="输入或选择分类，留空＝未分类">
        <datalist id="popCatOptions">
          ${(data.categories || []).map((category) => `<option value="${esc(category.name)}"></option>`).join('')}
          <option value="${esc(MANAGE_TAG)}"></option>
        </datalist>
      </div>
    </div>
    <label class="doc-pop-field">
      <span>简介</span>
      <textarea class="doc-pop-desc" rows="2" maxlength="200" placeholder="一句话说明这门课讲什么">${esc(node.desc || '')}</textarea>
    </label>
    <div class="doc-pop-field">
      <span>关联课程</span>
      <div class="doc-pop-rels"></div>
      <button class="doc-pop-addrel" type="button" data-pop-addrel>＋ 关联课程</button>
    </div>
    <div class="doc-pop-tags" hidden></div>
    <div class="doc-pop-actions">
      <button class="doc-pop-danger" type="button" data-pop-delete>删除课程</button>
      <button class="doc-pop-cancel" type="button" data-pop-cancel>取消</button>
      <button class="doc-pop-save" type="button" data-pop-save>保存</button>
    </div>`;
  el.docLayer.appendChild(pop);
  nodePop = pop;

  const relations = {
    relations: (index.neighborsOf(nodeId) || []).map((r) => ({ other: r.other.id, label: r.label }))
  };
  nodePopState = relations;
  const relWrap = pop.querySelector('.doc-pop-rels');
  const rerenderRels = () => {
    renderRelations(relWrap, relations.relations, nodeId);
    wireRelEditor(relWrap, relations, rerenderRels);
  };
  rerenderRels();

  positionNodePop(pop, head);

  const nameInput = pop.querySelector('.doc-pop-name');
  nameInput.focus();
  nameInput.select();
  pop.querySelector('[data-pop-save]').addEventListener('click', () => saveNodePop(nodeId));
  pop.querySelector('[data-pop-cancel]').addEventListener('click', closeNodePop);
  pop.querySelector('[data-pop-addrel]').addEventListener('click', () => {
    relations.relations.push({ other: '', label: '' });
    rerenderRels();
    positionNodePop(pop, head);
  });
  pop.querySelector('[data-pop-delete]').addEventListener('click', () => {
    askConfirm({
      title: '删除课程',
      message: `确定删除「${node.name}」及其下全部章节与知识点吗？删除后无法撤销。`,
      confirmText: '删除',
      onConfirm: () => {
        closeNodePop();
        selectNode(nodeId);
        deleteSelected();
        setTimeout(() => refreshGlobalDoc(), 900);
      }
    });
  });
  const tagField = pop.querySelector('.doc-pop-tag');
  let lastTag = currentTag;
  tagField.addEventListener('input', () => {
    if (tagField.value !== MANAGE_TAG) {
      lastTag = tagField.value;
      return;
    }
    tagField.value = lastTag;
    toggleTagManager(nodeId, head);
    pop.querySelector('.doc-tag-new')?.focus();
  });
  pop.addEventListener('click', (event) => onTagManagerClick(event, nodeId, head));
  pop.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    if (event.target.closest('textarea')) return;
    if (event.target.closest('.doc-tag-new')) {
      event.preventDefault();
      addTagFromInput(nodeId, head);
      return;
    }
    if (event.target.closest('.doc-pop-tags')) return;
    event.preventDefault();
    saveNodePop(nodeId);
  });
}

let nodePopState = null;

function saveNodePop(nodeId) {
  if (!nodePop) return;
  const nameInput = nodePop.querySelector('.doc-pop-name');
  const tagInput = nodePop.querySelector('.doc-pop-tag');
  const descInput = nodePop.querySelector('.doc-pop-desc');
  if (!nameInput) return;
  const name = nameInput.value.trim();
  if (!name) {
    toast('课程名不能为空');
    nameInput.focus();
    return;
  }
  if (nameTaken(data.nodes, name, nodeId)) {
    toast('已存在同名课程');
    nameInput.focus();
    return;
  }
  const relations = (nodePopState && nodePopState.relations) || [];
  const ok = saveNodeData(nodeId, {
    name,
    cat: (tagInput?.value || '').trim(),
    desc: descInput ? descInput.value : '',
    relations
  });
  if (!ok) return;
  closeNodePop();
  refreshAfterStructure();
  render();
  revealNode(nodeId);
}

function positionNodePop(pop, head) {
  if (!pop || !head) return;
  const rect = head.getBoundingClientRect();
  const width = pop.offsetWidth || 288;
  const height = pop.offsetHeight || 190;
  const left = Math.min(Math.max(12, rect.left), Math.max(12, window.innerWidth - width - 12));
  const below = rect.bottom + 8;
  const top = below + height <= window.innerHeight - 12 ? below : Math.max(12, rect.top - height - 8);
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
}

function tagUsage(catId) {
  return (data.nodes || []).filter((n) => n.cat === catId).length;
}

// 标签管理：列表里可以改名、删除，底部可以新建。改完立即刷新 datalist。
function renderTagManager(nodeId) {
  if (!nodePop) return;
  const box = nodePop.querySelector('.doc-pop-tags');
  if (!box) return;
  const node = data.nodes.find((n) => n.id === nodeId);
  const rows = (data.categories || []).map((c) => {
    const used = tagUsage(c.id);
    const isCurrent = !!node && node.cat === c.id;
    return `
      <div class="doc-tag-row" data-tag-id="${esc(c.id)}">
        <button class="doc-tag-name${isCurrent ? ' is-current' : ''}" type="button" data-tag-pick>${esc(c.name)}</button>
        <span class="doc-tag-used">${used || ''}</span>
        <button class="doc-tag-edit" type="button" data-tag-rename title="标签改名">改</button>
        ${c.id === 'misc' ? '' : '<button class="doc-tag-del" type="button" data-tag-del title="删除标签">×</button>'}
      </div>`;
  }).join('');
  box.innerHTML = `
    <div class="doc-tag-list">${rows || '<div class="doc-tag-empty">还没有标签</div>'}</div>
    <div class="doc-tag-add">
      <input class="doc-tag-new" type="text" maxlength="16" placeholder="新标签名，回车添加">
      <button class="doc-tag-add-btn" type="button" data-tag-add>添加</button>
    </div>`;
}

function toggleTagManager(nodeId, head) {
  if (!nodePop) return;
  const box = nodePop.querySelector('.doc-pop-tags');
  if (!box) return;
  box.hidden = !box.hidden;
  if (!box.hidden) renderTagManager(nodeId);
  positionNodePop(nodePop, head);
}

function addTagFromInput(nodeId, head) {
  if (!nodePop) return;
  const input = nodePop.querySelector('.doc-tag-new');
  if (!input) return;
  const res = addCategory(data.categories || (data.categories = []), input.value);
  if (!res.ok) {
    if (res.reason === 'exists') {
      toast(`标签「${res.category.name}」已存在`);
      const tagInput = nodePop.querySelector('.doc-pop-tag');
      if (tagInput) tagInput.value = res.category.name;
    } else {
      toast('标签名不能为空');
      input.focus();
    }
    return;
  }
  refreshCategoryDatalist();
  scheduleSave();
  const tagInput = nodePop.querySelector('.doc-pop-tag');
  if (tagInput) tagInput.value = res.category.name;
  renderTagManager(nodeId);
  positionNodePop(nodePop, head);
  toast(`已添加标签「${res.category.name}」`);
  setStatus(`已添加标签「${res.category.name}」`);
}

function deleteTagFromRow(cat, nodeId, head) {
  const used = tagUsage(cat.id);
  const doDelete = () => {
    const res = removeCategory(data.categories || [], data.nodes, cat.id);
    if (!res.ok) {
      toast(res.reason === 'builtin' ? '「未分类」是保底标签，不能删除' : '标签已不存在');
      return;
    }
    data.categories = res.categories;
    refreshCategoryDatalist();
    scheduleSave();
    if (nodePop) {
      const tagInput = nodePop.querySelector('.doc-pop-tag');
      if (tagInput && tagInput.value.trim() === cat.name) tagInput.value = '';
      renderTagManager(nodeId);
      positionNodePop(nodePop, head);
    }
    toast(res.detached ? `已删除标签「${cat.name}」，${res.detached} 门课程改为未分类` : `已删除标签「${cat.name}」`);
    setStatus('标签已删除');
  };
  if (!used) {
    doDelete();
    return;
  }
  askConfirm({
    title: '删除标签',
    message: `「${cat.name}」正被 ${used} 门课程使用，删除后这些课程会变成未分类。`,
    confirmText: '删除',
    onConfirm: doDelete
  });
}

function beginTagRename(row, cat, nodeId, head) {
  if (row.querySelector('.doc-tag-rename')) return;
  const nameBtn = row.querySelector('[data-tag-pick]');
  if (!nameBtn) return;
  const input = document.createElement('input');
  input.className = 'doc-tag-rename';
  input.type = 'text';
  input.maxLength = 16;
  input.value = cat.name;
  nameBtn.replaceWith(input);
  input.focus();
  input.select();
  let settled = false;
  const finish = (commit) => {
    if (settled) return;
    settled = true;
    const next = input.value.trim();
    if (commit && next && next !== cat.name) {
      const res = renameCategory(data.categories || [], cat.id, next);
      if (!res.ok) {
        toast(res.reason === 'exists' ? '已有同名标签' : '标签名不能为空');
        settled = false;
        input.focus();
        input.select();
        return;
      }
      refreshCategoryDatalist();
      scheduleSave();
      toast(`标签已改名为「${res.category.name}」`);
      setStatus('标签已改名');
    }
    renderTagManager(nodeId);
    positionNodePop(nodePop, head);
  };
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      finish(true);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      finish(false);
    }
  });
  input.addEventListener('blur', () => finish(true));
}

function onTagManagerClick(event, nodeId, head) {
  if (!nodePop) return;
  const box = nodePop.querySelector('.doc-pop-tags');
  if (!box || box.hidden) return;
  if (event.target.closest('[data-tag-add]')) {
    addTagFromInput(nodeId, head);
    return;
  }
  const row = event.target.closest('.doc-tag-row');
  if (!row) return;
  const cat = (data.categories || []).find((c) => c.id === row.dataset.tagId);
  if (!cat) return;
  if (event.target.closest('[data-tag-pick]')) {
    const tagInput = nodePop.querySelector('.doc-pop-tag');
    if (tagInput) {
      tagInput.value = cat.id === 'misc' ? '' : cat.name;
      tagInput.focus();
    }
    renderTagManager(nodeId);
    return;
  }
  if (event.target.closest('[data-tag-rename]')) {
    beginTagRename(row, cat, nodeId, head);
    return;
  }
  if (event.target.closest('[data-tag-del]')) deleteTagFromRow(cat, nodeId, head);
}

/* ---------------------- 搜索定位 ---------------------- */

let searchQuery = '';
let searchCursor = -1;

// 匹配可能落在折叠的章节里，先全部展开再定位，否则滚不过去。
function expandAllBlocks() {
  const blockIds = [];
  const nodeIds = [];
  const walk = (list) => {
    for (const block of list || []) {
      block.collapsed = false;
      if (block.children && block.children.length) blockIds.push(block.id);
      walk(block.children);
    }
  };
  for (const node of data.nodes || []) {
    nodeIds.push(node.id);
    walk(node.note || []);
  }
  setAllCollapsed(blockIds, nodeIds, false);
}

function clearSearchHits() {
  el.docBody.querySelectorAll('.doc-row.is-hit').forEach((row) => row.classList.remove('is-hit'));
  searchCursor = -1;
}

function searchDoc(step) {
  const query = (el.docSearch?.value || '').trim();
  if (!query) {
    toast('先在搜索框里输入要查找的内容');
    return;
  }
  if (query !== searchQuery) {
    searchQuery = query;
    expandAllBlocks();
    render();
  }
  const hits = Array.from(el.docBody.querySelectorAll('.doc-row')).filter((row) => {
    const text = row.querySelector('.doc-text')?.textContent || '';
    return text.toLowerCase().includes(query.toLowerCase());
  });
  if (!hits.length) {
    clearSearchHits();
    setStatus(`没有找到「${query}」`);
    toast(`没有找到「${query}」`);
    return;
  }
  el.docBody.querySelectorAll('.doc-row.is-hit').forEach((row) => row.classList.remove('is-hit'));
  searchCursor = (searchCursor + step + hits.length) % hits.length;
  const row = hits[searchCursor];
  row.classList.add('is-hit');
  row.scrollIntoView({ block: 'center' });
  setStatus(`找到 ${hits.length} 条，第 ${searchCursor + 1} 条`);
}

function collapseAll(value) {
  const blockIds = [];
  const walk = (list) => {
    for (const block of list || []) {
      if (block.children && block.children.length) {
        block.collapsed = value;
        blockIds.push(block.id);
        walk(block.children);
      }
    }
  };
  for (const node of data.nodes) walk(node.note || []);
  const nodeIds = (data.nodes || []).map((node) => node.id);
  setAllCollapsed(blockIds, nodeIds, value);
  scheduleSave({ silent: true });
  sfx.docFold(!value);
  render();
}

function startDrag(event) {
  // 在正文上按住拖动是「选择文字」，不要让整行把它抢走。
  if (pressOnText || event.target.closest('.doc-text')) {
    event.preventDefault();
    return;
  }
  const row = event.target.closest('.doc-row');
  if (!row) return;
  const owner = ownerOf(row.dataset.nid);
  if (!owner) return;
  dragState = { id: row.dataset.nid, nodeId: row.dataset.node, block: owner.block, row };
  // 部分 WebView2 版本把 dataTransfer 当成只读对象，写属性会抛异常；
  // 这里容忍失败，拖拽本身不依赖它。
  try {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', row.dataset.nid);
  } catch (err) {
    /* 只读 dataTransfer：忽略 */
  }
  el.docLayer.classList.add('is-dragging');
  requestAnimationFrame(() => row.classList.add('is-dragging'));
  sfx.docPick();
  setStatus('拖动到目标位置');
}

function endDrag() {
  const row = dragState?.row || null;
  const anchorTop = row && row.isConnected ? row.getBoundingClientRect().top : null;
  const scroll = el.docBody ? el.docBody.scrollTop : 0;
  dragState = null;
  clearDropMarks();
  document.body.classList.remove('doc-dragging');
  el.docLayer.classList.remove('is-dragging');
  el.docBody.querySelectorAll('.is-dragging').forEach((row) => row.classList.remove('is-dragging'));
  // 投放区收起会让文档整体变矮：补偿滚动位置，松手时视野不跳。
  if (row && row.isConnected && anchorTop !== null) {
    const shift = row.getBoundingClientRect().top - anchorTop;
    if (shift) el.docBody.scrollTop = scroll + shift;
  }
  setStatus('');
}

function targetFromRow(row, event) {
  const rect = row.getBoundingClientRect();
  const ratio = rect.height ? (event.clientY - rect.top) / rect.height : 0.5;
  const nodeId = row.dataset.node;
  const parentId = row.dataset.parent || null;
  const index = Number(row.dataset.index || 0);
  if (ratio < 0.3) return { nodeId, parentId, index, mode: 'before', row };
  if (ratio > 0.7) return { nodeId, parentId, index: index + 1, mode: 'after', row };
  const owner = ownerOf(row.dataset.nid);
  return {
    nodeId,
    parentId: row.dataset.nid,
    index: owner?.block.children?.length || 0,
    mode: 'inside',
    row
  };
}

function onDragOver(event) {
  if (!dragState) return;
  event.preventDefault();
  try {
    event.dataTransfer.dropEffect = 'move';
  } catch (err) {
    /* 只读 dataTransfer：忽略，后面的放置逻辑照常走 */
  }
  clearDropMarks();

  const row = event.target.closest('.doc-row');
  if (row) {
    const nodeId = row.dataset.node;
    const targetBlockId = row.dataset.nid;
    const sourceOwner = ownerOf(dragState.id);
    if (
      dragState.id === targetBlockId ||
      (sourceOwner && isBlockDescendant(sourceOwner.block, targetBlockId))
    ) {
      try {
        event.dataTransfer.dropEffect = 'none';
      } catch (err) {
        /* 忽略 */
      }
      return;
    }
    const target = targetFromRow(row, event);
    if (!target) return;
    dropTarget = target;
    row.classList.add(`drop-${target.mode}`);
    return;
  }

  const section = event.target.closest('[data-drop-section]');
  if (section) {
    const nodeId = section.dataset.dropSection;
    const node = data.nodes.find((n) => n.id === nodeId);
    if (!node) return;
    dropTarget = {
      nodeId,
      parentId: null,
      index: (node.note || []).length,
      mode: 'section',
      section
    };
    section.classList.add('drop-section');
  }
}

/** 真正执行放置：HTML5 drop 与指针拖拽共用。 */
function commitDrop() {
  if (!dragState || !dropTarget) {
    // 没有算出落点：清掉拖动状态，别把高亮/变暗留在界面上。
    endDrag();
    return false;
  }
  const source = dragState;
  const target = dropTarget;
  const result = moveNoteBlock(
    data.nodes,
    source.id,
    target.nodeId,
    target.parentId,
    target.index
  );
  if (!result.ok) {
    sfx.docBlocked();
    setStatus(result.reason === 'descendant' ? '不能把条目拖进自己的子级' : '这里不能放置');
    endDrag();
    return false;
  }
  setNodeCollapsed(target.nodeId, false);
  refreshAfterStructure();
  const movedText = result.block.text || '未命名条目';
  endDrag();
  render();
  sfx.docDrop();
  setStatus(`已移动「${movedText.slice(0, 24)}」`);
  return true;
}

function onDrop(event) {
  if (!dragState) return;
  event.preventDefault();
  commitDrop();
}

/* ------------------------------ 指针拖拽 ------------------------------ */
// HTML5 drag 在 contenteditable 里很容易被「选字」抢走，WebView2 里还会挑 dataTransfer；
// 这里自己用 pointer 事件拖：按住行的任意非文字处移动，就能重排或归入下级。

let pointerDrag = null;

function onPointerDown(event) {
  if (event.button !== 0 || pointerDrag) return;
  if (!el.docBody.contains(event.target)) return;
  // 正文里按住是选字，按钮是点击，都不当作拖动。
  if (event.target.closest('.doc-text')) return;
  // 折叠、掌握等按钮不拖动；左侧的拖动把手要放行。
  if (event.target.closest('button:not(.doc-handle), input, select, .doc-check')) return;
  // 课程标题：按住拖动调整课程顺序（不改变层级，只在前/后插位）。
  const head = event.target.closest('.doc-node-head');
  if (head) {
    const section = head.closest('.doc-node');
    if (!section) return;
    pointerDrag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      kind: 'course',
      nodeId: section.dataset.nodeId,
      section,
      active: false
    };
    return;
  }
  const row = event.target.closest('.doc-row');
  if (!row) return;
  const owner = ownerOf(row.dataset.nid);
  if (!owner) return;
  pointerDrag = {
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    lastX: event.clientX,
    lastY: event.clientY,
    id: row.dataset.nid,
    nodeId: row.dataset.node,
    block: owner.block,
    row,
    active: false
  };
}

function onPointerMove(event) {
  if (!pointerDrag || event.pointerId !== pointerDrag.pointerId) return;
  const drag = pointerDrag;
  drag.lastX = event.clientX;
  drag.lastY = event.clientY;
  if (drag.kind === 'course') {
    onCoursePointerMove(event);
    return;
  }
  if (!drag.active) {
    if (Math.hypot(drag.lastX - drag.startX, drag.lastY - drag.startY) < 6) return;
    drag.active = true;
    dragState = { id: drag.id, nodeId: drag.nodeId, block: drag.block, row: drag.row };
    // 投放区一展开就会把整篇文档撑高：先记下这一行的视口位置，
    // 展开后把滚动量补回来，拖动时视野才不会自己往上蹿。
    const anchorTop = drag.row.getBoundingClientRect().top;
    el.docLayer.classList.add('is-dragging');
    drag.row.classList.add('is-dragging');
    document.body.classList.add('doc-dragging');
    const shift = drag.row.getBoundingClientRect().top - anchorTop;
    if (shift) el.docBody.scrollTop += shift;
    setStatus('拖动到目标位置');
    sfx.docPick();
  }
  event.preventDefault();
  const selection = window.getSelection();
  if (selection && selection.rangeCount) selection.removeAllRanges();

  const under = document.elementFromPoint(drag.lastX, drag.lastY);
  const row = under && under.closest ? under.closest('.doc-row') : null;
  if (row) {
    if (row === drag.row) {
      clearDropMarks();
      return;
    }
    const targetBlockId = row.dataset.nid;
    if (drag.id === targetBlockId || isBlockDescendant(drag.block, targetBlockId)) {
      clearDropMarks();
      return;
    }
    const target = targetFromRow(row, { clientY: drag.lastY });
    if (!target) return;
    clearDropMarks();
    dropTarget = target;
    row.classList.add(`drop-${target.mode}`);
    return;
  }
  // 落在节点放置区（「拖到这里，归入」）：挂到该节点末尾。
  const section = under && under.closest ? under.closest('[data-drop-section]') : null;
  if (section) {
    const nodeId = section.dataset.dropSection;
    const node = data.nodes.find((n) => n.id === nodeId);
    if (!node) return;
    clearDropMarks();
    dropTarget = { nodeId, parentId: null, index: (node.note || []).length, mode: 'section', section };
    section.classList.add('drop-section');
    return;
  }
  clearDropMarks();
}

// 课程标题拖拽：只算「插到哪门课前面/后面」，不提供「拖成子课程」。
function onCoursePointerMove(event) {
  const drag = pointerDrag;
  if (!drag.active) {
    if (Math.hypot(drag.lastX - drag.startX, drag.lastY - drag.startY) < 6) return;
    drag.active = true;
    drag.section.classList.add('is-dragging');
    document.body.classList.add('doc-dragging');
    sfx.docPick();
    setStatus('拖到另一门课程上方或下方，松手调整顺序');
  }
  event.preventDefault();
  const selection = window.getSelection();
  if (selection && selection.rangeCount) selection.removeAllRanges();

  const under = document.elementFromPoint(drag.lastX, drag.lastY);
  const section = under && under.closest ? under.closest('.doc-node') : null;
  if (!section || section === drag.section) {
    clearDropMarks();
    return;
  }
  const targetId = section.dataset.nodeId;
  if (!targetId || targetId === drag.nodeId) {
    clearDropMarks();
    return;
  }
  const head = section.querySelector(':scope > .doc-node-head');
  if (!head) return;
  const rect = head.getBoundingClientRect();
  const mode = drag.lastY < rect.top + rect.height / 2 ? 'before' : 'after';
  clearDropMarks();
  dropTarget = { course: true, sourceId: drag.nodeId, targetId, mode, head };
  head.classList.add(`drop-${mode}`);
}

function commitCourseDrop(drag) {
  const target = dropTarget && dropTarget.course ? dropTarget : null;
  const moved = data.nodes.find((node) => node.id === drag.nodeId);
  endDrag();
  if (!target || target.targetId === drag.nodeId) {
    setStatus('');
    return;
  }
  if (!moveCourseRelative(drag.nodeId, target.targetId, target.mode)) {
    sfx.docBlocked();
    setStatus('这里不能放置');
    return;
  }
  sfx.docDrop();
  toast(`已移动「${moved?.name || '课程'}」`);
  setStatus('已调整课程顺序');
}

function onPointerUp(event) {
  if (!pointerDrag || event.pointerId !== pointerDrag.pointerId) return;
  const drag = pointerDrag;
  pointerDrag = null;
  document.body.classList.remove('doc-dragging');
  if (drag.kind === 'course') {
    if (drag.active) {
      if (event.pointerType === 'mouse') event.preventDefault();
      commitCourseDrop(drag);
    }
    return;
  }
  if (!drag.active) return;
  if (event.pointerType === 'mouse') event.preventDefault();
  commitDrop();
}

function onPointerCancel() {
  if (!pointerDrag) return;
  pointerDrag = null;
  document.body.classList.remove('doc-dragging');
  endDrag();
}

function onDocInput(event) {
  const text = event.target.closest('.doc-text');
  if (!text) return;
  const row = text.closest('.doc-row');
  const owner = ownerOf(row?.dataset.nid);
  if (!owner) return;
  owner.block.text = currentText(text).slice(0, NOTE_LIMIT);
  scheduleSave();
  setStatus('未保存 · 按 Ctrl+S 保存');
}

// 粘贴只取纯文本：从网页/聊天窗口复制来的内容带着自己的颜色、白底和列表结构，
// 直接让浏览器插进 contenteditable 会把条目样式中断成一截白框，还会让多行粘成一行。
function onDocPaste(event) {
  const text = event.target.closest ? event.target.closest('.doc-text') : null;
  if (!text) return;
  const owner = ownerOf(text.closest('.doc-row')?.dataset.nid);
  if (!owner) return;
  const raw = event.clipboardData ? event.clipboardData.getData('text/plain') : '';
  if (!raw) return;
  event.preventDefault();

  const lines = raw
    .replace(/\r/g, '')
    .split('\n')
    .map((line) => line.replace(/^\s*[-*•]\s+/, '').trimEnd());
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  if (!lines.length) return;

  if (lines.length === 1) {
    // 单行：用浏览器插入纯文本，选区替换和光标位置都交给它处理。
    document.execCommand('insertText', false, lines[0]);
    owner.block.text = currentText(text).slice(0, NOTE_LIMIT);
    scheduleSave();
    setStatus('未保存 · 按 Ctrl+S 保存');
    return;
  }

  // 多行：先删掉选中的字，再按条目拆开——第一行留在当前条目，其余顺次成为后续同级条目。
  const sel = window.getSelection();
  if (sel && sel.rangeCount && !sel.isCollapsed) {
    const range = sel.getRangeAt(0);
    if (text.contains(range.commonAncestorContainer)) range.deleteContents();
  }
  const result = pasteIntoNote(owner.node.note, owner.block.id, caretOffset(text), currentText(text), raw);
  if (!result.ok) return;
  refreshAfterStructure();
  render(result.focusId, 'end');
  sfx.docAdd();
  setStatus('已粘贴为多条大纲');
}

function onDocKeydown(event) {
  // 输入法合成中（拼音还没上屏）按键不处理：此时 DOM 里的字还没进数据层，
  // 一旦整体重绘就会把这一行恢复成旧内容，看起来就是「这排内容直接没了」。
  if (event.isComposing || event.keyCode === 229) return;
  const text = event.target.closest('.doc-text');
  if (!text) return;
  const row = text.closest('.doc-row');
  const owner = ownerOf(row?.dataset.nid);
  if (!owner) return;
  const mod = event.ctrlKey || event.metaKey || event.altKey;

  if (event.key === 'Enter') {
    event.preventDefault();
    writeBackText(text, owner);
    const offset = caretOffset(text);
    const next = splitBlock(owner.node.note, owner.block.id, offset, owner.block.text);
    refreshAfterStructure();
    // 拆开后光标应落在新条目开头（后半段文字之前），而不是末尾。
    render(next?.id || null, next ? 'start' : 'end');
    sfx.docAdd();
    setStatus(next ? '已拆出新条目' : '已新增条目');
    return;
  }
  if (event.key === 'Tab') {
    // Ctrl+Tab 是切窗口、Alt+Tab 是切应用，不能被当成缩进吞掉。
    if (mod) return;
    event.preventDefault();
    writeBackText(text, owner);
    const offset = caretOffset(text);
    const result = event.shiftKey
      ? outdentBlock(owner.node.note, owner.block.id)
      : indentBlock(owner.node.note, owner.block.id);
    if (!result.ok) {
      const message =
        result.reason === 'first'
          ? '这是同层的第一条，没法再降一级'
          : result.reason === 'root'
            ? '已经是顶层条目，没法再升一级'
            : '这一条不能再缩进了';
      setStatus(message);
      toast(message);
      return;
    }
    refreshAfterStructure();
    // 文本没变，只变了层级：保留光标偏移，缩进后还能接着往下写。
    render(owner.block.id, offset);
    sfx.docIndent(!event.shiftKey);
    setStatus(event.shiftKey ? '已升一级' : '已降一级');
    return;
  }
  if (event.key === 'Backspace' && !mod && !event.shiftKey) {
    const sel = window.getSelection();
    const collapsed = !sel || sel.rangeCount === 0 || sel.isCollapsed;
    const offset = caretOffset(text);
    // 行首退格：并入上一条（标准大纲编辑器的行为），而不是只删空行。
    if (collapsed && offset === 0) {
      event.preventDefault();
      writeBackText(text, owner);
      const merged = mergeBlockBackward(owner.node.note, owner.block.id);
      if (merged.ok) {
        refreshAfterStructure();
        render(merged.focusId, merged.caret);
        sfx.docRemove();
        setStatus('已并入上一条');
        return;
      }
      if (!currentText(text).length && !owner.block.children?.length) {
        const result = removeBlock(owner.node.note, owner.block.id);
        refreshAfterStructure();
        render(result.focusId || null, 'end');
        sfx.docRemove();
        setStatus('已删除空条目');
        return;
      }
      setStatus(merged.reason === 'root' ? '已经是第一条，没有可并入的上一条' : '这一条没法并入上一条');
      return;
    }
  }
  if (event.key === 'Backspace' && !mod && !currentText(text).length && !owner.block.children?.length) {
    event.preventDefault();
    const result = removeBlock(owner.node.note, owner.block.id);
    refreshAfterStructure();
    render(result.focusId || null, 'end');
    sfx.docRemove();
    setStatus('已删除空条目');
  }
}

// 勾选/取消一个叶子条目后，沿 DOM 向上刷新每条祖先条目显示的掌握百分比。
// 结构是「.doc-row 与 .doc-children 平级」：子行的父级是它前面那个 .doc-row。
function refreshAncestorRatios(row) {
  let children = row?.parentElement;
  while (children) {
    const parentRow = children.previousElementSibling;
    if (!parentRow || !parentRow.classList?.contains('doc-row')) break;
    const owner = ownerOf(parentRow.dataset.nid);
    const ratio = parentRow.querySelector(':scope > .doc-mastery-ratio');
    if (owner && ratio) ratio.textContent = `${Math.round(blockMasteryRatio(owner.block) * 100)}%`;
    children = parentRow.parentElement;
  }
}

function onDocClick(event) {
  const mastery = event.target.closest('[data-mastery]');
  if (mastery) {
    event.preventDefault();
    const blockId = mastery.dataset.mastery;
    let entity = getEntity(`h:${blockId}`);
    if (!entity) {
      refreshOutline();
      entity = getEntity(`h:${blockId}`);
    }
    if (!entity) return;
    const next = toggleMastery(entity);
    mastery.classList.toggle('on', next);
    mastery.setAttribute('aria-pressed', String(next));
    mastery.setAttribute('aria-label', next ? '取消掌握' : '标记为已掌握');
    mastery.title = next ? '取消掌握' : '标记为已掌握';
    const box = mastery.querySelector('.doc-mastery-box');
    if (box) box.textContent = next ? '✓' : '';
    // 这一条的掌握度变化会改变所有上层条目的百分比，一并刷新。
    refreshAncestorRatios(mastery.closest('.doc-row'));
    updateCourseMastery(mastery.closest('.doc-row')?.dataset.node);
    sfx.mastery(next);
    setStatus(next ? `已标记掌握「${entity.name}」` : `已取消掌握「${entity.name}」`);
    return;
  }
  const topicRel = event.target.closest('[data-topic-rel]');
  if (topicRel) {
    event.preventDefault();
    openTopicPop(topicRel.dataset.topicRel);
    return;
  }
  const nodeFold = event.target.closest('[data-fold-node]');
  if (nodeFold) {
    toggleNodeFold(nodeFold.dataset.foldNode);
    return;
  }
  const fold = event.target.closest('[data-fold]');
  if (fold) {
    toggleFold(fold.dataset.fold);
    return;
  }
  const add = event.target.closest('[data-add-node]');
  if (add) {
    addBlock(add.dataset.addNode);
  }
}

function onDocDoubleClick(event) {
  const head = event.target.closest('.doc-node-head');
  if (head) {
    // 双击课程标题改名 / 改标签；点在按钮、输入框上不触发。
    if (event.target.closest('button, input, select, a')) return;
    const section = head.closest('.doc-node');
    if (section) openNodePop(section.dataset.nodeId);
    return;
  }
  const handle = event.target.closest('.doc-handle');
  if (!handle) return;
  const row = handle.closest('.doc-row');
  const blockId = row && row.dataset.nid;
  if (!blockId) return;
  const owner = ownerOf(blockId);
  if (!owner) return;
  const entity = getEntity(`h:${owner.block.id}`);
  if (!entity) return;
  event.preventDefault();
  event.stopPropagation();
  closeGlobalDoc();
  enterLocal(entity.id, { from3D: false });
}

function onKeydownCapture(event) {
  if (!isOpen) return;
  // 编辑小浮层开着时，Esc 只关浮层，不关闭整份长卷。
  if (topicPop) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      closeTopicPop();
    }
    return;
  }
  if (nodePop) {
    // 确认框开着时，Esc 交给确认框自己处理。
    if (isConfirmOpen()) return;
    // 标签改名输入框里的 Esc 只取消改名。
    if (event.key === 'Escape' && event.target && event.target.closest && event.target.closest('.doc-tag-rename')) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      closeNodePop();
    }
    return;
  }
  if (event.key !== 'Escape') return;
  // 搜索框里的 Esc 只退出当前输入，不关闭整份长卷。
  const target = event.target;
  if (target && target.closest && target.closest('#docSearch')) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  closeGlobalDoc();
}

export function isGlobalDocOpen() {
  return isOpen;
}

// 撤销/重做等外部改动后，长卷是打开状态就按最新数据重绘（保留滚动位置）。
export function refreshGlobalDoc() {
  if (isOpen) render();
}

// 新建课程后定位到它：滚到可视区中间并短暂高亮，免得新建完找不到。
export function revealNode(nodeId) {
  if (!isOpen) return;
  render();
  const section = el.docBody.querySelector(`.doc-node[data-node-id="${cssEscape(nodeId)}"]`);
  if (!section) return;
  section.scrollIntoView({ block: 'center' });
  section.classList.add('is-new');
  setTimeout(() => section.classList.remove('is-new'), 1800);
}

// 单击选中节点后：打开长卷并定位到它的位置（课程滚到课程头，章节/知识点滚到那一行）。
export function openDocNote(entityId) {
  const entity = getEntity(entityId);
  if (!entity) return;
  if (!isOpen) openGlobalDoc();
  closeNodePop();
  closeTopicPop();
  if (!entity.blockId) {
    setNodeCollapsed(entity.id, false);
    revealNode(entity.id);
    return;
  }
  setNodeCollapsed(entity.courseId, false);
  expandPathTo(entity);
  render();
  const row = el.docBody.querySelector(`.doc-row[data-nid="${cssEscape(entity.blockId)}"]`);
  if (!row) return;
  row.scrollIntoView({ block: 'center' });
  row.classList.add('is-new');
  setTimeout(() => row.classList.remove('is-new'), 1800);
  setStatus(`已定位到「${entity.name}」`);
}

// 展开路径上所有折叠的祖先条目，否则目标行不会出现在 DOM 里。
function expandPathTo(entity) {
  const course = data.nodes.find((n) => n.id === entity.courseId);
  if (!course) return;
  const walk = (list) => {
    for (const block of list || []) {
      if (block.id === entity.blockId) return true;
      if (block.children && walk(block.children)) {
        block.collapsed = false;
        setBlockCollapsed(block.id, false);
        return true;
      }
    }
    return false;
  };
  walk(course.note || []);
}

export function openGlobalDoc() {
  if (isOpen) return;
  isOpen = true;
  setStatus('');
  render();
  el.docLayer.hidden = false;
  document.body.classList.add('doc-open');
  void el.docLayer.offsetWidth;
  el.docLayer.classList.add('open');
  el.docBody.scrollTop = 0;
  sfx.modal(true);
}

export function closeGlobalDoc() {
  if (!isOpen) return;
  isOpen = false;
  closeNodePop();
  closeTopicPop();
  endDrag();
  el.docLayer.classList.remove('open');
  el.docLayer.hidden = true;
  document.body.classList.remove('doc-open');
  sfx.modal(false);
}

export function bindGlobalDoc() {
  if (!el.docLayer) return;
  el.docClose.addEventListener('click', closeGlobalDoc);
  if (el.docSaveOrb) {
    el.docSaveOrb.addEventListener('click', () => {
      if (saveNow()) {
        setStatus('已保存');
        sfx.saved();
        toast('已保存修改');
      } else {
        setStatus('还没有知识库文件');
        sfx.saveFail();
        toast('还没有知识库文件：在「⋯ → 知识库路径」里新建或选一个 JSON 文件');
      }
    });
  }
  el.docCollapseAll.addEventListener('click', () => collapseAll(true));
  el.docExpandAll.addEventListener('click', () => collapseAll(false));
  if (el.docSearch) {
    el.docSearch.addEventListener('input', () => {
      // 输入变了就重置游标，下次回车从第一条匹配开始。
      searchQuery = '';
      clearSearchHits();
      setStatus('');
    });
    el.docSearch.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      searchDoc(event.shiftKey ? -1 : 1);
    });
  }
  el.docBody.addEventListener('input', onDocInput);
  el.docBody.addEventListener('keydown', onDocKeydown);
  el.docBody.addEventListener('paste', onDocPaste);
  el.docBody.addEventListener('click', onDocClick);
  el.docBody.addEventListener('dblclick', onDocDoubleClick);
  el.docBody.addEventListener('mousedown', (event) => {
    pressOnText = !!event.target.closest('.doc-text');
  });
  window.addEventListener(
    'mouseup',
    () => {
      pressOnText = false;
    },
    true
  );
  el.docBody.addEventListener('pointerdown', onRichPointerDown, true);
  el.docBody.addEventListener('focusout', onRichFocusOut);
  el.docBody.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove, { passive: false });
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerCancel);
  el.docLayer.addEventListener('dragleave', (event) => {
    if (!el.docLayer.contains(event.relatedTarget)) clearDropMarks();
  });
  // 编辑小浮层：点到浮层外面就收起。
  el.docLayer.addEventListener(
    'pointerdown',
    (event) => {
      if (nodePop && !nodePop.contains(event.target)) closeNodePop();
      // 点 ⌁ 按钮本身会重新打开关系浮层，所以不算「点到外面」。
      if (topicPop && !topicPop.contains(event.target) && !event.target.closest('.doc-rel')) {
        closeTopicPop();
      }
    },
    true
  );
  document.addEventListener('keydown', onKeydownCapture, true);
}