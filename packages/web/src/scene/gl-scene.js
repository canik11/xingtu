// WebGL 场景：星轨 + 荧光粒子 + 3D/局部知识图，统一交给 PixiJS 批处理。
import { Application, Container, Graphics, Sprite, Text, Texture } from 'pixi.js';
import { TAU, clamp, mod } from '@starmap/core';
import { cam, ui, view } from '../state.js';
import { MAX_SCALE, worldToScreen } from '../camera.js';
import { outerRadius, projectPoint, sceneVisuals, sceneEdges, innerSelectionSet } from '../hierarchy.js';
import { shapePoint, shapeSkeleton, shapeIdlePoint } from '../shapes.js';
import { getFocus, projectFocusNode, focusOrbitScreen, focusLabelState, focusLabelVisible, PETAL_RING_R, RING_TILT, RING_SPIN, RING_LIFT, PETAL_TILT, PETAL_SPIN, PETAL_LIFT, OUTER_TILT, OUTER_SPIN, OUTER_LIFT } from '../focus.js';
import { appearanceConfig, edgeDefaultRgb, edgeIsMastered, edgeMasteredRgb, masteryRgb, scaledAppearance } from '../mastery.js';
import { pathOf, getEntity, getOutline, chaptersOf, pointsOf } from '../outline.js';
import { data } from '../store.js';
import { GLBackdrop } from './gl-backdrop.js';
import { GLAmbient } from './gl-ambient.js';
import { transitionAt, transitionPoint, coverRadius, endTransition } from './transition.js';
import { hasMathLabel, stripMathDelimiters, mathLabelOf, mathLabelKey, renderLabelCanvas } from '../math/label-math.js';
import { quality } from '../quality.js';
import {
  coreTexture,
  glowTexture,
  nodeStarTexture,
  ringTexture,
  sparkTexture,
  starTexture
} from './gl-textures.js';

const FONT =
  '"Segoe UI Variable Text","Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",system-ui,sans-serif';
const LABEL_SCALE = 0.85;
/** 公式标签统一按这个字号拍位图，显示时再按实际字号缩放。 */
const MATH_RENDER_SIZE = 16;

/** 形状骨架星尘的数量与变形时长（毫秒）。*/
const DUST_COUNT = 720;
const DUST_DUR = 1350;

const rgbHex = (rgb) => (rgb[0] << 16) | (rgb[1] << 8) | rgb[2];
const mixRgb = (a, b, t) => [
  Math.round(a[0] + (b[0] - a[0]) * t),
  Math.round(a[1] + (b[1] - a[1]) * t),
  Math.round(a[2] + (b[2] - a[2]) * t)
];

/** 星海总亮度倍率与星芒倍率。*/
function modeGlow() {
  return quality().three.glow;
}
function modeSparkle() {
  return quality().three.sparkle;
}
const isLocal = () => ui.level === 'local';
const range = (value, a, b) => Math.max(a, Math.min(b, value));

/** Pixi Graphics 没有虚线，用等长短线段拼出来（dash/gap 单位是屏幕像素）。*/
function strokeDashed(g, ax, ay, bx, by, width, color, alpha, dash = 9, gap = 7) {
  const dx = bx - ax;
  const dy = by - ay;
  const len = Math.hypot(dx, dy);
  if (!(len > 0)) return;
  const ux = dx / len;
  const uy = dy / len;
  const step = dash + gap;
  for (let d = 0; d < len; d += step) {
    const end = Math.min(d + dash, len);
    g.moveTo(ax + ux * d, ay + uy * d).lineTo(ax + ux * end, ay + uy * end).stroke({ width, color, alpha });
  }
}

function selectedId() {
  return ui.level === 'inner' ? ui.innerSelection : ui.selection;
}

function hoveredId() {
  return ui.hover && ui.hover.id ? ui.hover.id : null;
}

function innerDim(v) {
  if (ui.level !== 'inner' || !ui.innerSelection) return 1;
  if (v.id === ui.innerSelection) return 1;
  const set = innerSelectionSet(ui.innerSelection);
  return set && set.has(v.id) ? 0.72 : 0.16;
}

/** 球面层选中节点的上属链（课程 → 章节 → 知识点），缓存到 selection 变化为止。 */
let sphereChainCache = { key: '', ids: null, order: null };
function sphereSelectionChain() {
  if (!ui.selection) return null;
  if (sphereChainCache.key === ui.selection) return sphereChainCache.ids;
  const ids = new Set();
  const order = new Map();
  pathOf(ui.selection).forEach((entity, index) => {
    ids.add(entity.id);
    order.set(entity.id, index);
  });
  sphereChainCache = { key: ui.selection, ids, order };
  return ids;
}
/** 上属链里某节点距选中的层数（0 = 选中项本身），用于把整条链的标签上下错开。 */
function sphereChainDistance(id) {
  if (!ui.selection) return 0;
  if (sphereChainCache.key !== ui.selection) sphereSelectionChain();
  const order = sphereChainCache.order;
  if (!order || !order.has(id)) return 0;
  return order.size - 1 - order.get(id);
}

/**
 * 球面层选中项的聚焦集合：
 * - bright：保持原色（上属链 + 整门课程 + 关系线另一端）；
 * - course：选中项所属课程的全部节点，用于判断课程关系线该不该亮。
 */
let sphereFocusCache = { key: '', bright: null, course: null };
function sphereFocusSets() {
  if (!ui.selection) return null;
  if (sphereFocusCache.key === ui.selection) return sphereFocusCache;
  const bright = new Set();
  const course = new Set();
  const chain = sphereSelectionChain();
  if (chain) for (const id of chain) bright.add(id);
  const entity = getEntity(ui.selection);
  if (entity) {
    const own = getEntity(entity.courseId);
    if (own) {
      course.add(own.id);
      bright.add(own.id);
      for (const chapter of chaptersOf(own.id)) {
        course.add(chapter.id);
        bright.add(chapter.id);
        for (const point of pointsOf(chapter.id)) {
          course.add(point.id);
          bright.add(point.id);
        }
      }
    }
  }
  const outline = getOutline();
  for (const edge of [...data.edges, ...outline.topicEdges]) {
    // 与这门课相连的关系线另一端也保持原色，才能看清“连到谁”。
    if (course.has(edge.a)) bright.add(edge.b);
    else if (course.has(edge.b)) bright.add(edge.a);
    if (edge.a === ui.selection) bright.add(edge.b);
    else if (edge.b === ui.selection) bright.add(edge.a);
  }
  sphereFocusCache = { key: ui.selection, bright, course };
  return sphereFocusCache;
}

function outerDim(v) {
  if (ui.level !== 'sphere') return 1;
  if (!ui.selection) return 1;
  const focus = sphereFocusSets();
  // 选中知识点时，所属课程、上属章节、关系邻居都保持原色，其余压暗。
  return focus && focus.bright.has(v.id) ? 1 : 0.55;
}

function depthDim(v) {
  return ui.level === 'inner' ? innerDim(v) : outerDim(v);
}

function bornAge(born, t) {
  if (!born) return 1;
  return clamp((t - born) / 620, 0, 1);
}

function makeLabel() {
  const text = new Text({
    text: '',
    style: {
      fontFamily: FONT,
      fontSize: 12,
      fontWeight: '400',
      fill: 0xffffff,
      stroke: { color: 0x030812, width: 3 },
      lineJoin: 'round',
      align: 'center'
    }
  });
  text.resolution = Math.max(2, targetResolution());
  text.visible = false;
  text.anchor.set(0.5, 0);
  return text;
}

class WebGLScene {
  constructor(app) {
    this.app = app;
    this.root = new Container();
    this.root.eventMode = 'none';
    this.app.stage.addChild(this.root);

    this.backdrop = new GLBackdrop();
    this.root.addChild(this.backdrop.root);

    // 心跳时的整片透光：垫在星尘和节点后面，只让球心附近亮起一层很淡的冷光。
    this.breathGlow = new Sprite(glowTexture());
    this.breathGlow.anchor.set(0.5);
    this.breathGlow.blendMode = 'add';
    this.breathGlow.visible = false;
    this.root.addChild(this.breathGlow);

    this.ambient = new GLAmbient();
    this.root.addChild(this.ambient.root);
    this.breathMark = -1;

    // 知识图单独包一层：转场时只对图做遮罩/缩放/淡入，星空与粒子保持完整。
    this.graphRoot = new Container();
    this.graphRoot.eventMode = 'none';
    this.root.addChild(this.graphRoot);
    this.graphMask = new Graphics();
    this.graphMask.visible = false;
    this.root.addChild(this.graphMask);

    // 形状骨架星尘：几百个极小的星点把当前星海的轮廓勾出来。
    // 这样即便课程只有两三门，切换形状时也能看见星系盘、星环或双螺旋的骨架。
    this.shapeDust = new Container();
    this.shapeDust.eventMode = 'none';
    this.graphRoot.addChild(this.shapeDust);
    this.dustSprites = [];
    const dustTex = starTexture();
    for (let i = 0; i < DUST_COUNT; i++) {
      const sprite = new Sprite(dustTex);
      sprite.anchor.set(0.5);
      sprite.blendMode = 'add';
      sprite.tint = 0x9fc4ff;
      sprite.alpha = 0;
      this.shapeDust.addChild(sprite);
      this.dustSprites.push(sprite);
    }
    this.dustWorld = new Float32Array(DUST_COUNT * 3);
    this.dustTarget = null;
    this.dustFrom = null;
    this.dustShape = null;
    this.dustStart = 0;

    // 骨架折线：比星尘更清晰的轮廓线，节点沿它生长，形状不会糊成一团。
    this.skeleton = new Graphics();
    this.skeleton.eventMode = 'none';
    this.skeleton.blendMode = 'add';
    this.graphRoot.addChildAt(this.skeleton, 0);
    this.skeletonShape = null;
    this.skeletonLines = null;

    this.edgeGlow = new Graphics();
    this.edgeGlow.blendMode = 'add';
    this.edgeMain = new Graphics();
    this.edgeMain.blendMode = 'add';
    this.graphRoot.addChild(this.edgeGlow, this.edgeMain);

    this.nodeGlowLayer = new Container();
    this.nodeCoreLayer = new Container();
    this.nodeFlareLayer = new Container();
    this.graphRoot.addChild(this.nodeGlowLayer, this.nodeFlareLayer, this.nodeCoreLayer);

    this.edgePulseLayer = new Container();
    this.graphRoot.addChild(this.edgePulseLayer);
    this.edgePulses = [];
    for (let i = 0; i < 6; i++) {
      const spike = new Sprite(glowTexture());
      const core = new Sprite(coreTexture());
      for (const s of [spike, core]) {
        s.anchor.set(0.5);
        s.blendMode = 'add';
        s.visible = false;
        this.edgePulseLayer.addChild(s);
      }
      this.edgePulses.push({ core, spike });
    }

    this.selectionLayer = new Container();
    this.graphRoot.addChild(this.selectionLayer);
    this.ringA = new Sprite(ringTexture());
    this.ringA.anchor.set(0.5);
    this.ringA.blendMode = 'add';
    this.ringA.visible = false;
    this.selectionLayer.addChild(this.ringA);
    this.orbit = [];
    for (let i = 0; i < 3; i++) {
      const s = new Sprite(sparkTexture());
      s.anchor.set(0.5);
      s.blendMode = 'add';
      s.visible = false;
      this.selectionLayer.addChild(s);
      this.orbit.push(s);
    }

    this.labelLayer = new Container();
    this.labelLayer.eventMode = 'none';
    this.graphRoot.addChild(this.labelLayer);
    this.labels = new Map();
    // 含公式的标签是「拍好的位图」，单独一组，避免和 Text 池混用。
    this.mathLabels = new Map();
    this.usedMathLabels = new Set();
    this.labelTextures = new Map();

    this.root.addChild(this.backdrop.overlay);

    this.nodes = new Map();
    this.usedNodes = new Set();
    this.usedLabels = new Set();
    this.bound = false;
  }

  bind(stage) {
    if (this.bound) return;
    this.bound = true;
    this.ambient.bind(stage);
  }

  resize() {
    const resolution = targetResolution();
    if (Math.abs(this.app.renderer.resolution - resolution) > 0.01) {
      this.app.renderer.resolution = resolution;
    }
    this.app.renderer.resize(view.w, view.h);
    this.backdrop.resize();
  }

  ensureNode(id) {
    if (this.nodes.has(id)) return this.nodes.get(id);
    const halo = new Sprite(glowTexture());
    halo.anchor.set(0.5);
    halo.blendMode = 'add';
    const core = new Sprite(coreTexture());
    core.anchor.set(0.5);
    const flare = new Sprite(nodeStarTexture());
    flare.anchor.set(0.5);
    flare.blendMode = 'add';
    halo.visible = core.visible = flare.visible = false;
    this.nodeGlowLayer.addChild(halo);
    this.nodeFlareLayer.addChild(flare);
    this.nodeCoreLayer.addChild(core);
    const record = { halo, core, flare };
    this.nodes.set(id, record);
    return record;
  }

  getLabel(key, text, size, weight, fill, anchorY = 0) {
    let label = this.labels.get(key);
    if (!label) {
      label = makeLabel();
      this.labels.set(key, label);
      this.labelLayer.addChild(label);
    }
    if (label.__key !== `${text}|${size}|${weight}`) {
      label.text = text;
      if (label.style.fontSize !== size) label.style.fontSize = size;
      if (label.style.fontWeight !== weight) label.style.fontWeight = weight;
      label.__key = `${text}|${size}|${weight}`;
    }
    label.anchor.set(0.5, anchorY);
    label.tint = fill;
    label.visible = true;
    this.usedLabels.add(label);
    return label;
  }

  /** 公式标签：纹理是一张拍好的位图，位置/锚点/透明度与 Text 标签用法一致。 */
  getMathLabel(key, canvas, fill, anchorY = 0) {
    let label = this.mathLabels.get(key);
    if (!label) {
      label = new Sprite();
      label.anchor.set(0.5, anchorY);
      label.visible = false;
      this.mathLabels.set(key, label);
      this.labelLayer.addChild(label);
    }
    if (label.__canvas !== canvas) {
      label.__canvas = canvas;
      let texture = this.labelTextures.get(canvas);
      if (!texture) {
        texture = Texture.from(canvas);
        this.labelTextures.set(canvas, texture);
      }
      label.texture = texture;
      // 纹理是按设备像素拍的，显示尺寸要缩回 CSS 像素。
      label.width = canvas.__cssWidth || canvas.width;
      label.height = canvas.__cssHeight || canvas.height;
    }
    label.anchor.set(0.5, anchorY);
    label.tint = fill;
    label.visible = true;
    this.usedMathLabels.add(label);
    return label;
  }

  /**
   * 标签文本：带公式的走位图，其余走 Text。
   * 位图固定按 MATH_RENDER_SIZE 拍一次，显示时按目标字号缩放，
   * 这样滚动缩放时不会每一帧都重拍一张图。
   * 位图还没拍好时先用去掉 `$` 的纯文字顶上，拍好后的下一帧自动换成公式。
   */
  mathAwareLabel(nodeId, text, size, weight, fill, anchorY = 0) {
    if (!hasMathLabel(text)) {
      return this.getLabel(`n:${nodeId}`, text, size, weight, fill, anchorY);
    }
    const color = `#${fill.toString(16).padStart(6, '0')}`;
    const canvas = mathLabelOf(text, MATH_RENDER_SIZE, weight, fill);
    if (canvas) {
      const label = this.getMathLabel(`m:${nodeId}:${mathLabelKey(text, MATH_RENDER_SIZE, weight, fill)}`, canvas, fill, anchorY);
      const k = size / MATH_RENDER_SIZE;
      label.width = (canvas.__cssWidth || canvas.width) * k;
      label.height = (canvas.__cssHeight || canvas.height) * k;
      return label;
    }
    // 异步拍图；失败会记成 null，之后固定用纯文字。
    void renderLabelCanvas(text, { size: MATH_RENDER_SIZE, weight, color });
    return this.getLabel(`n:${nodeId}`, stripMathDelimiters(text), size, weight, fill, anchorY);
  }

  clearUnused() {
    for (const [id, record] of this.nodes) {
      if (!this.usedNodes.has(id)) {
        record.halo.visible = false;
        record.core.visible = false;
        record.flare.visible = false;
      }
    }
    for (const label of this.labels.values()) {
      if (!this.usedLabels.has(label)) label.visible = false;
    }
    this.usedLabels.clear();
    for (const label of this.mathLabels.values()) {
      if (!this.usedMathLabels.has(label)) label.visible = false;
    }
    this.usedMathLabels.clear();
  }

  drawNode(id, x, y, rad, depth, dim, active, hovered, rgb, born, isPoint = false, lowDetail = false, t = 0, gain = 1, haloScale = 1, starScale = 1) {
    const rec = this.ensureNode(id);
    this.usedNodes.add(id);
    let hash = 0;
    for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) % 997;
    // 光芒与核心保持 1:3：核心精灵直径 2*rad，光晕直径 6*rad。
    // 选中态不再额外放大光晕，否则会压住周围节点和标签。
    const haloR = rad * 3.0 * haloScale;
    const haloBase = active || hovered ? 0.11 + depth * 0.16 : 0.075 + depth * 0.10;
    const glowK = modeGlow();
    // 心跳光脉冲：整片星海一起轻轻亮一下，节点光晕再放大一点，但不刺眼。
    const pulse = 1 + (ui.idlePulse || 0) * 0.34;
    const alpha = haloBase * dim * born * (active ? 1.4 : hovered ? 1.2 : 1) * glowK;
    rec.halo.visible = alpha > 0.012 && rad > 0.4 && !(isPoint && lowDetail);
    rec.halo.position.set(x, y);
    rec.halo.width = haloR * 2;
    rec.halo.height = haloR * 2;
    rec.halo.alpha = Math.min(active || hovered ? 0.5 : 0.38, alpha * 1.5 * gain * pulse);
    rec.halo.tint = rgbHex(rgb);

    rec.core.visible = rad > 0.3 && dim * born > 0.02;
    rec.core.position.set(x, y);
    rec.core.width = rad * 2;
    rec.core.height = rad * 2;
    rec.core.alpha = Math.min(1, 0.76 * dim * born * gain * (1 + (ui.idlePulse || 0) * 0.14));
    rec.core.tint = rgbHex(rgb.map((v) => Math.min(255, v + 8)));

    // Every node gets its own resting cross-star. The star is four
    // 5°-apex triangular rays; each node twinkles on its own phase.
    const twinkle = 0.58 + 0.42 * Math.sin(t * (0.0011 + (hash % 7) * 0.00007) + hash * 0.37);
    const detail = isPoint && lowDetail ? 0.36 : 1;
    const flareAlpha = active || hovered ? 0 : (0.34 + depth * 0.20) * dim * born * detail * modeSparkle();
    rec.flare.visible = flareAlpha > 0.012 && rad > 0.45;
    if (rec.flare.visible) {
      const beat = (ui.idlePulse || 0) * 0.42;
      // starScale 只改十字星芒的外接尺寸，节点核心与光晕不受影响。
      const size =
        rad * (isPoint ? 5.4 : 6.4) * (isPoint && lowDetail ? 0.68 : 1) * (0.94 + 0.06 * twinkle) * (1 + beat * 0.16) * starScale;
      rec.flare.position.set(x, y);
      rec.flare.width = size;
      rec.flare.height = size;
      rec.flare.alpha = Math.min(0.82, flareAlpha * (0.58 + 0.42 * twinkle) * gain * (1 + beat));
      rec.flare.tint = rgbHex(rgb.map((v) => Math.min(255, v + 10)));
      rec.flare.rotation = 0;
    }
  }

  drawEdgePulses(infos, t) {
    for (const item of this.edgePulses) {
      item.core.visible = false;
      item.spike.visible = false;
    }
    if (!infos || !infos.length) return;
    const cfg = scaledAppearance();
    const count = Math.min(infos.length, this.edgePulses.length);
    for (let i = 0; i < count; i++) {
      const info = infos[i];
      const item = this.edgePulses[i];
      // One-way, slow drift from pa to pb. Fade at both ends so the wrap back
      // to the start does not read as a bounce.
      const p = mod(t * 0.00022 + i * 0.17, 1);
      const fade = Math.min(1, p * 12, (1 - p) * 8);
      const x = info.pa.x + (info.pb.x - info.pa.x) * p;
      const y = info.pa.y + (info.pb.y - info.pa.y) * p;
      const tint = Number.isFinite(info.color) ? info.color : (info.gold ? 0xffd98a : 0xeef7ff);
      const alpha = Math.min(1, (0.58 + info.alpha * 0.75) * cfg.pulseBrightness);
      // Pulses live in screen space, so scale them with the camera like the
      // nodes; otherwise they stay tiny while the graph is zoomed in.
      const zoom = clamp(cam.scale, 0.3, MAX_SCALE);
      const size = (info.gold ? 1 : 0.86) * cfg.pulseSize * zoom;
      item.spike.visible = true;
      item.spike.position.set(x, y);
      item.spike.width = 30 * size;
      item.spike.height = item.spike.width;
      item.spike.alpha = Math.min(0.62, alpha * 0.38) * fade;
      item.spike.tint = tint;
      item.spike.rotation = 0;
      item.core.visible = true;
      item.core.position.set(x, y);
      item.core.width = 6.4 * size;
      item.core.height = item.core.width;
      item.core.alpha = Math.min(1, alpha) * fade;
      item.core.tint = tint;
    }
  }


  drawRings(x, y, rad, rgb, active, t, compact = false) {
    for (const item of [this.ringA, ...this.orbit]) item.visible = false;
    if (!active) return;
    const color = rgbHex(rgb.map((v) => Math.min(255, v + 28)));
    const pulse = 0.5 + 0.5 * Math.sin(t * 0.0028);
    // Keep the selection halo close to the node. A course node is drawn at
    // rad ~12px, so the old 12.4*rad outer ring reached ~40px and cut through
    // the label sitting 28px below the node. One counter-rotating ring pair
    // was removed as well, leaving a single two-line halo.
    const ringASize = compact ? (rad * 6.2 + pulse * rad * 1.0) * 0.7 : rad * 6.4 + pulse * rad * 0.8;
    const orbitRadius = rad * 2.6 * (compact ? 0.7 : 1) * 0.6;
    const orbitSize = compact ? rad * 1.7 : rad * 1.55;
    this.ringA.visible = true;
    this.ringA.position.set(x, y);
    this.ringA.width = ringASize;
    this.ringA.height = ringASize;
    this.ringA.alpha = clamp((0.5 + pulse * 0.2) * modeGlow(), 0, 1);
    this.ringA.tint = color;
    this.ringA.rotation = t * 0.00023;
    for (let i = 0; i < 3; i++) {
      const a = t * 0.0012 + (i * TAU) / 3;
      const s = this.orbit[i];
      s.visible = true;
      s.position.set(x + Math.cos(a) * orbitRadius, y + Math.sin(a) * orbitRadius);
      s.width = orbitSize;
      s.height = orbitSize;
      s.alpha = clamp(modeGlow(), 0, 1);
      s.tint = color;
    }
  }

  positionsFor(visuals) {
    const positions = new Map();
    for (const v of visuals) {
      const p = isLocal() ? worldToScreen(projectFocusNode(v).x, projectFocusNode(v).y) : worldToScreen(v.x, v.y);
      positions.set(v.id, p);
    }
    return positions;
  }

  drawGraph3D(t, dt) {
    // 从局部图退回课程层时，局部图的结构层要一起清掉，否则三个环的轮廓会残留。
    if (this.focusStruct) this.focusStruct.clear();
    const visuals = sceneVisuals();
    if (!visuals.length) {
      this.edgeGlow.clear();
      this.edgeMain.clear();
      this.usedNodes.clear();
      this.drawEdgePulses([], t);
      this.clearUnused();
      return;
    }
    const edges = sceneEdges(visuals);
    const ordered = visuals.slice().sort((a, b) => a.depth - b.depth);
    const positions = new Map();
    for (const v of visuals) {
      const s = worldToScreen(v.x, v.y);
      positions.set(v.id, transitionPoint(v.id, s.x, s.y, t) || s);
    }
    const active = selectedId();
    const hover = hoveredId();
    const sphereFocus = ui.level === 'sphere' ? sphereFocusSets() : null;
    const style = scaledAppearance();
    const innerGraph = ui.innerGraph;
    const born = ui.level === 'inner' && innerGraph ? innerGraph.born : 0;
    // 先算好每个节点的屏幕半径，供节点绘制与光丝端点使用。
    const rads = new Map();
    for (const v of visuals) {
      const base = Math.max(1.7, v.r * cam.scale * (0.6 + v.depth * 0.7)) * style.nodeSize;
      rads.set(v.id, base);
    }
    // At full three-level fit the point cloud is tiny and dense. Halos are
    // skipped and cross-stars are faint/small until the user zooms in.
    const lowDetail = ui.level === 'sphere' && ui.sphereScope >= 3 && cam.scale < 1.15;

    this.edgeGlow.clear();
    this.edgeMain.clear();
    const pulseInfos = [];
    const edgeLabels = [];
    for (const e of edges) {
      const pa = positions.get(e.pa.id);
      const pb = positions.get(e.pb.id);
      if (!pa || !pb) continue;
      if (!this.onScreen(pa, 100) && !this.onScreen(pb, 100)) continue;
      // 课程关系线只在选中课程本身时点亮；选中章节/知识点时只沿层级链亮到课程节点。
      const chain = sphereSelectionChain();
      const isActive = !!(active && (
        e.kind === 'top'
          ? e.a === active || e.b === active
          : (e.a === active || e.b === active) || (chain && chain.has(e.a) && chain.has(e.b))
      ));
      const front = clamp((e.pa.depth + e.pb.depth) * 0.5, 0, 1);
      let alpha = (0.2 + front * 0.14) * (0.7 + front * 0.3);
      if (ui.level === 'inner') alpha *= 0.82;
      if (e.kind === 'chapter') alpha *= 0.58;
      if (e.kind === 'point') alpha *= 0.42;
      if (e.kind === 'topic') alpha *= 1.18;
      if (active) {
        if (isActive) {
          // 只提亮颜色与透明度，不加粗。
          alpha = Math.max(alpha, 0.92);
        } else {
          // 层级线保持一点存在感，别让整片层级网在选中时消失。
          alpha *= e.kind === 'top' ? 0.1 : 0.5;
        }
      }
      alpha = isActive ? clamp(alpha, 0, 1) : clamp(alpha * style.edgeBrightness, 0, 0.66);
      const gold = edgeIsMastered(e.pa.node, e.pb.node);
      const edgeRgb = gold ? edgeMasteredRgb(e.pa.node, e.pb.node) : edgeDefaultRgb(e.pa.node, e.pb.node);
      const color = rgbHex(isActive ? edgeRgb.map((c) => Math.min(255, c + 60)) : edgeRgb);
      // 心跳时关系光丝跟着亮一点，让“整片星海亮一下”也扫到连线。
      const beat = 1 + (ui.idlePulse || 0) * 0.12;
      const glowWidth = 5.2;
      const mainWidth = 0.95;
      const glowAlpha = Math.min(1, (gold ? Math.min(0.3, alpha * 0.24) : isActive ? 0.26 : alpha * 0.16) * beat);
      const mainAlpha = Math.min(1, (gold ? Math.min(0.8, alpha * 1.08) : alpha) * beat);
      if (e.kind === 'top') {
        // 课程之间的关系线用虚线，和课程内部的层级实线区分开。
        strokeDashed(this.edgeGlow, pa.x, pa.y, pb.x, pb.y, glowWidth, color, glowAlpha);
        strokeDashed(this.edgeMain, pa.x, pa.y, pb.x, pb.y, mainWidth, color, mainAlpha);
      } else {
        this.edgeGlow.moveTo(pa.x, pa.y).lineTo(pb.x, pb.y).stroke({ width: glowWidth, color, alpha: glowAlpha });
        this.edgeMain.moveTo(pa.x, pa.y).lineTo(pb.x, pb.y).stroke({ width: mainWidth, color, alpha: mainAlpha });
      }
      if (isActive) {
        pulseInfos.push({ pa, pb, color, alpha, gold });
      }
      if ((isActive || (ui.level === 'sphere' && e.label && cam.scale > 1.45 && front > 0.72)) && e.label) {
        edgeLabels.push({ e, pa, pb, active: isActive });
      }
    }

    this.drawEdgePulses(pulseInfos, t);

    for (const e of edgeLabels) {
      const mx = (e.pa.x + e.pb.x) / 2;
      const my = (e.pa.y + e.pb.y) / 2;
      let angle = Math.atan2(e.pb.y - e.pa.y, e.pb.x - e.pa.x);
      if (angle > Math.PI / 2) angle -= Math.PI;
      if (angle < -Math.PI / 2) angle += Math.PI;
      const label = this.getLabel(`e:${e.e.a}:${e.e.b}`, e.e.label, 10.5, '400', 0xcee2ff, 0.5);
      label.position.set(mx, my - 7);
      label.rotation = angle;
      label.alpha = e.active ? 0.78 : 0.42;
    }

    this.usedNodes.clear();
    const age = ui.level === 'inner' && innerGraph ? bornAge(born, t) : 1;
    const labelNodes = [];
    let ringDrawn = false;
    for (const v of ordered) {
      const p = positions.get(v.id);
      if (!p || !this.onScreen(p, 70)) continue;
      const rad = rads.get(v.id) ?? Math.max(1.7, v.r * cam.scale * (0.6 + v.depth * 0.7)) * style.nodeSize;
      const isActive = v.id === (ui.level === 'inner' ? ui.innerSelection : ui.selection);
      const isHovered = v.id === hover;
      let dim = depthDim(v) * age;
      if (ui.innerSelection && v.id !== ui.innerSelection) {
        const set = innerSelectionSet(ui.innerSelection);
        dim *= set && set.has(v.id) ? 0.72 : 0.16;
      }
      let rgb = masteryRgb(v.node);
      // 无关节点不只降透明度，直接把颜色压到暗灰（约 0x40 级别），对比更明确。
      if (sphereFocus && !sphereFocus.bright.has(v.id)) rgb = rgb.map((c) => Math.round(c * 0.32));
      this.drawNode(v.id, p.x, p.y, rad, v.depth, dim, isActive, isHovered, rgb, 1, v.kind === 'point', lowDetail, t, style.nodeBrightness, 1, style.nodeStarSize);
      labelNodes.push({ v, p, rad, dim, selected: isActive || isHovered });
      if (isActive) {
        this.drawRings(p.x, p.y, rad, masteryRgb(v.node), true, t);
        ringDrawn = true;
      }
    }
    labelNodes.sort((a, b) => {
      const rank = (item) =>
        (item.selected ? 3 : 0) +
        (item.v.kind === 'top' ? 2 : item.v.kind === 'chapter' ? 1 : 0);
      return rank(b) - rank(a) || b.v.depth - a.v.depth;
    });
    // 屏幕空间防重叠：课程标签先占位，章节 / 知识点只在空位出现。
    // 节点很多（层级·全部）时标签不会叠成一团，形状轮廓才看得清。
    const labelRects = [];
    let chapterLabels = 0;
    const chapterLimit = ui.sphereScope >= 3 ? 18 : cam.scale > 1.35 ? 48 : 30;
    for (const item of labelNodes) {
      if (item.v.kind === 'chapter' && !item.selected) {
        if (chapterLabels >= chapterLimit) continue;
        chapterLabels++;
      }
      this.draw3DLabel(item.v, item.p, item.rad, item.dim, item.selected, t, labelRects);
    }
    this.clearUnused();
    if (!ringDrawn) {
      this.drawRings(0, 0, 0, [255, 255, 255], false, t);
    }
  }

// 新版 WebGL 局部图绘制：星轨 · 知识环。
  drawGraphLocal(t, dt) {
    const graph = getFocus();
    if (!graph) {
      this.edgeGlow.clear();
      this.edgeMain.clear();
      if (this.focusStruct) this.focusStruct.clear();
      this.usedNodes.clear();
      this.drawRings(0, 0, 0, [255, 255, 255], false, t);
      this.drawEdgePulses([], t);
      this.clearUnused();
      return;
    }
    const style = scaledAppearance();
    const age = bornAge(graph.born, t);
    const positions = new Map();
    const depths = new Map();
    for (const n of graph.nodes) {
      const p = projectFocusNode(n);
      const s = worldToScreen(p.x, p.y);
      positions.set(n.id, transitionPoint(n.id, s.x, s.y, t) || s);
      depths.set(n.id, p.depth);
    }
    const rads = new Map();
    for (const n of graph.nodes) {
      const depth = depths.get(n.id) || 0;
      rads.set(n.id, Math.max(1.8, n.r * cam.scale * (0.74 + depth * 0.5)) * style.nodeSize);
    }
    const adjacency = new Set();
    if (ui.selection) {
      for (const e of graph.edges) {
        if (e.a === ui.selection) adjacency.add(e.b);
        if (e.b === ui.selection) adjacency.add(e.a);
      }
    }
    this.drawLocalStructures(graph, age);
    this.edgeGlow.clear();
    this.edgeMain.clear();
    const pulseInfos = [];
    const edgeLabels = [];

    for (const e of graph.edges) {
      const pa = positions.get(e.pa.id);
      const pb = positions.get(e.pb.id);
      if (!pa || !pb) continue;
      if (!this.onScreen(pa, 70) && !this.onScreen(pb, 70)) continue;
      const petalNode = e.pa.ring === 'petal' ? e.pa : e.pb.ring === 'petal' ? e.pb : null;
      const appear = petalNode ? clamp(petalNode.appear || 0, 0, 1) : 1;
      if (appear < 0.02) continue;
      // 外部关系只在被选中或悬停时出现，平时让画面只保留本图自己的结构。
      const externalEdge = e.pa.kind === 'external' || e.pb.kind === 'external';
      const active = (ui.selection && (e.a === ui.selection || e.b === ui.selection)) ||
        (ui.hoverEdge && ui.hoverEdge.a === e.a && ui.hoverEdge.b === e.b) ||
        (ui.hover && (ui.hover.id === e.a || ui.hover.id === e.b));
      if (externalEdge && !active) continue;
      // 和星海用同一套参数：基础亮度由两端深度与边种类决定；
      // 选中节点后，连到它的线统一提到 0.58，其余乘 0.2。
      const front = Math.max(depths.get(e.pa.id) || 0, depths.get(e.pb.id) || 0);
      let alpha = (0.2 + front * 0.14) * (0.7 + front * 0.3);
      if (e.kind === 'hierarchy') alpha *= 0.58;
      if (petalNode) alpha *= 0.72;
      if (e.kind === 'topic') alpha *= 1.18;
      if (ui.selection) {
        if (active) alpha = Math.max(alpha, 0.9);
        else alpha *= 0.1;
      }
      alpha = clamp((active ? alpha : alpha * style.edgeBrightness), 0, active ? 1 : 0.66) * appear;
      if (alpha <= 0.004) continue;
      const gold = edgeIsMastered(e.pa.entity, e.pb.entity);
      const edgeRgb = gold ? edgeMasteredRgb(e.pa.entity, e.pb.entity) : edgeDefaultRgb(e.pa.entity, e.pb.entity);
      const color = rgbHex(active ? edgeRgb.map((c) => Math.min(255, c + 60)) : edgeRgb);
      const glowWidth = petalNode ? 6 : 5.2;
      const mainWidth = 0.95;
      const glowAlpha = Math.min(1, gold ? Math.min(0.3, alpha * 0.24) : active ? 0.26 : alpha * 0.16);
      const mainAlpha = Math.min(1, gold ? Math.min(0.8, alpha * 1.08) : alpha);
      if (externalEdge) {
        strokeDashed(this.edgeGlow, pa.x, pa.y, pb.x, pb.y, glowWidth, color, glowAlpha);
        strokeDashed(this.edgeMain, pa.x, pa.y, pb.x, pb.y, mainWidth, color, mainAlpha);
      } else {
        this.edgeGlow.moveTo(pa.x, pa.y).lineTo(pb.x, pb.y).stroke({
          width: glowWidth,
          color,
          alpha: glowAlpha
        });
        this.edgeMain.moveTo(pa.x, pa.y).lineTo(pb.x, pb.y).stroke({
          width: mainWidth,
          color,
          alpha: mainAlpha
        });
      }
      if (active && !petalNode) pulseInfos.push({ pa, pb, color, alpha, gold });
      // 关系名和星海一样只在选中/悬停时出现，不铺满画面。
      if (active && e.label && !petalNode) {
        edgeLabels.push({
          e,
          pa,
          pb,
          external: externalEdge,
          node: e.pa.ring === 'outer' ? e.pa : e.pb.ring === 'outer' ? e.pb : null
        });
      }
    }

    this.drawEdgePulses(pulseInfos, t);

    const hover = hoveredId();
    const compact = graph.level >= 2;
    const labelState = focusLabelState(graph, cam.scale);
    const showLabelFor = (n) => focusLabelVisible(labelState, n, hover);
    const ordered = graph.nodes.slice().sort((a, b) => (depths.get(a.id) || 0) - (depths.get(b.id) || 0));
    this.usedNodes.clear();
    const placed = [];
    let ringDrawn = false;
    for (const n of ordered) {
      if (n.show === false) continue;
      const p = positions.get(n.id);
      if (!p || !this.onScreen(p, 50)) continue;
      const appear = n.ring === 'petal' ? clamp(n.appear || 0, 0, 1) : 1;
      if (appear < 0.02) continue;
      const depth = depths.get(n.id) || 0;
      const rad = rads.get(n.id) ?? 2;
      const selected = n.id === ui.selection || n.id === hover;
      const external = n.kind === 'external';
      let dim = (0.42 + depth * 0.58) * age * appear;
      // 选中某节点后：它自己最亮，同圈与直接相连的也保持亮，其余压暗。
      // 选中中心课程时不压暗也不额外提亮任何节点——整张局部图都是这门课的内容。
      if (ui.selection) {
        const hot = labelState.hot.has(n.id);
        if (n.id === ui.selection) dim = Math.min(1, dim * 1.3);
        else if (ui.selection !== graph.center.id) dim *= hot ? 1.15 : 0.6;
        else dim *= hot ? 1.15 : 1;
      }
      const rgbBase = masteryRgb(n.entity);
      // 与星海一致：非聚焦节点直接把颜色压暗，不只压透明度。
      const hot = !!ui.selection && labelState.hot.has(n.id);
      const rgb = ui.selection && !hot && n.id !== ui.selection ? rgbBase.map((c) => Math.round(c * 0.32)) : rgbBase;
      this.drawNode(n.id, p.x, p.y, rad, depth, clamp(dim, 0, 1), selected, n.id === hover, rgb, 1, n.kind === 'point', false, t, style.nodeBrightness, compact ? 0.7 : 1, style.nodeStarSize);
      if (showLabelFor(n)) {
        this.drawLocalLabel(graph, n, p, rad, depth, dim, selected, external, placed, t);
      }
      if (n.id === ui.selection) {
        this.drawRings(p.x, p.y, rad, rgb, true, t, compact);
        ringDrawn = true;
      }
    }
    // 关系标签和星海一致：沿线方向旋转、0.78 透明度，统一压在线段中点。
    // 外环的跨块关系也一样 —— 不要再贴到外环课程名字旁边，那里留给课程名。
    for (const item of edgeLabels) {
      const mx = (item.pa.x + item.pb.x) / 2;
      const my = (item.pa.y + item.pb.y) / 2;
      let angle = Math.atan2(item.pb.y - item.pa.y, item.pb.x - item.pa.x);
      if (angle > Math.PI / 2) angle -= Math.PI;
      if (angle < -Math.PI / 2) angle += Math.PI;
      const external = item.external;
      const label = this.getLabel(
        `e:${item.e.a}:${item.e.b}`,
        item.e.label,
        external ? 9.4 : 10.5,
        '400',
        external ? 0x9fb6d6 : 0xcee2ff,
        0.5
      );
      label.anchor.set(0.5, 0.5);
      // 中线被别的标签占了就沿法线让开一点，别把课程名盖住。
      const nx = -Math.sin(angle);
      const ny = Math.cos(angle);
      let x = mx;
      let y = my - 7;
      const boxAt = () => ({ x0: x - label.width / 2, x1: x + label.width / 2, y0: y - 5, y1: y + 5 });
      let guard = 0;
      while (guard++ < 4 && placed.some((r) => {
        const b = boxAt();
        return b.x0 < r.x1 + 3 && b.x1 > r.x0 - 3 && b.y0 < r.y1 + 3 && b.y1 > r.y0 - 3;
      })) {
        x += nx * 9;
        y += ny * 9;
      }
      label.position.set(x, y);
      label.rotation = angle;
      label.alpha = external ? 0.7 : 0.78;
      placed.push(boxAt());
    }
    // 选中的节点若这一帧被跳过（移出屏幕、未展开、被 show=false 隐藏），
    // 环必须一起收起来，否则它会停在上一帧的位置，看起来像卡在原地。
    if (!ringDrawn) this.drawRings(0, 0, 0, [255, 255, 255], false, t);
    this.clearUnused();
  }

  /** 局部图结构层：同心轨道、内环刻度、展开章节的知识环弧线。*/
  drawLocalStructures(graph, age) {
    const g = this.localStruct();
    g.clear();
    // 轮廓线和关系线共用设置里的「关系线亮度」，不另开一套参数。
    const bright = scaledAppearance().edgeBrightness;
    const proj = (radius, angle, tilt, spin = 0, lift = 0) => focusOrbitScreen(radius, angle, tilt, spin, lift);
    const strokeArc = (radius, a0, a1, steps, color, alpha, width = 1, tilt = RING_TILT, spin = 0, lift = 0) => {
      const p0 = proj(radius, a0, tilt, spin, lift);
      g.moveTo(p0.x, p0.y);
      for (let i = 1; i <= steps; i++) {
        const p = proj(radius, a0 + ((a1 - a0) * i) / steps, tilt, spin, lift);
        g.lineTo(p.x, p.y);
      }
      g.stroke({ width, color, alpha });
    };

    // 内环：整圈极淡的轨道线，让人一眼看到「所有章节都在这条环上」。
    strokeArc(graph.ringRadius, 0, TAU, 96, 0x80b2f4, 0.12 * age * bright, 1, RING_TILT, RING_SPIN, RING_LIFT);
    // 外环：只有真的存在跨条目关系时才出现。
    if (graph.outerCount) {
      strokeArc(graph.outerRadius, 0, TAU, 108, 0x76a2e2, 0.075 * age * bright, 1, OUTER_TILT, OUTER_SPIN, OUTER_LIFT);
    }

    // 内环刻度：每个下级节点所在角度画一小段径向刻线。
    for (const n of graph.ringNodes || []) {
      const a = n.angle ?? 0;
      const p1 = proj(graph.ringRadius - 7, a, RING_TILT, RING_SPIN, RING_LIFT);
      const p2 = proj(graph.ringRadius + 7, a, RING_TILT, RING_SPIN, RING_LIFT);
      g.moveTo(p1.x, p1.y).lineTo(p2.x, p2.y).stroke({
        width: 1.1,
        color: n.kind === 'chapter' ? 0xc69eff : 0x80b2f4,
        alpha: 0.26 * age * bright
      });
    }

    // 知识环：展开的那一章，它的知识点沿内环外侧的一圈均匀铺开。
    const open = graph.openId ? graph.byId.get(graph.openId) : null;
    if (open) {
      const petals = graph.nodes.filter((n) => n.ring === 'petal' && n.chapterId === open.id);
      const grown = petals.reduce((m, n) => Math.max(m, n.appear || 0), 0);
      if (grown > 0.02) {
        const ringR = PETAL_RING_R;
        // 画成完整一圈：知识点绕整圈铺开，只画覆盖弧段会让点看起来悬在环外。
        strokeArc(ringR, 0, TAU, 160, 0xc69eff, 0.2 * grown * age * bright, 1, PETAL_TILT, PETAL_SPIN, PETAL_LIFT);
        for (const n of petals) {
          const a = n.angle;
          if (typeof a !== 'number') continue;
          const p0 = proj(ringR - 5, a, PETAL_TILT, PETAL_SPIN, PETAL_LIFT);
          const p1 = proj(ringR + 5, a, PETAL_TILT, PETAL_SPIN, PETAL_LIFT);
          g.moveTo(p0.x, p0.y).lineTo(p1.x, p1.y).stroke({
            width: 1,
            color: 0xc69eff,
            alpha: 0.16 * grown * age * bright
          });
        }
      }
    }
  }

  /** 结构层单独一层，懒创建并插在关系线下面。*/
  localStruct() {
    if (!this.focusStruct) {
      this.focusStruct = new Graphics();
      this.focusStruct.blendMode = 'add';
      this.focusStruct.eventMode = 'none';
      const at = this.graphRoot.getChildIndex(this.edgeGlow);
      this.graphRoot.addChildAt(this.focusStruct, at);
    }
    return this.focusStruct;
  }

  draw3DLabel(v, p, rad, dim, selected, t, placed = null) {
    if (dim < 0.04) return;
    const chain = sphereSelectionChain();
    let show = true;
    let size = 12.5;
    if (ui.level === 'inner') {
      if (v.kind === 'center') size = 14.5;
      else if (v.kind === 'root') size = 12.2;
      else {
        size = 10.2;
        show = selected || (ui.innerGraph && ui.innerGraph.nodes.length < 15);
      }
    } else if (v.kind === 'chapter') {
      size = selected ? 11.6 : 9.6;
      // 选中深层知识点时，上属章节也要显示名字，才能看清“点亮到课程”的整条链。
      show = selected || (chain && chain.has(v.id)) || (v.depth > 0.25 && (ui.sphereScope === 2 || cam.scale > 1.25));
    } else if (v.kind === 'point') {
      size = selected ? 10.2 : 8.8;
      // 父知识点同样属于上属链，选中子级时一起显示名字。
      show = selected || (chain && chain.has(v.id)) || (v.depth > 0.84 && cam.scale > 1.65);
    } else {
      size = selected ? 14.6 : 12.8;
      if (v.depth < 0.18 && !selected && !(chain && chain.has(v.id))) show = false;
    }
    if (!show) return;
    size *= LABEL_SCALE;
    const x = p.x;
    if (x < -80 || p.y < -80 || x > view.w + 80 || p.y > view.h + 80) return;
    let text = v.label;
    if (v.kind === 'chapter' && !selected && text.length > 18) text = `${text.slice(0, 17)}…`;
    if (v.kind === 'point' && !selected && text.length > 14) text = `${text.slice(0, 13)}…`;
    const w = text.length * size * 0.62;
    const h = size + 4;
    // 上属链标签向上逐级错开（课程最高、章节次之、父知识点在选中项上方），避免挤成一团。
    let chainLift = 0;
    if (!selected && chain && chain.has(v.id)) {
      chainLift = sphereChainDistance(v.id) * (size + 8);
    }
    const top = p.y + rad + (ui.level === 'inner' ? 10 : 11.5) - chainLift;
    const box = { x0: x - w / 2, x1: x + w / 2, y0: top, y1: top + h };
    if (placed) {
      // 选中项与它的上属链标签优先显示，不与普通标签做避让（否则父级名字会被挤掉）。
      if (!selected && !(chain && chain.has(v.id))) {
        for (const r of placed) {
          if (box.x0 < r.x1 && box.x1 > r.x0 && box.y0 < r.y1 && box.y1 > r.y0) return;
        }
      }
      placed.push(box);
    }
    const label = this.mathAwareLabel(v.id, text, size, selected || v.kind === 'center' ? '600' : '400', rgbHex(masteryRgb(v.node)), 0);
    label.position.set(x, top);
    label.alpha = clamp(dim * (v.kind === 'chapter' ? 0.34 + v.depth * 0.58 : 0.55 + v.depth * 0.55), 0.06, 1);
    if (chain && chain.has(v.id) && !selected) label.alpha = Math.max(label.alpha, 0.9);
  }

// 新版 WebGL 局部图标签：朝外对齐，章节未展开时补一行知识点数量。
  drawLocalLabel(graph, n, p, rad, depth, dim, selected, external, placed, t) {
    if (dim < 0.04) return;
    const center = n.ring === 'center';
    const appear = n.ring === 'petal' ? clamp(n.appear || 0, 0, 1) : 1;
    if (appear < 0.04) return;
    const base = center
      ? Math.max(13, Math.min(19, 14.5 * cam.scale))
      : external
        ? 9.8
        : n.kind === 'chapter'
          ? 11.4
          : n.ring === 'petal'
            ? 9.8
            : 10.2;
    const size = base * LABEL_SCALE;
    const angle = n.angle ?? 0;
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    const isPetal = n.ring === 'petal';
    // 章节/下级节点按左右半圈朝外排；知识环上的点按所在方向朝外；外部节点字朝圆外。
    const side = center ? 0 : cosA >= 0 ? 1 : -1;
    let anchorX = side > 0 ? 0 : side < 0 ? 1 : 0.5;
    let x;
    let y;
    if (center) {
      x = p.x;
      y = p.y + rad + 16;
    } else if (isPetal) {
      if (Math.abs(cosA) > 0.42) {
        x = p.x + side * (rad + 9);
        y = p.y + sinA * (rad + 12);
      } else {
        x = p.x;
        // 顶部/底部的点：字压在点的外侧，并让相邻两个上下错开，免得横排互相压。
        y = p.y + (sinA < 0 ? -(rad + 13) : rad + 13) + (n.slot % 2 ? 13 : -13);
        anchorX = 0.5;
      }
    } else if (external) {
      x = p.x + cosA * (rad + 10);
      y = p.y + sinA * (rad + 10);
    } else {
      x = p.x + side * (rad + 9);
      y = p.y;
    }
    // 知识点名普遍很长：沿环排开时统一截断，保证相邻两个不打架。
    let text = n.label;
    if (isPetal && text.length > 10) text = `${text.slice(0, 9)}…`;
    const alpha = clamp((selected ? 0.98 : external ? 0.7 : 0.82) * (0.55 + depth * 0.45) * appear, 0, 1);
    const label = this.mathAwareLabel(
      n.id,
      text,
      size,
      selected || center ? '600' : '400',
      rgbHex(masteryRgb(n.entity)),
      0
    );
    label.anchor.set(anchorX, 0.5);
    label.position.set(x, y);
    label.alpha = alpha;
    if (!center) {
      // 贴边的标签往里收，别被屏幕切掉。
      const w = label.width;
      if (side > 0) label.x = Math.min(label.x, view.w - w - 8);
      else if (side < 0) label.x = Math.max(label.x, w + 8);
    }

    const isChapter = n.kind === 'chapter';
    const showMeta = isChapter && graph.openId !== n.id && n.pointCount > 0;
    if (center || isPetal || isChapter || external || (n.kind === 'point' && graph.level === 2)) {
      const w = label.width;
      const box = {
        x0: label.x - (anchorX > 0.5 ? w : anchorX < 0.5 ? 0 : w / 2),
        x1: label.x + (anchorX > 0.5 ? 0 : anchorX < 0.5 ? w : w / 2),
        y0: y - size / 2,
        y1: y + size / 2 + (showMeta ? 12 : 0)
      };
      let guard = 0;
      while (guard++ < 8 && placed.some((r) => box.x0 < r.x1 + 4 && box.x1 > r.x0 - 4 && box.y0 < r.y1 + 3 && box.y1 > r.y0 - 3)) {
        y += size + 3;
        label.y = y;
        box.y0 = y - size / 2;
        box.y1 = y + size / 2 + (showMeta ? 12 : 0);
      }
      placed.push(box);
    }

    if (showMeta) {
      const meta = this.getLabel(`n:${n.id}:meta`, `${n.pointCount} 个知识点`, 8.8 * LABEL_SCALE, '400', 0x8fa9c9, 0);
      meta.anchor.set(anchorX, 0.5);
      meta.position.set(label.x, label.y + size * 0.5 + 7);
      meta.alpha = alpha * 0.62;
    }
  }

  onScreen(p, margin = 30) {
    return p.x > -margin && p.x < view.w + margin && p.y > -margin && p.y < view.h + margin;
  }

  /**
   * 心跳节拍：球心透光随节拍亮起又落下，每拍再从星海轮廓荡出一圈极细的柔光。
   * 透光是整片区域一起呼吸，细环只在轮廓。1.45 倍以内扩散，两层都很轻，
   * 不会像旧版那样把潮汐环放大成粗重光带。
   */
  breathRipple() {
    const on = ui.level === 'sphere' && ui.idleModes.breathe;
    if (!on) {
      this.breathMark = -1;
      this.breathGlow.visible = false;
      return;
    }
    const pulse = ui.idlePulse || 0;
    const visuals = sceneVisuals() || [];
    // 以球心为圆心，取最远可见节点的投影距离作为轮廓半径。
    const center = worldToScreen(0, 0);
    let r0 = 80;
    for (const v of visuals) {
      const vp = worldToScreen(v.x, v.y);
      if (vp.x < -120 || vp.x > view.w + 120 || vp.y < -120 || vp.y > view.h + 120) continue;
      r0 = Math.max(r0, Math.hypot(vp.x - center.x, vp.y - center.y));
    }
    r0 += 10;

    const glow = this.breathGlow;
    glow.visible = pulse > 0.015;
    if (glow.visible) {
      const size = r0 * (2.7 + pulse * 0.4);
      glow.position.set(center.x, center.y);
      glow.width = size;
      glow.height = size;
      glow.alpha = Math.min(0.12, pulse * 0.075);
    }

    const p = ((ui.breathPhase % TAU) + TAU) % TAU;
    const prev = this.breathMark;
    this.breathMark = p;
    // 相位回绕时正好是收缩峰值：每拍只触发一次。
    if (prev < 0 || p >= prev || !visuals.length) return;
    // 纹理里的环在精灵宽度的 90% 处，所以尺寸 = 目标环直径 / 0.9。
    const ringSize = (radius) => (radius * 2) / 0.9;
    this.ambient.spawnPulseRing(center.x, center.y, ringSize(r0 * 1.02), ringSize(r0 * 1.48), 1200, 0.16, 0xd4e7ff);
  }

  /**
   * 骨架折线：把形状的主轮廓画成细细的星线。
   * 星尘负责氛围，折线负责形状识别；节点就长在这些线上。
   */
  updateSkeleton(t) {
    const g = this.skeleton;
    if (ui.level !== 'sphere' || !ui.shape) {
      g.visible = false;
      return;
    }
    g.visible = true;
    if (this.skeletonShape !== ui.shape) {
      this.skeletonLines = shapeSkeleton(ui.shape, 100);
      this.skeletonShape = ui.shape;
    }
    g.clear();
    const R = outerRadius();
    const rot = ui.sphereRot;
    const breath = ui.idleBreath || 1;
    const gain = Math.min(1, modeGlow());
    for (const entry of this.skeletonLines) {
      const pts = Array.isArray(entry) ? entry : entry.pts;
      const weight = Array.isArray(entry) ? 1 : entry.alpha ?? 1;
      const screen = [];
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        // 骨架线与节点共用同一套形状私有形变，轮廓和星点不会各自乱动。
        const world = shapeIdlePoint(
          ui.shape,
          { x: p.x * R * breath, y: p.y * R * breath, z: p.z * R },
          ui.shapeClock,
          R,
          ui.spherePuff
        );
        const q = projectPoint(world, rot, R);
        screen.push(worldToScreen(q.x, q.y));
      }
      const trace = () => {
        for (let i = 0; i < screen.length; i++) {
          const s = screen[i];
          if (i === 0) g.moveTo(s.x, s.y);
          else g.lineTo(s.x, s.y);
        }
      };
      // 一层宽而淡的辉光加一条细亮主线：几何骨架从关系线里跳出来，但不会太刺眼。
      trace();
      g.stroke({ width: 5.2, color: 0x7fb0ff, alpha: 0.055 * gain * weight });
      trace();
      g.stroke({ width: 1.5, color: 0xcfe3ff, alpha: 0.6 * gain * weight });
    }
  }

  /**
   * 形状骨架星尘：按当前形状采样一小批星点，让整体轮廓始终可见。
   * 切换形状时从旧位置平滑飞到新位置，投影方式与节点完全一致。
   */
  updateShapeDust(t) {
    const shape = ui.shape || 'sphere';
    const R = outerRadius();
    if (shape !== this.dustShape || !this.dustTarget) {
      this.dustFrom = this.dustShape ? new Float32Array(this.dustWorld) : null;
      this.dustTarget = new Float32Array(DUST_COUNT * 3);
      for (let i = 0; i < DUST_COUNT; i++) {
        const p = shapePoint(shape, i, DUST_COUNT);
        const k = i * 3;
        this.dustTarget[k] = p.x * R;
        this.dustTarget[k + 1] = p.y * R;
        this.dustTarget[k + 2] = p.z * R;
      }
      this.dustShape = shape;
      this.dustStart = t;
      if (!this.dustFrom) this.dustWorld.set(this.dustTarget);
    }

    const raw = clamp((t - this.dustStart) / DUST_DUR, 0, 1);
    const eased = 1 - Math.pow(1 - raw, 3);
    const breath = ui.idleBreath || 1;
    const gain = modeGlow();
    const rot = ui.sphereRot;
    // 球形保持原来的干净球面，只留一层很淡的星尘；其他形状才把骨架点亮。
    const shapeDim = shape === 'sphere' ? 0.45 : 0.62;
    // 点云在球心附近投影最密，容易糊成一团白光：靠中心的位置压暗一些。
    const center = worldToScreen(0, 0);
    const coreRef = Math.max(60, Math.min(view.w, view.h) * 0.3);
    for (let i = 0; i < DUST_COUNT; i++) {
      const k = i * 3;
      const tx = this.dustTarget[k] * breath;
      const ty = this.dustTarget[k + 1] * breath;
      const tz = this.dustTarget[k + 2];
      let x = tx;
      let y = ty;
      let z = tz;
      if (this.dustFrom) {
        const fx = this.dustFrom[k];
        const fy = this.dustFrom[k + 1];
        const fz = this.dustFrom[k + 2];
        x = fx + (tx - fx) * eased;
        y = fy + (ty - fy) * eased;
        z = fz + (tz - fz) * eased;
      }
      this.dustWorld[k] = x;
      this.dustWorld[k + 1] = y;
      this.dustWorld[k + 2] = z;

      // 星尘与节点、骨架线同步形变；存储位置保持未形变，关闭效果后不留残影。
      const world = shapeIdlePoint(shape, { x, y, z }, ui.shapeClock, R, ui.spherePuff);
      const q = projectPoint(world, rot, R);
      const s = worldToScreen(q.x, q.y);
      const sprite = this.dustSprites[i];
      sprite.position.set(s.x, s.y);
      const twinkle = 0.72 + 0.28 * Math.sin(t * 0.0011 + i * 1.7);
      const coreFade = clamp(Math.hypot(s.x - center.x, s.y - center.y) / coreRef, 0.16, 1);
      sprite.alpha = Math.min(0.8, (0.16 + q.depth * 0.36) * twinkle) * gain * shapeDim * coreFade;
      const scale = (0.055 + q.depth * 0.075) * (0.8 + (q.persp - 1) * 0.3);
      sprite.scale.set(scale);
    }
    if (raw >= 1) this.dustFrom = null;
  }

  /**
   * 场景转场：球形遮罩从 origin 展开 + 整图轻微推近/淡入。
   * 只作用于 graphRoot，星空背景与粒子层保持完整画面。
   */
  updateFx(t) {
    const fx = transitionAt(t);
    if (!fx || fx.done) {
      if (fx && fx.done) endTransition();
      if (this.graphRoot.mask) {
        this.graphRoot.mask = null;
        this.graphMask.visible = false;
      }
      this.graphRoot.alpha = 1;
      this.graphRoot.scale.set(1);
      this.graphRoot.position.set(0, 0);
      this.graphRoot.pivot.set(0, 0);
      return;
    }
    const { origin, eased, raw, kind } = fx;
    const expand = kind === 'intro' || kind === 'local';
    if (expand) {
      const radius = Math.max(0, coverRadius(origin) * eased);
      this.graphMask.clear();
      if (radius > 0.5) {
        this.graphMask.circle(origin.x, origin.y, radius).fill({ color: 0xffffff });
        this.graphMask.visible = true;
        this.graphRoot.mask = this.graphMask;
      }
    } else if (this.graphRoot.mask) {
      this.graphRoot.mask = null;
      this.graphMask.visible = false;
    }
    // 以转场原点为支点：图从点击处轻轻推近，而不是整屏平移。
    const s = kind === 'intro' ? 0.9 + eased * 0.1 : 0.94 + eased * 0.06;
    this.graphRoot.pivot.set(origin.x, origin.y);
    this.graphRoot.position.set(origin.x, origin.y);
    this.graphRoot.scale.set(s);
    this.graphRoot.alpha = clamp(raw * 4.5, 0, 1);
  }

  render(t, dt) {
    this.backdrop.update(t, dt);
    this.ambient.update(dt, t);
    this.breathRipple();
    this.updateFx(t);
    if (isLocal()) {
      this.shapeDust.visible = false;
      this.skeleton.visible = false;
      this.drawGraphLocal(t, dt);
    } else {
      this.shapeDust.visible = true;
      this.updateSkeleton(t);
      this.updateShapeDust(t);
      this.drawGraph3D(t, dt);
    }
    this.app.renderer.render(this.app.stage);
  }

  stats() {
    return {
      nodes: this.nodes.size,
      labels: this.labels.size,
      ambient: this.ambient.stats()
    };
  }
}

function targetResolution() {
  // 按画质预算限制渲染倍率，避免高 DPI 屏幕上像素预算被撑爆。
  const q = quality();
  const area = Math.max(1, view.w * view.h);
  const budgetScale = Math.sqrt((q.three.pixelBudget * 1_000_000) / area);
  return Math.max(0.8, Math.min(MAX_SCALE, budgetScale));
}

export async function initWebGLScene(canvas) {
  const app = new Application();
  await app.init({
    canvas,
    width: Math.max(1, view.w),
    height: Math.max(1, view.h),
    backgroundAlpha: 0,
    antialias: true,
    autoStart: false,
    autoDensity: true,
    resolution: targetResolution(),
    preference: 'webgl',
    powerPreference: 'high-performance'
  });
  app.ticker.stop();
  const scene = new WebGLScene(app);
  scene.resize();
  return {
    bind(stage) {
      scene.bind(stage);
    },
    resize() {
      scene.resize();
    },
    render(t, dt) {
      scene.render(t, dt);
    },
    stats() {
      return scene.stats();
    },
    scene
  };
}
