'use strict';

/* =========================================================
   残月仓库 · 前端逻辑
   数据源：data/files.json（字段：name / description / tags / type / fileName）
   ========================================================= */

const CONFIG = {
  dataUrl: 'data/files.json'
};

/* 标签名 -> CSS 类名，与《录入说明.txt》中的标签类名表保持一致 */
const TAG_CLASSES = {
  '管理器': 'tag-manager',
  '刷机工具': 'tag-flashtool',
  '玩机工具': 'tag-devicetool',
  'root': 'tag-root',
  '免root': 'tag-noroot',
  '游戏辅助': 'tag-assist',
  '优质软件': 'tag-other',
  '手机': 'tag-phone',
  '电脑': 'tag-pc'
};

/* ---------------- DOM ---------------- */
const $ = (sel) => document.querySelector(sel);

const listEl = $('#list');
const tagSelect = $('[data-select="tag"]');
const deviceSelect = $('[data-select="device"]');
const countEl = $('#countText');
const resetBtn = $('#resetFilter');
const searchInput = $('#searchInput');
const clearSearchBtn = $('#clearSearch');
const modal = $('#modal');
const toastEl = $('#toast');

/* ---------------- 主题切换（深 / 浅） ---------------- */
(function initTheme() {
  const root = document.documentElement;
  const btn = document.getElementById('themeToggle');

  function apply(theme) {
    root.dataset.theme = theme;
    if (btn) btn.setAttribute('aria-pressed', theme === 'dark' ? 'true' : 'false');
  }

  // 优先级：localStorage 显式选择 > 跟随系统
  const saved = localStorage.getItem('cang-theme');
  const prefersDark = window.matchMedia &&
    window.matchMedia('(prefers-color-scheme: dark)').matches;
  apply(saved || (prefersDark ? 'dark' : 'light'));

  if (btn) {
    btn.addEventListener('click', () => {
      const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
      apply(next);
      try { localStorage.setItem('cang-theme', next); } catch (_) {}
    });
  }

  // 系统主题变化时，若用户未手动选过则跟随
  if (window.matchMedia) {
    window.matchMedia('(prefers-color-scheme: dark)')
      .addEventListener('change', (e) => {
        if (!localStorage.getItem('cang-theme')) {
          apply(e.matches ? 'dark' : 'light');
        }
      });
  }
})();

/* ---------------- 状态 ---------------- */
let DATA = [];
let activeTag = '';
let activeDevice = '';
let keyword = '';
let current = null;
let toastTimer = null;
let lastListKey = null;

/* ---------------- 工具函数 ---------------- */
function esc(val) {
  return String(val === undefined || val === null ? '' : val)
    .replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
}

function tagClass(tag) {
  return TAG_CLASSES[tag] || 'tag-other';
}

function pick(obj, keys) {
  for (const k of keys) {
    const v = obj[k];
    if (v !== undefined && v !== null && String(v).trim() !== '') return String(v).trim();
  }
  return '';
}

/* 把一条原始 json 整理成站内统一结构；缺少文件名则跳过 */
function normalizeEntry(raw, index) {
  if (!raw || typeof raw !== 'object') return null;

  const name = pick(raw, ['name', '文件名', 'fileName']);
  if (!name) return null;

  const tagsRaw = raw.tags !== undefined ? raw.tags : (raw.标签 !== undefined ? raw.标签 : []);
  const tags = (Array.isArray(tagsRaw) ? tagsRaw : [tagsRaw])
    .map((t) => String(t).trim())
    .filter(Boolean);

  return {
    id: pick(raw, ['id', '编号', 'ID']) || 'f' + String(index + 1).padStart(3, '0'),
    name: name,
    description: pick(raw, ['description', '简介', 'desc', '说明']),
    tags: Array.from(new Set(tags)),
    type: pick(raw, ['type']),
    fileName: pick(raw, ['fileName']),
    date: pick(raw, ['date', '日期', 'updated', '更新时间'])
  };
}

/* ---------------- 模糊搜索 ---------------- */
function splitKeywords(q) {
  return String(q || '').toLowerCase()
    .split(/[\s,，、;；|/]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/* 单个关键词对单个字段打分：>0 表示命中，-1 表示未命中 */
function scoreField(kw, text) {
  if (!kw || !text) return -1;
  const t = text.toLowerCase();

  // 1) 完全包含，命中位置越靠前、字段越短，得分越高
  const idx = t.indexOf(kw);
  if (idx >= 0) return 1000 + (t.length - kw.length) - idx * 2;

  // 2) 子序列模糊匹配（支持「出库登」→「出入库登记表」这类跳字搜索）
  let qi = 0, first = -1, last = -1, gaps = 0;
  for (let i = 0; i < t.length && qi < kw.length; i++) {
    if (t[i] === kw[qi]) {
      if (first < 0) first = i;
      else gaps += i - last - 1;
      last = i;
      qi++;
    }
  }
  if (qi < kw.length) return -1;

  const score = 500 - gaps * 3 - first * 2 + (last === t.length - 1 ? 20 : 0);
  return score < 1 ? 1 : score;
}

/* 一条记录对全部关键词的总分，任一关键词未命中即返回 -1 */
function scoreEntry(entry, kws) {
  if (!kws.length) return 0;
  const name = entry.name.toLowerCase();
  let total = 0;

  for (const kw of kws) {
    const best = scoreField(kw, name);
    if (best < 0) return -1;
    total += best;
  }
  return total;
}

function highlight(text, kws) {
  if (!kws.length) return esc(text);
  let html = esc(text);
  const usable = kws
    .map((k) => esc(k))
    .filter((k) => k.length > 1)
    .sort((a, b) => b.length - a.length);

  for (const k of usable) {
    const re = new RegExp(k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    html = html.replace(re, (m) => '<mark>' + m + '</mark>');
  }
  return html;
}

/* ---------------- 筛选与排序 ---------------- */
function getResults() {
  const kws = splitKeywords(keyword);
  let rows = DATA.map((entry) => ({ entry: entry, score: scoreEntry(entry, kws) }))
    .filter((row) => (kws.length ? row.score >= 0 : true));

  if (activeTag) {
    rows = rows.filter((row) => row.entry.tags.includes(activeTag));
  }
  if (activeDevice) {
    rows = rows.filter((row) => row.entry.tags.includes(activeDevice));
  }

  rows.sort((a, b) => {
    if (kws.length) return b.score - a.score;
    // 默认按编号倒序：编号大的（后录入的）排最前
    return b.entry.id.localeCompare(a.entry.id);
  });

  return rows.map((row) => row.entry);
}

/* ---------------- 渲染 ---------------- */
function setSelectText(wrap, text) {
  wrap.querySelector('.select-text').textContent = text;
}

function renderFilters() {
  const counts = new Map();
  DATA.forEach((e) => e.tags.forEach((t) => counts.set(t, (counts.get(t) || 0) + 1)));

  // 类别下拉：全部 + 全部标签（带计数），固定按映射表顺序，无文件的标签也显示（计数 0）
  const tagMenu = tagSelect.querySelector('.select-menu');
  const tagOpts = [{ v: '', label: '全部', n: DATA.length }];
  Object.keys(TAG_CLASSES).forEach((tag) => {
    if (tag === '手机' || tag === '电脑') return; // 手机/电脑归入设备下拉，不进类别
    tagOpts.push({ v: tag, label: tag, n: counts.get(tag) || 0 });
  });
  tagMenu.innerHTML = tagOpts.map((o) =>
    '<li data-value="' + esc(o.v) + '"' + (activeTag === o.v ? ' class="is-active"' : '') + '>' +
    esc(o.label) + '<span class="menu-count">' + o.n + '</span></li>'
  ).join('');
  setSelectText(tagSelect, activeTag === '' ? '全部' : activeTag);

  // 设备下拉：全部 / 手机 / 电脑
  const devMenu = deviceSelect.querySelector('.select-menu');
  const devOpts = [{ v: '', label: '全部' }, { v: '手机', label: '手机' }, { v: '电脑', label: '电脑' }];
  devMenu.innerHTML = devOpts.map((o) =>
    '<li data-value="' + esc(o.v) + '"' + (activeDevice === o.v ? ' class="is-active"' : '') + '>' +
    esc(o.label) + '</li>'
  ).join('');
  setSelectText(deviceSelect, activeDevice === '' ? '全部' : activeDevice);
}

function closeAllSelects() {
  document.querySelectorAll('.select').forEach((w) => {
    w.querySelector('.select-menu').hidden = true;
    w.querySelector('.select-btn').setAttribute('aria-expanded', 'false');
  });
}

function bindSelect(wrap, setVal, onChange) {
  const btn = wrap.querySelector('.select-btn');
  const menu = wrap.querySelector('.select-menu');
  btn.addEventListener('click', () => {
    const willOpen = menu.hidden;
    closeAllSelects();
    if (willOpen) {
      menu.hidden = false;
      btn.setAttribute('aria-expanded', 'true');
    }
  });
  menu.addEventListener('click', (e) => {
    const li = e.target.closest('li');
    if (!li) return;
    setVal(li.getAttribute('data-value'));
    closeAllSelects();
    onChange();
  });
}

function renderList() {
  const items = getResults();
  const filtering = keyword.trim() !== '' || activeTag !== '' || activeDevice !== '';

  const countText = '共 ' + DATA.length + ' 个文件 · 当前显示 ' + items.length + ' 个';
  if (countEl.textContent !== countText) {
    countEl.textContent = countText;
    countEl.classList.remove('count-flash');
    void countEl.offsetWidth; // 强制重排，让闪烁动画能重播
    countEl.classList.add('count-flash');
  }
  resetBtn.hidden = !filtering;

  if (!DATA.length) {
    listEl.innerHTML =
      '<div class="empty"><p>未索取到文件，如不是网络问题，请联系管理员咨询</p></div>';
    return;
  }

  if (!items.length) {
    listEl.innerHTML =
      '<div class="empty"><p>没有匹配的文件。</p><p>换个关键词试试，或点「全部」清掉标签筛选。</p></div>';
    return;
  }

  // 结果集真正变化时才重播入场动画，单纯顺序变化不闪
  const idsKey = items.map((e) => e.id).sort().join('|');
  const animate = idsKey !== lastListKey;
  lastListKey = idsKey;

  const kws = splitKeywords(keyword);

  listEl.innerHTML = items.map((e) => {
    const tagsHtml = e.tags.length
      ? '<div class="file-tags">' + e.tags.map((t) =>
          '<span class="chip-tag ' + tagClass(t) + '">' + esc(t) + '</span>'
        ).join('') + '</div>'
      : '';

    const descHtml = e.description
      ? '<p class="file-desc">' + esc(e.description) + '</p>'
      : '<p class="file-desc file-desc-empty">暂无简介</p>';

    const anim = animate ? ' is-in' : '';
    return '<article class="file-card' + anim + '" data-id="' + esc(e.id) + '">' +
      '<div class="file-body">' +
        '<h3 class="file-name">' + highlight(e.name, kws) + '</h3>' +
        descHtml +
        tagsHtml +
      '</div>' +
      '<div class="file-actions">' +
        '<button class="btn btn-sm btn-primary" type="button" data-act="download" data-id="' + esc(e.id) + '">下载</button>' +
        '<button class="btn btn-sm" type="button" data-act="detail" data-id="' + esc(e.id) + '">详情</button>' +
      '</div>' +
    '</article>';
  }).join('');
}

function renderAll() {
  renderFilters();
  renderList();
}

/* ---------------- 提示 ---------------- */
function toast(msg) {
  toastEl.textContent = msg;
  toastEl.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastEl.hidden = true; }, 2600);
}

/* 按钮等待状态：探测下载地址时，文字前转一个小加载点 */
function setLoading(btn, loading) {
  if (!btn) return;
  btn.classList.toggle('is-loading', loading);
  btn.disabled = loading;
}

/* ---------------- 复制 ---------------- */
function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) {
    return navigator.clipboard.writeText(text).then(
      () => toast('已复制到剪贴板'),
      () => fallbackCopy(text)
    );
  }
  return Promise.resolve(fallbackCopy(text));
}

function fallbackCopy(text) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.top = '-1000px';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch (err) { ok = false; }
  document.body.removeChild(ta);
  toast(ok ? '已复制到剪贴板' : '复制失败，请手动选择文本复制');
}

/* ---------------- 弹窗 ---------------- */
function currentUrl(entry) {
  const path = location.pathname;
  const base = location.protocol === 'file:' ? path : location.origin + path;
  return base + '?id=' + encodeURIComponent(entry.id);
}

function syncUrl(entry) {
  try {
    if (entry) {
      history.replaceState(null, '', currentUrl(entry));
    } else {
      history.replaceState(null, '', location.pathname + location.search.replace(/[?&]id=[^&]*/, ''));
    }
  } catch (err) { /* 本地 file:// 下忽略 */ }
}

function openModal(id) {
  const entry = DATA.find((e) => e.id === id);
  if (!entry) {
    closeModal();
    toast('没找到这个文件，可能已从 json 中移除。');
    return;
  }
  current = entry;

  $('#modalTitle').textContent = entry.name;
  $('#modalDesc').textContent = entry.description || '暂无简介';
  $('#modalTags').innerHTML = entry.tags.length
    ? entry.tags.map((t) => '<span class="chip-tag ' + tagClass(t) + '">' + esc(t) + '</span>').join('')
    : '<span class="chip-tag tag-other">未打标签</span>';

  const meta = [
    '<div><dt>文件编号</dt><dd>' + esc(entry.id) + '</dd></div>',
    '<div><dt>录入日期</dt><dd>' + (entry.date ? esc(entry.date) : '<span class="muted">未填写</span>') + '</dd></div>'
  ].join('');
  $('#modalMeta').innerHTML = meta;

  modal.hidden = false;
  document.body.style.overflow = 'hidden';
  syncUrl(entry);
}

function closeModal() {
  if (modal.hidden) return;
  modal.hidden = true;
  current = null;
  document.body.style.overflow = '';
  syncUrl(null);
}

/* ---------------- 下载 ---------------- */
/* 使用 Blob 方式静默下载文件，全程停留在当前网站不跳转 */
async function downloadEntry(entry) {
  const type = entry.type;
  const fileName = entry.fileName;

  if (!type || !fileName) {
    toast('文件参数缺失，请联系管理员');
    return;
  }

  try {
    // 1. 先通过 Vercel 代理请求 PHP 接口，获取带签名的临时相对路径
    const res = await fetch(`/api/get_download_url.php?type=${type}&file=${encodeURIComponent(fileName)}`);
    const data = await res.json();

    if (data.code !== 200) {
      toast(data.msg || '获取下载链接失败');
      return;
    }

    toast('正在下载，请稍候...');

    // 2. 通过 Vercel 代理拉取真实的文件流
    const fileRes = await fetch(data.url);

    // 3. 核心防坑：如果 Nginx 拦截了请求并返回了 HTML 页面（即你的服务端 index.html）
    const contentType = fileRes.headers.get('content-type') || '';
    if (contentType.includes('text/html')) {
      throw new Error('服务器拒绝了下载，可能是 Token 校验失败');
    }

    // 4. 如果没问题，把文件流转换成 Blob 二进制数据
    const blob = await fileRes.blob();

    // 5. 利用本地内存生成一个不可见的下载链接触发下载
    const downloadUrl = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.style.display = 'none';
    a.href = downloadUrl;
    a.download = fileName; // 强制用真实文件名保存
    document.body.appendChild(a);
    a.click();

    // 6. 释放内存
    window.URL.revokeObjectURL(downloadUrl);
    document.body.removeChild(a);

    toast('下载已开始');
  } catch (error) {
    console.error('下载失败:', error);
    toast(error.message || '网络请求出错，请稍后再试');
  }
}

/* ---------------- 事件 ---------------- */
function bindEvents() {
  let debounceTimer = null;

  searchInput.addEventListener('input', () => {
    keyword = searchInput.value;
    clearSearchBtn.hidden = keyword.length === 0;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(renderList, 120);
  });

  clearSearchBtn.addEventListener('click', () => {
    searchInput.value = '';
    keyword = '';
    clearSearchBtn.hidden = true;
    renderList();
    searchInput.focus();
  });

  resetBtn.addEventListener('click', () => {
    activeTag = '';
    activeDevice = '';
    keyword = '';
    searchInput.value = '';
    clearSearchBtn.hidden = true;
    renderAll();
  });

  bindSelect(tagSelect, (v) => { activeTag = v; }, () => renderAll());
  bindSelect(deviceSelect, (v) => { activeDevice = v; }, () => renderAll());

  // 点外部关闭所有下拉菜单
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.select')) closeAllSelects();
  });

  listEl.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-act]');
    if (btn) {
      const entry = DATA.find((e) => e.id === btn.getAttribute('data-id'));
      if (!entry) return;
      if (btn.getAttribute('data-act') === 'download') {
        const button = btn;
        setLoading(button, true);
        downloadEntry(entry).then(() => setTimeout(() => setLoading(button, false), 500));
      } else {
        openModal(entry.id);
      }
      return;
    }
    const card = ev.target.closest('.file-card');
    if (card) openModal(card.getAttribute('data-id'));
  });

  modal.addEventListener('click', (ev) => {
    if (ev.target.closest('[data-close]')) closeModal();
  });

  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && !modal.hidden) closeModal();
  });

  $('#modalDownload').addEventListener('click', () => {
    if (!current) return;
    const button = $('#modalDownload');
    setLoading(button, true);
    downloadEntry(current).then(() => setTimeout(() => setLoading(button, false), 500));
  });

  $('#modalCopyLink').addEventListener('click', () => {
    if (current) copyText(currentUrl(current));
  });
}

/* ---------------- 启动 ---------------- */
async function loadData() {
  try {
    const res = await fetch(CONFIG.dataUrl, { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const json = await res.json();
    const raw = Array.isArray(json) ? json : (json.files || json.data || []);
    DATA = raw.map(normalizeEntry).filter(Boolean);
  } catch (err) {
    DATA = [];
    listEl.innerHTML =
      '<div class="empty"><p>数据加载失败。</p><p>' + esc(err.message) +
      ' 请通过本地 HTTP 服务打开本页（如 <code>python3 -m http.server</code>），' +
      '并确认 <code>' + esc(CONFIG.dataUrl) + '</code> 存在。</p></div>';
    countEl.textContent = '数据未加载';
    tagSelect.querySelector('.select-menu').innerHTML = '';
    deviceSelect.querySelector('.select-menu').innerHTML = '';
    setSelectText(tagSelect, '全部');
    setSelectText(deviceSelect, '全部');
    return false;
  }
  return true;
}

async function init() {
  bindEvents();
  const ok = await loadData();
  if (!ok) return;
  renderAll();

  const id = new URLSearchParams(location.search).get('id');
  if (id) openModal(id);
}

document.addEventListener('DOMContentLoaded', init);
