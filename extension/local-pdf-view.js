// Runs in a PDF reopened by local-pdf.js; the panel adds it (readLocalPdfSelection). It has to run in that document, because
// the viewer answers the window that asks. The two shapes of viewer are described at askPdfViewer in panel.js.
window.readPdfSelection = () => {
  const root = [document.body, ...document.body.children].map((e) => chrome.dom.openOrClosedShadowRoot(e)).find(Boolean);
  const viewer = root?.querySelector('iframe[type="application/pdf"]')?.contentWindow ?? document.querySelector('embed[type="application/pdf"]');
  if (!viewer) return Promise.resolve(false);
  return new Promise((resolve) => {
    const on = (e) => { if (typeof e.data?.selectedText === "string") { removeEventListener("message", on); resolve(e.data.selectedText); } };
    addEventListener("message", on);
    viewer.postMessage({ type: "getSelectedText" }, "*");
    setTimeout(() => { removeEventListener("message", on); resolve(false); }, 1000);
  });
};
