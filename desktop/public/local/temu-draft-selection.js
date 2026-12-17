(() => {
  const fields = ['erpKey', 'storeKey', 'templateKey', 'executionMode', 'productCode', 'title', 'englishTitle'];
  const storageKey = draftId => 'single-listing:' + draftId;

  function read(draftId) {
    try { return JSON.parse(localStorage.getItem(storageKey(draftId))) || null; }
    catch { return null; }
  }
  function withBinding(selection, store) {
    const mother = store?.templates.find(item => item.key === selection.templateKey);
    return {...selection, storeName:store?.expectedStore, site:store?.expectedSite, motherId:mother?.draftId};
  }
  function save(draftId, selection, store) {
    localStorage.setItem(storageKey(draftId), JSON.stringify(withBinding(selection, store)));
  }
  function executionFor(selection, executions = [], store) {
    if (!selection) return executions.length === 1 ? executions[0] : null;
    const expected = store ? withBinding(selection, store) : selection;
    const matches = executions.filter(({selection:item}) => fields.every(field =>
      String(item[field] ?? '').trim() === String(expected[field] ?? '').trim())
      && ['storeName','site','motherId'].every(field => !expected[field] || !item[field] || expected[field] === item[field]));
    return matches.length === 1 ? matches[0] : null;
  }
  function restore(draftId, config, executions) {
    const saved = read(draftId);
    const execution = executionFor(saved, executions);
    const selection = {...execution?.selection, ...saved};
    const erp = config.erpConnections.find(item => item.key === selection.erpKey && (!item.provider || item.provider === 'dianxiaomi'));
    const store = config.stores.find(item => item.key === selection.storeKey && item.erpKey === erp?.key && item.platform === 'temu');
    const mother = store?.templates.find(item => item.key === selection.templateKey);
    let issue = '';
    if (selection.erpKey && !erp) {
      issue = '上次选择的 ERP 连接已不可用，请重新选择 ERP、店铺和母稿。';
      selection.erpKey = selection.storeKey = selection.templateKey = '';
    } else if (selection.storeKey && (!store || (selection.storeName && selection.storeName !== store.expectedStore) || (selection.site && selection.site !== store.expectedSite))) {
      issue = '上次选择的店铺绑定已变化，请重新选择店铺和母稿。';
      selection.storeKey = selection.templateKey = '';
    } else if (selection.templateKey && (!mother || (selection.motherId && selection.motherId !== mother.draftId))) {
      issue = '上次选择的母稿已移除或更换，请重新选择母稿。';
      selection.templateKey = '';
    }
    return {selection, execution, issue};
  }
  window.TemuDraftSelection = {save, restore, executionFor};
})();
