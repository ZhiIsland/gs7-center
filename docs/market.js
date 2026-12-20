'use strict';
const cards = document.querySelector('#cards');
const search = document.querySelector('#search');
const count = document.querySelector('#count');
const notice = document.querySelector('#notice');
const icons = {
  'cpu-pulse': 'M2 16h7l4-12 6 24 4-12h7',
  'ram-balance': 'M3 8h26v14H3z M8 13v4m5-4v4m5-4v4m5-4v4M7 22v3m6-3v3m6-3v3m6-3v3',
  'system-pair': 'M3 5h10v22H3z M19 5h10v22H19z M3 12h10m6 6h10'
};
function render(plugins) {
  const query = search.value.trim().toLowerCase();
  cards.replaceChildren();
  for (const item of plugins) {
    const {id, name, description, version, metrics} = item;
    if (!/^[a-z][a-z0-9-]{1,30}$/.test(id)) continue;
    if (![id,name,description,...metrics].join(' ').toLowerCase().includes(query)) continue;
    const card = document.querySelector('#card').content.cloneNode(true);
    card.querySelector('path').setAttribute('d', icons[id] || icons['cpu-pulse']);
    card.querySelector('h3').textContent = name;
    card.querySelector('small').textContent = 'v' + version;
    card.querySelector('p').textContent = description;
    const link = card.querySelector('a');
    link.href = 'panels/' + id + '.json';
    link.setAttribute('aria-label', '下载' + name + ' JSON');
    cards.append(card);
  }
  count.textContent = cards.childElementCount;
  notice.hidden = cards.childElementCount > 0;
  notice.textContent = query ? '没有匹配的面板，请换个关键词。' : '当前暂无面板。';
}
async function loadCatalog() {
  try {
    const response = await fetch('catalog.json', {credentials:'omit'});
    if (!response.ok) throw Error();
    const data = await response.json();
    if (data.schema !== 1 || !Array.isArray(data.plugins)) throw Error();
    render(data.plugins);
    search.disabled = false;
    search.oninput = () => render(data.plugins);
  } catch {
    cards.replaceChildren();
    notice.hidden = false;
    notice.textContent = '目录加载失败，请稍后刷新页面。';
  }
}
loadCatalog();

const localPackage = document.querySelector('#localPackage');
const verdict = document.querySelector('#verdict');
localPackage.onchange = async () => {
  const file = localPackage.files[0];
  verdict.dataset.ok = 'false';
  verdict.textContent = '';
  if (!file) return;
  const target = new Map([[634,'#digest'],[938,'#bundleDigest'],[1170,'#upgradeDigest']]).get(file.size);
  if (!target) {
    verdict.textContent = '文件大小不符，请重新下载原始文件。';
    return;
  }
  try {
    const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
    if (file !== localPackage.files[0]) return;
    const digest = Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, '0')).join('');
    const ok = digest === document.querySelector(target).textContent.trim();
    verdict.dataset.ok = String(ok);
    verdict.textContent = ok ? '校验通过，文件与内存诊断 '+(target==='#upgradeDigest'?'v1.1':'v1.0')+' 一致。' : 'SHA-256 不符，请勿安装此文件。';
  } catch {
    if (file === localPackage.files[0]) verdict.textContent = '无法读取或计算摘要，请使用支持 HTTPS 校验的浏览器。';
  }
};
