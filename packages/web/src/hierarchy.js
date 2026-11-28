// 多级星图：外层 3D 球 → 局部标题图 → 内部 3D 笔记树。
// 只负责“几何与层级数据”，不碰 DOM / 相机；交互与面板由上层编排。
import { TAU, clamp, hashStr } from '@starmap/core';
import { cam, ui } from './state.js';
import { data } from './store.js';
import { worldToScreen } from './camera.js';
import { getOutline, chaptersOf, pointsOf } from './outline.js';
import { shapePoint, shapeIdlePoint } from './shapes.js';
import {
  quatConj,
  quatFromAxisAngle,
  quatMul,
  quatNormalize,
  quatRotate,
  orbitQuat
} from './rotation.js';

const OUTER_R = 300;
/** 非球形时把整棵树铺到更大的骨架半径上，形状不会缩在屏幕中央。 */
const SHAPE_OUTER = 392;
/**
 * 各级节点半径的比例：5 : 3 : 2 : 1（四级及以后都按 1 份算）。
 * 星海的课程 / 章节 / 知识点分别对应第 1 / 2 / 3 级；
 * 外观设置里的“节点大小”滑杆再对这里的结果统一乘一次。
 */
const LEVEL_PARTS = Object.freeze([5, 3, 2]);
const LEVEL_UNIT = 1.225;

/** 第 level 级（从 1 起）的基准半径；超出比例表的层级统一按 1 份算。 */
export function levelRadius(level) {
  const parts = LEVEL_PARTS[level - 1] || 1;
  return parts * LEVEL_UNIT;
}
const INNER_R = 250;
const FOCAL = 920;
const GOLDEN = Math.PI * (3 - Math.sqrt(5));
const UP = { x: 0, y: 1, z: 0 };

/** 当前形状对应的星海外半径：球形保持原球面，其他形状用更大的骨架。 */
export function outerRadius() {
  return ui.shape === 'sphere' ? OUTER_R : SHAPE_OUTER;
}

/** 当前层级：sphere | local | inner。 */
export function getLevel() {
  return ui.level;
}

export function is3DLevel() {
  return ui.level === 'sphere' || ui.level === 'inner';
}

/**
 * 在单位球上取第 i 个点（Fibonacci 分布，稳定且均匀）。
 * @param {number} i
 * @param {number} count
 * @param {number} phase
 */
function fibonacci(i, count, phase = 0) {
  if (count <= 1) return { x: 0, y: 0, z: 1 };
  const y = 1 - (i / (count - 1)) * 2;
  const r = Math.sqrt(Math.max(0, 1 - y * y));
  const theta = GOLDEN * i + phase;
  return { x: Math.cos(theta) * r, y, z: Math.sin(theta) * r };
}

function cross(a, b) {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x
  };
}

function norm(v) {
  const len = Math.hypot(v.x, v.y, v.z) || 1;
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

function rand01(id, salt) {
  return (hashStr(`${id}|${salt}`) % 1000000) / 1000000;
}

function sphereOffset(id) {
  return ui.sphereOffsets.get(id) || { x: 0, y: 0, z: 0 };
}

/** 稳定的随机单位向量，用于打散章节与知识点的散落方向。 */
function randDir(id, salt) {
  const u = rand01(id, `${salt}:u`);
  const v = rand01(id, `${salt}:v`);
  const theta = u * TAU;
  const z = v * 2 - 1;
  const r = Math.sqrt(Math.max(0, 1 - z * z));
  return { x: Math.cos(theta) * r, y: z, z: Math.sin(theta) * r };
}

/**
 * 旋转 + 透视：把世界坐标转到相机坐标再投影。
 * rot 可以是 { q: 四元数 }（星海 / 内层，可 360° 无限旋转），
 * 也可以是 { x, y } 欧拉角（局部图仍沿用，俯仰需要限制）。
 */
export function projectPoint(p, rot, radius) {
  let x1;
  let y1;
  let z2;
  if (rot && rot.q) {
    const v = quatRotate(rot.q, p);
    x1 = v.x;
    y1 = v.y;
    z2 = v.z;
  } else {
    const cy = Math.cos(rot.y);
    const sy = Math.sin(rot.y);
    x1 = p.x * cy - p.z * sy;
    const z1 = p.x * sy + p.z * cy;
    const cx = Math.cos(rot.x);
    const sx = Math.sin(rot.x);
    y1 = p.y * cx - z1 * sx;
    z2 = p.y * sx + z1 * cx;
  }
  const persp = clamp(FOCAL / (FOCAL - z2), 0.55, 2.2);
  return {
    x: x1 * persp,
    y: y1 * persp,
    z: z2,
    persp,
    depth: clamp((z2 / radius + 1) / 2, 0, 1)
  };
}

/**
 * 外层每个课程节点的锚点。
 * 所有形状都按“几何外壳”均匀采样：课程节点落在形状的轮廓 / 表面上，
 * 一眼就能看出是什么形状；章节 / 知识点再围着各自的课程长成星云。
 */
function courseBases() {
  const list = getOutline().courses;
  const n = list.length;
  return list.map((course, i) => {
    const unit = shapePoint(ui.shape, i, n);
    const rad = ui.shape === 'sphere' ? OUTER_R : SHAPE_OUTER;
    const drag = sphereOffset(course.id);
    return {
      course,
      x: unit.x * rad + drag.x,
      y: unit.y * rad + drag.y,
      z: unit.z * rad + drag.z
    };
  });
}

/**
 * 二级章节：随机散落在所属课程周围的球形云里。
 * 球形与非球形共用同一套层级云：课程锚点已经在体积内部，章节再向四周散开，
 * 不像旧版那样贴着骨架线一字排开。
 */
function chapterBases() {
  const out = [];
  const bases = courseBases();
  bases.forEach((base) => {
    const chapters = chaptersOf(base.course.id);
    if (!chapters.length) return;
    chapters.forEach((chapter) => {
      const dir = randDir(chapter.id, 'chapter-pos');
      const radius = 36 + rand01(chapter.id, 'chapter-r') * 46;
      const drag = sphereOffset(chapter.id);
      out.push({
        chapter,
        course: base.course,
        x: base.x + dir.x * radius + drag.x,
        y: base.y + dir.y * radius + drag.y,
        z: base.z + dir.z * radius + drag.z
      });
    });
  });
  return out;
}

/** 三级知识点：散落在所属章节周围的小星群。 */
function pointBases() {
  const out = [];
  chapterBases().forEach((chapter) => {
    const points = pointsOf(chapter.chapter.id);
    if (!points.length) return;
    points.forEach((point, i) => {
      // 层级 3 只显示直属于章节的知识点；第 4 档“全部”才继续展开更深层。
      if (ui.sphereScope < 4 && (point.depth || 0) > 0) return;
      const dir = randDir(point.id, `point-pos-${i}`);
      const radius = 14 + rand01(point.id, 'point-r') * 24;
      const drag = sphereOffset(point.id);
      out.push({
        point,
        chapter: chapter.chapter,
        course: chapter.course,
        x: chapter.x + dir.x * radius + drag.x,
        y: chapter.y + dir.y * radius + drag.y,
        z: chapter.z + dir.z * radius + drag.z
      });
    });
  });
  return out;
}

/**
 * 切换形状时，节点世界坐标从旧形状平滑飞向新形状。
 * 用 performance.now() 读取进度，保证同一帧内多次调用结果一致。
 */
function morphWorld(id, p) {
  const m = ui.shapeMorph;
  if (!m) return p;
  const from = m.from.get(id);
  if (!from) return p;
  const raw = clamp((performance.now() - m.start) / m.dur, 0, 1);
  if (raw >= 1) return p;
  const e = 1 - Math.pow(1 - raw, 3);
  return {
    x: from.x + (p.x - from.x) * e,
    y: from.y + (p.y - from.y) * e,
    z: from.z + (p.z - from.z) * e
  };
}

/** 外层 3D 视觉节点（一级课程，必要时加二级章节）。 */
function outerVisuals() {
  const rot = ui.sphereRot;
  const breath = ui.idleBreath || 1;
  const courseDepthR = ui.shape === 'sphere' ? OUTER_R : SHAPE_OUTER;
  const chapterDepthR = ui.shape === 'sphere' ? OUTER_R + 70 : SHAPE_OUTER;
  const pointDepthR = ui.shape === 'sphere' ? OUTER_R + 120 : SHAPE_OUTER;
  // 静默效果的几何形变统一挂到这里：节点、边、骨架与星尘用同一套世界坐标。
  const idle = (p, radius) =>
    ui.spherePuff > 0.0005
      ? shapeIdlePoint(ui.shape, p, ui.shapeClock, radius, ui.spherePuff)
      : p;
  const courses = courseBases().map((p) => {
    const m = idle(morphWorld(p.course.id, p), courseDepthR);
    const q = projectPoint(m, rot, courseDepthR);
    const n = p.course;
    return {
      id: n.id,
      node: n,
      kind: 'top',
      level: 1,
      label: n.name,
      x: q.x * breath,
      y: q.y * breath,
      z: q.z,
      wx: m.x,
      wy: m.y,
      wz: m.z,
      persp: q.persp,
      depth: q.depth,
      r: levelRadius(1)
    };
  });

  if (ui.sphereScope < 2) return courses;

  const chapters = chapterBases().map((p) => {
    const m = idle(morphWorld(p.chapter.id, p), chapterDepthR);
    const q = projectPoint(m, rot, chapterDepthR);
    return {
      id: p.chapter.id,
      node: p.chapter,
      courseNode: p.course,
      kind: 'chapter',
      level: 2,
      label: p.chapter.label,
      x: q.x * breath,
      y: q.y * breath,
      z: q.z,
      wx: m.x,
      wy: m.y,
      wz: m.z,
      persp: q.persp,
      depth: q.depth,
      r: levelRadius(2)
    };
  });
  if (ui.sphereScope < 3) return courses.concat(chapters);

  const points = pointBases().map((p) => {
    const m = idle(morphWorld(p.point.id, p), pointDepthR);
    const q = projectPoint(m, rot, pointDepthR);
    return {
      id: p.point.id,
      node: p.point,
      courseNode: p.course,
      chapterNode: p.chapter,
      kind: 'point',
      level: 3,
      label: p.point.label,
      x: q.x * breath,
      y: q.y * breath,
      z: q.z,
      wx: m.x,
      wy: m.y,
      wz: m.z,
      persp: q.persp,
      depth: q.depth,
      r: levelRadius(3)
    };
  });
  return courses.concat(chapters, points);
}

/** 内部 3D 视觉节点。 */
function innerVisuals() {
  const graph = ui.innerGraph;
  if (!graph) return [];
  const rot = ui.innerRot;
  return graph.nodes.map((n) => {
    const p = projectPoint({ x: n.x, y: n.y, z: n.z }, rot, INNER_R);
    return {
      id: n.id,
      node: n,
      kind: n.kind,
      label: n.label,
      x: p.x,
      y: p.y,
      z: p.z,
      depth: p.depth,
      r: n.r,
      treeDepth: n.treeDepth,
      blockId: n.blockId,
      hasChildren: n.hasChildren
    };
  });
}

/** 当前层级的所有视觉节点（带世界坐标与深度）。 */
export function sceneVisuals() {
  if (ui.level === 'inner') return innerVisuals();
  if (ui.level === 'sphere') {
    return outerVisuals();
  }
  return [];
}

/** 由视觉节点生成关系光丝（世界坐标）。 */
export function sceneEdges(visuals) {
  if (ui.level === 'sphere') {
    const map = new Map(visuals.map((v) => [v.id, v]));
    const out = [];
    const push = (aId, bId, label, kind) => {
      const a = map.get(aId);
      const b = map.get(bId);
      if (!a || !b) return;
      out.push({
        a: aId,
        b: bId,
        label,
        pa: a,
        pb: b,
        depth: (a.depth + b.depth) / 2,
        kind
      });
    };

    for (const e of data.edges) push(e.a, e.b, e.label, 'top');
    const outline = getOutline();
    // 课程—章节—知识点逐级连线：选中某个节点时靠它高亮出上下级关系，
    // 这是星海里查看层级的主要途径，必须保留。
    if (ui.sphereScope >= 2) {
      for (const e of outline.hierarchy) {
        if (e.kind === 'chapter') push(e.a, e.b, '', 'chapter');
        if (ui.sphereScope >= 3 && e.kind === 'point') push(e.a, e.b, '', 'point');
      }
    }
    for (const e of outline.topicEdges) push(e.a, e.b, e.label, 'topic');
    for (const e of outline.crossEdges || []) push(e.a, e.b, e.label, 'topic');

    const seen = new Set();
    return out.filter((e) => {
      const key = e.a < e.b ? `${e.a}|${e.b}` : `${e.b}|${e.a}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
  if (ui.level === 'inner' && ui.innerGraph) {
    const map = new Map(visuals.map((v) => [v.id, v]));
    return ui.innerGraph.edges
      .map((e) => {
        const a = map.get(e.a);
        const b = map.get(e.b);
        if (!a || !b) return null;
        return {
          a: e.a,
          b: e.b,
          label: e.label,
          pa: a,
          pb: b,
          depth: (a.depth + b.depth) / 2,
          kind: e.kind || 'inner'
        };
      })
      .filter(Boolean);
  }
  return [];
}

/** 3D 节点屏幕命中（前层优先）。 */
export function nodeAt3D(sx, sy) {
  const list = sceneVisuals()
    .slice()
    .sort((a, b) => a.depth - b.depth);
  for (let i = list.length - 1; i >= 0; i--) {
    const v = list[i];
    const p = worldToScreen(v.x, v.y);
    const hit = Math.max(10, v.r * 2.4);
    if (Math.hypot(sx - p.x, sy - p.y) <= hit) return v;
  }
  return null;
}

/** 拖动旋转当前层级：四元数累积，任何方向都能无限转，不会卡在俯仰上限。 */
export function rotateScene(dx, dy) {
  const rot = ui.level === 'inner' ? ui.innerRot : ui.sphereRot;
  rot.q = orbitQuat(rot.q, dx, dy);
}

/** 拖动旋转局部关系图。 */
export function rotateFocus(dx, dy) {
  ui.focusRot.y -= dx * 0.0042;
  // 俯仰限制得比星海更窄：轨道面侧过来后节点会挤成一条线，再转就不好读了。
  ui.focusRot.x = clamp(ui.focusRot.x - dy * 0.0036, -0.82, 0.18);
}

/**
 * 拖动星海 3D 节点：在屏幕平面内跟手，反解球面旋转后写回该节点的空间偏移。
 * 拖课程会带着它周围的章节一起走；拖章节只移动章节自己。
 */
export function moveSphereNode(visual, dxScreen, dyScreen) {
  if (!visual) return;
  const factor = Math.max(0.001, cam.scale * (visual.persp || 1));
  // 屏幕平面内的位移相当于相机空间向量，用四元数共轭转回世界坐标。
  const dir = quatRotate(quatConj(ui.sphereRot.q), {
    x: dxScreen / factor,
    y: dyScreen / factor,
    z: 0
  });
  const wx = dir.x;
  const wy = dir.y;
  const wz = dir.z;

  const cur = sphereOffset(visual.id);
  let nx = cur.x + wx;
  let ny = cur.y + wy;
  let nz = cur.z + wz;
  const dist = Math.hypot(nx, ny, nz);
  const limit = 560;
  if (dist > limit) {
    const k = limit / dist;
    nx *= k;
    ny *= k;
    nz *= k;
  }
  ui.sphereOffsets.set(visual.id, { x: nx, y: ny, z: nz });
}

/** 切换当前形状的私有静默形变；再点一次回到标准形态。 */
export function toggleSpherePuff() {
  if (ui.spherePuffTarget > 0.5) {
    ui.spherePuffTarget = 0;
    // “还原球体”同时清掉手动拖拽造成的节点偏移，否则球回来了、节点仍歪着。
    ui.sphereOffsets.clear();
  } else {
    ui.spherePuffTarget = 1;
  }
  return ui.spherePuffTarget > 0.5;
}

/** 把星海恢复成标准形态，并清掉所有手动拖动偏移。 */
export function resetSphereShape() {
  ui.spherePuff = 0;
  ui.spherePuffTarget = 0;
  ui.sphereOffsets.clear();
}

export function spherePuffState() {
  return {
    expanded: ui.spherePuffTarget > 0.5,
    value: ui.spherePuff,
    target: ui.spherePuffTarget
  };
}

/**
 * 切换星海形状：记录当前世界坐标，下一帧起用 1350ms 从旧形状飞到新形状。
 * 返回是否真的发生了切换。
 */
export function applyShape(shape) {
  if (!shape || shape === ui.shape) return false;
  const from = new Map();
  for (const v of sceneVisuals()) {
    from.set(v.id, { x: v.wx ?? v.x, y: v.wy ?? v.y, z: v.wz ?? v.z });
  }
  ui.shape = shape;
  if (from.size) {
    ui.shapeMorph = { from, start: performance.now(), dur: 1350 };
  }
  return true;
}

/** 每帧自动缓慢自转 / 呼吸（拖拽时暂停旋转）并推进形状私有形变。 */
export function tick(dt) {
  if (ui.shapeMorph && performance.now() - ui.shapeMorph.start >= ui.shapeMorph.dur) {
    ui.shapeMorph = null;
  }
  // 静默里的私有形变：每种形状按自己的几何推进，强度由开关平滑补间。
  if (ui.level === 'sphere') {
    ui.spherePuffTarget = ui.idleModes.puff ? 1 : 0;
    if (ui.idleModes.puff) ui.shapeClock += (dt / 1000) * ui.idleSpeed;
  }
  if (ui.level === 'sphere' && Math.abs(ui.spherePuff - ui.spherePuffTarget) > 0.0001) {
    const k = 1 - Math.exp(-dt / 260);
    ui.spherePuff += (ui.spherePuffTarget - ui.spherePuff) * k;
    if (Math.abs(ui.spherePuffTarget - ui.spherePuff) < 0.001) {
      ui.spherePuff = ui.spherePuffTarget;
    }
  }

  if (ui.level === 'sphere' && ui.idleModes.breathe) {
    // 心跳：一拍 2.4s。主拍先收缩 2.8%，跟一个很轻的次拍（lub-dub），
    // 中间带一点回弹。几何上几乎只是轻颤，真正的心跳感交给光脉冲。
    // 每拍幅度上下浮动 ±10%，避免机械重复。频率固定，不受速度滑条影响。
    const PERIOD = 2400;
    ui.breathPhase += (dt / PERIOD) * TAU;
    const p = ((ui.breathPhase % TAU) + TAU) % TAU;
    const d = Math.atan2(Math.sin(p), Math.cos(p));
    const beat = Math.floor(ui.breathPhase / TAU);
    const noise = Math.sin(beat * 12.9898) * 43758.5453;
    const gain = 0.9 + (noise - Math.floor(noise)) * 0.2;
    const main = Math.exp(-(d * d) / (2 * 0.3 * 0.3));
    const dub = Math.exp(-((d - 0.72) * (d - 0.72)) / (2 * 0.3 * 0.3));
    const rebound = Math.exp(-((d - 0.36) * (d - 0.36)) / (2 * 0.35 * 0.35));
    ui.idleBreath = 1 - (main * 0.028 + dub * 0.014) * gain + rebound * 0.01;
    const pMain = Math.exp(-(d * d) / (2 * 0.42 * 0.42));
    const pDub = Math.exp(-((d - 0.72) * (d - 0.72)) / (2 * 0.38 * 0.38));
    ui.idlePulse = Math.min(1.2, (pMain + pDub * 0.55) * gain);
    ui.breathAge = (p / TAU) * PERIOD;
  } else {
    ui.idleBreath = 1;
    ui.idlePulse = 0;
  }

  if (ui.orbitDrag || ui.level === 'local') return;
  if (ui.level === 'sphere') {
    if (ui.idleModes.rotate) {
      // 四元数累积：绕世界竖直轴自转，再叠一点极轻的世界 X 轴摆动。
      const spin = quatFromAxisAngle(0, 1, 0, dt * 0.000042 * ui.idleSpeed);
      const sway = quatFromAxisAngle(
        1,
        0,
        0,
        Math.sin(performance.now() * 0.00006) * dt * 0.0000045 * ui.idleSpeed
      );
      ui.sphereRot.q = quatNormalize(quatMul(sway, quatMul(spin, ui.sphereRot.q)));
    }
  } else if (ui.level === 'inner') {
    const spin = quatFromAxisAngle(0, 1, 0, dt * 0.00003 * ui.idleSpeed);
    ui.innerRot.q = quatNormalize(quatMul(spin, ui.innerRot.q));
  }
}

/** 记录进入局部图前的 3D 世界坐标与屏幕坐标，供回退渲染层 / WebGL 做位置插值。 */
export function captureTransitionFrom3D() {
  const from = new Map();
  const screenFrom = new Map();
  for (const v of sceneVisuals()) {
    from.set(v.id, { x: v.x, y: v.y });
    const s = worldToScreen(v.x, v.y);
    screenFrom.set(v.id, { x: s.x, y: s.y });
  }
  if (!from.size) return null;
  return { from, screenFrom, start: performance.now(), dur: 1080 };
}

export function clearTransition() {
  ui.transition = null;
}

/**
 * 从笔记大纲构建内部 3D 图：中心 = 知识点本身，根章节 = 一级内部节点，
 * 子条目继续挂在父条目周围；边即“所属 / 包含”关系。
 * @param {import('@starmap/core').KnowledgeNode} host
 */
export function buildInner(host) {
  if (!host) {
    ui.innerGraph = null;
    return null;
  }
  const nodes = [];
  const edges = [];
  const byId = new Map();

  const center = {
    id: 'inner-center',
    label: host.name,
    kind: 'center',
    blockId: null,
    treeDepth: -1,
    hasChildren: true,
    r: 11,
    x: 0,
    y: 0,
    z: 0
  };
  nodes.push(center);
  byId.set(center.id, center);

  const roots = (host.note || []).filter((b) => b && (String(b.text || '').trim() || (b.children || []).length));
  roots.forEach((block, i) => {
    const rootNode = makeInnerNode(block, 0, `root-${block.id}`);
    const unit = fibonacci(i, roots.length, 0.15);
    rootNode.x = unit.x * 118;
    rootNode.y = unit.y * 118;
    rootNode.z = unit.z * 118;
    addNode(rootNode, center);
    placeChildren(rootNode, block.children || [], 1, i + 1);
  });

  function addNode(n, parent) {
    nodes.push(n);
    byId.set(n.id, n);
    edges.push({
      a: parent ? parent.id : center.id,
      b: n.id,
      label: '',
      kind: parent ? 'inner-child' : 'inner-root'
    });
  }

  function makeInnerNode(block, treeDepth, id) {
    const text = String(block.text || '').trim() || '未命名条目';
    const label = text.length > 26 ? text.slice(0, 25) + '…' : text;
    const childCount = (block.children || []).length;
    return {
      id: `inner-${id}`,
      label,
      fullText: text,
      kind: treeDepth === 0 ? 'root' : 'child',
      blockId: block.id,
      treeDepth,
      hasChildren: childCount > 0,
      r: levelRadius(treeDepth + 1),
      x: 0,
      y: 0,
      z: 0
    };
  }

  function placeChildren(parent, children, treeDepth, seed) {
    const valid = (children || []).filter((b) => b && (String(b.text || '').trim() || (b.children || []).length));
    if (!valid.length) return;
    const axis = norm({ x: parent.x, y: parent.y, z: parent.z });
    let t1 = cross(axis, UP);
    if (Math.hypot(t1.x, t1.y, t1.z) < 0.01) t1 = cross(axis, { x: 1, y: 0, z: 0 });
    t1 = norm(t1);
    const t2 = cross(axis, t1);
    const ring = treeDepth === 1 ? 37 : 27;
    valid.forEach((block, j) => {
      const child = makeInnerNode(block, treeDepth, `n-${block.id}`);
      const angle = j * 2.39996 + seed * 0.73;
      const out = ring * (0.9 + 0.08 * (j % 3));
      child.x = parent.x + t1.x * Math.cos(angle) * out + t2.x * Math.sin(angle) * out + axis.x * out * 0.22;
      child.y = parent.y + t1.y * Math.cos(angle) * out + t2.y * Math.sin(angle) * out + axis.y * out * 0.22;
      child.z = parent.z + t1.z * Math.cos(angle) * out + t2.z * Math.sin(angle) * out + axis.z * out * 0.22;
      const len = Math.hypot(child.x, child.y, child.z);
      if (len > INNER_R) {
        child.x *= INNER_R / len;
        child.y *= INNER_R / len;
        child.z *= INNER_R / len;
      }
      addNode(child, parent);
      placeChildren(child, block.children || [], treeDepth + 1, seed + j + 1);
    });
  }

  const graph = {
    hostId: host.id,
    hostName: host.name,
    nodes,
    edges,
    byId,
    born: performance.now(),
    rotation: ui.innerRot
  };
  ui.innerGraph = graph;
  return graph;
}

/** 在内部图中定位某个笔记块。 */
export function innerVisualForBlock(blockId) {
  if (!ui.innerGraph) return null;
  return ui.innerGraph.nodes.find((n) => n.blockId === blockId) || null;
}

/** 当前内部图的节点总数（调试 / 导航提示用）。 */
export function innerCount() {
  return ui.innerGraph ? ui.innerGraph.nodes.length : 0;
}

/** 选中某个内部节点，返回被选中的对象。 */
export function selectInner(id) {
  const node = ui.innerGraph && ui.innerGraph.byId.get(id);
  ui.innerSelection = node ? node.id : null;
  return node || null;
}

/** 内部图里与某节点直接相连的节点 id 集合（含自身）。 */
export function innerSelectionSet(id) {
  if (!id || !ui.innerGraph) return null;
  const set = new Set([id]);
  for (const e of ui.innerGraph.edges) {
    if (e.a === id) set.add(e.b);
    if (e.b === id) set.add(e.a);
  }
  return set;
}

/** 内层节点在水面上的角度，可用于后续扩展。 */
export function innerAngle(id) {
  const n = ui.innerGraph && ui.innerGraph.byId.get(id);
  return n ? Math.atan2(n.z, n.x) : 0;
}

export { OUTER_R, INNER_R, TAU };