// 给 interaction.js 打双转盘补丁：滚轮切换转盘、拖拽旋转转盘。
const fs = require('fs');

const p = 'D:/xingtu/packages/web/src/interaction.js';
let lines = fs.readFileSync(p, 'utf8').split(/\r?\n/);
const must = (pred, name) => {
  const i = lines.findIndex(pred);
  if (i < 0) throw new Error('missing: ' + name);
  return i;
};

// 1) import 增加转盘 API
const iImport = must((l) => l.includes("from './focus.js';"), 'focus import');
lines[iImport] = lines[iImport].replace(
  'projectFocusNode }',
  'projectFocusNode, spinTurn, snapTurn, dragTurn, getFocus }'
);

// 2) pointerdown：空白处落在左右转盘环带时进入 spin 模式
const iMode = must((l) => l.includes("mode: hit ? 'node' : 'rotate',"), 'drag mode');
lines[iMode] = lines[iMode].replace("mode: hit ? 'node' : 'rotate',", "mode: hit ? 'node' : spinMode || 'rotate',");
lines.splice(iMode - 1, 0, '    const spinMode = hit ? null : turnZoneAt(e.clientX, e.clientY);');

// 3) pointermove：spin 分支（放在 rotate 分支之前）
const iRot = must((l) => l === "      if (drag.mode === 'rotate') {", 'pointermove rotate');
lines.splice(
  iRot,
  0,
  "      if (drag.mode === 'spinLeft' || drag.mode === 'spinRight') {",
  '        const dx = e.clientX - drag.lastX;',
  '        drag.lastX = e.clientX;',
  '        if (!drag.moved && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > 4) {',
  '          drag.moved = true;',
  "          canvas.classList.add('grabbing');",
  '        }',
  '        if (drag.moved) dragTurn(drag.mode === \'spinLeft\' ? \'left\' : \'right\', -dx / (55 * cam.scale));',
  '        return;',
  '      }',
  ''
);

// 4) endDrag：spin 松手吸附并同步选中
const iOrbit = must((l) => l === "    if (drag.mode === 'orbit') {", 'endDrag orbit');
lines.splice(
  iOrbit,
  0,
  "    if (drag.mode === 'spinLeft' || drag.mode === 'spinRight') {",
  "      const side = drag.mode === 'spinLeft' ? 'left' : 'right';",
  '      snapTurn(side);',
  '      syncTurnSelection(side);',
  '      return;',
  '    }',
  ''
);

// 5) wheel：左右转盘区域滚轮切换，其余保持缩放
const iZoom = must((l) => l.includes('zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.0011));'), 'wheel zoom');
lines.splice(
  iZoom,
  1,
  '      const graph = ui.level === \'local\' ? getFocus() : null;',
  '      if (graph && graph.turn) {',
  '        const cp = projectFocusNode(graph.center);',
  '        const cs = worldToScreen(cp.x, cp.y);',
  '        const dir = e.deltaY > 0 ? 1 : -1;',
  '        if (e.clientX < cs.x - 30 && graph.leftCount) {',
  "          const node = spinTurn('left', dir);",
  '          if (node) {',
  '            ui.selection = node.id;',
  '            playSelect(node, e.clientX);',
  '          }',
  '          return;',
  '        }',
  '        if (e.clientX > cs.x + 30 && graph.rightCount) {',
  "          const node = spinTurn('right', dir);",
  '          if (node) {',
  '            ui.selection = node.id;',
  '            playSelect(node, e.clientX);',
  '          }',
  '          return;',
  '        }',
  '      }'
);

// 6) 顶部辅助函数
const iBind = must((l) => l.includes('export function bindInteraction()'), 'bindInteraction');
lines.splice(
  iBind - 2,
  0,
  '// 双转盘：判断指针是否落在左右转盘的环带里。',
  'function turnZoneAt(sx, sy) {',
  '  const graph = getFocus();',
  '  if (!graph || !graph.turn) return null;',
  '  const cp = projectFocusNode(graph.center);',
  '  const cs = worldToScreen(cp.x, cp.y);',
  '  const d = Math.hypot(sx - cs.x, sy - cs.y);',
  '  const r = 300 * cam.scale;',
  '  if (d < r * 0.5 || d > r * 1.45) return null;',
  '  if (sx < cs.x - 20 && graph.leftCount) return \'spinLeft\';',
  '  if (sx > cs.x + 20 && graph.rightCount) return \'spinRight\';',
  '  return null;',
  '}',
  '',
  '// 转盘吸附后把中间的那个节点设为选中。',
  'function syncTurnSelection(side) {',
  '  const graph = getFocus();',
  '  if (!graph) return;',
  "  const ring = side === 'left' ? graph.leftRing : graph.rightRing;",
  '  if (!ring || !ring.length) return;',
  "  const at = Math.round(side === 'left' ? graph.turn.leftTarget : graph.turn.rightTarget);",
  '  const node = ring[Math.max(0, Math.min(ring.length - 1, at))];',
  '  if (node) ui.selection = node.id;',
  '}',
  ''
);

fs.writeFileSync(p, lines.join('\n'), 'utf8');
console.log('patched interaction.js');
