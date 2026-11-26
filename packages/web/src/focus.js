// 局部 3D 关系图：双转盘布局。
// 每一级 = 中心节点 + 左侧「外部关系」转盘 + 右侧「下级节点」转盘；
// 右侧选中项再向外展开一层（章节 → 知识点）。几何用 XY 平面上的圆弧，
// 投影时由 focusRot 提供轻微的 3D 倾斜。
import { cam, ui } from './state.js';
import { data } from './store.js';
import { worldToScreen, fitFocusView } from './camera.js';
import {
  getOutline,
  getEntity,
  pointsOf,
  chaptersOf,
  pathOf
} from './outline.js';
import { projectPoint } from './hierarchy.js';

// 左侧外部关系转盘
const TURN_L_RADIUS = 300;
const TURN_L_SPAN = 1.02; // 约 58°
// 右侧下级转盘
const TURN_R_RADIUS = 300;
const TURN_R_SPAN = 1.16; // 约 66°
// 选中章节向外展开的知识点弧
const POINT_RING_R = 500;
const POINT_STEP = 0.135; // 知识点之间的弧度
const DEPTH_R = 780;

// 兼容旧导出
const EXTERNAL_R = 640;
const CHAPTER_R = 340;

let focusGraph = null;
/** 用户手动拖过的节点位置（本次会话内保留，重建关系图时不丢）。 */
const manualPositions = new Map();

function positionKey(focusId, nodeId) {
  return `${focusId}|${nodeId}`;
}

/** 清除某个焦点图里用户手动拖动过的位置；不传则清除全部。 */
export function clearManualPositions(focusId) {
  if (!focusId) {
    manualPositions.clear();
    return;
  }
  const prefix = `${focusId}|`;
  for (const key of [...manualPositions.keys()]) {
    if (key.startsWith(prefix)) manualPositions.delete(key);
  }
}

function trim(text, max = 26) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

/** 转盘上某个槽位当前的角度。 */
function ringAngle(base, slot, count, offset, span) {
  const n = Math.max(2, count);
  const step = span / (n - 1);
  return base + (slot - offset) * step;
}

/** 弧上的采样点（画转盘轨道、知识点外弧）。 */
function arcPoints(base, span, radius, offset = 0, segments = 36) {
  const pts = [];
  for (let k = 0; k <= segments; k++) {
    const a = base - span / 2 + (span * k) / segments;
    pts.push({ x: Math.cos(a) * radius, y: Math.sin(a) * radius, z: 0 });
  }
  return pts;
}

function addNode(nodes, node) {
  nodes.push(node);
  return node;
}

function addEdge(edges, map, a, b, label, kind) {
  if (!a || !b || a.id === b.id) return;
  const key = a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`;
  const existing = map.get(key);
  if (existing) {
    if (kind === 'topic' && !existing.label) {
      existing.label = label || '相关';
      existing.kind = 'topic';
    }
    return;
  }
  const e = { a: a.id, b: b.id, label: label || '', kind, pa: a, pb: b };
  edges.push(e);
  map.set(key, e);
}

function addPointNode(nodes, edges, edgeMap, parent, point, ring, slot, groupSlot, groupCount, labelMax) {
  const node = addNode(nodes, {
    id: point.id,
    entity: point,
    kind: 'point',
    level: 3,
    label: trim(point.name, labelMax),
    name: point.name,
    x: parent.x,
    y: parent.y,
    z: parent.z,
    r: 4.0,
    chapterId: parent.id,
    ring,
    slot,
    groupSlot,
    groupCount
  });
  addEdge(edges, edgeMap, parent, node, '', 'hierarchy');
  return node;
}

/** 世界坐标 -> 当前 focusRot 下的投影坐标。 */
export function projectFocusNode(n) {
  return projectPoint(
    { x: n.x || 0, y: n.y || 0, z: n.z || 0 },
    ui.focusRot,
    DEPTH_R
  );
}

/**
 * 记录局部图节点当前的屏幕坐标，回到星海时让球体节点从这里飞入。
 * 只用于 WebGL 的屏幕位置插值，不影响焦点的投影逻辑。
 */
export function captureFocusScreenMap() {
  const graph = ui.focusGraph;
  if (!graph) return null;
  const map = new Map();
  for (const n of graph.nodes) {
    const p = projectFocusNode(n);
    const s = worldToScreen(p.x, p.y);
    map.set(n.id, { x: s.x, y: s.y });
  }
  return map;
}

/**
 * 让节点跟随鼠标在屏幕平面内移动；反解 focusRot，得到世界坐标增量。
 * 这样无论球体转到哪个角度，节点都会跟着指针走。
 */
export function moveFocusNode(node, dxScreen, dyScreen) {
  if (!node) return;
  const p = projectFocusNode(node);
  const factor = Math.max(0.001, cam.scale * (p.persp || 1));
  const x1 = dxScreen / factor;
  const y1 = dyScreen / factor;

  const cx = Math.cos(ui.focusRot.x);
  const sx = Math.sin(ui.focusRot.x);
  const cy = Math.cos(ui.focusRot.y);
  const sy = Math.sin(ui.focusRot.y);

  // 反解 forward projectPoint()：屏幕平面内的位移对应世界坐标的哪个方向。
  const wy = y1 * cx;
  const z1 = -y1 * sx;
  const wx = x1 * cy + z1 * sy;
  const wz = -x1 * sy + z1 * cy;

  node.x += wx;
  node.y += wy;
  node.z += wz;

  // 别拖得太远，远离视野就不好找回来了。
  const dist = Math.hypot(node.x, node.y, node.z);
  const limit = 560;
  if (dist > limit) {
    const k = limit / dist;
    node.x *= k;
    node.y *= k;
    node.z *= k;
  }

  if (ui.focusId) {
    manualPositions.set(positionKey(ui.focusId, node.id), {
      x: node.x,
      y: node.y,
      z: node.z
    });
  }
}

function projectedNodes(graph) {
  return graph.nodes.map((n) => {
    const p = projectFocusNode(n);
    return { ...n, x: p.x, y: p.y, z: p.z, depth: p.depth };
  });
}

/**
 * 刷新转盘位置：把连续旋转 offset 追到目标值，重算每个节点的坐标。
 * 渲染层每帧调用（dt 毫秒）。返回当前是否有动画在跑。
 */
export function updateTurnLayout(graph, dt = 16) {
  if (!graph || !graph.turn) return false;
  const t = graph.turn;
  const k = 1 - Math.pow(0.0009, Math.min(64, Math.max(4, dt)) / 120);
  t.left += (t.leftTarget - t.left) * k;
  t.right += (t.rightTarget - t.right) * k;
  if (Math.abs(t.leftTarget - t.left) < 0.001) t.left = t.leftTarget;
  if (Math.abs(t.rightTarget - t.right) < 0.001) t.right = t.rightTarget;
  const moving = t.left !== t.leftTarget || t.right !== t.rightTarget;

  const leftCount = Math.max(1, graph.leftCount);
  const rightCount = Math.max(1, graph.rightCount);
  t.left = clamp(t.left, 0, Math.max(0, leftCount - 1));
  t.right = clamp(t.right, 0, Math.max(0, rightCount - 1));

  // 右侧被转到中轴的章节：它的知识点向外展开。
  const sel = clamp(Math.round(t.right), 0, Math.max(0, rightCount - 1));
  graph.selectedSlot = sel;
  const arcAngle = ringAngle(0, sel, rightCount, t.right, TURN_R_SPAN);
  graph.arcAngle = arcAngle;
  graph.arcCenter = {
    x: Math.cos(arcAngle) * POINT_RING_R,
    y: Math.sin(arcAngle) * POINT_RING_R,
    z: 0
  };

  for (const n of graph.nodes) {
    if (n.ring === 'left') {
      const a = ringAngle(Math.PI, n.slot, leftCount, t.left, TURN_L_SPAN);
      n.angle = a;
      n.spin = Math.abs(n.slot - t.left);
      n.x = Math.cos(a) * TURN_L_RADIUS;
      n.y = Math.sin(a) * TURN_L_RADIUS;
      n.z = 0;
    } else if (n.ring === 'right') {
      const a = ringAngle(0, n.slot, rightCount, t.right, TURN_R_SPAN);
      n.angle = a;
      n.spin = Math.abs(n.slot - t.right);
      n.x = Math.cos(a) * TURN_R_RADIUS;
      n.y = Math.sin(a) * TURN_R_RADIUS;
      n.z = 0;
    } else if (n.ring === 'arc') {
      // 只有当前选中章节的知识点在外弧上，其余收缩回章节节点并隐藏。
      const isSel = n.groupSlot === sel;
      n.show = isSel;
      if (isSel) {
        const count = Math.max(1, n.groupCount);
        const off = (n.slot - (count - 1) / 2) * POINT_STEP;
        const a = arcAngle + off;
        n.angle = a;
        n.spin = Math.abs(off);
        n.x = Math.cos(a) * POINT_RING_R;
        n.y = Math.sin(a) * POINT_RING_R;
        n.z = 0;
      } else {
        const parent = graph.byId.get(n.chapterId);
        if (parent) {
          n.x = parent.x;
          n.y = parent.y;
          n.z = parent.z;
        }
      }
    }
  }
  return moving;
}

/** 滚轮/点击让某一侧转盘转一格（dir=-1 向上一格）。 */
export function spinTurn(side, dir) {
  const graph = getFocus();
  if (!graph || !graph.turn) return null;
  const count = side === 'left' ? graph.leftCount : graph.rightCount;
  if (!count) return null;
  if (side === 'left') {
    graph.turn.leftTarget = clamp(Math.round(graph.turn.left) + dir, 0, count - 1);
  } else {
    graph.turn.rightTarget = clamp(Math.round(graph.turn.right) + dir, 0, count - 1);
  }
  const sel = clamp(Math.round(side === 'left' ? graph.turn.leftTarget : graph.turn.rightTarget), 0, count - 1);
  const ring = side === 'left' ? graph.leftRing : graph.rightRing;
  return ring[sel] || null;
}

/** 拖拽转盘后吸附到最近槽位。 */
export function snapTurn(side) {
  const graph = getFocus();
  if (!graph || !graph.turn) return;
  if (side === 'left') {
    graph.turn.leftTarget = clamp(Math.round(graph.turn.left), 0, Math.max(0, graph.leftCount - 1));
  } else {
    graph.turn.rightTarget = clamp(Math.round(graph.turn.right), 0, Math.max(0, graph.rightCount - 1));
  }
}

/** 拖拽时连续旋转（offset 直接改）。 */
export function dragTurn(side, deltaSlots) {
  const graph = getFocus();
  if (!graph || !graph.turn) return;
  if (side === 'left') {
    graph.turn.left = clamp(graph.turn.left + deltaSlots, 0, Math.max(0, graph.leftCount - 1));
    graph.turn.leftTarget = graph.turn.left;
  } else {
    graph.turn.right = clamp(graph.turn.right + deltaSlots, 0, Math.max(0, graph.rightCount - 1));
    graph.turn.rightTarget = graph.turn.right;
  }
}

/**
 * 构建局部 3D 关系图。
 * @param {string} focusId 课程 id 或 `h:<blockId>`
 */
export function buildFocus(focusId) {
  const entity = getEntity(focusId);
  if (!entity) {
    ui.focusGraph = null;
    focusGraph = null;
    return null;
  }

  const nodes = [];
  const edges = [];
  const tracks = [];
  const edgeMap = new Map();
  const center = addNode(nodes, {
    id: entity.id,
    entity,
    kind: entity.level === 1 ? 'course' : entity.level === 2 ? 'chapter' : 'point',
    level: entity.level,
    label: entity.name,
    name: entity.name,
    x: 0,
    y: 0,
    z: 0,
    r: entity.level === 1 ? 12 : entity.level === 2 ? 8.6 : 6,
    ring: 'center'
  });

  // 右侧转盘：课程 → 章节、章节 → 知识点、知识点 → 同章兄弟。
  let rightEntities = [];
  if (entity.level === 1) {
    rightEntities = chaptersOf(entity.id);
  } else if (entity.level === 2) {
    rightEntities = pointsOf(entity.id);
  } else {
    const chapter = getEntity(entity.parentId);
    rightEntities = chapter ? pointsOf(chapter.id).filter((p) => p.id !== entity.id) : [];
  }

  const rightRing = [];
  rightEntities.forEach((item, i) => {
    const node = addNode(nodes, {
      id: item.id,
      entity: item,
      kind: entity.level === 1 ? 'chapter' : 'point',
      level: entity.level === 1 ? 2 : 3,
      label: trim(item.name, entity.level === 1 ? 30 : 26),
      name: item.name,
      x: 0,
      y: 0,
      z: 0,
      r: entity.level === 1 ? 7.4 : 4.6,
      ring: 'right',
      slot: i,
      spin: i
    });
    addEdge(edges, edgeMap, center, node, '', 'hierarchy');
    rightRing.push(node);
  });

  // 一级课程：每个章节的知识点都建出来，只有选中章节的在外弧展开。
  if (entity.level === 1) {
    rightEntities.forEach((chapter, ci) => {
      const parent = rightRing[ci];
      const pts = pointsOf(chapter.id);
      pts.forEach((point, j) => {
        addPointNode(
          nodes,
          edges,
          edgeMap,
          parent,
          point,
          'arc',
          j,
          ci,
          pts.length,
          16
        );
      });
    });
  }

  // 左侧转盘：与当前图里可见实体有跨块关系的实体（外部课程/章节/知识点）。
  const visible = new Set(nodes.map((n) => n.id));
  const externals = new Map();
  const outline = getOutline();
  const topicEdges = [...outline.topicEdges, ...(outline.crossEdges || [])];
  const pushExternal = (otherId, kind) => {
    if (visible.has(otherId) || externals.has(otherId)) return;
    const other = getEntity(otherId);
    if (!other) return;
    const node = addNode(nodes, {
      id: other.id,
      entity: other,
      kind,
      level: other.level,
      label: trim(other.name, 24),
      name: other.name,
      x: 0,
      y: 0,
      z: 0,
      r: kind === 'external' ? 3.8 : 4.2,
      ring: 'left',
      slot: 0,
      spin: 0
    });
    externals.set(otherId, node);
  };

  for (const edge of topicEdges) {
    const hasA = visible.has(edge.a);
    const hasB = visible.has(edge.b);
    if (hasA && hasB) {
      addEdge(edges, edgeMap, nodes.find((n) => n.id === edge.a), nodes.find((n) => n.id === edge.b), edge.label, 'topic');
      continue;
    }
    if (!hasA && !hasB) continue;
    const outsideId = hasA ? edge.b : edge.a;
    const insideId = hasA ? edge.a : edge.b;
    pushExternal(outsideId, 'external');
    const inside = nodes.find((n) => n.id === insideId);
    const outside = externals.get(outsideId);
    if (inside && outside) addEdge(edges, edgeMap, inside, outside, edge.label, 'topic');
  }

  for (const edge of data.edges) {
    if (visible.has(edge.a) && visible.has(edge.b)) {
      addEdge(edges, edgeMap, nodes.find((n) => n.id === edge.a), nodes.find((n) => n.id === edge.b), edge.label, 'course');
      continue;
    }
    if (entity.level !== 1) continue;
    const otherId = edge.a === entity.id ? edge.b : edge.b === entity.id ? edge.a : null;
    if (!otherId || visible.has(otherId)) continue;
    pushExternal(otherId, 'course');
    const outside = externals.get(otherId);
    if (outside) addEdge(edges, edgeMap, center, outside, edge.label, 'course');
  }

  const leftRing = [...externals.values()].sort((a, b) => a.id.localeCompare(b.id));
  leftRing.forEach((node, i) => {
    node.slot = i;
    node.spin = i;
  });

  // 转盘轨道
  tracks.push({ kind: 'arc', side: 'left', base: Math.PI, span: TURN_L_SPAN, radius: TURN_L_RADIUS, rgb: [120, 168, 236] });
  tracks.push({ kind: 'arc', side: 'right', base: 0, span: TURN_R_SPAN, radius: TURN_R_RADIUS, rgb: [186, 132, 246] });
  if (entity.level === 1) {
    tracks.push({ kind: 'pointArc', rgb: [196, 156, 255] });
  }

  const graph = {
    focusId: entity.id,
    level: entity.level,
    kind: entity.kind,
    center,
    nodes,
    edges,
    tracks,
    byId: new Map(nodes.map((n) => [n.id, n])),
    origin: entity,
    path: pathOf(entity.id),
    born: performance.now(),
    leftRing,
    rightRing,
    leftCount: leftRing.length,
    rightCount: rightRing.length,
    turn: {
      left: Math.max(0, Math.floor((leftRing.length - 1) / 2)),
      leftTarget: Math.max(0, Math.floor((leftRing.length - 1) / 2)),
      right: Math.max(0, Math.floor((rightRing.length - 1) / 2)),
      rightTarget: Math.max(0, Math.floor((rightRing.length - 1) / 2))
    },
    selectedSlot: Math.floor(rightRing.length / 2)
  };
  // 初始位置一次算好，避免第一帧全挤在原点。
  updateTurnLayout(graph, 16);
  for (const node of nodes) {
    const saved = manualPositions.get(positionKey(entity.id, node.id));
    if (saved) {
      node.x = saved.x;
      node.y = saved.y;
      node.z = saved.z;
    }
  }
  focusGraph = graph;
  ui.focusGraph = graph;
  return graph;
}

export function getFocus() {
  return ui.focusGraph || null;
}

export function focusNodeAt(id) {
  const graph = getFocus();
  return graph ? graph.byId.get(id) || null : null;
}

/** 屏幕命中局部 3D 节点。 */
export function nodeAtFocus(sx, sy) {
  const graph = getFocus();
  if (!graph) return null;
  const sorted = [...graph.nodes].sort((a, b) => projectFocusNode(a).depth - projectFocusNode(b).depth);
  for (let i = sorted.length - 1; i >= 0; i--) {
    const n = sorted[i];
    if (n.show === false) continue;
    const p = projectFocusNode(n);
    const s = worldToScreen(p.x, p.y);
    const depthScale = 0.78 + p.depth * 0.44;
    const hit = Math.max(9, n.r * cam.scale * depthScale + 9);
    if (Math.hypot(sx - s.x, sy - s.y) <= hit) return n;
  }
  return null;
}

/** 局部关系图的边命中。 */
export function edgeAtFocus(x, y) {
  const graph = getFocus();
  if (!graph) return null;
  let best = null;
  let bd = 10;
  for (const e of graph.edges) {
    const a = worldToScreen(projectFocusNode(e.pa).x, projectFocusNode(e.pa).y);
    const b = worldToScreen(projectFocusNode(e.pb).x, projectFocusNode(e.pb).y);
    const d = distToSegment(x, y, a, b);
    if (d < bd) {
      bd = d;
      best = e;
    }
  }
  return best;
}

function distToSegment(px, py, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (!len2) return Math.hypot(px - a.x, py - a.y);
  let t = ((px - a.x) * dx + (py - a.y) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (a.x + t * dx), py - (a.y + t * dy));
}

/** 适配当前局部 3D 图（使用投影后的包围盒，面板留白由 camera 处理）。 */
export function fitFocus(animate = true) {
  const graph = getFocus();
  if (!graph) return;
  const pts = projectedNodes(graph);
  fitFocusView(pts, animate);
}

/** 从当前选择重画图（关联增删后调用）。 */
export function rebuildFocus() {
  const id = ui.focusId;
  if (!id) return null;
  const graph = buildFocus(id);
  fitFocus(true);
  return graph;
}

export { EXTERNAL_R, CHAPTER_R };
