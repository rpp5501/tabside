// Chrome's PDF viewer never tells an extension what is selected in a PDF opened from disk (a file: page has no origin to
// answer to). So such a PDF is reopened at an address of the extension itself, /local/<file name>?f=<file address>:
// background.js answers it with the file's bytes, and Chrome shows them in the same viewer.
// Everything else in the extension keeps seeing the file's own address, through asLocalPdf.
const base = () => `chrome-extension://${globalThis.chrome?.runtime?.id}/local/`;

/** A PDF at its own file: address. A local web page is left out: it can hold a PDF in a frame. */
export const isLocalPdf = (url) => /^file:[^?#]*\.pdf([?#]|$)/i.test(url ?? "");

export function localPdfUrl(fileUrl) {
  const [file, page] = fileUrl.split("#");
  let name = file.split("/").pop();
  try { name = decodeURIComponent(name); } catch { /* a stray % in the name */ }
  return `${base()}${encodeURIComponent(name)}?f=${encodeURIComponent(file)}${page ? `#${page}` : ""}`;
}

/** The file: address (with its #page) behind an address made by localPdfUrl, or null for any other address. */
export function localPdfFile(url) {
  if (!url?.startsWith(base())) return null;
  const { searchParams, hash } = new URL(url);
  const file = searchParams.get("f");
  return file?.startsWith("file:") ? file + hash : null;
}

/** A tab showing a reopened PDF, as if it still showed the file; any other tab unchanged. */
export function asLocalPdf(tab) {
  const url = localPdfFile(tab?.url || tab?.pendingUrl);
  return url ? { ...tab, url } : tab;
}
