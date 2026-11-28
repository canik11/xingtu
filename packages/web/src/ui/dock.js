// 底部 Dock：显示当前选中的课程 / 章节 / 知识点，并提供「在长卷中编辑」入口。
// 侧栏已移除：所有编辑都发生在星河长卷里，Dock 只负责选中反馈。
import { el, setDockVisible } from '../lib/dom.js';
import { ui } from '../state.js';
import { index } from '../store.js';
import { courseOf, getEntity, topicEdgesFor } from '../outline.js';
import { hasRichText, renderRichText } from '../math/rich-text.js';

/** 选中实体（课程或标题；null 表示取消）。 */
export function selectNode(id) {
  ui.selection = id && getEntity(id) ? id : null;
  updateDock();
}

/** 底部 Dock 同步。 */
export function updateDock() {
  const entity = ui.selection ? getEntity(ui.selection) : null;
  if (!entity) {
    setDockVisible(false);
    return;
  }
  const course = entity.level === 1 ? entity.node : courseOf(entity.id);
  const cat = course ? index.getCategory(course.cat) : null;
  const relCount = entity.level === 1
    ? course
      ? index.edgesOf(course.id).length
      : 0
    : topicEdgesFor(entity.id).length;
  // 名称里可能有 $公式$：Dock 是 HTML 卡片，直接交给 KaTeX 排版。
  if (entity.name && hasRichText(entity.name)) el.dockName.innerHTML = renderRichText(entity.name);
  else el.dockName.textContent = entity.name;
  el.dockMeta.textContent =
    entity.level === 1
      ? `${cat ? cat.name : '未分类'} · ${relCount} 条关联 · ${course ? course.noteCount || 0 : 0} 条笔记`
      : `${course ? course.name : '课程'} · ${entity.level === 2 ? '二级章节' : '三级知识点'} · ${relCount} 条关联`;
  setDockVisible(true);
}
