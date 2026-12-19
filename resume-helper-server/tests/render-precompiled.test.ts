import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Handlebars from 'handlebars';
import { describe, expect, it } from 'vitest';
import { cleanResume, richToSafeHtml, validateResume } from 'resume-helper-shared';
import { contactLine, renderResumeHtml } from 'resume-helper-shared/render';
import { RESUME_TEMPLATE } from '../../resume-helper-shared/src/render/template';
import { COMPILE_OPTIONS, precompiledSource } from '../scripts/precompile-template';
import { SAMPLE_RESUME } from './helpers';

const here = path.dirname(fileURLToPath(import.meta.url));

const data = (() => {
  const v = validateResume(SAMPLE_RESUME);
  if (!v.ok) throw new Error('fixture invalid');
  return cleanResume(v.data);
})();

/** The old way (Handlebars.compile at run time): the reference the precompiled template must match. */
function renderWithCompiler(d: typeof data): string {
  const hb = Handlebars.create();
  hb.registerHelper('rich', (value: unknown) => new hb.SafeString(richToSafeHtml(String(value ?? ''))));
  return hb.compile(RESUME_TEMPLATE, COMPILE_OPTIONS)({ ...d, contactLine: contactLine(d) });
}

describe('precompiled resume template (Cloudflare Workers)', () => {
  it('resume-helper-shared/src/render/template.compiled.ts is up to date with RESUME_TEMPLATE', () => {
    // CRLF-safe: Windows checkouts (core.autocrlf) may turn LF into CRLF
    const committed = readFileSync(path.join(here, '../../resume-helper-shared/src/render/template.compiled.ts'), 'utf8').replace(/\r\n/g, '\n');
    expect(committed, 'Run: pnpm --filter resume-helper-server render:precompile').toBe(precompiledSource());
  });

  it('renders exactly what Handlebars.compile rendered', () => {
    const edge = JSON.parse(JSON.stringify(data)) as typeof data;
    edge.resume.education = [];
    edge.resume.contact.title = '';
    edge.resume.professional_summary_bullets.push('**Bold** <script>x</script> & "q"');
    for (const d of [data, edge]) {
      expect(renderResumeHtml(d)).toContain(renderWithCompiler(d));
    }
  });
});
