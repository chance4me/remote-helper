/* Resume files made from the resume JSON: the HTML (printed to PDF by Chrome) and the DOCX.
   Nothing is stored on the server: the dashboard and the extension make them in the browser when asked.

   A separate entry ("resume-helper-shared/render") so the content scripts, which import the main entry,
   never bundle the docx / handlebars libraries. */
export { blueContactLine, contactLine, renderResumeHtml } from './html';
export { buildResumeDocx } from './docx';
export { countPdfPages } from './pdf';
export { toResumeFormat } from '../resume-formats';

export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
