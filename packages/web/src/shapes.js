// 星海形状：外层 3D 里课程节点的空间排布。只改“点分布”，不改层级与交互。
// 形状选择属于本机视觉偏好，存 localStorage，不写进知识数据。
//
// 每个形状同时提供三套几何：
//   shapeVolumePoint(shape, i, n, anchor) —— 星尘采样：贴在形状的表面 / 管壁上，
//                                            anchor=true 时在体积内均匀分层，供节点锚点使用；
//   shapePoint(shape, i, n)               —— 表面采样：课程节点落在这里，形状一眼可辨；
//   shapeSkeleton(shape, detail)          —— 轮廓折线，负责让形状一眼可辨。
// 所有非球形样式都是封闭 / 准封闭的几何体：课程节点均匀铺在表面上，
// 章节 / 知识点围着各自的课程长成一团团星云，不再沿骨架线一字排开。
import { TAU } from '@starmap/core';
import { ui } from './state.js';

const STORE_KEY = 'starmap.shape.v1';

export const SHAPES = [
  { id: 'sphere', name: '球形', hint: '均匀铺满球面' },
  { id: 'vortex', name: '星涡', hint: '纺锤形的三重漩涡，旋臂在三维空间里收束又散开' },
  { id: 'helix', name: '双螺旋', hint: '两条主链盘旋上升，链间横档相连' },
  { id: 'torus', name: '星环', hint: '起伏的环面上，星点填满整圈环管' },
  { id: 'lattice', name: '晶格', hint: '立方体内部充满星点，方格晶格在其中隐约成形' },
  { id: 'wave', name: '星波', hint: '四层错落的星环荡开涟漪，星点填满波体' },
  { id: 'binary', name: '双星系统', hint: '两颗恒星拉起物质桥，星点沿三维 8 字轨道填成光管' }
];

const GOLDEN = Math.PI * (3 - Math.sqrt(5));

const LATTICE_EDGES = [
  [0, 0, 0, 1, 0, 0], [0, 1, 0, 1, 1, 0], [0, 0, 1, 1, 0, 1], [0, 1, 1, 1, 1, 1],
  [0, 0, 0, 0, 1, 0], [1, 0, 0, 1, 1, 0], [0, 0, 1, 0, 1, 1], [1, 0, 1, 1, 1, 1],
  [0, 0, 0, 0, 0, 1], [1, 0, 0, 1, 0, 1], [0, 1, 0, 0, 1, 1], [1, 1, 0, 1, 1, 1]
];
const LATTICE_SIZE = 0.9;
const LATTICE_TILT = 0.5;

function fibonacci(i, count, phase = 0) {
  if (count <= 1) return { x: 0, y: 0, z: 1 };
  const y = 1 - (i / (count - 1)) * 2;
  const r = Math.sqrt(Math.max(0, 1 - y * y));
  const theta = GOLDEN * i + phase;
  return { x: Math.cos(theta) * r, y, z: Math.sin(theta) * r };
}

/** 稳定的“随机”抖动，不依赖数组下标之外的状态。 */
function jitter(i, salt) {
  // 全部用 32 位整数乘法：普通乘法的结果会超过 2^53，低位精度丢失会让抖动塌缩成几个值。
  let h = Math.imul(i + 1, 374761393) ^ Math.imul(salt + 1, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** 绕 X 轴倾斜：让盘状/环状结构在初始镜头下也有纵深，而不是正对镜头。 */
function tiltX(p, angle) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return { x: p.x, y: p.y * c - p.z * s, z: p.y * s + p.z * c };
}

function unitize(v) {
  const len = Math.hypot(v.x, v.y, v.z) || 1;
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

/** 二次贝塞尔取点：枝干弯曲靠它，直来直去会像扫帚。 */
function quadAt(a, c, b, t) {
  const it = 1 - t;
  const w0 = it * it;
  const w1 = 2 * it * t;
  const w2 = t * t;
  return {
    x: a.x * w0 + c.x * w1 + b.x * w2,
    y: a.y * w0 + c.y * w1 + b.y * w2,
    z: a.z * w0 + c.z * w1 + b.z * w2
  };
}

/** 绕 Y 轴旋转，给多层圆环错开方位。 */
function spinY(p, angle) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return { x: p.x * c + p.z * s, y: p.y, z: -p.x * s + p.z * c };
}

// ——— 星涡 ———
// 一个纺锤形的三重漩涡：三条旋臂从下端收口、中段张开、向上再收拢，
// 旋臂本身是有厚度的三维光带；星尘与节点也填满整个纺锤内部，从任何角度都有纵深。
const VORTEX_TILT = 0.62;
const VORTEX_SPINS = 1.9;
const VORTEX_HEIGHT = 1.62;
const VORTEX_MAX_R = 0.92;

/** 星涡在高度 s∈[0,1] 处的旋臂半径：两端收口、中段鼓开。 */
function vortexRadius(s) {
  const k = Math.min(1, Math.max(0, s));
  return 0.1 + VORTEX_MAX_R * Math.sin(Math.PI * k);
}

/** 星涡旋臂上的点：arm 是第几条臂，dr/dy 给光带厚度，span 是这条臂总共绕的角度。 */
function vortexArm(s, arm, dr = 0, dy = 0, span = TAU * VORTEX_SPINS) {
  const r = vortexRadius(s) + dr;
  const phi = s * span + (arm * TAU) / 3;
  const y = (s - 0.5) * VORTEX_HEIGHT + dy;
  return tiltX({ x: Math.cos(phi) * r, y, z: Math.sin(phi) * r }, VORTEX_TILT);
}

// ——— 双螺旋 ———
// 圆柱体内的两条主链 + 链间横档；圆柱内部也被星点填满，不只剩两条线。
const HELIX_R = 0.5;
const HELIX_H = 1.72;
const HELIX_SPINS = 2.2;
const HELIX_TUBE = 0.15;

/** 双螺旋第 chain 条主链在高度 t∈[0,1] 处的中心点。 */
function helixAt(t, chain) {
  const theta = t * TAU * HELIX_SPINS + chain * Math.PI;
  return { x: Math.cos(theta) * HELIX_R, y: (t - 0.5) * HELIX_H, z: Math.sin(theta) * HELIX_R };
}

// ——— 星环 ———
// 真正的环面：主环半径上叠一圈起伏，星点填满整根环管。
const RING_R = 0.64;
const RING_TUBE = 0.27;
const RING_TILT = 0.95;

function ringAt(u, v) {
  const wave = Math.sin(u * 2) * 0.18;
  const cr = RING_R + RING_TUBE * Math.cos(v);
  return tiltX(
    {
      x: cr * Math.cos(u),
      y: wave + RING_TUBE * Math.sin(v) * 0.92,
      z: cr * Math.sin(u)
    },
    RING_TILT
  );
}

// ——— 星波 ———
// 四层星环朝不同方向交织：近水平、近竖直、斜交、反竖直，
// 从任何角度看都有环穿过视线，不会退化成叠在一起的扁椭圆。
const RIPPLE_RINGS = [
  { r: 0.4, y: -0.2, pitch: 0.3, yaw: 0.0, alpha: 0.5 },
  { r: 0.6, y: -0.05, pitch: 1.28, yaw: 0.55, alpha: 0.44 },
  { r: 0.8, y: 0.1, pitch: 0.62, yaw: 1.9, alpha: 0.38 },
  { r: 1.0, y: 0.2, pitch: -1.16, yaw: 0.2, alpha: 0.32 }
];

/** 星波每层环的管半径：四层环面都是有厚度的封闭管，而不是一条线。 */
const RIPPLE_TUBE = 0.08;

function rippleAt(k, a) {
  const ring = RIPPLE_RINGS[k];
  const p = tiltX({ x: Math.cos(a) * ring.r, y: 0, z: Math.sin(a) * ring.r }, ring.pitch);
  const q = spinY(p, ring.yaw);
  return { x: q.x, y: q.y + ring.y + Math.sin(a * 3 + k) * 0.05, z: q.z };
}

// ——— 双星系统 ———
const BINARY_YAW = 0.42;
const BINARY_TILT = 0.5;

/** 三维 8 字轨道：x/y 决定 ∞ 形，z 的 cos 让两片叶瓣一前一后。 */
function binaryAt(t) {
  const x0 = 1.0 * Math.sin(t);
  const y0 = 0.76 * Math.sin(2 * t);
  const z0 = 0.5 * Math.cos(t);
  const c = Math.cos(BINARY_YAW);
  const sn = Math.sin(BINARY_YAW);
  return tiltX({ x: x0 * c - z0 * sn, y: y0, z: x0 * sn + z0 * c }, BINARY_TILT);
}

/** 双星 8 字轨道的管半径：轨道升级成有厚度的封闭管。 */
const BINARY_TUBE = 0.14;

/**
 * 管壁表面点：由中心线函数、参数 t、截面角 angle 和管半径 tube 求出。
 * 把“骨架线”升级成有表面积的封闭管体，节点才能均匀铺在表面上。
 */
function tubeSurface(centerFn, t, angle, tube) {
  const p = centerFn(t);
  const q = centerFn(t + 0.01);
  const tx = q.x - p.x;
  const ty = q.y - p.y;
  const tz = q.z - p.z;
  const len = Math.hypot(tx, ty, tz) || 1;
  const ux = tx / len;
  const uy = ty / len;
  const uz = tz / len;
  // 径向 = up × tangent；切向接近竖直时退化成 x 轴方向。
  let rx = uz;
  let rz = -ux;
  let rl = Math.hypot(rx, rz);
  if (rl < 1e-4) {
    rx = 1;
    rz = 0;
    rl = 1;
  }
  rx /= rl;
  rz /= rl;
  // 副法向 = tangent × radial。
  const bx = uy * rz;
  const by = uz * rx - ux * rz;
  const bz = -uy * rx;
  const c = Math.cos(angle) * tube;
  const s = Math.sin(angle) * tube;
  return {
    x: p.x + rx * c + bx * s,
    y: p.y + by * s,
    z: p.z + rz * c + bz * s
  };
}

/** 双螺旋两条链的管壁表面点。 */
function helixTubePoint(t, chain, angle, tube) {
  return tubeSurface((tt) => helixAt(tt, chain), t, angle, tube);
}

/** 星波某层波环的管壁表面点。 */
function rippleTubePoint(k, a, angle, tube) {
  return tubeSurface((aa) => rippleAt(k, aa), a, angle, tube);
}

/** 双星 8 字轨道的管壁表面点。 */
function binaryTubePoint(t, angle, tube) {
  return tubeSurface(binaryAt, t, angle, tube);
}

/**
 * 体积采样：形状内部第 i 个点。
 * 默认按形状特征分布（星尘用）；anchor=true 时在体积内均匀分层，
 * 供课程锚点使用，保证节点不会整队贴在轮廓线上。
 * @param {string} shape
 * @param {number} i
 * @param {number} count
 * @param {boolean} anchor
 */
export function shapeVolumePoint(shape, i, count, anchor = false) {
  const n = Math.max(1, count);
  if (anchor) return anchorVolumePoint(shape, i, n);
  switch (shape) {
    case 'vortex': {
      // 星点全部缠在三条旋臂的厚光带上，让“三臂漩涡”一眼可辨，而不是一锅乱点。
      const arm = i % 3;
      const s = jitter(i, 31);
      const ang = jitter(i, 32) * TAU;
      const rad = Math.cbrt(jitter(i, 33)) * 0.07;
      return vortexArm(s, arm, Math.cos(ang) * rad, Math.sin(ang) * rad * 0.8);
    }
    case 'helix': {
      // 星点沿两条主链的厚管缠绕，双螺旋的拧法不会被内部杂点盖住。
      const chain = i % 2;
      const t = jitter(i, 51);
      const angle = jitter(i, 52) * TAU;
      const tube = HELIX_TUBE * (0.86 + 0.14 * jitter(i, 53));
      return helixTubePoint(t, chain, angle, tube);
    }
    case 'torus': {
      // 星环：星点贴着环面管壁，内侧留空，甜甜圈的“中空”就露出来了。
      const u = jitter(i, 61) * TAU;
      const v = jitter(i, 62) * TAU;
      const rho = RING_TUBE * (0.9 + 0.1 * jitter(i, 63));
      const wave = Math.sin(u * 2) * 0.18;
      const cr = RING_R + rho * Math.cos(v);
      return tiltX(
        { x: cr * Math.cos(u), y: wave + rho * Math.sin(v) * 0.92, z: cr * Math.sin(u) },
        RING_TILT
      );
    }
    case 'lattice': {
      // 星点落在十二条棱上，晶格的立方线框完整可见。
      const seg = i % LATTICE_EDGES.length;
      const per = Math.max(1, Math.ceil(n / LATTICE_EDGES.length));
      const t = (Math.floor(i / LATTICE_EDGES.length) + jitter(i, 71)) / per;
      const [ax, ay, az, bx, by, bz] = LATTICE_EDGES[seg];
      return tiltX(
        {
          x: (ax + (bx - ax) * t - 0.5) * LATTICE_SIZE + (jitter(i, 72) - 0.5) * 0.04,
          y: (ay + (by - ay) * t - 0.5) * LATTICE_SIZE + (jitter(i, 73) - 0.5) * 0.04,
          z: (az + (bz - az) * t - 0.5) * LATTICE_SIZE + (jitter(i, 74) - 0.5) * 0.04
        },
        LATTICE_TILT
      );
    }
    case 'wave': {
      // 星波：星点贴在四层环面的管壁上，一圈圈荡开的层次感不会糊成球。
      const k = i % RIPPLE_RINGS.length;
      const per = Math.max(1, Math.ceil(n / RIPPLE_RINGS.length));
      const a = ((Math.floor(i / RIPPLE_RINGS.length) + jitter(i, 81)) / per) * TAU;
      const angle = jitter(i, 82) * TAU;
      const tube = RIPPLE_TUBE * (0.86 + 0.14 * jitter(i, 83));
      return rippleTubePoint(k, a, angle, tube);
    }
    case 'binary': {
      // 双星：大部分点贴着 8 字轨道的管壁铺成光管，少量聚在两颗主星旁。
      const starShare = Math.max(2, Math.round(n * 0.1));
      if (i < starShare) {
        const side = i % 2;
        const c = binaryAt(side ? Math.PI / 2 : (3 * Math.PI) / 2);
        const dir = fibonacci(i, starShare, 0.2);
        const rad = Math.cbrt(jitter(i, 91)) * 0.2;
        return { x: c.x + dir.x * rad, y: c.y + dir.y * rad, z: c.z + dir.z * rad };
      }
      const t = jitter(i, 92) * TAU;
      const angle = jitter(i, 93) * TAU;
      const tube = BINARY_TUBE * (0.86 + 0.14 * jitter(i, 94));
      return binaryTubePoint(t, angle, tube);
    }
    case 'sphere':
    default:
      return fibonacci(i, n, 0.4);
  }
}

/**
 * 课程锚点：在形状体积内均匀分层，而不是贴着骨架线排队。
 * 高度 / 半径 / 方位各用一组错开的低差异序列，少量课程也铺得开。
 */
function anchorVolumePoint(shape, i, count) {
  switch (shape) {
    case 'vortex': {
      const s = (i + 0.5) / count;
      const rho = Math.sqrt((i * 0.6180339887 + 0.23) % 1);
      const phi = i * GOLDEN + s * TAU * VORTEX_SPINS;
      const r = rho * vortexRadius(s) * 0.94;
      return tiltX(
        { x: Math.cos(phi) * r, y: (s - 0.5) * VORTEX_HEIGHT, z: Math.sin(phi) * r },
        VORTEX_TILT
      );
    }
    case 'helix': {
      const t = (i + 0.5) / count;
      const phi = i * GOLDEN;
      const r = Math.sqrt((i * 0.6180339887 + 0.31) % 1) * HELIX_R * 0.94;
      return { x: Math.cos(phi) * r, y: (t - 0.5) * HELIX_H * 0.94, z: Math.sin(phi) * r };
    }
    case 'torus': {
      const u = (i * GOLDEN) % TAU;
      const v = (i * 2.3999632297) % TAU;
      const rho = Math.cbrt((i * 0.6180339887 + 0.41) % 1) * RING_TUBE;
      const wave = Math.sin(u * 2) * 0.18;
      const cr = RING_R + rho * Math.cos(v);
      return tiltX(
        { x: cr * Math.cos(u), y: wave + rho * Math.sin(v) * 0.92, z: cr * Math.sin(u) },
        RING_TILT
      );
    }
    case 'lattice': {
      const x = (((i * 0.6180339887 + 0.17) % 1) - 0.5) * LATTICE_SIZE;
      const y = (((i * 0.7548776662 + 0.43) % 1) - 0.5) * LATTICE_SIZE;
      const z = (((i * 0.5698402910 + 0.71) % 1) - 0.5) * LATTICE_SIZE;
      return tiltX({ x, y, z }, LATTICE_TILT);
    }
    case 'wave': {
      const f = fibonacci(i, count, 0.7);
      const r = Math.cbrt((i + 0.6) / (count + 0.2)) * 1.02;
      const y = f.y * r + Math.sin(f.x * 4 + f.z * 4) * 0.06;
      return { x: f.x * r, y, z: f.z * r };
    }
    case 'binary': {
      const t = ((i + 0.5) / count) * TAU;
      const p = binaryAt(t);
      const f = fibonacci(i, count, 0.9);
      const off = 0.14;
      return { x: p.x + f.x * off, y: p.y + f.y * off, z: p.z + f.z * off };
    }
    case 'sphere':
    default:
      return fibonacci(i, count, 0.4);
  }
}

/**
 * 形状表面第 i 个点的单位坐标（大致落在 [-1,1] 的立方体内）。
 * 课程节点落在这里：均匀铺在封闭几何体的表面 / 轮廓上，形状一眼可辨。
 * 图标也用它采样。
 * @param {string} shape
 * @param {number} i
 * @param {number} count
 */
export function shapePoint(shape, i, count) {
  const n = Math.max(1, count);
  switch (shape) {
    case 'vortex': {
      // 星涡：纺锤形旋转体的表面，按高度均分、方位用黄金角错开。
      const s = Math.min(1, (i + 0.5) / n);
      const phi = i * GOLDEN * TAU;
      const r = vortexRadius(s);
      return tiltX(
        { x: Math.cos(phi) * r, y: (s - 0.5) * VORTEX_HEIGHT, z: Math.sin(phi) * r },
        VORTEX_TILT
      );
    }
    case 'helix': {
      // 双螺旋：两条螺旋管的管壁表面，节点均匀落在管壁圆周上。
      const chain = i % 2;
      const per = Math.max(1, Math.ceil(n / 2));
      const t = (Math.floor(i / 2) + 0.5) / per;
      const angle = i * GOLDEN * TAU;
      return helixTubePoint(t, chain, angle, HELIX_TUBE);
    }
    case 'torus': {
      // 星环：主环与管壁各取一个黄金角相位。
      const u = ((i + 0.5) / n) * TAU;
      const v = (i * GOLDEN + 0.7) % TAU;
      return ringAt(u, v);
    }
    case 'lattice': {
      // 晶格：立方体的六个表面，节点落在面上而不是棱上。
      const face = i % 6;
      const h = LATTICE_SIZE / 2;
      const u = ((i * 0.6180339887 + 0.3) % 1) * 2 - 1;
      const v = ((i * 0.4142135624 + 0.6) % 1) * 2 - 1;
      const pos = [
        [h, u * h, v * h],
        [-h, u * h, v * h],
        [u * h, h, v * h],
        [u * h, -h, v * h],
        [u * h, v * h, h],
        [u * h, v * h, -h]
      ][face];
      return tiltX({ x: pos[0], y: pos[1], z: pos[2] }, LATTICE_TILT);
    }
    case 'wave': {
      // 星波：四层环面的管壁表面，每层环都是有厚度的封闭管。
      const k = i % RIPPLE_RINGS.length;
      const per = Math.max(1, Math.ceil(n / RIPPLE_RINGS.length));
      const a = ((Math.floor(i / RIPPLE_RINGS.length) + 0.5) / per) * TAU;
      const b = i * GOLDEN * TAU;
      return rippleTubePoint(k, a, b, RIPPLE_TUBE);
    }
    case 'binary': {
      // 双星系统：8 字轨道的管壁表面，两片叶瓣一前一后。
      const t = ((i + 0.5) / n) * TAU;
      const b = i * GOLDEN * TAU;
      return binaryTubePoint(t, b, BINARY_TUBE);
    }
    case 'sphere':
    default:
      return fibonacci(i, n, 0.4);
  }
}

/**
 * 骨架折线：返回一组单位坐标折线，WebGL 场景把它画成淡淡的星线。
 * 星尘负责氛围，折线负责让形状轮廓一眼可辨；节点本身在体积里生长，不再贴在线上。
 * @param {string} shape
 * @param {number} detail 每条曲线的采样段数
 */
export function shapeSkeleton(shape, detail = 90) {
  const lines = [];
  const line = (fn, count = detail, alpha) => {
    const pts = [];
    for (let i = 0; i <= count; i++) pts.push(fn(i / count));
    lines.push(alpha == null ? pts : { pts, alpha });
  };
  switch (shape) {
    case 'vortex': {
      // 星涡：三条旋臂只绕四分之三圈，留一道开口，投影出来是盘旋的光弧，
      // 而不是一圈圈闭合椭圆；再把中段纬环和上下收口的小环补上，纺锤轮廓就出来了。
      for (let arm = 0; arm < 3; arm++) {
        line((t) => vortexArm(t, arm, 0, 0, TAU * 0.78), 160, arm === 0 ? 0.8 : 0.62);
      }
      for (const s of [0.5, 0.16, 0.84]) {
        line(
          (t) => {
            const r = vortexRadius(s) * (s === 0.5 ? 1.01 : 0.9);
            return tiltX(
              { x: Math.cos(t * TAU) * r, y: (s - 0.5) * VORTEX_HEIGHT, z: Math.sin(t * TAU) * r },
              VORTEX_TILT
            );
          },
          72,
          s === 0.5 ? 0.24 : 0.14
        );
      }
      break;
    }
    case 'helix': {
      // 两条主链
      for (let chain = 0; chain < 2; chain++) {
        line((t) => helixAt(t, chain), detail, chain === 0 ? 0.9 : 0.72);
      }
      // 链间横档
      const rungs = 6;
      for (let k = 0; k < rungs; k++) {
        const t = (k + 0.5) / rungs;
        const a = helixAt(t, 0);
        const b = helixAt(t, 1);
        lines.push({ pts: [a, b], alpha: 0.55 });
      }
      break;
    }
    case 'torus': {
      // 环面只留两条主环（外缘 v=0、内缘 v=π）加八道半圈经线，把“甜甜圈”的
      // 内外圈与管壁勾出来；经线不再绕整圈，投影不会糊成一张网格。
      for (const v of [0, Math.PI]) {
        line((t) => ringAt(t * TAU, v), 140, v === 0 ? 0.45 : 0.34);
      }
      for (let k = 0; k < 6; k++) {
        const u = (k / 6) * TAU;
        line((t) => ringAt(u, t * Math.PI), 20, 0.12);
      }
      break;
    }
    case 'lattice':
      for (const [ax, ay, az, bx, by, bz] of LATTICE_EDGES) {
        lines.push([
          tiltX({ x: (ax - 0.5) * LATTICE_SIZE, y: (ay - 0.5) * LATTICE_SIZE, z: (az - 0.5) * LATTICE_SIZE }, LATTICE_TILT),
          tiltX({ x: (bx - 0.5) * LATTICE_SIZE, y: (by - 0.5) * LATTICE_SIZE, z: (bz - 0.5) * LATTICE_SIZE }, LATTICE_TILT)
        ]);
      }
      break;
    case 'wave': {
      // 四层倾斜的环，半径、高度、倾角、方位各自错开
      for (let k = 0; k < RIPPLE_RINGS.length; k++) {
        line((t) => rippleAt(k, t * TAU), 100, RIPPLE_RINGS[k].alpha);
      }
      // 波心：中心一点小小的涟漪环
      const core = [];
      for (let i = 0; i <= 24; i++) {
        const a = (i / 24) * TAU;
        core.push({ x: Math.cos(a) * 0.07, y: 0.02, z: Math.sin(a) * 0.07 });
      }
      lines.push({ pts: core, alpha: 0.5 });
      break;
    }
    case 'binary': {
      // 三维 8 字轨道本体
      line((t) => binaryAt(t * TAU), 160);
      // 两颗主星：x 轴两端各带一个倾斜光环
      for (const side of [-1, 1]) {
        const c = binaryAt(side < 0 ? Math.PI / 2 : (3 * Math.PI) / 2);
        const ring = [];
        for (let i = 0; i <= 40; i++) {
          const a = (i / 40) * TAU;
          const p = tiltX(
            { x: Math.cos(a) * 0.16, y: 0, z: Math.sin(a) * 0.16 },
            BINARY_TILT + side * 0.35
          );
          ring.push({ x: c.x + p.x, y: c.y + p.y, z: c.z + p.z });
        }
        lines.push({ pts: ring, alpha: 0.75 });
      }
      // 物质桥：两星之间越过中心上方的一条弧
      const a = binaryAt(Math.PI / 2);
      const b = binaryAt((3 * Math.PI) / 2);
      const ctrl = tiltX(spinY({ x: 0, y: 0.9, z: 0 }, BINARY_YAW), BINARY_TILT);
      line((t) => quadAt(a, ctrl, b, t), 40, 0.4);
      break;
    }
    case 'sphere': {
      // 球面经纬网：五条纬线（赤道最亮）加八条经线，把整颗星球完整包住，
      // 球形和其他形状一样有自己的几何骨架，而不是只靠一圈星尘。
      for (const y of [-0.62, -0.32, 0, 0.32, 0.62]) {
        const r = Math.sqrt(Math.max(0, 1 - y * y));
        line(
          (t) => ({ x: Math.cos(t * TAU) * r, y, z: Math.sin(t * TAU) * r }),
          120,
          Math.abs(y) < 0.01 ? 0.44 : 0.26
        );
      }
      for (let k = 0; k < 8; k++) {
        const yaw = (k / 8) * TAU;
        line(
          (t) => {
            const y = 1 - t * 2;
            const r = Math.sqrt(Math.max(0, 1 - y * y));
            return { x: Math.cos(yaw) * r, y, z: Math.sin(yaw) * r };
          },
          72,
          0.2
        );
      }
      break;
    }
    default:
      break;
  }
  return lines;
}

// ——— 每形状私有的几何形变 ———
// 静默效果不再用同一种“向外膨胀”套所有形状：每种 3D 样式按自己的几何结构动。
// 输入输出都是世界坐标；time 为秒，scale 是当前骨架的外半径，strength ∈ [0,1] 负责渐入。
const IDLE_LABELS = {
  sphere: '呼吸',
  vortex: '翻卷',
  helix: '扭转',
  torus: '环流',
  lattice: '声子',
  wave: '涟漪',
  binary: '进动'
};

const IDLE_NOTES = {
  sphere: '呼吸 = 整个星球沿半径同步胀缩，球面各层一起起伏',
  vortex:
    '翻卷 = 纺锤表面一边自转一边被拧：上下两层错位旋转，中轴一收一放，波纹顺着轴向上淌',
  helix: '扭转 = 一道行波沿中轴传过双链，两条主链与链间横档跟着翻卷',
  torus: '环流 = 星尘沿管壁切向环流，环面像被一圈圈拧动',
  lattice: '声子 = 疏密行波沿晶格棱传递，节点在棱上轻声振动',
  wave: '涟漪 = 波峰从波心一圈圈向外荡开，环层随之起伏',
  binary: '进动 = 轨道面缓慢进动，两片叶瓣上下交错浮动'
};

/** 绕任意单位轴旋转（Rodrigues），用于星环沿管壁环流。 */
function axisAngle(p, axis, angle) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const d = p.x * axis.x + p.y * axis.y + p.z * axis.z;
  const cr = {
    x: axis.y * p.z - axis.z * p.y,
    y: axis.z * p.x - axis.x * p.z,
    z: axis.x * p.y - axis.y * p.x
  };
  return {
    x: p.x * c + cr.x * s + axis.x * d * (1 - c),
    y: p.y * c + cr.y * s + axis.y * d * (1 - c),
    z: p.z * c + cr.z * s + axis.z * d * (1 - c)
  };
}

/** 晶格的三根棱方向（随晶格骨架一起倾斜），形变沿最近的那根棱振动。 */
const LATTICE_AXES = [
  unitize(tiltX({ x: 1, y: 0, z: 0 }, LATTICE_TILT)),
  unitize(tiltX({ x: 0, y: 1, z: 0 }, LATTICE_TILT)),
  unitize(tiltX({ x: 0, y: 0, z: 1 }, LATTICE_TILT))
];

/**
 * 静默效果的几何形变：把世界坐标 p 按当前形状的私有规律推到新位置。
 * 强度为 0 时严格返回原坐标，关闭效果不会留下任何偏移。
 * @param {string} shape
 * @param {{x:number,y:number,z:number}} p 世界坐标
 * @param {number} time 秒
 * @param {number} scale 当前骨架外半径
 * @param {number} strength 0..1
 */
export function shapeIdlePoint(shape, p, time, scale, strength) {
  const s = Math.max(0, Math.min(1, strength || 0));
  if (s <= 0.0001) return p;
  const R = scale || 1;

  switch (shape) {
    case 'vortex': {
      // 翻卷：先回到纺锤本地坐标，再叠三层同源的形变——
      // ① 整体缓慢自旋，叠加随高度变化的周期错位，表面被拧出螺旋；
      // ② 中轴吞吐：径向一收一放、轴向反向，像漩涡在吸气；
      // ③ 螺线行波沿中轴向上传播，表面荡开流动的环形波纹。
      // 幅度都控制在百分之几，节点不会被甩出去织成乱线。
      const local = tiltX(p, -VORTEX_TILT);
      const half = Math.max(0.001, VORTEX_HEIGHT * 0.5 * R);
      const h = Math.max(-1, Math.min(1, local.y / half));
      const twist = s * (0.09 * time + 0.3 * Math.sin(time * 0.55) * h);
      const spun = spinY(local, twist);
      const breath = Math.sin(time * 0.9);
      const radial = 1 + s * 0.055 * breath;
      const axial = 1 - s * 0.045 * breath;
      const ripple = 1 + s * 0.025 * Math.sin(time * 1.5 - h * 4);
      return tiltX(
        { x: spun.x * radial * ripple, y: spun.y * axial, z: spun.z * radial * ripple },
        VORTEX_TILT
      );
    }
    case 'helix': {
      // 双螺旋：扭转角沿 Y 轴滑行，形成一道从下往上（或反向）传过的行波。
      const y = p.y / R;
      const wave = time * 1.3 - y * 4.5;
      const phi = s * 0.35 * Math.sin(wave);
      const grow = 1 + s * 0.05 * Math.sin(wave + 1.2);
      const q = spinY(p, phi);
      return { x: q.x * grow, y: q.y, z: q.z * grow };
    }
    case 'torus': {
      // 星环：先逆倾斜到环面坐标，再绕主环切向把节点卷到管壁的另一侧。
      const q = tiltX(p, -RING_TILT);
      const u = Math.atan2(q.z, q.x);
      const cx = Math.cos(u) * RING_R;
      const cy = Math.sin(2 * u) * 0.18;
      const cz = Math.sin(u) * RING_R;
      const v = { x: q.x - cx * R, y: q.y - cy * R, z: q.z - cz * R };
      const tangent = unitize({
        x: -Math.sin(u) * RING_R,
        y: 0.36 * Math.cos(2 * u),
        z: Math.cos(u) * RING_R
      });
      const rot = axisAngle(v, tangent, s * (time * 0.5 + u * 0.6));
      return tiltX(
        { x: rot.x + cx * R, y: rot.y + cy * R, z: rot.z + cz * R },
        RING_TILT
      );
    }
    case 'lattice': {
      // 晶格：先逆倾斜回立方体坐标，找离节点最近的那根棱，让疏密波沿棱传递。
      const local = tiltX(p, -LATTICE_TILT);
      const ux = local.x / R;
      const uy = local.y / R;
      const uz = local.z / R;
      const ax = Math.abs(ux);
      const ay = Math.abs(uy);
      const az = Math.abs(uz);
      const axis = ax <= ay && ax <= az
        ? LATTICE_AXES[0]
        : ay <= az
          ? LATTICE_AXES[1]
          : LATTICE_AXES[2];
      const amp = R * 0.018 * s * Math.sin(time * 2.0 + (ux + uy + uz) * 4.0);
      return { x: p.x + axis.x * amp, y: p.y + axis.y * amp, z: p.z + axis.z * amp };
    }
    case 'wave': {
      // 星波：波峰从中心向外一圈圈荡开，环层半径与高度一起起伏。
      const r = Math.hypot(p.x, p.z) / R;
      const wave = time * 1.5 - r * 6.0;
      const grow = 1 + s * 0.075 * Math.sin(wave);
      const lift = R * 0.03 * s * Math.sin(wave) * Math.min(1, r);
      return { x: p.x * grow, y: p.y * grow + lift, z: p.z * grow };
    }
    case 'binary': {
      // 双星：轨道面绕 Y 轴进动，两叶瓣沿高度方向交错浮动。
      const q = spinY(p, s * 0.22 * Math.sin(time * 0.6));
      const bob = R * 0.035 * s * Math.sin(time * 0.75 + Math.atan2(q.z, q.x));
      return { x: q.x, y: q.y + bob, z: q.z };
    }
    case 'sphere':
    default: {
      // 球形：唯一保持球对称的样式，用整体径向呼吸而不是各自乱飞。
      const breath = 1 + 0.1 * s * Math.sin(time * 1.1);
      return { x: p.x * breath, y: p.y * breath, z: p.z * breath };
    }
  }
}

/** 当前形状的私有静默效果名（用于静默面板按钮与提示）。 */
export function shapeIdleLabel(shape) {
  return IDLE_LABELS[shape] || IDLE_LABELS.sphere;
}

/** 当前形状私有静默效果的说明文案。 */
export function shapeIdleNote(shape) {
  return IDLE_NOTES[shape] || IDLE_NOTES.sphere;
}

function loadShape() {
  try {
    let value = localStorage.getItem(STORE_KEY);
    // 旧版本存过“知识树”与“玫瑰”，现在这两项已移除，回落到默认球形。
    if (value === 'tree' || value === 'rose') value = 'sphere';
    // 旧的“旋涡星云”已由“星涡”取代，老用户的偏好跟着迁移过去。
    if (value === 'galaxy') value = 'vortex';
    if (SHAPES.some((s) => s.id === value)) ui.shape = value;
  } catch (e) {
    /* 隐私模式 / 存储不可用时保持默认球形。 */
  }
}

loadShape();

export function shapeInfo(id = ui.shape) {
  return SHAPES.find((s) => s.id === id) || SHAPES[0];
}

export function shapeId() {
  return shapeInfo().id;
}

/** 写入形状偏好；localStorage 不可用时静默忽略。 */
export function saveShape(id) {
  try {
    localStorage.setItem(STORE_KEY, id);
  } catch (e) {
    /* 隐私模式 / 存储不可用时本次会话仍然生效。 */
  }
}

/** 写入形状偏好；相同值时返回 false。 */
export function setShape(id) {
  if (!SHAPES.some((s) => s.id === id) || ui.shape === id) return false;
  ui.shape = id;
  saveShape(id);
  return true;
}

/** 形状图标：用同一套几何做带透视的点阵投影，每个形状一眼可辨。 */
export function shapeIcon(id) {
  const points = [];
  const count = 54;
  for (let i = 0; i < count; i++) points.push(shapePoint(id, i, count));
  const cyaw = Math.cos(0.5);
  const syaw = Math.sin(0.5);
  const cpitch = Math.cos(0.3);
  const spitch = Math.sin(0.3);
  const project = (p) => {
    // 固定等轴视角 + 轻微透视：近处点更大更亮，远处更小更暗。
    const x1 = p.x * cyaw - p.z * syaw;
    const z1 = p.x * syaw + p.z * cyaw;
    const y1 = p.y * cpitch - z1 * spitch;
    const z2 = p.y * spitch + z1 * cpitch;
    const persp = 1 / (1 - z2 * 0.22);
    return [x1 * persp, -y1 * persp, persp];
  };
  const projected = points.map(project);
  let maxR = 0.001;
  for (const [x, y] of projected) maxR = Math.max(maxR, Math.hypot(x, y));
  const scale = 18.5 / maxR;
  const dots = projected
    .map(([x, y, depth], i) => {
      const px = (24 + x * scale).toFixed(2);
      const py = (24 + y * scale).toFixed(2);
      const r = ((0.55 + (i / count) * 0.6) * depth).toFixed(2);
      const o = ((0.3 + (i / count) * 0.58) * Math.min(1.1, depth)).toFixed(2);
      return `<circle cx="${px}" cy="${py}" r="${r}" opacity="${o}"/>`;
    })
    .join('');
  return `<svg viewBox="0 0 48 48" fill="currentColor" aria-hidden="true" focusable="false">${dots}</svg>`;
}
