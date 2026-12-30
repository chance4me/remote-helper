import Handlebars from 'handlebars/runtime';
import { escapeHtml, richToSafeHtml, type ResumeData } from '../resume';
import { DEFAULT_RESUME_FORMAT, toResumeFormat, type ResumeFormat } from '../resume-formats';
import { RESUME_CSS } from './template';
import { BLUE_CSS, BLUE_FONT_FACES } from './template-blue';
// The templates precompiled (Cloudflare Workers cannot compile templates at run time). Regenerate with
// `pnpm --filter resume-helper-server render:precompile` after changing a template (template.ts, template-blue.ts).
import classicSpec from './template.compiled';
import blueSpec from './template-blue.compiled';

const hb = Handlebars.create();
hb.registerHelper('rich', (value: unknown) => new hb.SafeString(richToSafeHtml(String(value ?? ''))));

type Render = (context: unknown) => string;
const FORMATS: Record<ResumeFormat, { render: Render; css: string }> = {
  classic: { render: hb.template(classicSpec) as Render, css: RESUME_CSS },
  blue: { render: hb.template(blueSpec) as Render, css: BLUE_FONT_FACES + BLUE_CSS }
};

/** "phone | email | location" (the classic format's contact line). */
export function contactLine(data: ResumeData): string {
  const c = data.resume.contact;
  return [c.phone, c.email, c.location].map((s) => s.trim()).filter(Boolean).join(' | ');
}

/** "location | phone | email" (the blue format: the headline has its own line above it). */
export function blueContactLine(data: ResumeData): string {
  const c = data.resume.contact;
  return [c.location, c.phone, c.email].map((s) => s.trim()).filter(Boolean).join(' | ');
}

/** Full HTML document, ready for Chrome's printToPDF (Letter, margins from @page), in the chosen format. */
export function renderResumeHtml(data: ResumeData, format: ResumeFormat = DEFAULT_RESUME_FORMAT): string {
  const f = FORMATS[toResumeFormat(format)];
  const body = f.render({ ...data, contactLine: contactLine(data), blueContactLine: blueContactLine(data) });
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>${escapeHtml(data.resume.contact.name || 'Resume')}</title>
<style>${f.css}</style>
</head>
<body>
${body}
</body>
</html>`;
}
