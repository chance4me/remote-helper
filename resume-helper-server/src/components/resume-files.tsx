'use client';

import { useState } from 'react';
import type { ResumeData } from 'resume-helper-shared';
import { api } from '@/lib/api';

/* Only the resume JSON is stored on the server. The PDF and the DOCX are made here, in the browser:
   - PDF: the Resume Helper extension prints it with Chrome (the same PDF as in the extension) and opens it in its
     preview tab. The extension marks this page <html data-rh-extension="1"> and answers window messages
     (resume-helper-extension/src/common/dashboard-bridge.ts).
   - DOCX: built with the docx library and downloaded.
   The render code is loaded only when a button is clicked, so pages stay small. */

interface ResumeResponse {
  resume: { id: string; json: ResumeData; ready: boolean };
  fileBase: string;
}

async function loadResume(resumeId: string) {
  const [r, render] = await Promise.all([api<ResumeResponse>(`/resumes/${resumeId}`), import('resume-helper-shared/render')]);
  return { ...r, render };
}

const NO_EXTENSION =
  'The PDF is made by the Resume Helper extension (the same PDF as in its side panel). Open this dashboard in the Chrome ' +
  'where the extension is installed, check that its Settings use this server address, log in there, and reload this page.';

/** Asks the extension to print the resume and open its PDF preview tab. */
export function openResumePdf(resumeId: string, timeoutMs = 120_000): Promise<void> {
  if (document.documentElement.dataset.rhExtension !== '1') return Promise.reject(new Error(NO_EXTENSION));
  const reqId = crypto.randomUUID();
  return new Promise<void>((resolve, reject) => {
    const done = (fn: () => void) => {
      clearTimeout(timer);
      window.removeEventListener('message', onMessage);
      fn();
    };
    const onMessage = (e: MessageEvent) => {
      const d = e.data as { source?: string; reqId?: string; ok?: boolean; message?: string } | null;
      if (e.source !== window || d?.source !== 'rh-extension' || d.reqId !== reqId) return;
      done(() => (d.ok ? resolve() : reject(new Error(d.message || 'The extension could not make the PDF.'))));
    };
    const timer = setTimeout(() => done(() => reject(new Error('The extension did not answer. Reload the extension and this page, then try again.'))), timeoutMs);
    window.addEventListener('message', onMessage);
    window.postMessage({ source: 'rh-dashboard', type: 'resume-pdf', reqId, resumeId }, location.origin);
  });
}

/** The resume format chosen in the extension's side panel (no extension / no answer: the default format). */
function extensionResumeFormat(timeoutMs = 1500): Promise<string | undefined> {
  if (document.documentElement.dataset.rhExtension !== '1') return Promise.resolve(undefined);
  const reqId = crypto.randomUUID();
  return new Promise((resolve) => {
    const finish = (format?: string) => {
      clearTimeout(timer);
      window.removeEventListener('message', onMessage);
      resolve(format);
    };
    const onMessage = (e: MessageEvent) => {
      const d = e.data as { source?: string; reqId?: string; format?: string } | null;
      if (e.source === window && d?.source === 'rh-extension' && d.reqId === reqId) finish(d.format);
    };
    const timer = setTimeout(() => finish(undefined), timeoutMs);
    window.addEventListener('message', onMessage);
    window.postMessage({ source: 'rh-dashboard', type: 'resume-format', reqId }, location.origin);
  });
}

/** Builds the DOCX from the resume JSON (in the extension's resume format) and downloads it. */
export async function downloadResumeDocx(resumeId: string): Promise<void> {
  const [{ resume, fileBase, render }, format] = await Promise.all([loadResume(resumeId), extensionResumeFormat()]);
  const bytes = await render.buildResumeDocx(resume.json, render.toResumeFormat(format));
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: render.DOCX_MIME }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `${fileBase}.docx`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** "PDF · DOCX" for a finished resume (`resumeId` null: not ready, both greyed out). */
export function ResumeLinks({ resumeId }: { resumeId?: string | null }) {
  const [busy, setBusy] = useState<'pdf' | 'docx' | null>(null);

  async function run(kind: 'pdf' | 'docx') {
    if (!resumeId || busy) return;
    setBusy(kind);
    try {
      await (kind === 'pdf' ? openResumePdf(resumeId) : downloadResumeDocx(resumeId));
    } catch (e) {
      alert(kind === 'pdf' ? (e as Error).message : `Could not make the DOCX: ${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  }

  if (!resumeId) {
    return (
      <span style={{ whiteSpace: 'nowrap' }}>
        <span className="muted">PDF</span> · <span className="muted">DOCX</span>
      </span>
    );
  }
  const link = (kind: 'pdf' | 'docx', label: string, title: string) => (
    <a
      href="#"
      title={title}
      aria-busy={busy === kind}
      onClick={(e) => {
        e.preventDefault();
        void run(kind);
      }}
    >
      {busy === kind ? '…' : label}
    </a>
  );
  return (
    <span style={{ whiteSpace: 'nowrap' }}>
      {link('pdf', 'PDF', 'Opens the PDF in a new tab (made by the Resume Helper extension)')}
      {' · '}
      {link('docx', 'DOCX', 'Download the Word file')}
    </span>
  );
}
