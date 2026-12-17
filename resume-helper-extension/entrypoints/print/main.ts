/* Loads the resume HTML (built by the server) and tells the background it is ready to print. */
(async () => {
  const id = new URLSearchParams(location.search).get('id') ?? '';
  try {
    const key = `print:${id}`;
    const html = (await chrome.storage.session.get(key))[key] as string | undefined;
    if (!html) throw new Error('Missing resume HTML.');
    const parsed = new DOMParser().parseFromString(html, 'text/html');
    document.title = parsed.title || 'Resume';
    document.head.innerHTML = parsed.head.innerHTML;
    document.body.innerHTML = parsed.body.innerHTML;
    if (document.fonts?.ready) await document.fonts.ready;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    await chrome.runtime.sendMessage({ type: 'print-ready', id, ok: true });
  } catch (err) {
    await chrome.runtime.sendMessage({ type: 'print-ready', id, ok: false, error: (err as Error)?.message ?? String(err) });
  }
})();
