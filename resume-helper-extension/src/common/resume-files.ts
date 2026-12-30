/*
 * Only the resume JSON is stored on the server. The extension makes the files itself:
 * - PDF: the resume HTML is printed by Chrome (Page.printToPDF, src/runner/pdf.ts);
 * - DOCX: built with the docx library from the JSON.
 */
import type { ResumeData } from 'resume-helper-shared';
import { apiCall } from './api';
import { getSettings } from './settings';

export interface ServerResume {
  resume: { id: string; json: ResumeData; ready: boolean; pageCount: number | null };
  /** "First_Last_Resume" (no extension). */
  fileBase: string;
}

export function fetchResume(resumeId: string): Promise<ServerResume> {
  return apiCall<ServerResume>(`/resumes/${encodeURIComponent(resumeId)}`);
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function base64ToBytes(base64: string): Uint8Array {
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}

/** Panel (an extension page): build the DOCX here and download it. */
export async function downloadResumeDocx(resumeId: string): Promise<void> {
  const [{ resume, fileBase }, render, settings] = await Promise.all([fetchResume(resumeId), import('resume-helper-shared/render'), getSettings()]);
  const bytes = await render.buildResumeDocx(resume.json, settings.resumeFormat);
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: render.DOCX_MIME }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `${fileBase}.docx`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
