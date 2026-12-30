/**
 * Resume formats (resume-helper-shared/src/resume-formats.ts): the same resume JSON in the "classic" and the "blue"
 * look. Blue (from a sample PDF): name, then the headline (bold, a bit bigger), then "location | phone | email";
 * Montserrat / Roboto embedded; skill names bold; a job's title, company line and first bullet kept on one page.
 */
import { inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { cleanResume, RESUME_FORMATS, toResumeFormat, validateResume } from 'resume-helper-shared';
import { blueContactLine, buildResumeDocx, renderResumeHtml } from 'resume-helper-shared/render';
import { SAMPLE_RESUME } from './helpers';

const data = (() => {
  const v = validateResume(SAMPLE_RESUME);
  if (!v.ok) throw new Error('fixture invalid');
  return cleanResume(v.data);
})();

function documentXml(zip: Buffer): string {
  let offset = 0;
  while (offset < zip.length - 30 && zip.readUInt32LE(offset) === 0x04034b50) {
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

const c = data.resume.contact;
const bodyOf = (html: string) => html.slice(html.indexOf('<body>'));

describe('resume formats', () => {
  it('formats: classic is the default, unknown values fall back to it', () => {
    expect(RESUME_FORMATS).toEqual(['classic', 'blue']);
    expect(toResumeFormat('blue')).toBe('blue');
    expect(toResumeFormat('nope')).toBe('classic');
    expect(toResumeFormat(undefined)).toBe('classic');
    expect(renderResumeHtml(data)).toBe(renderResumeHtml(data, 'classic'));
  });

  it('blue: name, then the headline, then location | phone | email', () => {
    const body = bodyOf(renderResumeHtml(data, 'blue'));
    expect(blueContactLine(data)).toBe([c.location, c.phone, c.email].filter(Boolean).join(' | '));
    const name = body.indexOf(`class="name">${c.name}`);
    const headline = body.indexOf('class="headline">');
    const contact = body.indexOf('class="contact">');
    expect(name).toBeGreaterThan(-1);
    expect(headline).toBeGreaterThan(name);
    expect(contact).toBeGreaterThan(headline);
    // the headline is not repeated in the contact line
    expect(body.slice(contact, body.indexOf('</p>', contact))).not.toContain('Senior Program Analyst');
  });

  it('blue: embedded fonts, colors, bold text and skill names, sections', () => {
    const html = renderResumeHtml(data, 'blue');
    expect(html).toContain("font-family: 'RH Montserrat'");
    expect(html).toMatch(/src: url\(data:font\/woff2;base64,[A-Za-z0-9+/]{1000}/);
    expect(html).toContain('#1F4E79');
    expect(html).toContain('#4468B1');
    const body = bodyOf(html);
    expect(body).toContain('<strong>PPBE</strong>');
    expect(body).toContain('<li><strong>Analytics &amp; Tools:</strong>');
    expect(body).toMatch(/<h2>Skills<\/h2>[\s\S]*<h2>Experience<\/h2>[\s\S]*<h2>Education<\/h2>/);
    expect(body).not.toContain('Professional Summary'); // the summary has no heading in this format
  });

  it('blue: each job keeps its title, company line and first bullet together; every bullet once', () => {
    const body = bodyOf(renderResumeHtml(data, 'blue'));
    const job = data.resume.experience[0]!;
    const keep = body.slice(body.indexOf('<div class="keep">'), body.indexOf('</div>\n  <ul>'));
    expect(keep).toContain(job.title);
    expect(keep).toContain(`${job.company}, ${job.location} ${job.remote_text}`);
    expect(keep).toContain('Consolidated data from 22 awards');
    for (const b of job.bullets) expect(body.split(b.slice(0, 30)).length - 1).toBe(1);
  });

  it('blue: education shows the degree first; without a degree, the school', () => {
    const body = bodyOf(renderResumeHtml(data, 'blue'));
    const e = data.resume.education[0]!;
    expect(body.indexOf(`<span class="l">${e.degree}</span>`)).toBeLessThan(body.indexOf(`<p>${e.institution}</p>`));
    const noDegree = JSON.parse(JSON.stringify(data)) as typeof data;
    noDegree.resume.education[0]!.degree = '';
    expect(bodyOf(renderResumeHtml(noDegree, 'blue'))).toContain(`<span class="l">${e.institution}</span>`);
    const noEdu = JSON.parse(JSON.stringify(data)) as typeof data;
    noEdu.resume.education = [];
    expect(bodyOf(renderResumeHtml(noEdu, 'blue'))).not.toContain('Education');
  });

  it('blue DOCX: Montserrat / Roboto, the same order and colors', async () => {
    const xml = documentXml(Buffer.from(await buildResumeDocx(data, 'blue')));
    expect(xml).toContain('Montserrat');
    expect(xml).toContain('Roboto');
    expect(xml).toContain('1F4E79');
    const at = (t: string) => xml.indexOf(t);
    expect(at(c.name)).toBeLessThan(at('Senior Program Analyst |'));
    expect(at('Senior Program Analyst |')).toBeLessThan(at(blueContactLine(data)));
    expect(at('SKILLS')).toBeLessThan(at('EXPERIENCE'));
    expect(at('EXPERIENCE')).toBeLessThan(at('EDUCATION'));
    const classic = documentXml(Buffer.from(await buildResumeDocx(data)));
    expect(classic).toContain('Arial');
    expect(classic).not.toContain('Montserrat');
  });
});
