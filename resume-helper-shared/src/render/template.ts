/* Copied from resume-helper-extension-ref (template.html + styles.css).
   Only change: the experience heading is "Professional Experience". */

export const RESUME_CSS = `@page {
  size: Letter;
  margin: 0.5in 0.4in;
}
body {
  font-family: Arial, "Helvetica Neue", Helvetica, sans-serif;
  font-size: 10pt;
  color: #000;
  line-height: 1.2;
  margin: 0;
}
.header { text-align: center; margin-bottom: 12px; }
.header .name { font-size: 20pt; font-weight: 700; margin: 0 0 4px 0; line-height: 1.3; color: #3D6EC0; }
.header .title { font-size: 14pt; font-weight: 400; margin: 0 0 6px 0; line-height: 1.3; }
.header .contact { font-size: 10pt; margin: 0; line-height: 2.0; }
h2 { font-size: 12pt; font-weight: 700; text-align: center; margin: 14px 0 2px 0; padding: 0; line-height: 1.5; color: #3D6EC0; }
hr { border: none; border-top: 1px solid #000; margin: 0 0 8px 0; }
section { margin-bottom: 12px; }
.summary ul, .skills ul { margin: 0; padding-left: 22px; }
.summary li, .skills li { font-size: 10pt; margin-bottom: 6px; padding-left: 6px; line-height: 1.2; }
.job { margin-bottom: 14px; }
.job-header, .job-title-line, .edu-header { display: flex; justify-content: space-between; align-items: baseline; }
.job-header { margin-bottom: 2px; }
.job-left, .job-right { font-weight: 700; font-size: 10pt; line-height: 1.3; }
.job-right, .title-right, .edu-right { text-align: right; white-space: nowrap; padding-left: 12px; }
.job-title-line { margin-bottom: 6px; }
.title-left { font-weight: 700; font-style: italic; font-size: 10pt; line-height: 1.3; }
.title-right { font-weight: 400; font-style: italic; font-size: 10pt; line-height: 1.3; }
.job ul { margin: 4px 0 0 0; padding-left: 22px; }
.job li { font-size: 10pt; margin-bottom: 6px; padding-left: 6px; line-height: 1.2; }
.edu-item { margin-bottom: 12px; }
.edu-header { margin-bottom: 2px; }
.edu-left, .edu-right { font-weight: 700; font-size: 10pt; line-height: 1.5; }
.edu-degree { font-size: 10pt; margin: 0; line-height: 1.2; }
`;

export const RESUME_TEMPLATE = `<header class="header">
  <p class="name">{{resume.contact.name}}</p>
  {{#if resume.contact.title}}<p class="title">{{resume.contact.title}}</p>{{/if}}
  <p class="contact">{{contactLine}}</p>
</header>

<section class="summary">
  <h2>Professional Summary</h2>
  <hr>
  <ul>
    {{#each resume.professional_summary_bullets}}<li>{{rich this}}</li>
    {{/each}}
  </ul>
</section>

<section class="skills">
  <h2>Skills</h2>
  <hr>
  <ul>
    {{#each resume.skills}}<li><strong>{{@key}}:</strong> {{rich this}}</li>
    {{/each}}
  </ul>
</section>

<section class="experience">
  <h2>Professional Experience</h2>
  <hr>
  {{#each resume.experience}}
  <div class="job">
    <div class="job-header">
      <span class="job-left">{{company}}{{#if location}}, {{location}}{{/if}}</span>
      <span class="job-right">{{period}}</span>
    </div>
    <div class="job-title-line">
      <span class="title-left">{{title}}</span>
      <span class="title-right">{{remote_text}}</span>
    </div>
    <ul>
      {{#each bullets}}<li>{{rich this}}</li>
      {{/each}}
    </ul>
  </div>
  {{/each}}
</section>

{{#if resume.education.length}}
<section class="education">
  <h2>Education</h2>
  <hr>
  {{#each resume.education}}
  <div class="edu-item">
    <div class="edu-header">
      <span class="edu-left">{{institution}}</span>
      <span class="edu-right">{{period}}</span>
    </div>
    {{#if degree}}<p class="edu-degree">{{degree}}</p>{{/if}}
  </div>
  {{/each}}
</section>
{{/if}}
`;
