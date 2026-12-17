(() => {
  let active, timer, defaultNode;

  function dismiss() {
    if (!active) return;
    clearTimeout(timer);
    const {node, modal, onClose, anchor} = active;
    active = null;
    if (modal) modal.removeEventListener('close', onClose);
    if (node.matches(':popover-open')) node.hidePopover();
    node.hidden = true;
    if (anchor) anchor.replaceWith(node);
  }

  function show(message, error = false, node) {
    if (!node) {
      if (!defaultNode) {
        defaultNode = document.createElement('div');
        defaultNode.id = 'workspaceToast';
        defaultNode.hidden = true;
        document.body.append(defaultNode);
      }
      node = defaultNode;
    }
    node.classList.toggle('error', error);
    if (!message) {
      if (active?.node === node) dismiss();
      node.hidden = true;
      node.replaceChildren();
      return;
    }
    const modal = document.activeElement?.closest('dialog:modal') || Array.from(document.querySelectorAll('dialog:modal')).at(-1);
    if (active?.node !== node || active?.modal !== modal) dismiss();
    clearTimeout(timer);
    if (!active) {
      let anchor;
      // 原生模态框以外的控件不可操作，提示随当前弹窗挂载，关闭后放回原位。
      if (modal && !modal.contains(node)) {
        anchor = document.createComment('提示原位');
        node.replaceWith(anchor);
        modal.append(node);
      }
      const onClose = () => dismiss();
      active = {node, modal, onClose, anchor};
      if (modal) modal.addEventListener('close', onClose);
    }
    node.dataset.workspaceNotice = error ? 'error' : 'info';
    node.setAttribute('role', error ? 'alert' : 'status');
    node.setAttribute('aria-live', error ? 'assertive' : 'polite');
    node.setAttribute('aria-atomic', 'true');
    node.popover = 'manual';
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'workspace-notice-close';
    close.setAttribute('aria-label', '关闭提示');
    close.onclick = dismiss;
    node.hidden = false;
    node.replaceChildren(document.createTextNode(message), close);
    if (!node.matches(':popover-open')) node.showPopover();
    timer = setTimeout(dismiss, 5000);
  }

  // 同一轮后台连接故障只提示一次，成功读取后允许下一轮故障重新提示。
  function pollingErrors(report) {
    let previous;
    return message => {
      if (message && message !== previous) report(message,true);
      previous = message;
    };
  }

  window.WorkspaceNotice = {show, pollingErrors};
})();
