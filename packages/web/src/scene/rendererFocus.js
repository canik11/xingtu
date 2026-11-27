// 局部关系图渲染：星轨 · 知识环。
// 中心是当前条目，一圈内环是它的直接下级，最外一圈是跨条目的外部关系。
// 课程层选中章节时，这一章的知识点沿内环外侧的一圈铺开，其余章节只留计数。
import { TAU, clamp, hashStr, mod } from '@starmap/core';
import { cam, view, ui } from '../state.js';
import { worldToScreen } from '../camera.js';
import { drawSpace, drawVignette, drawGrain } from './space.js';
import { drawAmbient } from './ambient.js';
import { getFocus, projectFocusNode, focusOrbitScreen, focusLabelState, focusLabelVisible, PETAL_RING_R, RING_R, OUTER_R, RING_TILT, RING_SPIN, RING_LIFT, PETAL_TILT, PETAL_SPIN, PETAL_LIFT, OUTER_TILT, OUTER_SPIN, OUTER_LIFT } from '../focus.js';
import { edgeDefaultRgb, edgeIsMastered, edgeMasteredRgb, masteryRgb, rgba, scaledAppearance } from '../mastery.js';
import { drawIdleFlare } from './idle-fx.js';
import { hasMathLabel, stripMathDelimiters, mathLabelOf, renderLabelCanvas } from '../math/label-math.js';

const FONT =
  '"Segoe UI Variable Text","Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",system-ui,sans-serif';
/** 公式标签统一按这个字号拍位图，显示时再按实际字号缩放（与 gl-scene 保持一致）。 */
const MATH_LABEL_SIZE = 16;

// 内环 / 知识环 / 外环各自的光色。
const RING_RGB = [128, 178, 244];
const PETAL_RGB = [198, 158, 255];
const OUTER_RGB = [118, 162, 226];

function bornScale(t) {
  const graph = getFocus();
  if (!graph || !graph.born) return 1;
  return 1 - Math.pow(1 - clamp((t - graph.born) / 620, 0, 1), 3);
}

function depthOf(n) {
  return projectFocusNode(n).depth;
}

/** 知识环展开后，未展开章节里的知识点会收起来，标签同步淡出。 */
function fadeOf(n) {
  if (n.ring === 'petal') return clamp(n.appear || 0, 0, 1);
  return 1;
}

function isSelected(n) {
  return ui.selection === n.id;
}

function isHovered(n) {
  return ui.hover && ui.hover.id === n.id;
}

/** 标签放在节点外侧还是内侧：左半圈向左长，右半圈向右长，永远不会横穿中心。 */
function sideOf(n) {
  return Math.cos(n.angle ?? 0) >= 0 ? 1 : -1;
}

function dimOf(n) {
  const depthFade = 0.42 + depthOf(n) * 0.58;
  const graph = getFocus();
  if (!graph || !ui.selection) return depthFade;
  if (ui.selection === n.id) return Math.min(1, depthFade * 1.3);
  // 选中节点所在的那一圈、以及和它直接相连的节点都保持亮；其余压暗。
  const { hot } = focusLabelState(graph, cam.scale);
  if (ui.selection === graph.center.id) return hot.has(n.id) ? Math.min(1, depthFade * 1.15) : depthFade;
  return hot.has(n.id) ? Math.min(1, depthFade * 1.15) : 0.28 * depthFade;
}

function screenPos(n) {
  const p = projectFocusNode(n);
  return worldToScreen(p.x, p.y);
}

function radiusOf(n) {
  const d = depthOf(n);
  return Math.max(1.8, n.r * cam.scale * (0.74 + d * 0.5));
}

function drawOrder(graph) {
  return [...graph.nodes].sort((a, b) => depthOf(a) - depthOf(b));
}

function projectRadius(radius, angle, tilt, spin = 0, lift = 0) {
  return focusOrbitScreen(radius, angle, tilt, spin, lift);
}

/** 主绘制：背景与粒子都沿用原星空。 */
export function drawFocus(ctx, t, dt) {
  ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';

  drawSpace(ctx, t, dt);
  drawAmbient(ctx, t);

  const graph = getFocus();
  if (!graph) return;

  drawStructures(ctx, graph, t);
  drawEdges(ctx, t, graph);
  const ordered = drawOrder(graph);
  drawHalos(ctx, t, graph, ordered);
  drawCores(ctx, t, graph, ordered);
  drawLabels(ctx, t, graph, ordered);

  drawVignette(ctx);
  drawGrain(ctx);
}

/**
 * 结构层：两条同心轨道 + 内环刻度 + 展开章节的知识环弧线。
 * 这些线只负责让人看清结构，亮度压得很低，不抢节点的光。
 */
function drawStructures(ctx, graph, t) {
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const age = bornScale(t);
  // 轮廓线和关系线共用设置里的「关系线亮度」，不另开一套参数。
  const bright = scaledAppearance().edgeBrightness;

  // 内环：细线 + 每个章节位置上的一对刻度。
  const ringPts = [];
  for (let k = 0; k <= 72; k++) ringPts.push(projectRadius(RING_R, (k / 72) * TAU, RING_TILT, RING_SPIN, RING_LIFT));
  ctx.strokeStyle = rgba(RING_RGB, 0.13 * age * bright);
  ctx.lineWidth = 1;
  ctx.setLineDash([2, 7]);
  tracePath(ctx, ringPts);
  ctx.stroke();
  ctx.setLineDash([]);

  // 外环：只在真的存在外部关系时出现。
  if (graph.outerCount) {
    const outerPts = [];
    for (let k = 0; k <= 84; k++) outerPts.push(projectRadius(OUTER_R, (k / 84) * TAU, OUTER_TILT, OUTER_SPIN, OUTER_LIFT));
    ctx.strokeStyle = rgba(OUTER_RGB, 0.09 * age * bright);
    ctx.lineWidth = 1;
    ctx.setLineDash([1.5, 9]);
    tracePath(ctx, outerPts);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // 内环刻度：章节所在角度画一对短径向刻线。
  for (const n of graph.ringNodes || []) {
    const a = n.angle ?? 0;
    const inner = projectRadius(RING_R - 7, a, RING_TILT, RING_SPIN, RING_LIFT);
    const outer = projectRadius(RING_R + 7, a, RING_TILT, RING_SPIN, RING_LIFT);
    const dim = clamp(dimOf(n) * age, 0, 1);
    ctx.strokeStyle = rgba(n.kind === 'chapter' ? PETAL_RGB : RING_RGB, 0.26 * dim * bright);
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(inner.x, inner.y);
    ctx.lineTo(outer.x, outer.y);
    ctx.stroke();
  }

  // 知识环：展开的那一章，它的知识点沿内环外侧的一圈铺开。
  const open = graph.openId ? graph.byId.get(graph.openId) : null;
  if (open) {
    const pts = graph.nodes.filter((n) => n.ring === 'petal' && n.chapterId === open.id);
    const grown = pts.reduce((m, n) => Math.max(m, n.appear || 0), 0);
    if (grown > 0.02) {
      const ringR = PETAL_RING_R;
      // 完整一圈：知识点绕整圈铺开，只画覆盖弧段会让点看起来悬在环外。
      const arc = [];
      for (let k = 0; k <= 96; k++) arc.push(projectRadius(ringR, (k / 96) * TAU, PETAL_TILT, PETAL_SPIN, PETAL_LIFT));
      ctx.strokeStyle = rgba(PETAL_RGB, 0.2 * grown * age * bright);
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 6]);
      tracePath(ctx, arc);
      ctx.stroke();
      ctx.setLineDash([]);
      for (const p of pts) {
        if (typeof p.angle !== 'number') continue;
        const a0 = projectRadius(ringR - 5, p.angle, PETAL_TILT, PETAL_SPIN, PETAL_LIFT);
        const a1 = projectRadius(ringR + 5, p.angle, PETAL_TILT, PETAL_SPIN, PETAL_LIFT);
        ctx.strokeStyle = rgba(PETAL_RGB, 0.16 * grown * age * bright);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(a0.x, a0.y);
        ctx.lineTo(a1.x, a1.y);
        ctx.stroke();
      }
    }
  }
  ctx.restore();
}

function tracePath(ctx, pts) {
  if (!pts.length) return;
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
}

function drawEdges(ctx, t, graph) {
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const hoverEdge = ui.hoverEdge;
  const adjacency = new Set();
  if (ui.selection) {
    for (const e of graph.edges) {
      if (e.a === ui.selection) adjacency.add(e.b);
      if (e.b === ui.selection) adjacency.add(e.a);
    }
  }

  for (const e of graph.edges) {
    if (e.pb && e.pb.show === false && e.pa.ring === 'petal') continue;
    const pa = screenPos(e.pa);
    const pb = screenPos(e.pb);
    if (!onScreen(pa) && !onScreen(pb)) continue;

    const externalEdge = e.kind === 'topic' || e.kind === 'course';
    const active =
      (ui.selection && (e.a === ui.selection || e.b === ui.selection)) ||
      (hoverEdge && hoverEdge.a === e.a && hoverEdge.b === e.b) ||
      (ui.hover && (ui.hover.id === e.a || ui.hover.id === e.b));
    // 外部关系线只在选中 / 悬停时出现，平时保持画面干净。
    if (externalEdge && !active) continue;

    const petal = e.pa.ring === 'petal' || e.pb.ring === 'petal';
    const petalNode = e.pa.ring === 'petal' ? e.pa : e.pb.ring === 'petal' ? e.pb : null;
    const appear = petalNode ? clamp(petalNode.appear || 0, 0, 1) : 1;
    if (appear < 0.02) continue;
    // 和星海同一套参数：基础亮度由两端深度与边种类决定；
    // 选中节点后，连到它的线统一 0.58，其余乘 0.2。
    const front = Math.max(projectFocusNode(e.pa).depth, projectFocusNode(e.pb).depth);
    let alpha = (0.2 + front * 0.14) * (0.7 + front * 0.3);
    if (e.kind === 'hierarchy') alpha *= 0.58;
    if (petal) alpha *= 0.72;
    if (e.kind === 'topic') alpha *= 1.18;
    if (ui.selection) alpha = active ? 0.58 : alpha * 0.2;
    if (ui.searchTerm) alpha *= 0.3;
    alpha = clamp(alpha * scaledAppearance().edgeBrightness, 0, 0.66) * appear;
    if (alpha <= 0.004) continue;
    const goldEdge = edgeIsMastered(e.pa.entity, e.pb.entity);
    const edgeRgb = goldEdge ? edgeMasteredRgb(e.pa.entity, e.pb.entity) : edgeDefaultRgb(e.pa.entity, e.pb.entity);
    const rgb = edgeRgb;
    const dashed = e.pa.kind === 'external' || e.pb.kind === 'external';
    const glowWidth = active ? 8 : 5.2;
    const glowAlpha = Math.min(1, goldEdge ? Math.min(0.3, alpha * 0.24) : alpha * 0.16);
    const mainWidth = active ? 1.45 : 0.95;
    const mainAlpha = Math.min(1, goldEdge ? Math.min(0.8, alpha * 1.08) : alpha);
    ctx.strokeStyle = rgba(rgb, glowAlpha);
    ctx.lineWidth = glowWidth;
    ctx.setLineDash(dashed ? [9, 7] : []);
    ctx.beginPath();
    ctx.moveTo(pa.x, pa.y);
    ctx.lineTo(pb.x, pb.y);
    ctx.stroke();

    ctx.strokeStyle = rgba(rgb, mainAlpha);
    ctx.lineWidth = mainWidth;
    ctx.setLineDash(dashed ? [9, 7] : e.kind === 'topic' ? [5, 4] : []);
    ctx.beginPath();
    ctx.moveTo(pa.x, pa.y);
    ctx.lineTo(pb.x, pb.y);
    ctx.stroke();
    ctx.setLineDash([]);

    if (active && !petal) {
      const seed = hashStr(e.a + e.b) % 1000;
      const p = mod(t * 0.00022 + seed / 1000, 1);
      drawPulse(ctx, pa.x, pa.y, pb.x, pb.y, p, 0.6, rgb);
    }
  }
  ctx.restore();

  // 关系标签和星海一致：选中 / 悬停的边把关系名画在线段中点，沿线段方向旋转。
  const labels = [];
  for (const e of graph.edges) {
    if (!e.label) continue;
    const active =
      (ui.selection && (e.a === ui.selection || e.b === ui.selection)) ||
      (hoverEdge && hoverEdge.a === e.a && hoverEdge.b === e.b) ||
      (ui.hover && (ui.hover.id === e.a || ui.hover.id === e.b));
    if (!active) continue;
    if (e.pa.ring === 'petal' || e.pb.ring === 'petal') continue;
    labels.push(e);
  }
  if (labels.length) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.font = `400 10.5px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const e of labels) {
      const ext = e.pa.kind === 'external' ? e.pa : e.pb.kind === 'external' ? e.pb : null;
      if (ext) {
        // 外环节点名字在上、关系名在下：关系名先占住第一行。
        const p = screenPos(ext);
        if (!onScreen(p, 60)) continue;
        const angle = ext.angle ?? 0;
        const cosA = Math.cos(angle);
        const side = cosA >= 0 ? 1 : -1;
        const rad = radiusOf(ext);
        ctx.textAlign = side > 0 ? 'left' : 'right';
        ctx.lineWidth = 3;
        ctx.strokeStyle = 'rgba(3,8,18,.7)';
        ctx.strokeText(e.label, p.x + cosA * (rad + 10), p.y + Math.sin(angle) * (rad + 10));
        ctx.fillStyle = 'rgba(159,182,214,.62)';
        ctx.fillText(e.label, p.x + cosA * (rad + 10), p.y + Math.sin(angle) * (rad + 10));
        continue;
      }
      const pa = screenPos(e.pa);
      const pb = screenPos(e.pb);
      if (!onScreen(pa) && !onScreen(pb)) continue;
      const mx = (pa.x + pb.x) / 2;
      const my = (pa.y + pb.y) / 2 - 7;
      let angle = Math.atan2(pb.y - pa.y, pb.x - pa.x);
      if (angle > Math.PI / 2) angle -= Math.PI;
      if (angle < -Math.PI / 2) angle += Math.PI;
      ctx.save();
      ctx.translate(mx, my);
      ctx.rotate(angle);
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(3,8,18,.7)';
      ctx.strokeText(e.label, 0, 0);
      ctx.fillStyle = 'rgba(206,226,255,.78)';
      ctx.fillText(e.label, 0, 0);
      ctx.restore();
    }
    ctx.restore();
  }
}

function drawHalos(ctx, t, graph, ordered) {
  const age = bornScale(t);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (const n of ordered) {
    if (n.show === false) continue;
    const fade = fadeOf(n);
    if (fade <= 0.01) continue;
    const p = screenPos(n);
    if (!onScreen(p)) continue;
    const selected = isSelected(n) || isHovered(n);
    const dim = dimOf(n) * fade * age;
    const r = radiusOf(n);
    const rgb = masteryRgb(n.entity);
    const halo = r * (selected ? 4.6 : n.kind === 'point' ? 2.8 : 3.4);
    const g = ctx.createRadialGradient(p.x, p.y, r * 0.2, p.x, p.y, halo);
    g.addColorStop(0, rgba(rgb, 0.26 * dim));
    g.addColorStop(0.38, rgba(rgb, 0.12 * dim));
    g.addColorStop(0.72, rgba(rgb, 0.04 * dim));
    g.addColorStop(1, rgba(rgb, 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(p.x, p.y, halo, 0, TAU);
    ctx.fill();

    if (selected) {
      const pulse = (Math.sin(t * 0.0026) + 1) / 2;
      ctx.strokeStyle = rgba(rgb, 0.3 + pulse * 0.26);
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r * 2.2 + pulse * 3.2, 0, TAU);
      ctx.stroke();
      ctx.strokeStyle = rgba(rgb, 0.16 + pulse * 0.14);
      ctx.beginPath();
      ctx.arc(p.x, p.y, r * 3.3 + pulse * 5, 0, TAU);
      ctx.stroke();
    } else if (n.kind !== 'point') {
      // 知识点不叠星芒，只留光晕，避免密集时糊成一团。
      drawIdleFlare(ctx, p.x, p.y, r, n.id, t, rgb, dim);
    }
  }
  ctx.restore();
}

function drawCores(ctx, t, graph, ordered) {
  const age = bornScale(t);
  for (const n of ordered) {
    if (n.show === false) continue;
    const fade = fadeOf(n);
    if (fade <= 0.01) continue;
    const p = screenPos(n);
    if (!onScreen(p)) continue;
    const dim = dimOf(n) * fade * age;
    const r = radiusOf(n);
    const selected = isSelected(n);
    const rgb = masteryRgb(n.entity);
    const g = ctx.createRadialGradient(p.x - r * 0.3, p.y - r * 0.3, 0, p.x, p.y, r * 1.7);
    g.addColorStop(0, `rgba(255,255,255,${0.96 * dim})`);
    g.addColorStop(0.45, rgba(rgb, 0.82 * dim));
    g.addColorStop(1, rgba(rgb, 0.12 * dim));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r * 1.65, 0, TAU);
    ctx.fill();
    ctx.fillStyle = rgba(rgb.map((v) => Math.min(255, v + 18)), 0.94 * dim);
    ctx.beginPath();
    ctx.arc(p.x, p.y, Math.max(1.2, r * 0.62), 0, TAU);
    ctx.fill();
    if (selected) {
      ctx.fillStyle = 'rgba(255,255,255,.9)';
      ctx.beginPath();
      ctx.arc(p.x - r * 0.24, p.y - r * 0.26, Math.max(0.9, r * 0.2), 0, TAU);
      ctx.fill();
    }
  }
}

/**
 * 标签：中心固定在下方的标题位，内环与外环的标签一律朝外长。
 * 左半圈右对齐、右半圈左对齐，这样圆环上的字不会互相横穿。
 */
function drawLabels(ctx, t, graph, ordered) {
  ctx.save();
  ctx.textBaseline = 'middle';
  const age = bornScale(t);
  const placed = [];
  // 中心标题先占位，其它标签绕开它。
  const center = graph.center;
  const cp = screenPos(center);
  const centerSize = 14.5;
  ctx.font = `600 ${centerSize}px ${FONT}`;
  ctx.textAlign = 'center';
  const centerRgb = masteryRgb(center.entity);
  const centerTint = (centerRgb[0] << 16) | (centerRgb[1] << 8) | centerRgb[2];
  const centerMath = hasMathLabel(center.label) ? mathLabelOf(center.label, MATH_LABEL_SIZE, '600', centerTint) : null;
  if (!centerMath && hasMathLabel(center.label)) {
    void renderLabelCanvas(center.label, {
      size: MATH_LABEL_SIZE,
      weight: '600',
      color: `#${centerTint.toString(16).padStart(6, '0')}`
    });
  }
  const centerK = centerSize / MATH_LABEL_SIZE;
  const centerText = hasMathLabel(center.label) && !centerMath ? stripMathDelimiters(center.label) : center.label;
  const centerW = centerMath
    ? (centerMath.__cssWidth || centerMath.width) * centerK
    : ctx.measureText(centerText).width;
  const centerH = centerMath ? (centerMath.__cssHeight || centerMath.height) * centerK : centerSize;
  const cw = centerW;
  const cy = cp.y + radiusOf(center) + 20;
  placed.push({ x: cp.x - cw / 2, y: cy - centerSize / 2, w: cw, h: centerSize + 4 });
  if (centerMath) {
    ctx.drawImage(centerMath, cp.x - centerW / 2, cy - centerH / 2, centerW, centerH);
  } else {
    ctx.shadowColor = 'rgba(3,8,18,.9)';
    ctx.shadowBlur = 8;
    ctx.strokeStyle = 'rgba(3,8,18,.75)';
    ctx.lineWidth = 3;
    ctx.strokeText(centerText, cp.x, cy);
    ctx.shadowBlur = 0;
    ctx.fillStyle = rgba(masteryRgb(center.entity), 0.98 * age);
    ctx.fillText(centerText, cp.x, cy);
  }

  const state = focusLabelState(getFocus(), cam.scale);
  for (const n of ordered) {
    if (n.id === center.id) continue;
    if (n.show === false) continue;
    // 默认只显示中心标题；外环节点悬停/选中才显示名字，
    // 内环与知识环放大到 LABEL_FULL_SCALE 以上、或选中某节点后（它所在的那一圈 + 直接相连）才显示名字。
    if (!focusLabelVisible(state, n, ui.hover && ui.hover.id)) continue;
    const fade = fadeOf(n);
    if (fade <= 0.04) continue;
    const p = screenPos(n);
    if (!onScreen(p, 60)) continue;
    const external = n.kind === 'external';
    const chapter = n.kind === 'chapter';
    const point = n.kind === 'point';
    const selected = isSelected(n) || isHovered(n);
    const dim = dimOf(n) * fade * age;
    if (dim < 0.05) continue;
    const rad = radiusOf(n);
    const petal = n.ring === 'petal';
    const angle = n.angle ?? 0;
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    const radial = Math.abs(cosA) > 0.42;
    const side = petal
      ? radial
        ? cosA >= 0
          ? 1
          : -1
        : 0
      : external
        ? cosA >= 0
          ? 1
          : -1
        : chapter || point
          ? sideOf(n)
          : 1;
    const align = side > 0 ? 'left' : side < 0 ? 'right' : 'center';
    const size = external ? 9.8 : chapter ? 11.4 : petal ? 9.8 : 10.2;
    const font = `${selected || chapter ? 600 : 400} ${size}px ${FONT}`;
    ctx.font = font;
    // 知识点名普遍很长：沿环排开时统一截断，保证相邻两个不打架。
    let text = n.label;
    if (petal && text.length > 10) text = `${text.slice(0, 9)}…`;
    // 含公式的名字走「拍好的位图」，和 WebGL 那条路径保持同一套缓存。
    const labelWeight = selected || n.ring === 'center' ? '600' : '400';
    const labelRgb = masteryRgb(n.entity);
    const labelTint = (labelRgb[0] << 16) | (labelRgb[1] << 8) | labelRgb[2];
    const mathCanvas = hasMathLabel(text) ? mathLabelOf(text, MATH_LABEL_SIZE, labelWeight, labelTint) : null;
    if (!mathCanvas && hasMathLabel(text)) {
      void renderLabelCanvas(text, {
        size: MATH_LABEL_SIZE,
        weight: labelWeight,
        color: `#${labelTint.toString(16).padStart(6, '0')}`
      });
    }
    const shown = hasMathLabel(text) && !mathCanvas ? stripMathDelimiters(text) : text;
    const mathK = size / MATH_LABEL_SIZE;
    const mathW = mathCanvas ? (mathCanvas.__cssWidth || mathCanvas.width) * mathK : 0;
    const mathH = mathCanvas ? (mathCanvas.__cssHeight || mathCanvas.height) * mathK : 0;
    const w = mathCanvas ? mathW : ctx.measureText(shown).width;
    let x;
    let y;
    if (petal) {
      if (side !== 0) {
        x = side > 0 ? p.x + rad + 9 : p.x - rad - 9;
        y = p.y + sinA * (rad + 12);
      } else {
        x = p.x;
        // 顶部/底部的点：字压在点的外侧，并让相邻两个上下错开，免得横排互相压。
        y = p.y + (sinA < 0 ? -(rad + 13) : rad + 13) + (n.slot % 2 ? 13 : -13);
      }
    } else if (external) {
      x = p.x + cosA * (rad + 10);
      y = p.y + Math.sin(angle) * (rad + 10) + 13;
    } else {
      x = side >= 0 ? p.x + rad + 9 : p.x - rad - 9;
      y = p.y;
    }

    // 副行：未展开的章节顺便给出知识点数量，省得点进去才知道一章有多少内容。
    const showMeta = chapter && graph.openId !== n.id && n.pointCount > 0;
    const meta = showMeta ? `${n.pointCount} 个知识点` : '';

    const boxX = side > 0 ? x : side < 0 ? x - w : x - w / 2;
    let guard = 0;
    while (
      guard++ < 8 &&
      placed.some(
        (r) =>
          boxX < r.x + r.w + 4 &&
          boxX + w > r.x - 4 &&
          y - size / 2 < r.y + r.h + 3 &&
          y + size / 2 + (showMeta ? 12 : 0) > r.y - 3
      )
    ) {
      y += size + 3;
    }
    placed.push({ x: boxX, y: y - size / 2, w, h: size + (showMeta ? 13 : 2) });

    ctx.textAlign = align;
    if (mathCanvas) {
      // 位图自带颜色与描边，只按亮度调透明度。
      const mx = side > 0 ? x : side < 0 ? x - mathW : x - mathW / 2;
      const prevAlpha = ctx.globalAlpha;
      ctx.globalAlpha = (selected ? 0.98 : external ? 0.66 : 0.8) * dim;
      ctx.drawImage(mathCanvas, mx, y - mathH / 2, mathW, mathH);
      ctx.globalAlpha = prevAlpha;
    } else {
      ctx.shadowColor = 'rgba(3,8,18,.9)';
      ctx.shadowBlur = 7;
      ctx.strokeStyle = `rgba(3,8,18,${0.72 * dim})`;
      ctx.lineWidth = 3;
      ctx.strokeText(shown, x, y);
      ctx.shadowBlur = 0;
      ctx.fillStyle = rgba(masteryRgb(n.entity), (selected ? 0.98 : external ? 0.66 : 0.8) * dim);
      ctx.fillText(shown, x, y);
    }

    if (showMeta) {
      ctx.font = `400 9px ${FONT}`;
      ctx.fillStyle = `rgba(150,172,204,${0.62 * dim})`;
      ctx.fillText(meta, x, y + 12);
    }
  }
  ctx.restore();
}

function drawPulse(ctx, ax, ay, bx, by, p, alpha, edgeRgb) {
  const x = ax + (bx - ax) * p;
  const y = ay + (by - ay) * p;
  const g = ctx.createRadialGradient(x, y, 0, x, y, 7);
  g.addColorStop(0, rgba(edgeRgb.map((v) => Math.min(255, v + 45)), alpha));
  g.addColorStop(1, rgba(edgeRgb, 0));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, 7, 0, TAU);
  ctx.fill();
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function onScreen(p, margin = 30) {
  return p.x > -margin && p.x < view.w + margin && p.y > -margin && p.y < view.h + margin;
}
