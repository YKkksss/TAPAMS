/* Synchronous head bootstrap: theme and layout must be ready before the first paint. */
(() => {
  'use strict';
  const root = document.documentElement;
  root.classList.add('workspace-shell-enabled');
  const key = 'commerce-cockpit-appearance';
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let dialog, saveFailed = false;
  function readPreferences() {
    let saved;
    try { saved = JSON.parse(localStorage.getItem(key)); } catch {}
    return {
      theme:saved?.theme === 'light' ? 'light' : 'dark',
      accent:['ocean','emerald','violet'].includes(saved?.accent) ? saved.accent : 'ocean',
      motion:saved?.motion !== false, material:saved?.material !== false,
      view:saved?.view === 'flat' ? 'flat' : 'orbit'
    };
  }
  let preferences = readPreferences();
  const effective = () => ({...preferences,motion:preferences.motion && !reducedMotion.matches});
  function applyBody(current) {
    if (!document.body) return;
    document.body.dataset.motion = current.motion ? 'on' : 'off';
    document.body.dataset.material = current.material ? 'on' : 'off';
  }
  function renderPanel() {
    if (!dialog) return;
    for (const button of dialog.querySelectorAll('[data-theme]')) button.setAttribute('aria-pressed',String(button.dataset.theme === preferences.theme));
    for (const button of dialog.querySelectorAll('[data-accent]')) button.setAttribute('aria-pressed',String(button.dataset.accent === preferences.accent));
    dialog.querySelector('#motionToggle').checked = preferences.motion;
    dialog.querySelector('#materialToggle').checked = preferences.material;
    dialog.querySelector('#motionNote').textContent = saveFailed ? '外观已应用，当前浏览器无法保存偏好。'
      : reducedMotion.matches ? '已遵循系统的“减少动态效果”设置，当前以静态方式展示。' : '偏好自动保存在当前浏览器。';
  }
  function apply() {
    const current = effective();
    root.dataset.cockpitTheme = current.theme;
    root.dataset.cockpitAccent = current.accent;
    applyBody(current);
    renderPanel();
    document.dispatchEvent(new CustomEvent('cockpit:appearance-changed',{detail:current}));
  }
  function update(patch) {
    // 其他窗口可能刚保存了轨道视图或配色，写入时只替换这次操作的字段。
    preferences = {...(saveFailed ? preferences : readPreferences()),...patch};
    try { localStorage.setItem(key,JSON.stringify(preferences)); saveFailed = false; }
    catch { saveFailed = true; }
    apply();
  }
  window.WorkspaceAppearance = {get current() { return effective(); }, update};
  function reloadPreferences() {
    preferences = readPreferences();
    saveFailed = false;
    apply();
  }
  window.addEventListener('storage',event => {
    if (event.storageArea === localStorage && (event.key === key || event.key === null)) reloadPreferences();
  });
  window.addEventListener('pageshow',event => { if (event.persisted && !saveFailed) reloadPreferences(); });
  reducedMotion.addEventListener('change',apply);
  apply();

  // 弹窗只在用户打开时挂载，业务页面的表单和任务继续使用原来的 DOM。
  document.addEventListener('cockpit:appearance',() => {
    if (!dialog) {
      dialog = document.createElement('dialog');
      dialog.id = 'appearanceDialog';
      dialog.className = 'appearance-dialog';
      dialog.setAttribute('aria-labelledby','appearanceTitle');
      dialog.innerHTML = `
        <div class="appearance-heading"><h2 id="appearanceTitle">外观与动效</h2><button type="button" class="icon-button" id="appearanceClose" aria-label="关闭外观设置">×</button></div>
        <fieldset><legend>界面主题</legend><div class="theme-options"><button type="button" data-theme="dark"><span class="theme-sample sample-dark"></span>深海黑</button><button type="button" data-theme="light"><span class="theme-sample sample-light"></span>雾光白</button></div></fieldset>
        <fieldset><legend>强调色</legend><div class="accent-options"><button type="button" data-accent="ocean"><span style="--swatch:#67ddd5"></span>海洋青</button><button type="button" data-accent="emerald"><span style="--swatch:#8be5b0"></span>翡翠绿</button><button type="button" data-accent="violet"><span style="--swatch:#baa6ff"></span>星云紫</button></div></fieldset>
        <label class="preference-row" for="materialToggle"><span><strong>流体玻璃材质</strong><small>控制总览数据卡的流动与鼠标响应</small></span><input id="materialToggle" type="checkbox" role="switch"></label>
        <label class="preference-row" for="motionToggle"><span><strong>动态效果</strong><small>关闭后保留静态玻璃与全部功能</small></span><input id="motionToggle" type="checkbox" role="switch"></label>
        <p class="appearance-note" id="motionNote"></p><button type="button" class="primary-action appearance-done" id="appearanceDone">完成设置</button>`;
      dialog.querySelectorAll('[data-theme]').forEach(button => button.onclick = () => update({theme:button.dataset.theme}));
      dialog.querySelectorAll('[data-accent]').forEach(button => button.onclick = () => update({accent:button.dataset.accent}));
      dialog.querySelector('#motionToggle').onchange = event => update({motion:event.target.checked});
      dialog.querySelector('#materialToggle').onchange = event => update({material:event.target.checked});
      dialog.querySelector('#appearanceClose').onclick = dialog.querySelector('#appearanceDone').onclick = () => dialog.close();
      dialog.addEventListener('click',event => {
        if (event.target !== dialog) return;
        const box = dialog.getBoundingClientRect();
        if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) dialog.close();
      });
      document.body.append(dialog);
    }
    renderPanel();
    if (!dialog.open) dialog.showModal();
  });
  const path = location.pathname.replace(/\/+$/, '') || '/';
  const entry = ({'/':'overview','/app':'overview','/cockpit.html':'overview','/products':'products','/workspace.html':'products','/sourcing':'sourcing','/sourcing.html':'sourcing','/sourcing/free':'sourcing','/free-sourcing.html':'sourcing','/sourcing/listing':'listings','/listing-workflow.html':'listings','/tasks':'tasks','/settings':'settings','/merchant.html':'settings','/listings':'listings','/listing':'listings','/temu/listings':'listings','/temu-listings.html':'listings','/platform-listings.html':'listings'})[path] || 'content';
  root.dataset.workspaceEntry = entry;
  try {
    const sessionKey = 'commerce-workspace-opened';
    if (!sessionStorage.getItem(sessionKey)) {
      sessionStorage.setItem(sessionKey, '1');
      root.dataset.workspaceFirstPage = 'true';
    }
  } catch {
    // 无法记录本次会话时，仍可通过总览按钮手动播放开场。
  }
  // The observer runs while HTML is parsed, before painting the initial navigation.
  // Waiting for the closing header also covers streamed/incremental document parsing.
  function markCurrent() {
    const header = document.querySelector('[data-workspace-shell="glass"]');
    if (!header?.querySelector('#workspaceShellSync')) return false;
    // 首屏脚本运行时 body 可能尚未解析，导航就位后补上动效属性。
    applyBody(effective());
    for (const link of header.querySelectorAll('[data-workspace-entry]')) {
      const current = link.dataset.workspaceEntry === entry;
      if (current) link.setAttribute('aria-current','page'); else link.removeAttribute('aria-current');
      const dot = link.querySelector('.ws-shell-active-dot'); if (dot) dot.hidden = !current;
    }
    return true;
  }
  if (!markCurrent()) {
    const observer = new MutationObserver(() => { if (markCurrent()) observer.disconnect(); });
    observer.observe(root,{childList:true,subtree:true});
    document.addEventListener('DOMContentLoaded',() => {markCurrent();observer.disconnect();},{once:true});
  }
})();
