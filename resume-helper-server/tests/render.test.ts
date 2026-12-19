import { inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { cleanResume, validateResume } from 'resume-helper-shared';
import { buildResumeDocx, countPdfPages, renderResumeHtml } from 'resume-helper-shared/render';
import { SAMPLE_RESUME } from './helpers';

const data = (() => {
  const v = validateResume(SAMPLE_RESUME);
  if (!v.ok) throw new Error('fixture invalid');
  return cleanResume(v.data);
})();

/** Read word/document.xml out of the DOCX zip (no extra library needed). */
function documentXml(zip: Buffer): string {
  let offset = 0;
  while (offset < zip.length - 30) {
    if (zip.readUInt32LE(offset) !== 0x04034b50) break;
    const method = zip.readUInt16LE(offset + 8);
    const compressed = zip.readUInt32LE(offset + 18);
    const nameLen = zip.readUInt16LE(offset + 26);
    const extraLen = zip.readUInt16LE(offset + 28);
    const name = zip.subarray(offset + 30, offset + 30 + nameLen).toString('utf8');
    const start = offset + 30 + nameLen + extraLen;
    const body = zip.subarray(start, start + compressed);
    if (name === 'word/document.xml') return (method === 8 ? inflateRawSync(body) : body).toString('utf8');
    offset = start + compressed;
  }
  throw new Error('document.xml not found');
}

describe('T11-01 HTML render', () => {
  it('uses the reference layout and escapes text', () => {
    const html = renderResumeHtml(data);
    expect(html).toContain('<style>@page');
    expect(html).toContain('<h2>Professional Summary</h2>');
    expect(html).toContain('<h2>Professional Experience</h2>');
    expect(html).toContain('<span class="job-right">Jun 2023 - Aug 2026</span>');
    expect(html).toContain('<strong>PPBE</strong>');
    expect(html).toContain('Program Management &amp; Planning');
    const evil = structuredClone(data);
    evil.resume.contact.name = '<img src=x onerror=alert(1)>';
    expect(renderResumeHtml(evil)).not.toContain('<img');
  });
});

describe('T11-05 DOCX', () => {
  it('is a Word file with all sections, bullets and bold', async () => {
    const bytes = await buildResumeDocx(data);
    expect(bytes).toBeInstanceOf(Uint8Array); // works in the browser too (no Node Buffer)
    const buf = Buffer.from(bytes);
    expect(buf.subarray(0, 2).toString()).toBe('PK');
    const xml = documentXml(buf);
    for (const text of ['Jane Example', 'Professional Summary', 'Skills', 'Professional Experience', 'Education', 'Northwind Analytics, San Diego, CA', 'Jun 2023 - Aug 2026']) {
      expect(xml).toContain(text);
    }
    expect(xml).toContain('<w:b/>'); // bold runs exist
    expect(xml).toContain('w:numId'); // bullets
    expect(xml).toContain('w:tab'); // right-aligned dates
  });
});

describe('page count of a printed PDF', () => {
  const pdf = (count: number) =>
    new TextEncoder().encode(`%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count ${count} >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n`);
  it('reads /Count of the page tree', () => {
    expect(countPdfPages(pdf(1))).toBe(1);
    expect(countPdfPages(pdf(3))).toBe(3);
  });
});
