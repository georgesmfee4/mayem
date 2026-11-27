// Au clic sur l'icône, et seulement alors, l'assistant est posé sur la page ouverte (permission activeTab) : aucune
// page n'est lue, rien ne s'installe tout seul. L'assistant ne parle qu'à l'adresse Mayem.
chrome.action.onClicked.addListener((onglet) => {
  if (!onglet.id || !/^https?:/.test(onglet.url || '')) return;
  chrome.scripting.executeScript({ target: { tabId: onglet.id }, files: ['assistant.js'] });
});
