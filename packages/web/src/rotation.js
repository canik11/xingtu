// 3D 视角旋转：四元数工具。
// 相机旋转用四元数累积，拖到任何角度都不会撞上万向节死锁（旧版把俯仰 clamp 在 ±1.25rad）。
// 约定：q 把「世界坐标」旋到「相机坐标」，即 v_cam = q ⊗ v_world。

/** 单位四元数。 */
export function quatIdentity() {
  return [0, 0, 0, 1];
}

/** 绕任意轴 (x,y,z) 旋转 angle 弧度。 */
export function quatFromAxisAngle(x, y, z, angle) {
  const len = Math.hypot(x, y, z) || 1;
  const half = angle / 2;
  const s = Math.sin(half) / len;
  return [x * s, y * s, z * s, Math.cos(half)];
}

/** 四元数乘法：先应用 b，再应用 a（a ⊗ b）。 */
export function quatMul(a, b) {
  const ax = a[0];
  const ay = a[1];
  const az = a[2];
  const aw = a[3];
  const bx = b[0];
  const by = b[1];
  const bz = b[2];
  const bw = b[3];
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz
  ];
}

/** 旋转一个三维向量（等价于 q ⊗ v ⊗ q*）。 */
export function quatRotate(q, p) {
  const x = q[0];
  const y = q[1];
  const z = q[2];
  const w = q[3];
  const tx = 2 * (y * p.z - z * p.y);
  const ty = 2 * (z * p.x - x * p.z);
  const tz = 2 * (x * p.y - y * p.x);
  return {
    x: p.x + w * tx + (y * tz - z * ty),
    y: p.y + w * ty + (z * tx - x * tz),
    z: p.z + w * tz + (x * ty - y * tx)
  };
}

/** 共轭（逆旋转）。 */
export function quatConj(q) {
  return [-q[0], -q[1], -q[2], q[3]];
}

/** 归一化，抵消浮点累积误差。 */
export function quatNormalize(q) {
  const len = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / len, q[1] / len, q[2] / len, q[3] / len];
}

/**
 * 旧欧拉角（先绕 Y、再绕 X，与 projectPoint 的老公式一致）→ 四元数。
 * 保持初始视角不变，切换实现时画面不跳。
 */
export function quatFromEuler(x, y) {
  return quatMul(quatFromAxisAngle(1, 0, 0, x), quatFromAxisAngle(0, 1, 0, -y));
}

/**
 * 拖动后累积旋转：
 * - 水平拖（dx）绕「相机空间竖直轴」转；
 * - 垂直拖（dy）绕「相机空间水平轴」转。
 * 左乘 = 在相机空间里旋转，所以转多少都不会被锁死。
 */
export function orbitQuat(q, dx, dy, kx = 0.0045, ky = 0.0038) {
  // 镜头向下为正的屏幕坐标：水平向右拖动让内容右移，垂直向下拖动让内容下移。
  const yaw = quatFromAxisAngle(0, 1, 0, dx * kx);
  const pitch = quatFromAxisAngle(1, 0, 0, -dy * ky);
  return quatNormalize(quatMul(pitch, quatMul(yaw, q)));
}
