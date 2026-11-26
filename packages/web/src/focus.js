// 局部 3D 关系图：课程层用 3D 花瓣（每章一片花瓣、知识点沿花瓣排开），
// 章节层 / 知识点层仍用球面。几何坐标是确定的，渲染层再做旋转、透视和深度排序。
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
import { TAU } from '@starmap/core';

// 课程层：3D 行星轨道。章节点在主轨道上，每章带一个倾斜的小轨道，知识点绕行。
const ORBIT_R = 340; // 主轨道半径
const ORBIT_TILT = 0.42; // 主轨道倾角（约 24°）
const MOON_BASE = 46; // 小轨道基础半径
const MOON_STEP = 7; // 每个知识点增加的小轨道半径
const MOON_TILT = 0.61; // 小轨道倾斜角（约 35°）
const CHAPTER_R = 340; // 兼容旧导出（章节点所在半径）
const POINT_CLOUD = 48;
const POINT_R = 150;
const SIBLING_R = 135;
const EXTERNAL_R = 620;
const DEPTH_R = 620;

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

/** 稳定的球面分布，避免每次刷新都跳动（章节层 / 知识点层 / 兄弟节点用）。 */
function spherePoint(i, count, radius, phase = 0) {
  const n = Math.max(1, count);
  const y = 1 - (2 * (i + 0.5)) / n;
  const ring = Math.sqrt(Math.max(0, 1 - y * y));
  const angle = i * 2.399963229728653 + phase;
  return {
    x: Math.cos(angle) * ring * radius,
    y: y * radius,
    z: Math.sin(angle) * ring * radius
  };
}

/** 主轨道上参数 a（弧度）对应的 3D 点。 */
function orbitSpot(a) {
  return {
    x: Math.cos(a) * ORBIT_R,
    y: Math.sin(a) * ORBIT_R * Math.sin(ORBIT_TILT),
    z: Math.sin(a) * ORBIT_R * Math.cos(ORBIT_TILT)
  };
}

/** 章节小轨道的两个基向量：u 沿主轨道切向，v 是倾斜后的轨道面法线。 */
function moonBasis(a, i) {
  const st = Math.sin(ORBIT_TILT);
  const ct = Math.cos(ORBIT_TILT);
  const ux = -Math.sin(a);
  const uy = Math.cos(a) * st;
  const uz = Math.cos(a) * ct;
  const vx = 0;
  const vy = ct;
  const vz = -st;
  const phi = (i % 2 === 0 ? -1 : 1) * MOON_TILT;
  const c = Math.cos(phi);
  const s = Math.sin(phi);
  return {
    ux,
    uy,
    uz,
    vx: vx * c + Math.cos(a) * s,
    vy: vy * c,
    vz: vz * c + Math.sin(a) * s
  };
}

/** 小轨道上的点：绕本章节点一圈。 */
function moonPoint(center, basis, b, r) {
  const cb = Math.cos(b) * r;
  const sb = Math.sin(b) * r;
  return {
    x: center.x + basis.ux * cb + basis.vx * sb,
    y: center.y + basis.uy * cb + basis.vy * sb,
    z: center.z + basis.uz * cb + basis.vz * sb
  };
}

/** 课程层：外部课程节点排在外轨道上。 */
function externalPoint(i, count) {
  const a = ((i + 0.5) * TAU) / Math.max(1, count);
  return {
    x: Math.cos(a) * EXTERNAL_R,
    y: Math.sin(a) * EXTERNAL_R * Math.sin(ORBIT_TILT),
    z: Math.sin(a) * EXTERNAL_R * Math.cos(ORBIT_TILT)
  };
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

function addPointNode(nodes, edges, edgeMap, parent, point, x, y, z, labelMax) {
  const node = addNode(nodes, {
    id: point.id,
    entity: point,
    kind: 'point',
    level: 3,
    label: trim(point.name, labelMax),
    name: point.name,
    x,
    y,
    z,
    r: 4.0,
    chapterId: parent.id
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
    r: entity.level === 1 ? 12 : entity.level === 2 ? 8.6 : 6
  });

  if (entity.level === 1) {
    const chapters = chaptersOf(entity.id);
    // 主轨道：一圈冷蓝色椭圆，把章节串起来。
    const mainTrack = [];
    for (let k = 0; k <= 48; k++) mainTrack.push(orbitSpot((k / 48) * TAU));
    tracks.push({ kind: 'main', pts: mainTrack });

    chapters.forEach((chapter, i) => {
      const a = (i * TAU) / Math.max(1, chapters.length);
      const base = orbitSpot(a);
      const chapterNode = addNode(nodes, {
        id: chapter.id,
        entity: chapter,
        kind: 'chapter',
        level: 2,
        label: trim(chapter.name, 30),
        name: chapter.name,
        x: base.x,
        y: base.y,
        z: base.z,
        r: 7.4
      });
      addEdge(edges, edgeMap, center, chapterNode, '', 'hierarchy');

      // 每章一个倾斜的小轨道，知识点像卫星一样绕在本章节点周围。
      const basis = moonBasis(a, i);
      const pts = pointsOf(chapter.id);
      const moonR = MOON_BASE + MOON_STEP * Math.min(pts.length, 7);
      const track = [];
      for (let s = 0; s <= 24; s++) {
        track.push(moonPoint(base, basis, (s / 24) * TAU, moonR));
      }
      tracks.push({ kind: 'moon', chapterId: chapter.id, pts: track });

      const baseB = pts.length <= 1 ? -Math.PI / 2 : 0;
      pts.forEach((point, j) => {
        const b = baseB + (j * TAU) / Math.max(1, pts.length);
        const q = moonPoint(base, basis, b, moonR);
        addPointNode(nodes, edges, edgeMap, chapterNode, point, q.x, q.y, q.z, 16);
      });
    });
  } else if (entity.level === 2) {
    const pts = pointsOf(entity.id);
    pts.forEach((point, i) => {
      const q = spherePoint(i, pts.length, POINT_R, 0.2);
      addPointNode(nodes, edges, edgeMap, center, point, q.x, q.y, q.z, 28);
    });
  } else {
    // 三级知识点：中心点 + 同章节的兄弟节点，方便看上下文。
    const chapter = getEntity(entity.parentId);
    if (chapter) {
      const pts = pointsOf(chapter.id).filter((p) => p.id !== entity.id);
      pts.forEach((point, i) => {
        const q = spherePoint(i, pts.length, SIBLING_R, 0.2);
        addPointNode(nodes, edges, edgeMap, center, point, q.x, q.y, q.z, 26);
      });
    }
  }

  // 跨节点关系：可见端点之间直接画；一端不可见的，在外圈补一个“远端点”。
  const visible = new Set(nodes.map((n) => n.id));
  const externals = new Map();
  const outline = getOutline();
  const topicEdges = [...outline.topicEdges, ...(outline.crossEdges || [])];
  for (const edge of topicEdges) {
    const hasA = visible.has(edge.a);
    const hasB = visible.has(edge.b);
    if (!hasA && !hasB) continue;
    if (hasA && hasB) {
      addEdge(edges, edgeMap, nodes.find((n) => n.id === edge.a), nodes.find((n) => n.id === edge.b), edge.label, 'topic');
      continue;
    }
    const outsideId = hasA ? edge.b : edge.a;
    const insideId = hasA ? edge.a : edge.b;
    let outside = externals.get(outsideId);
    if (!outside) {
      const other = getEntity(outsideId);
      if (!other) continue;
      outside = addNode(nodes, {
        id: other.id,
        entity: other,
        kind: 'external',
        level: other.level,
        label: trim(other.name, 24),
        name: other.name,
        x: 0,
        y: 0,
        z: 0,
        r: 3.5
      });
      externals.set(outsideId, outside);
    }
    addEdge(edges, edgeMap, nodes.find((n) => n.id === insideId), outside, edge.label, 'topic');
  }

  // 保留一级课程之间的关系：当前焦点课程与外部课程。
  for (const edge of data.edges) {
    if (visible.has(edge.a) && visible.has(edge.b)) {
      addEdge(edges, edgeMap, nodes.find((n) => n.id === edge.a), nodes.find((n) => n.id === edge.b), edge.label, 'course');
      continue;
    }
    if (entity.level === 1) {
      const otherId = edge.a === entity.id ? edge.b : edge.b === entity.id ? edge.a : null;
      if (!otherId || visible.has(otherId)) continue;
      let outside = externals.get(otherId);
      if (!outside) {
        const other = getEntity(otherId);
        if (!other) continue;
        outside = addNode(nodes, {
          id: other.id,
          entity: other,
          kind: 'external',
          level: 1,
          label: trim(other.name, 24),
          name: other.name,
          x: 0,
          y: 0,
          z: 0,
          r: 3.8
        });
        externals.set(otherId, outside);
      }
      addEdge(edges, edgeMap, center, outside, edge.label, 'course');
    }
  }

  // 外部课程统一排到外环，避免不同来路的外部节点叠在一起。
  const extNodes = [...externals.values()];
  extNodes.forEach((n, i) => {
    const q = externalPoint(i, extNodes.length);
    n.x = q.x;
    n.y = q.y;
    n.z = q.z;
  });

  for (const node of nodes) {
    const saved = manualPositions.get(positionKey(entity.id, node.id));
    if (saved) {
      node.x = saved.x;
      node.y = saved.y;
      node.z = saved.z;
    }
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
    born: performance.now()
  };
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
