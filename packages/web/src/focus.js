// 局部关系图：星轨 · 知识环。
// 层级是同心圆：中心是当前条目，最里侧小环是跨块关系的外部条目（虚线），
// 中间环是它的直接下级（章节），最外圈是展开章节的知识点。
// 课程层的内环章节可以展开——选中的那一章把知识点沿内环外侧的一整圈铺开，
// 其余章节只保留一颗节点和一个知识点计数，结构一眼读完，不用来回转动。
import { cam, ui } from './state.js';
import { data } from './store.js';
import { worldToScreen, fitFocusView } from './camera.js';
import { hashStr } from '@starmap/core';
import {
  getOutline,
  getEntity,
  pointsOf,
  chaptersOf,
  childrenOf,
  pathOf
} from './outline.js';
import { projectPoint } from './hierarchy.js';

const TAU = Math.PI * 2;
// 透视相机深度：拉近一点，让轨道前后两端的近大远小更明显。
const DEPTH_R = 720;
// 三层同心轨道由内到外：外部关系（虚线）→ 章节（转盘）→ 知识点（最外圈）。
// 外部关系是"旁支"，放在最小环上；章节是主干，占中间；知识点最多，铺在最外圈，
// 这样知识点有足够的周长，标签也能朝外散开。
export const RING_R = 340;
// 知识环：选中章节的知识点沿最外的一整圈铺开（十几二十个也放得下，不会互相压）。
export const PETAL_RING_R = 500;
// 外部关系环：虚线节点，放在最里侧的一小圈上。
export const OUTER_R = 210;
// 三层轨道分别落在不同的空间平面上：内环微微后仰、知识环反向倾斜、外环立得最直。
// 拖动旋转时三者会互相穿插，局部图才有真正的纵深，而不是一张平面上的几个圆。
// 三层轨道平行排列：共用同一个倾斜角与朝向，沿竖直方向从下往上按半径由小到大叠放。
// 最小环（外部关系）在最下，章节环居中，知识环在最上，像三层托盘一样叠起来。
export const RING_TILT = 1.5;
export const RING_SPIN = 0;
export const RING_LIFT = 20;
export const PETAL_TILT = RING_TILT;
export const PETAL_SPIN = 0;
export const PETAL_LIFT = -190;
export const OUTER_TILT = RING_TILT;
export const OUTER_SPIN = 0;
export const OUTER_LIFT = 190;
// 课程节点单独下移到最底部，充当圆锥的顶点；三层环的圆心都留在 x = 0 上，保持同轴。
export const CENTER_LIFT = 360;

/** 斜轨道面上的世界坐标：半径 radius、角度 angle；tilt 绕 X 俯仰，spin 绕 Y 偏航，lift 整体竖直平移。 */
export function orbitPoint(radius, angle, tilt, spin = 0, lift = 0) {
  const cosA = Math.cos(angle);
  const sinA = Math.sin(angle);
  const x0 = cosA * radius;
  const y0 = sinA * radius;
  const y1 = y0 * Math.cos(tilt);
  const z1 = y0 * Math.sin(tilt);
  const cs = Math.cos(spin);
  const ss = Math.sin(spin);
  return { x: x0 * cs + z1 * ss, y: y1 + lift, z: -x0 * ss + z1 * cs };
}

/** 轨道上的点投影到屏幕；结构线（环、刻度、弧）两套渲染共用。 */
export function focusOrbitScreen(radius, angle, tilt, spin = 0, lift = 0) {
  const p = orbitPoint(radius, angle, tilt, spin, lift);
  const q = projectPoint(p, ui.focusRot, DEPTH_R);
  return worldToScreen(q.x, q.y);
}

/** 第 slot 个知识点在知识环上的角度：以父章节方向为起点，整圈均匀铺开。 */
function knowledgeAngle(parentAngle, slot, count) {
  const total = Math.max(1, count);
  if (total === 1) return parentAngle ?? 0;
  return (parentAngle ?? 0) + (slot / total) * TAU;
}

// 兼容旧导出名（外部若还有引用不至于报错）。
export const EXTERNAL_R = OUTER_R;
export const CHAPTER_R = RING_R;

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

function easeOutCubic(a) {
  return 1 - Math.pow(1 - clamp(a, 0, 1), 3);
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

/** 内环第 i 个节点的角度：从正上方开始顺时针排。 */
function slotAngle(i, count, phase = 0) {
  return -Math.PI / 2 + (i + phase) * (TAU / Math.max(1, count));
}

function placeOnRing(node, angle, radius, tilt = RING_TILT, spin = 0, lift = 0) {
  node.angle = angle;
  node.radius = radius;
  node.tilt = tilt;
  node.spin = spin;
  node.lift = lift;
  if (node.detached) return;
  const p = orbitPoint(radius, angle, tilt, spin, lift);
  node.x = p.x;
  node.y = p.y;
  node.z = p.z;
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
  node.detached = true;

  // 别拖得太远，远离视野就不好找回来了。
  const dist = Math.hypot(node.x, node.y, node.z);
  const limit = 520;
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

/**
 * 刷新布局：知识环的展开进度、章节/知识环的坐标。
 * 渲染层每帧调用一次（dt 毫秒）；返回是否还有动画在跑。
 */
export function updateFocusLayout(graph, dt = 16) {
  if (!graph) return false;
  const k = 1 - Math.exp(-Math.max(1, Math.min(64, dt)) / 150);
  let moving = false;

  for (const n of graph.nodes) {
    if (n.ring === 'petal') {
      const open = graph.openId === n.chapterId ? 1 : 0;
      const prev = n.appear || 0;
      n.appear = prev + (open - prev) * k;
      if (Math.abs(open - n.appear) < 0.004) n.appear = open;
      if (n.appear !== open) moving = true;
      n.show = n.appear > 0.02;

      const count = Math.max(1, n.petalCount || 1);
      const parent = graph.byId.get(n.chapterId);
      const angle = knowledgeAngle(parent ? parent.angle : 0, n.slot, count);
      const target = orbitPoint(PETAL_RING_R, angle, PETAL_TILT, PETAL_SPIN, PETAL_LIFT);
      const ease = easeOutCubic(n.appear);
      const px = parent ? parent.x : 0;
      const py = parent ? parent.y : 0;
      const pz = parent ? parent.z : 0;
      if (!n.detached) {
        n.x = px + (target.x - px) * ease;
        n.y = py + (target.y - py) * ease;
        n.z = pz + (target.z - pz) * ease;
        n.angle = angle;
        n.radius = PETAL_RING_R * ease + RING_R * (1 - ease);
      }
    } else if (n.ring === 'ring') {
      n.show = true;
    } else if (n.ring === 'outer') {
      n.show = true;
    }
  }
  return moving;
}

/** 当前展开的章节节点 id；没有展开时返回 null。 */
export function openChapterId() {
  const graph = getFocus();
  return graph ? graph.openId : null;
}

/** 指定展开某一章（不改变选中态，交互层负责选中）。 */
export function setOpenChapter(id) {
  const graph = getFocus();
  if (!graph) return null;
  if (graph.level !== 1) return null;
  const target = graph.byId.get(id);
  if (!target || target.ring !== 'ring') return null;
  if (graph.openId === id) return target;
  graph.openId = id;
  graph.openAngle = target.angle;
  graph.openSlot = target.slot;
  for (const p of graph.nodes) {
    if (p.ring === 'petal' && p.chapterId === id) p.appear = 0;
  }
  return target;
}

/** 滚轮切换：dir=1 下一章，dir=-1 上一章；首尾相接循环滚动。 */
export function cycleOpenChapter(dir) {
  const graph = getFocus();
  if (!graph || graph.level !== 1) return null;
  const ring = graph.ringNodes;
  if (!ring.length) return null;
  const cur = Math.max(0, ring.findIndex((n) => n.id === graph.openId));
  const next = ring[(cur + (dir >= 0 ? 1 : -1) + ring.length) % ring.length];
  if (!next) return null;
  setOpenChapter(next.id);
  return next;
}

/**
 * 滚轮在当前选中的那一圈里循环切换：章节环、知识点环、外环都能走。
 * 首尾相接，不会卡在边界上。
 */
export function cycleFocusSelection(dir) {
  const graph = getFocus();
  if (!graph) return null;
  const sel = ui.selection ? graph.byId.get(ui.selection) : null;
  const step = dir >= 0 ? 1 : -1;
  let list = null;
  if (!sel || sel.ring === 'center' || sel.ring === 'ring') {
    list = graph.ringNodes;
  } else if (sel.ring === 'petal') {
    list = graph.nodes
      .filter((n) => n.ring === 'petal' && n.chapterId === sel.chapterId)
      .sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0));
  } else if (sel.ring === 'outer') {
    list = graph.outerNodes;
  }
  if (!list || !list.length) return null;
  let idx = list.findIndex((n) => n.id === (sel ? sel.id : ''));
  if (idx < 0) idx = step > 0 ? -1 : list.length;
  const next = list[(idx + step + list.length) % list.length];
  if (!next) return null;
  if (graph.level === 1 && next.ring === 'ring') setOpenChapter(next.id);
  return next;
}

/** 缩放放大到这个倍数以上，局部图才把所有节点名字都显示出来。 */
export const LABEL_FULL_SCALE = 1.6;

let labelStateCache = { key: '', value: null };

/**
 * 标签与高亮的可见集合：
 * - all：当前缩放是否达到全显阈值（仅供其它显示逻辑参考，标签不再因它整圈铺开）；
 * - hot：选中节点 + 它往下挂的所有子级（沿层级边递归），用于压暗/提亮与显名；
 * 同一圈的其它节点是「同级」，故意不进 hot：既不亮、也不显示名字。
 */
export function focusLabelState(graph, scale) {
  const selId = graph && ui.selection ? ui.selection : '';
  const key = `${selId}|${Math.round((scale || 0) * 20)}|${graph ? graph.nodes.length : 0}|${graph ? graph.born : 0}`;
  if (labelStateCache.key === key) return labelStateCache.value;
  const all = scale >= LABEL_FULL_SCALE;
  const sel = graph && ui.selection ? graph.byId.get(ui.selection) : null;
  const hot = new Set();
  if (sel && graph) {
    hot.add(sel.id);
    // 选中知识点时，把上属的章节与课程也一起点亮：沿着层级往上走，
    // 让「这个点属于哪一章、哪门课」直接看得出来。
    for (const ancestor of pathOf(sel.id)) hot.add(ancestor.id);
    // 同一门课内的其它节点保持原色，只压暗课程之外的星海。
    const selEntity = sel.entity || sel;
    const ownCourse = selEntity.courseId ? getEntity(selEntity.courseId) : null;
    if (ownCourse) {
      hot.add(ownCourse.id);
      for (const chapter of chaptersOf(ownCourse.id)) {
        hot.add(chapter.id);
        for (const point of pointsOf(chapter.id)) hot.add(point.id);
      }
    }
    const kids = new Map();
    for (const e of graph.edges) {
      if (e.kind !== 'hierarchy') continue;
      if (!kids.has(e.a)) kids.set(e.a, []);
      kids.get(e.a).push(e.b);
    }
    const stack = [sel.id];
    while (stack.length) {
      const list = kids.get(stack.pop());
      if (!list) continue;
      for (const child of list) {
        if (hot.has(child)) continue;
        hot.add(child);
        stack.push(child);
      }
    }
    // 跨块关系连到的节点也属于「选中这一支」：选中课程时，与它相连的外部课程
    // 要一起亮起来、显示出名字，否则只能看到自己的章节，看不出这门课和谁有关。
    for (const e of graph.edges) {
      if (e.kind === 'hierarchy') continue;
      if (e.a === sel.id) hot.add(e.b);
      else if (e.b === sel.id) hot.add(e.a);
    }
  }
  const value = { all, hot, sel };
  labelStateCache = { key, value };
  return value;
}

/**
 * 某个局部图节点此刻是否显示名字：
 * - 中心标题常显；
 * - 选中的节点 + 它的所有子级（hot）显示，选中就能看清这一支；
 * - 同一圈的其它节点是「同级」（含外环的跨块条目），不显示，鼠标悬停才临时露出来；
 * - 课程层里挂在章节下面的知识点（petal）只有那一章展开时才显示，
 *   否则整门课的知识点会一次性铺满画面。
 */
export function focusLabelVisible(state, node, hoveredId) {
  if (!node) return false;
  if (node.ring === 'center') return true;
  const hot = state && state.hot;
  if (state && state.sel && hot && hot.has(node.id)) {
    if (node.ring === 'petal') return !!(node.show && (node.appear || 0) > 0.02);
    return true;
  }
  if (hoveredId && node.id === hoveredId) return true;
  return false;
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
  const edgeMap = new Map();
  const center = addNode(nodes, {
    id: entity.id,
    entity,
    kind: entity.level === 1 ? 'course' : entity.level === 2 ? 'chapter' : 'point',
    level: entity.level,
    label: entity.name,
    name: entity.name,
    x: 0,
    y: CENTER_LIFT,
    z: 0,
    r: entity.level === 1 ? 13 : entity.level === 2 ? 9.2 : 6.4,
    ring: 'center'
  });

  // 内环：课程 → 章节、章节 → 知识点、知识点 → 它的下一级知识点。
  // 最底层的知识点没有子级，环就应该是空的；绝不能拿同章节的其他知识点来顶替，
  // 那会把同级节点画成子节点。
  let ringEntities = [];
  if (entity.level === 1) {
    ringEntities = chaptersOf(entity.id);
  } else if (entity.level === 2) {
    ringEntities = pointsOf(entity.id);
  } else {
    ringEntities = childrenOf(entity.id);
  }

  const ringNodes = [];
  ringEntities.forEach((item, i) => {
    const node = addNode(nodes, {
      id: item.id,
      entity: item,
      kind: entity.level === 1 ? 'chapter' : 'point',
      level: entity.level === 1 ? 2 : 3,
      label: trim(item.name, entity.level === 1 ? 30 : 20),
      name: item.name,
      x: 0,
      y: 0,
      z: 0,
      r: entity.level === 1 ? 7.8 : 5,
      ring: 'ring',
      slot: i,
      angle: slotAngle(i, Math.max(1, ringEntities.length))
    });
    if (entity.level === 1) {
      node.pointCount = pointsOf(item.id).length;
    }
    placeOnRing(node, node.angle, RING_R, RING_TILT, RING_SPIN, RING_LIFT);
    addEdge(edges, edgeMap, center, node, '', 'hierarchy');
    ringNodes.push(node);
  });

  // 课程层：把每一章的知识点都建出来，只有展开的那一章会显形。
  if (entity.level === 1) {
    ringEntities.forEach((chapter, ci) => {
      const parent = ringNodes[ci];
      const pts = pointsOf(chapter.id);
      pts.forEach((point, j) => {
        const node = addNode(nodes, {
          id: point.id,
          entity: point,
          kind: 'point',
          level: 3,
          label: trim(point.name, 18),
          name: point.name,
          x: parent ? parent.x : 0,
          y: parent ? parent.y : 0,
          z: 0,
          r: 5.6,
          ring: 'petal',
          slot: j,
          chapterId: chapter.id,
          petalCount: pts.length,
          angle: parent ? parent.angle : 0,
          appear: 0,
          show: false
        });
        addEdge(edges, edgeMap, parent, node, '', 'hierarchy');
      });
    });
  }

  // 外环：与当前图里可见条目有跨块关系的实体（外部课程/章节/知识点）。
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
      kind: 'external',
      level: other.level,
      label: trim(other.name, 22),
      name: other.name,
      x: 0,
      y: 0,
      z: 0,
      r: 4.6,
      ring: 'outer',
      slot: externals.size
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

  const outerNodes = [...externals.values()].sort((a, b) => a.id.localeCompare(b.id));
  outerNodes.forEach((node, i) => {
    node.slot = i;
    const angle = slotAngle(i, Math.max(1, outerNodes.length), 0.5);
    node.angle = angle;
    node.radius = OUTER_R;
    placeOnRing(node, angle, OUTER_R, OUTER_TILT, OUTER_SPIN, OUTER_LIFT);
  });

  const openNode = entity.level === 1 && ringNodes.length ? ringNodes[0] : null;
  const graph = {
    focusId: entity.id,
    level: entity.level,
    kind: entity.kind,
    center,
    nodes,
    edges,
    byId: new Map(nodes.map((n) => [n.id, n])),
    origin: entity,
    path: pathOf(entity.id),
    born: performance.now(),
    ringNodes,
    outerNodes,
    ringCount: ringNodes.length,
    outerCount: outerNodes.length,
    ringRadius: RING_R,
    outerRadius: OUTER_R,
    openId: openNode ? openNode.id : null,
    openAngle: openNode ? openNode.angle : 0,
    openSlot: openNode ? openNode.slot : 0
  };

  // 初始位置一次算好，避免第一帧全挤在原点。
  updateFocusLayout(graph, 16);
  // 展开的一章直接给定初始展开量，避免入场时先缩回再长出来。
  if (graph.openId) {
    for (const n of nodes) {
      if (n.ring === 'petal' && n.chapterId === graph.openId) {
        n.appear = 1;
        n.show = true;
      }
    }
  }
  for (const node of nodes) {
    const saved = manualPositions.get(positionKey(entity.id, node.id));
    if (saved) {
      node.x = saved.x;
      node.y = saved.y;
      node.z = saved.z;
      node.detached = true;
    }
  }
  updateFocusLayout(graph, 16);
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
    if (e.pb && e.pb.show === false) continue;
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

/** 布局的目标位置（不依赖展开动画），用来取景，避免展开时画面乱跳。 */
function layoutTargets(graph) {
  const out = [];
  for (const n of graph.nodes) {
    if (n.ring === 'petal') {
      const parent = graph.byId.get(n.chapterId);
      const count = Math.max(1, n.petalCount || 1);
      const angle = knowledgeAngle(parent ? parent.angle : 0, n.slot, count);
      out.push(orbitPoint(PETAL_RING_R, angle, PETAL_TILT, PETAL_SPIN, PETAL_LIFT));
    } else {
      out.push({ x: n.x, y: n.y, z: n.z });
    }
  }
  return out.map((p) => {
    const q = projectPoint(p, ui.focusRot, DEPTH_R);
    return { x: q.x, y: q.y };
  });
}

/** 适配当前局部 3D 图（使用投影后的包围盒，面板留白由 camera 处理）。 */
export function fitFocus(animate = true) {
  const graph = getFocus();
  if (!graph) return;
  fitFocusView(layoutTargets(graph), animate);
}

/** 从当前选择重画图（关联增删后调用）。 */
export function rebuildFocus() {
  const id = ui.focusId;
  if (!id) return null;
  const graph = buildFocus(id);
  fitFocus(true);
  return graph;
}

// 兼容旧名：布局推进。
export const updateTurnLayout = updateFocusLayout;
