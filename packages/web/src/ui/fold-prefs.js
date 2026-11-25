// 折叠/展开属于本机 UI 偏好，只写 localStorage：
// 不参与知识内容比对、不点亮「未保存」、也不进 Ctrl+Z / Ctrl+Y。
// 结构：{ version: 1, blocks: { [blockId]: boolean }, nodes: { [nodeId]: boolean } }
// 记录布尔值（而不是只记折叠集合），这样「展开」也能在重启后保持。
const STORE_KEY = 'starmap.fold.v1';
const STORE_VERSION = 1;

let loaded = false;
let blocks = Object.create(null);
let nodes = Object.create(null);

function backend() {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch (e) {
    return null;
  }
}

function sanitize(value) {
  const out = Object.create(null);
  if (!value || typeof value !== 'object') return out;
  for (const key of Object.keys(value)) {
    if (key && typeof value[key] === 'boolean') out[key] = value[key];
  }
  return out;
}

function load() {
  if (loaded) return;
  loaded = true;
  const store = backend();
  if (!store) return;
  try {
    const parsed = JSON.parse(store.getItem(STORE_KEY) || 'null');
    if (parsed && parsed.version === STORE_VERSION) {
      blocks = sanitize(parsed.blocks);
      nodes = sanitize(parsed.nodes);
    }
  } catch (e) {
    /* 坏数据按「没有记录」处理，不阻塞界面 */
  }
}

function persist() {
  const store = backend();
  if (!store) return;
  try {
    store.setItem(STORE_KEY, JSON.stringify({ version: STORE_VERSION, blocks, nodes }));
  } catch (e) {
    /* 隐私模式/配额满：本次仍按内存状态生效 */
  }
}

/** 某个笔记块是否折叠；没有记录时用传入的默认值。 */
export function isBlockCollapsed(id, fallback = false) {
  load();
  const value = blocks[id];
  return typeof value === 'boolean' ? value : !!fallback;
}

export function setBlockCollapsed(id, collapsed) {
  if (!id) return;
  load();
  blocks[id] = !!collapsed;
  persist();
}

/** 某个知识点整节是否折叠（长卷里按节点折叠）。 */
export function isNodeCollapsed(id) {
  load();
  return !!nodes[id];
}

export function setNodeCollapsed(id, collapsed) {
  if (!id) return;
  load();
  nodes[id] = !!collapsed;
  persist();
}

/** 全部折叠/全部展开：批量写入，只落盘一次。 */
export function setAllCollapsed(blockIds, nodeIds, collapsed) {
  load();
  const value = !!collapsed;
  for (const id of blockIds || []) if (id) blocks[id] = value;
  for (const id of nodeIds || []) if (id) nodes[id] = value;
  persist();
}

/** 把已记录的折叠状态应用到知识数据（打开软件 / 撤销恢复后调用）。 */
export function applyFoldPrefs(data) {
  if (!data) return;
  load();
  const walk = (list) => {
    for (const block of list || []) {
      const value = blocks[block.id];
      if (typeof value === 'boolean') block.collapsed = value;
      walk(block.children);
    }
  };
  for (const node of data.nodes || []) walk(node.note);
}
