/* Shows a file Autofill page attached to a form (resume / cover letter PDF), exactly as it was uploaded. */
(async () => {
  const token = location.hash.slice(1);
  const name = document.getElementById('name')!;
  try {
    const res = (await chrome.runtime.sendMessage({ type: 'af-preview-data', token })) as
      | { ok: true; file: { fileName: string; base64: string; mime: string } }
      | { ok: false; message?: string }
      | undefined;
    if (!res || !res.ok) throw new Error((res as { message?: string } | undefined)?.message || 'File not found.');
    const { fileName, base64, mime } = res.file;
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
    document.title = fileName;
    name.textContent = fileName;
    const dl = document.getElementById('dl') as HTMLAnchorElement;
    dl.href = url;
    dl.download = fileName;
    dl.hidden = false;
    const frame = document.createElement('iframe');
    frame.src = url;
    document.body.appendChild(frame);
  } catch (e) {
    name.textContent = 'Could not show the file';
    const p = document.createElement('p');
    p.className = 'err';
    p.textContent = e instanceof Error ? e.message : String(e);
    document.body.appendChild(p);
  }
})();
