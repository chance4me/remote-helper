import Handlebars from 'handlebars/runtime';
import { escapeHtml, richToSafeHtml, type ResumeData } from '../resume';
import { RESUME_CSS } from './template';
// RESUME_TEMPLATE precompiled (Cloudflare Workers cannot compile templates at run time). Regenerate with
// `pnpm --filter resume-helper-server render:precompile` after changing the template (resume-helper-shared/src/render/template.ts).
import spec from './template.compiled';

const hb = Handlebars.create();
hb.registerHelper('rich', (value: unknown) => new hb.SafeString(richToSafeHtml(String(value ?? ''))));
const compiled = hb.template(spec) as (context: unknown) => string;

export function contactLine(data: ResumeData): string {
  const c = data.resume.contact;
  return [c.phone, c.email, c.location].map((s) => s.trim()).filter(Boolean).join(' | ');
}

/** Full HTML document, ready for Chrome's printToPDF (Letter, margins from @page). */
export function renderResumeHtml(data: ResumeData): string {
  const body = compiled({ ...data, contactLine: contactLine(data) });
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>${escapeHtml(data.resume.contact.name || 'Resume')}</title>
<style>${RESUME_CSS}</style>
</head>
<body>
${body}
</body>
</html>`;
}
