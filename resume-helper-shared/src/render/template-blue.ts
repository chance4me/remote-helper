/* The "blue" resume format, measured from a sample PDF (Letter):
   - name: Montserrat Bold 22pt #1F4E79; under it the headline (contact.title) in Roboto Bold 12pt; then
     "location | phone | email";
   - body: Roboto 10pt #555555, 13.45pt lines, summary and bullets justified;
   - headings: Montserrat Bold 11pt #1F4E79, uppercase, 0.5pt rule under them;
   - bullets: ● #4468B1 at 18pt, text at 36pt;
   - job: **title** + dates on the right, "Company, City, ST (remote)" below; 8pt between jobs;
   - education: **degree** + years, school below.
   A job's title, company line and first bullet stay on one page (.keep). The fonts are embedded (fonts.ts).
   After changing BLUE_TEMPLATE: pnpm --filter resume-helper-server render:precompile */
import { MONTSERRAT_700, ROBOTO_400, ROBOTO_400_EXT, ROBOTO_700, ROBOTO_700_EXT, ROBOTO_SYMBOLS } from './fonts';

const woff2 = (b64: string) => `url(data:font/woff2;base64,${b64}) format('woff2')`;
const LATIN_EXT = 'U+0100-024F, U+0259, U+1E00-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF';

export const BLUE_FONT_FACES = `@font-face { font-family: 'RH Montserrat'; font-weight: 700; src: ${woff2(MONTSERRAT_700)}; }
@font-face { font-family: 'RH Roboto'; font-weight: 400; src: ${woff2(ROBOTO_400)}; }
@font-face { font-family: 'RH Roboto'; font-weight: 400; src: ${woff2(ROBOTO_400_EXT)}; unicode-range: ${LATIN_EXT}; }
@font-face { font-family: 'RH Roboto'; font-weight: 700; src: ${woff2(ROBOTO_700)}; }
@font-face { font-family: 'RH Roboto'; font-weight: 700; src: ${woff2(ROBOTO_700_EXT)}; unicode-range: ${LATIN_EXT}; }
@font-face { font-family: 'RH Roboto Symbols'; font-weight: 400; src: ${woff2(ROBOTO_SYMBOLS)}; }
`;

export const BLUE_CSS = `@page { size: Letter; margin: 41pt 42pt 42pt 42pt; }
* { box-sizing: border-box; }
body { margin: 0; font-family: 'RH Roboto', Arial, sans-serif; font-size: 10pt; line-height: 13.45pt; color: #555555; }
p { margin: 0; }
strong { font-weight: 700; }
.name { font-family: 'RH Montserrat', Arial, sans-serif; font-weight: 700; font-size: 22pt; line-height: 26.8pt; color: #1F4E79; margin-top: 1pt; }
.headline { font-weight: 700; font-size: 12pt; line-height: 15.5pt; margin-top: 2pt; text-wrap: balance; }
.contact { margin-top: 2pt; }
.summary { margin-top: 10.05pt; }
.summary p { text-align: justify; }
h2 { font-family: 'RH Montserrat', Arial, sans-serif; font-weight: 700; font-size: 11pt; line-height: 13.41pt; color: #1F4E79; text-transform: uppercase;
     margin: 0.84pt 0 5.9pt; padding-bottom: 0.9pt; border-bottom: 0.5pt solid #1F4E79; break-after: avoid; }
ul { list-style: none; margin: 0; padding: 0; }
li { position: relative; padding-left: 36pt; text-align: justify; break-inside: avoid; }
li::before { content: '\\25CF'; position: absolute; left: 18pt; top: 0; color: #4468B1; font-family: 'RH Roboto Symbols', 'Segoe UI Symbol', sans-serif; font-weight: 400; }
.row { display: flex; justify-content: space-between; align-items: baseline; }
.row .l { font-weight: 700; }
.row .r { white-space: nowrap; padding-left: 12pt; }
.job { margin-bottom: 8pt; }
.keep { break-inside: avoid; }
`;

export const BLUE_TEMPLATE = `<p class="name">{{resume.contact.name}}</p>
{{#if resume.contact.title}}<p class="headline">{{resume.contact.title}}</p>{{/if}}
{{#if blueContactLine}}<p class="contact">{{blueContactLine}}</p>{{/if}}

<div class="summary">
  {{#each resume.professional_summary_bullets}}<p>{{rich this}}</p>
  {{/each}}
</div>

<h2>Skills</h2>
<ul>
  {{#each resume.skills}}<li><strong>{{@key}}:</strong> {{rich this}}</li>
  {{/each}}
</ul>

<h2>Experience</h2>
{{#each resume.experience}}
<div class="job">
  <div class="keep">
    <div class="row"><span class="l">{{title}}</span><span class="r">{{period}}</span></div>
    <p>{{company}}{{#if location}}, {{location}}{{/if}}{{#if remote_text}} {{remote_text}}{{/if}}</p>
    <ul>{{#each bullets}}{{#if @first}}<li>{{rich this}}</li>{{/if}}{{/each}}</ul>
  </div>
  <ul>
    {{#each bullets}}{{#unless @first}}<li>{{rich this}}</li>
    {{/unless}}{{/each}}
  </ul>
</div>
{{/each}}

{{#if resume.education.length}}
<div class="keep">
  <h2>Education</h2>
  {{#each resume.education}}
  <div class="edu">
    {{#if degree}}
    <div class="row"><span class="l">{{degree}}</span><span class="r">{{period}}</span></div>
    <p>{{institution}}</p>
    {{else}}
    <div class="row"><span class="l">{{institution}}</span><span class="r">{{period}}</span></div>
    {{/if}}
  </div>
  {{/each}}
</div>
{{/if}}
`;
