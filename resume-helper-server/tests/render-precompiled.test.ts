import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Handlebars from 'handlebars';
import { describe, expect, it } from 'vitest';
import { cleanResume, richToSafeHtml, validateResume } from 'resume-helper-shared';
import { blueContactLine, contactLine, renderResumeHtml } from 'resume-helper-shared/render';
import { RESUME_TEMPLATE } from '../../resume-helper-shared/src/render/template';
import { BLUE_TEMPLATE } from '../../resume-helper-shared/src/render/template-blue';
import { COMPILE_OPTIONS, TEMPLATES, precompiledSource } from '../scripts/precompile-template';
import { SAMPLE_RESUME } from './helpers';

const here = path.dirname(fileURLToPath(import.meta.url));

const data = (() => {
  const v = validateResume(SAMPLE_RESUME);
  if (!v.ok) throw new Error('fixture invalid');
  return cleanResume(v.data);
})();

/** The old way (Handlebars.compile at run time): the reference the precompiled template must match. */
function renderWithCompiler(d: typeof data, template = RESUME_TEMPLATE): string {
  const hb = Handlebars.create();
  hb.registerHelper('rich', (value: unknown) => new hb.SafeString(richToSafeHtml(String(value ?? ''))));
  return hb.compile(template, COMPILE_OPTIONS)({ ...d, contactLine: contactLine(d), blueContactLine: blueContactLine(d) });
}

describe('precompiled resume template (Cloudflare Workers)', () => {
  it('the compiled templates (template.compiled.ts, template-blue.compiled.ts) are up to date', () => {
    for (const format of ['classic', 'blue'] as const) {
      // CRLF-safe: Windows checkouts (core.autocrlf) may turn LF into CRLF
      const committed = readFileSync(path.join(here, '../../resume-helper-shared/src/render', TEMPLATES[format].file), 'utf8').replace(/\r\n/g, '\n');
      expect(committed, `${format}: run pnpm --filter resume-helper-server render:precompile`).toBe(precompiledSource(format));
    }
  });

  it('renders exactly what Handlebars.compile rendered', () => {
    const edge = JSON.parse(JSON.stringify(data)) as typeof data;
    edge.resume.education = [];
    edge.resume.contact.title = '';
    edge.resume.professional_summary_bullets.push('**Bold** <script>x</script> & "q"');
    for (const d of [data, edge]) {
      expect(renderResumeHtml(d)).toContain(renderWithCompiler(d));
      expect(renderResumeHtml(d, 'blue')).toContain(renderWithCompiler(d, BLUE_TEMPLATE));
    }
  });
});
