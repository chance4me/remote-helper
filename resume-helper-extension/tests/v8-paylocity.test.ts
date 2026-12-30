// @vitest-environment happy-dom
/**
 * V8-21 / V8-22 — Paylocity (recruiting.paylocity.com), 2026-12-30.
 *
 * V8-21 Three jobs in one run (Angel "Senior iOS Engineer", Itential "AI GTM Systems Engineer",
 *   Gifthealth "Senior Software Engineer") all ended with "The page lists the company's open jobs and
 *   '<title>' is not among them (closed, or on another page of the list): open it yourself, then press
 *   'Again'." The page was ONE job's own details page (…/Recruiting/Jobs/Details/4745683): it carries an
 *   "All Jobs" link and an Apply button at the top and at the bottom, which was enough to read it as a list
 *   of jobs whose own title was missing.
 *
 * V8-22 The application form (…/Recruiting/Jobs/Apply/4761335) opens with "Apply with resume — upload your
 *   resume and we'll automatically fill out your application", and only then the name/e-mail/phone boxes.
 *   The resume has to go in FIRST, so the site fills the rest itself.
 */
import { describe, expect, it } from 'vitest';
import { classifyPage, scanJobList } from '../src/autofill/page-kind';
import { resumeFirstBox } from '../src/autofill/rules';

const at = (href: string) => (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL(href);

/** Paylocity's job details page: one job, an "All Jobs" link, Apply at the top and at the bottom. */
function detailsPage(title: string) {
  document.title = `${title} | Angel`;
  document.body.innerHTML = `<div>
    <header><a href="/Recruiting/Jobs/All/f0a6c0e4-1111-2222-3333-44445555aaaa">All Jobs</a></header>
    <main>
      <h1>${title}</h1>
      <p>Angel &middot; Remote, United States &middot; Full time</p>
      <a class="btn" href="/Recruiting/Jobs/Apply/4745683">Apply</a>
      <h2>Job Description</h2>
      <p>Angel Studios is looking for a Senior iOS Engineer to build the apps that millions of people use to
      watch stories that amplify light. You will own features end to end, from the first sketch to the release
      notes, and work with designers and product managers who care about the craft.</p>
      <h2>Requirements</h2>
      <p>Five years of Swift, a shipped app you are proud of, and a habit of writing tests.</p>
      <a class="btn" href="/Recruiting/Jobs/Apply/4745683">Apply</a>
    </main>
  </div>`;
}

/** The company's list of open jobs on the same site. */
function listPage() {
  document.title = 'Careers | Angel';
  document.body.innerHTML = `<div>
    <h1>Open positions</h1>
    <ul>
      <li><a href="/Recruiting/Jobs/Details/4745683">Senior iOS Engineer</a> <a href="/Recruiting/Jobs/Apply/4745683">Apply</a></li>
      <li><a href="/Recruiting/Jobs/Details/4745684">Staff Android Engineer</a> <a href="/Recruiting/Jobs/Apply/4745684">Apply</a></li>
      <li><a href="/Recruiting/Jobs/Details/4745685">Product Designer</a> <a href="/Recruiting/Jobs/Apply/4745685">Apply</a></li>
    </ul>
    <p>We are a studio of storytellers and engineers, and these are the roles we are hiring for right now.</p>
  </div>`;
}

describe('V8-21 one job\u2019s own page is not a list of jobs', () => {
  it('reads the Paylocity details page as a job page, not a list with the job missing', () => {
    at('https://recruiting.paylocity.com/Recruiting/Jobs/Details/4745683');
    detailsPage('Senior iOS Engineer');
    const info = classifyPage(document, { title: document.title });
    expect(info.kind).toBe('job');
    expect(info.listMiss).toBeUndefined();
  });

  it('scanJobList gives nothing back for a single job\u2019s address', () => {
    at('https://recruiting.paylocity.com/Recruiting/Jobs/Details/4745683');
    detailsPage('AI GTM Systems Engineer');
    expect(scanJobList(document, document.title)).toBeNull();
  });

  it('still finds the job on a real list of jobs', () => {
    at('https://recruiting.paylocity.com/Recruiting/Jobs/All/f0a6c0e4-1111-2222-3333-44445555aaaa');
    listPage();
    const list = scanJobList(document, 'Senior iOS Engineer');
    expect(list?.hit?.label).toBe('Senior iOS Engineer');
    expect(list?.entries).toBeGreaterThanOrEqual(2);
  });

  it('still says a real list does not hold the job', () => {
    at('https://recruiting.paylocity.com/Recruiting/Jobs/All/f0a6c0e4-1111-2222-3333-44445555aaaa');
    listPage();
    const list = scanJobList(document, 'Principal Data Engineer');
    expect(list).not.toBeNull();
    expect(list?.hit).toBeNull();
    expect(list?.entries).toBeGreaterThanOrEqual(2);
  });
});

describe('V8-22 the resume goes in before the questions', () => {
  it('knows the box that fills the application from the resume', () => {
    expect(
      resumeFirstBox({
        kind: 'file',
        label: 'Apply with resume',
        hint: "Upload your resume and we'll automatically fill out your application.",
        section: 'Apply',
      }),
    ).toBe(true);
  });

  it('leaves an ordinary resume box to the usual order', () => {
    expect(resumeFirstBox({ kind: 'file', label: 'Resume', hint: 'PDF, DOC, DOCX up to 5 MB', section: 'Attachments' })).toBe(false);
  });

  it('is not a photo box and not a cover letter box', () => {
    expect(resumeFirstBox({ kind: 'file', label: 'Profile photo', hint: 'Upload your resume and we will fill out your application', section: '' })).toBe(false);
    expect(resumeFirstBox({ kind: 'file', label: 'Cover letter', hint: "Upload your resume and we'll automatically fill out your application", section: '' })).toBe(false);
    expect(resumeFirstBox({ kind: 'text', label: 'Apply with resume', hint: "Upload your resume and we'll automatically fill out your application", section: '' })).toBe(false);
  });
});
