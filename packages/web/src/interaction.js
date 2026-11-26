// 画布交互：3D 球体旋转 / 单击选中 / 双击进入局部 3D，节点下钻与缩放。
import { screenToWorld, zoomAt, center3DScene, worldToScreen } from './camera.js';
import { el } from './lib/dom.js';
import { cam, ui, view } from './state.js';
import { openAddNode, closeAddModal, isMenuOpen, closeMenu, deleteSelected } from './actions.js';
import { undo, redo } from './store.js';
import { toast } from './ui/feedback.js';
import { openPanel, closePanel, selectNode, isPanelOpen } from './ui/panel.js';
import { isAddOpen } from './ui/add-modal.js';
import { nodeAt3D, rotateScene, rotateFocus, moveSphereNode } from './hierarchy.js';
import { enterLocal, back } from './navigation.js';
import { nodeAtFocus, edgeAtFocus, fitFocus, moveFocusNode, projectFocusNode, spinTurn, snapTurn, dragTurn, getFocus } from './focus.js';
import * as sfx from './audio/sfx.js';

/** 选中一颗星时按它的层级和屏幕位置发声。 */
function playSelect(hit, x) {
  if (!hit) return;
  const level = hit.level || (hit.kind === 'chapter' ? 2 : 1);
  const pan = (x / Math.max(1, view.w)) * 1.4 - 0.7;
  sfx.select(level, pan);
}

/** 屏幕坐标命中当前的局部图节点（兼容旧调试接口）。 */
export function nodeAtScreen(x, y) {
  return nodeAtFocus(x, y);
}

/** 高亮当前悬停边（仅局部标题图）。 */
function updateHoverEdge() {
  if (ui.level !== 'local') {
    ui.hoverEdge = null;
    return;
  }
  ui.hoverEdge = edgeAtFocus(ui.pointer.x, ui.pointer.y);
}

function hover3D(x, y) {
  const hit = nodeAt3D(x, y);
  ui.hover = hit || null;
  return hit;
}

/** 局部图节点：双击课程打开笔记，章节继续下钻，知识点打开侧栏。 */
function openFocusNode(node) {
  const entity = node && node.entity;
  if (!entity) return;
  // 转场从被点节点处展开，而不是屏幕中心。
  const fp = node.kind === 'external' ? null : worldToScreen(projectFocusNode(node).x, projectFocusNode(node).y);
  const origin = fp ? { x: fp.x, y: fp.y } : undefined;
  if (node.kind === 'external') {
    // 外部节点属于另一门课程/章节：直接切到它的局部图。
    enterLocal(entity.id, { from3D: false, origin });
    return;
  }
  if (entity.level === 1) {
    openPanel(entity.id);
  } else if (entity.level === 2) {
    enterLocal(entity.id, { from3D: false, openSidebar: true, origin });
  } else if (entity.id !== ui.focusId) {
    // 三级知识点：进入以它为中心的同章关系图，和章节下钻保持一致。
    enterLocal(entity.id, { from3D: false, openSidebar: true, origin });
  } else {
    openPanel(entity.id);
  }
}
// 双转盘：判断指针是否落在左右转盘的环带里。
function turnZoneAt(sx, sy) {
  const graph = getFocus();
  if (!graph || !graph.turn) return null;
  const cp = projectFocusNode(graph.center);
  const cs = worldToScreen(cp.x, cp.y);
  const d = Math.hypot(sx - cs.x, sy - cs.y);
  const r = 300 * cam.scale;
  if (d < r * 0.5 || d > r * 1.45) return null;
  if (sx < cs.x - 20 && graph.leftCount) return 'spinLeft';
  if (sx > cs.x + 20 && graph.rightCount) return 'spinRight';
  return null;
}

// 转盘吸附后把中间的那个节点设为选中。
function syncTurnSelection(side) {
  const graph = getFocus();
  if (!graph) return;
  const ring = side === 'left' ? graph.leftRing : graph.rightRing;
  if (!ring || !ring.length) return;
  const at = Math.round(side === 'left' ? graph.turn.leftTarget : graph.turn.rightTarget);
  const node = ring[Math.max(0, Math.min(ring.length - 1, at))];
  if (node) ui.selection = node.id;
}


/** 绑定画布与全局事件。 */
export function bindInteraction() {
  const canvas = el.stage;

  window.addEventListener('resize', () => {
    const oldW = view.w;
    const oldH = view.h;
    if (typeof window.__resizeStage === 'function') window.__resizeStage();
    if (ui.level !== 'local') {
      const radius = ui.level === 'inner' ? 250 : ui.spherePuffTarget > 0.5 ? 430 : 300;
      center3DScene(false, radius);
      return;
    }
    if (ui.focusGraph) {
      // 宽度变化后按新的可视区重新适配；比简单平移更符合标题图的阅读方式。
      const dx = (oldW - view.w) / (2 * cam.scale);
      const dy = (oldH - view.h) / (2 * cam.scale);
      cam.x += dx;
      cam.y += dy;
      cam.tx = cam.x;
      cam.ty = cam.y;
      fitFocus(false);
      return;
    }
    cam.x += (oldW - view.w) / (2 * cam.scale);
    cam.y += (oldH - view.h) / (2 * cam.scale);
    cam.tx = cam.x;
    cam.ty = cam.y;
  });

  canvas.addEventListener('pointerdown', (e) => {
    ui.pointer.x = e.clientX;
    ui.pointer.y = e.clientY;

    if (e.button === 2) {
      e.preventDefault();
      ui.dragNode = {
        mode: 'pan',
        hit: null,
        startX: e.clientX,
        startY: e.clientY,
        lastX: e.clientX,
        lastY: e.clientY,
        camX: cam.x,
        camY: cam.y,
        moved: false,
        id: e.pointerId
      };
      ui.orbitDrag = { id: e.pointerId, hit: null };
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch (err) {
        /* ignore */
      }
      return;
    }
    if (e.button !== 0) return;

    if (ui.level !== 'local') {
      const hit = nodeAt3D(e.clientX, e.clientY);
      if (hit) {
        selectNode(hit.id);
        playSelect(hit, e.clientX);
      }
      // 球体空白拖动旋转；拖动节点移动。
      const mode = hit && ui.level === 'sphere' ? 'node3d' : 'orbit';
      ui.dragNode = {
        mode,
        hit,
        startX: e.clientX,
        startY: e.clientY,
        lastX: e.clientX,
        lastY: e.clientY,
        camX: cam.x,
        camY: cam.y,
        moved: false,
        id: e.pointerId
      };
      ui.orbitDrag = { id: e.pointerId, hit };
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch (err) {
        /* ignore */
      }
      return;
    }

    const hit = nodeAtFocus(e.clientX, e.clientY);
    if (hit) {
      selectNode(hit.id);
      playSelect(hit, e.clientX);
    }
    const spinMode = hit ? null : turnZoneAt(e.clientX, e.clientY);
    ui.dragNode = {
      mode: hit ? 'node' : spinMode || 'rotate',
      hit,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      camX: cam.x,
      camY: cam.y,
      moved: false,
      id: e.pointerId
    };
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch (err) {
      /* 某些浏览器在合成事件下会抛错，忽略 */
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    ui.pointer.x = e.clientX;
    ui.pointer.y = e.clientY;
    const drag = ui.dragNode;
    if (drag && drag.id === e.pointerId) {
      if (drag.mode === 'node3d') {
        const dx = e.clientX - drag.lastX;
        const dy = e.clientY - drag.lastY;
        drag.lastX = e.clientX;
        drag.lastY = e.clientY;
        if (!drag.moved && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > 4) {
          drag.moved = true;
          canvas.classList.add('grabbing');
        }
        if (drag.moved) moveSphereNode(drag.hit, dx, dy);
        return;
      }

      if (drag.mode === 'orbit') {
        const dx = e.clientX - drag.lastX;
        const dy = e.clientY - drag.lastY;
        drag.lastX = e.clientX;
        drag.lastY = e.clientY;
        if (!drag.moved && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > 4) {
          drag.moved = true;
          canvas.classList.add('grabbing');
        }
        if (drag.moved) {
          rotateScene(dx, dy);
          canvas.classList.add('grabbing');
        }
        return;
      }

      if (drag.mode === 'node') {
        const dx = e.clientX - drag.lastX;
        const dy = e.clientY - drag.lastY;
        drag.lastX = e.clientX;
        drag.lastY = e.clientY;
        if (!drag.moved && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > 4) {
          drag.moved = true;
          canvas.classList.add('grabbing');
        }
        if (drag.moved) moveFocusNode(drag.hit, dx, dy);
        return;
      }

      if (drag.mode === 'spinLeft' || drag.mode === 'spinRight') {
        const dx = e.clientX - drag.lastX;
        drag.lastX = e.clientX;
        if (!drag.moved && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > 4) {
          drag.moved = true;
          canvas.classList.add('grabbing');
        }
        if (drag.moved) dragTurn(drag.mode === 'spinLeft' ? 'left' : 'right', -dx / (55 * cam.scale));
        return;
      }

      if (drag.mode === 'rotate') {
        const dx = e.clientX - drag.lastX;
        const dy = e.clientY - drag.lastY;
        drag.lastX = e.clientX;
        drag.lastY = e.clientY;
        if (!drag.moved && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > 4) {
          drag.moved = true;
          canvas.classList.add('grabbing');
        }
        if (drag.moved) rotateFocus(dx, dy);
        return;
      }
      if (drag.mode !== 'pan') return;
      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;
      if (!drag.moved && Math.hypot(dx, dy) > 4) {
        drag.moved = true;
        canvas.classList.add('grabbing');
      }
      if (drag.moved) {
        cam.x = cam.tx = drag.camX - dx / cam.scale;
        cam.y = cam.ty = drag.camY - dy / cam.scale;
      }
      return;
    }

    if (ui.level !== 'local') {
      const hit = hover3D(e.clientX, e.clientY);
      canvas.classList.toggle('pointer', !!hit);
      return;
    }
    const hit = nodeAtFocus(e.clientX, e.clientY);
    ui.hover = hit;
    canvas.classList.toggle('pointer', !!hit);
    updateHoverEdge();
  });

  const endDrag = (e) => {
    const drag = ui.dragNode;
    if (!drag || drag.id !== e.pointerId) return;
    ui.dragNode = null;
    ui.orbitDrag = null;
    canvas.classList.remove('grabbing');
    try {
      canvas.releasePointerCapture(e.pointerId);
    } catch (err) {
      /* ignore */
    }

    if (drag.mode === 'spinLeft' || drag.mode === 'spinRight') {
      const side = drag.mode === 'spinLeft' ? 'left' : 'right';
      snapTurn(side);
      syncTurnSelection(side);
      return;
    }

    if (drag.mode === 'orbit') {
      if (!drag.moved && drag.hit) selectNode(drag.hit.id);
      else if (!drag.moved && !drag.hit) clearSelection();
      return;
    }
    if (drag.mode === 'rotate' && !drag.moved && !drag.hit) clearSelection();
  };

  function clearSelection() {
    if (ui.innerSelection) ui.innerSelection = null;
    if (ui.selection) {
      selectNode(null);
      sfx.deselect();
    }
    if (isPanelOpen()) closePanel();
  }
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('pointerleave', () => {
    if (!ui.dragNode) {
      ui.hover = null;
      ui.hoverEdge = null;
      canvas.classList.remove('pointer');
    }
  });

  canvas.addEventListener('dblclick', (e) => {
    if (ui.level !== 'local') {
      const hit = nodeAt3D(e.clientX, e.clientY);
      if (!hit) return;
      enterLocal(hit.id, {
        from3D: true,
        openSidebar: hit.kind === 'chapter',
        origin: { x: e.clientX, y: e.clientY }
      });
      return;
    }
    const hit = nodeAtFocus(e.clientX, e.clientY);
    if (hit) {
      openFocusNode(hit);
    } else {
      const w = screenToWorld(e.clientX, e.clientY);
      openAddNode([w.x, w.y]);
    }
  });

  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const graph = ui.level === 'local' ? getFocus() : null;
      if (graph && graph.turn) {
        const cp = projectFocusNode(graph.center);
        const cs = worldToScreen(cp.x, cp.y);
        const dir = e.deltaY > 0 ? 1 : -1;
        if (e.clientX < cs.x - 30 && graph.leftCount) {
          const node = spinTurn('left', dir);
          if (node) {
            ui.selection = node.id;
            playSelect(node, e.clientX);
          }
          return;
        }
        if (e.clientX > cs.x + 30 && graph.rightCount) {
          const node = spinTurn('right', dir);
          if (node) {
            ui.selection = node.id;
            playSelect(node, e.clientX);
          }
          return;
        }
      }
    },
    { passive: false }
  );

  canvas.addEventListener('contextmenu', (e) => {
    e.preventDefault();
  });

  document.addEventListener('keydown', (e) => {
    const textField = (target) => {
      if (!target) return false;
      const tag = target.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
    };
    const mod = e.ctrlKey || e.metaKey;
    // 长卷/面板的大纲行是 contenteditable，但它们的编辑是「整块重绘 + 快照撤销」，
    // 浏览器原生撤销在重绘后就失效了，所以这里必须把撤销交还给应用自己的 undo 栈。
    const outlineField = !!(e.target && e.target.closest && e.target.closest('.doc-text'));
    if (mod && !e.altKey && (!textField(e.target) || outlineField)) {
      const key = e.key.toLowerCase();
      if (key === 'z' && !e.shiftKey) {
        e.preventDefault();
        const ok = undo();
        toast(ok ? '已撤销' : '没有可撤销的操作');
        if (ok) sfx.undo();
        return;
      }
      if (key === 'y' || (key === 'z' && e.shiftKey)) {
        e.preventDefault();
        const ok = redo();
        toast(ok ? '已重做' : '没有可重做的操作');
        if (ok) sfx.redo();
        return;
      }
    }
    if (e.key === 'Delete' && !mod && !e.altKey && !textField(e.target)) {
      e.preventDefault();
      deleteSelected();
      return;
    }
    if (e.key === 'Escape') {
      if (isAddOpen()) {
        closeAddModal();
        return;
      }
      if (isMenuOpen()) {
        closeMenu();
        return;
      }
      if (isPanelOpen()) {
        closePanel();
        return;
      }
      if (ui.level === 'local') {
        if (back()) return;
      }
      if (ui.selection) {
        selectNode(null);
        return;
      }
    }
    });
}

export { openPanel };