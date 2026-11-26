// 数据仓库：持有当前知识库、索引与存储后端，负责读写与防抖保存。
// 视图层只通过这里的函数改数据，方便将来替换为服务端/云同步。
import {
  CONTENT_VERSION,
  KnowledgeIndex,
  LocalStorageBackend,
  ensureAnchors,
  ensurePositions,
  needsSeedUpgrade,
  normalizeData,
  randRange,
  serializeData
} from '@starmap/core';
import { cam, ui } from './state.js';
import { getKbFileName, writeBoundKbFile } from './kb-file.js';
import { hasHostKb, saveHostKb } from './kb-host.js';

/** @type {import('@starmap/core').KnowledgeData} */
export let data = null;

/** 索引：节点/分类/邻接查询。 */
export const index = new KnowledgeIndex();

/** 当前存储后端（默认 localStorage）。 */
export let backend = new LocalStorageBackend();

/** 最近一次加载结果。 */
export let lastLoad = null;

/** 切换存储后端（将来桌面端/服务端同步用）。 */
export function setBackend(next) {
  backend = next;
  return backend;
}

let cameraReader = null;
let saveTimer = 0;

/* ------------------------- 未保存状态 ------------------------- */
// 是否未保存按“内容指纹”判断：改了又改回去等于没改，不该继续亮月亮。
// 指纹只取知识大纲内容：不含相机视角、外观配置、折叠状态（这些是本机 UI 偏好）。
let savedFingerprint = '';
let dirty = false;
const saveListeners = new Set();

/** 去掉不影响知识内容的字段，返回可比较的快照。 */
function stripViewState(snap) {
  delete snap.view;
  delete snap.appearance;
  const walk = (list) => {
    for (const block of list || []) {
      delete block.collapsed;
      if (block.children) walk(block.children);
    }
  };
  for (const node of snap.nodes || []) walk(node.note);
  return snap;
}

function contentFingerprint() {
  if (!data) return '';
  try {
    const snap = stripViewState(serializeData(data, cam));
    return JSON.stringify(snap);
  } catch (e) {
    return '';
  }
}

/** 是否有未保存的修改（与最近一次落盘的内容不一致）。 */
export function isDirty() {
  if (!data) return false;
  return contentFingerprint() !== savedFingerprint;
}

/** 订阅保存状态变化（用于刷新月亮等提示）。 */
export function onSaveStateChange(fn) {
  saveListeners.add(fn);
  return () => saveListeners.delete(fn);
}

/** 重新计算脏状态并通知界面（改了又改回去也会通知熄灭）。 */
function publishSaveState() {
  const next = isDirty();
  if (next === dirty) return;
  dirty = next;
  for (const fn of saveListeners) {
    try {
      fn(dirty);
    } catch (e) {
      /* 监听器异常不影响保存 */
    }
  }
}

/** 把当前内容记为“已落盘”。 */
function acceptSaved() {
  savedFingerprint = contentFingerprint();
  publishSaveState();
}

/* ------------------------- 撤销 / 重做 ------------------------- */
// 快照式撤销：每次修改（不是每次保存）前把上一版压栈，Ctrl+Z 回退。
// 只覆盖数据修改，不记录旋转、缩放、展开层级这类视图操作。
// 栈只存在于本次运行内，刷新即清空；撤销只改内存，不落盘。
const UNDO_LIMIT = 50;
const undoStack = [];
const redoStack = [];
let lastCommitted = null;
let lastCommittedFingerprint = '';
let lastPushAt = 0;
let restoring = false;
let restoreListener = null;

/** 绑定撤销/重做之后的界面刷新。 */
export function bindRestore(fn) {
  restoreListener = fn;
}

/** 把当前状态记为基线（加载完成后调用，避免把首次保存当成可撤销步骤）。 */
export function markBaseline() {
  undoStack.length = 0;
  redoStack.length = 0;
  lastCommitted = JSON.stringify(snapshot());
  lastCommittedFingerprint = contentFingerprint();
  lastPushAt = 0;
  acceptSaved();
}

export function canUndo() {
  return undoStack.length > 0;
}

export function canRedo() {
  return redoStack.length > 0;
}

function rememberForUndo(force = false) {
  if (restoring) return;
  const now = Date.now();
  const text = JSON.stringify(snapshot());
  const fingerprint = contentFingerprint();
  if (lastCommitted === null) {
    lastCommitted = text;
    lastCommittedFingerprint = fingerprint;
    return;
  }
  // 只改了折叠/外观这类视图状态：更新快照，但不新增撤销点、不亮未保存。
  if (fingerprint === lastCommittedFingerprint) {
    lastCommitted = text;
    return;
  }
  // 连续输入合并成一步：700ms 内的连续修改不再新增撤销点。
  // 结构操作（回车/缩进/退格合并/粘贴/拖动）传 force，必须各自留一个撤销点，
  // 否则「打字后立刻按 Tab」会把缩进和前面的打字一起吞掉，Ctrl+Z 看起来没用。
  if (!force && now - lastPushAt < 700) {
    redoStack.length = 0;
    lastCommitted = text;
    lastCommittedFingerprint = fingerprint;
    return;
  }
  undoStack.push(lastCommitted);
  if (undoStack.length > UNDO_LIMIT) undoStack.shift();
  redoStack.length = 0;
  lastCommitted = text;
  lastCommittedFingerprint = fingerprint;
  lastPushAt = now;
}

function applySnapshot(text) {
  let norm = null;
  try {
    norm = normalizeData(JSON.parse(text));
  } catch (e) {
    return false;
  }
  if (!norm) return false;
  restoring = true;
  try {
    data = norm;
    rebuild();
    lastCommitted = JSON.stringify(snapshot());
    lastCommittedFingerprint = contentFingerprint();
    lastPushAt = 0;
    // 撤销/重做只改内存，不写盘：有没有未保存交给内容比对判断。
    publishSaveState();
    if (restoreListener) restoreListener();
  } finally {
    restoring = false;
  }
  return true;
}

/** 撤销一步数据修改。 */
export function undo() {
  if (!undoStack.length) return false;
  const current = JSON.stringify(snapshot());
  const prev = undoStack.pop();
  redoStack.push(current);
  return applySnapshot(prev);
}

/** 重做一步。 */
export function redo() {
  if (!redoStack.length) return false;
  const current = JSON.stringify(snapshot());
  const next = redoStack.pop();
  undoStack.push(current);
  return applySnapshot(next);
}

/** 初始化存储后端：网页版固定使用 localStorage。 */
export function initBackend() {
  backend = new LocalStorageBackend();
  return backend;
}

/** 从后端加载并返回 LoadResult。 */
export function load() {
  lastLoad = backend.load();
  data = lastLoad.data;
  rebuild();
  // 刚读进来的内容就是磁盘上的样子：记为已保存，避免一打开就亮月亮。
  acceptSaved();
  return lastLoad;
}

function rebuild() {
  ensureAnchors(data);
  ensurePositions(data, index.categoryMap, randRange);
  index.rebuild(data);
}

/** 重建索引（节点/边/笔记计数变更后调用）。 */
export function reindex() {
  index.rebuild(data);
}

/** 生成可持久化的快照，并带上当前相机。 */
export function snapshot() {
  if (cameraReader) cameraReader();
  return serializeData(data, cam);
}

/** 绑定相机读取函数，保存前调用。 */
export function bindCameraReader(fn) {
  cameraReader = fn;
}

/**
 * 立即把当前内容写进绑定的知识库 JSON 文件。
 * 没有绑定文件时只写 localStorage 作离线兜底，并返回 false（不算“已保存”）。
 * @returns {boolean} 是否成功写进了知识库文件
 */
export function saveNow() {
  if (!data) return false;
  try {
    const snap = snapshot();
    const text = JSON.stringify(snap, null, 2);
    // localStorage 始终作为离线兜底，防止关闭前丢数据。
    backend.save(snap);
    if (!hasBoundFile()) return false;
    // 桌面壳：把快照交给壳写回绑定文件（完整路径、无需浏览器授权）。
    // 浏览器：没有写权限时静默跳过。
    if (hasHostKb()) {
      if (!saveHostKb(text)) return false;
    } else {
      void writeBoundKbFile(text);
    }
    acceptSaved();
    return true;
  } catch (e) {
    return false;
  }
}

/**
 * 标记数据有修改：记下上一版供撤销，并点亮「未保存」提示，不自动落盘。
 * 保存交给用户：Ctrl+S / 点左上角月亮 / 面板的保存按钮。
 * @param {{ silent?: boolean, force?: boolean }} [options] silent 时不亮提示、也不记撤销（视图状态用）；
 *   force 时无视 700ms 合并窗口，强制留一个撤销点（结构操作用）。
 */
export function scheduleSave(options = {}) {
  if (options.silent) return;
  rememberForUndo(options.force === true);
  publishSaveState();
}

/** 是否已经绑定了可写入的知识库文件。 */
export function hasBoundFile() {
  return hasHostKb() || !!getKbFileName();
}

/** 存储是否可用（隐私模式/配额满时为 false）。 */
export function storageAvailable() {
  return !!(backend && backend.available);
}

/**
 * 用新数据替换当前库（导入/恢复初始库）。
 * @param {unknown} raw 任意来源数据
 * @returns {boolean} 是否成功
 */
export function replaceData(raw) {
  const norm = normalizeData(raw);
  if (!norm) return false;
  if (needsSeedUpgrade(norm)) norm.contentVersion = CONTENT_VERSION;
  data = norm;
  rebuild();
  cam.x = cam.tx = 0;
  cam.y = cam.ty = 0;
  cam.scale = cam.tscale = 1;
  ui.selection = null;
  scheduleSave();
  return true;
}