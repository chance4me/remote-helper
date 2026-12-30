// @vitest-environment happy-dom
/**
 * V8-36 — "resume field is empty so the resume didn't uploaded" (SmartRecruiters' one-click form, Achieve,
 * 2026-12-30). The Resume box stayed empty and both report rows said only "Upload did not work: attach it by hand."
 *
 * The attach step looked for `input[type="file"]` with a plain `document.querySelectorAll`, while the READER reads
 * the page deeply, so an upload box inside an open shadow root was found by the reader and then never filled — the
 * step gave up without touching the page and without saying why. It also had no answer at all for a box that keeps
 * no file field of its own (the site makes one when its "Choose a file" link is clicked, which would open the
 * computer's file picker), and it could still put the resume into a box that takes pictures only.
 *
 * Now: file fields are looked for deeply, a box whose own `accept` list has no place for the file is never used,
 * the file is DROPPED on the upload box when no field takes it, and what went wrong is said in plain words.
 */
import { describe, expect, it } from 'vitest';
import { acceptsFile, attachAnywhere, dropZone } from '../src/autofill/filler';

const pdf = () => new File(['%PDF-1.4 resume'], 'Brian Carl Rogers Resume.pdf', { type: 'application/pdf' });

/** SmartRecruiters' resume box: "Choose a file or drop it here / 10MB size limit". */
function srBox(inner: string) {
  document.body.innerHTML = `<main>
    <h2>Resume *</h2>
    <div class="file-upload-dropzone">${inner}<span>10MB size limit</span></div>
  </main>`;
  return document.querySelector('.file-upload-dropzone') as HTMLElement;
}

describe('V8-36 the resume reaches the upload box', () => {
  it('fills a file field inside an open shadow root (it used to be invisible to the attach step)', async () => {
    document.body.innerHTML = '<main><h2>Resume *</h2><sr-upload></sr-upload></main>';
    const host = document.querySelector('sr-upload') as HTMLElement;
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = '<div class="dropzone"><input type="file" accept=".pdf,.doc,.docx"><span>Choose a file or drop it here</span></div>';
    const input = root.querySelector('input') as HTMLInputElement;

    const r = await attachAnywhere(document, pdf(), 'resume');
    expect(r.attached).toBe(true);
    expect(input.files?.[0]?.name).toBe('Brian Carl Rogers Resume.pdf');
  }, 40_000);

  it('never puts the resume in a box that takes pictures only, and uses the real one instead', async () => {
    document.body.innerHTML = `<main>
      <div class="avatar-upload"><input type="file" accept=".BMP,.GIF,.JFIF,.JPEG,.JPG,.PNG,.TIF,.TIFF,.WEBP"><span>Choose a file or drop it here</span></div>
      <h2>Resume *</h2>
      <div class="file-upload"><input type="file" accept=".pdf,.doc,.docx"><span>Choose a file or drop it here</span></div>
    </main>`;
    const [avatar, resume] = Array.from(document.querySelectorAll<HTMLInputElement>('input[type="file"]'));

    const r = await attachAnywhere(document, pdf(), 'resume');
    expect(r.attached).toBe(true);
    expect(avatar!.files?.length ?? 0).toBe(0);
    expect(resume!.files?.[0]?.name).toBe('Brian Carl Rogers Resume.pdf');
  }, 40_000);

  it('says why when the only box takes pictures only, and leaves it empty', async () => {
    srBox('<input type="file" accept=".PNG,.JPG"><span>Choose a file or drop it here</span>');
    const input = document.querySelector('input') as HTMLInputElement;

    const r = await attachAnywhere(document, pdf(), 'resume');
    expect(r.attached).toBe(false);
    expect(r.reason).toMatch(/takes only \.PNG,\.JPG/);
    expect(input.files?.length ?? 0).toBe(0);
  }, 40_000);

  it('drops the file on a box that has no file field of its own (its input is made on a real click)', async () => {
    const zone = srBox('<span class="link">Choose a file</span> or drop it here');
    let got: File | null = null;
    zone.addEventListener('drop', (e) => {
      const dt = (e as DragEvent).dataTransfer;
      got = dt?.files?.[0] ?? null;
      if (got) zone.innerHTML = `<span>${(got as File).name}</span><button>Remove</button>`;
    });

    const r = await attachAnywhere(document, pdf(), 'resume');
    expect(r.attached).toBe(true);
    expect((got as File | null)?.name).toBe('Brian Carl Rogers Resume.pdf');
    expect(document.body.textContent).toContain('Brian Carl Rogers Resume.pdf');
  }, 40_000);

  it('says so plainly when the page has no upload box at all', async () => {
    document.body.innerHTML = '<main><h2>Questions</h2><input type="text" id="a"></main>';
    const r = await attachAnywhere(document, pdf(), 'resume');
    expect(r).toMatchObject({ attached: false, reason: 'there is no upload box on this page' });
  }, 40_000);

  it('the drop box is the box itself, not the whole form around it', () => {
    document.body.innerHTML = `<form><h2>Resume</h2><div id="zone"><span>Choose a file</span> or drop it here</div></form>`;
    expect(dropZone(document)?.id).toBe('zone');
  });

  it("a box's own accept list decides what may go into it", () => {
    const mk = (accept: string) => {
      const i = document.createElement('input');
      i.type = 'file';
      if (accept) i.setAttribute('accept', accept);
      return i;
    };
    expect(acceptsFile(mk(''), 'a.pdf', 'application/pdf')).toBe(true);
    expect(acceptsFile(mk('.pdf,.doc,.docx'), 'a.pdf', 'application/pdf')).toBe(true);
    expect(acceptsFile(mk('.PDF, .DOCX'), 'a.pdf', 'application/pdf')).toBe(true);
    expect(acceptsFile(mk('application/pdf'), 'a.pdf', 'application/pdf')).toBe(true);
    expect(acceptsFile(mk('image/*'), 'a.pdf', 'application/pdf')).toBe(false);
    expect(acceptsFile(mk('.BMP,.GIF,.JPG,.PNG'), 'a.pdf', 'application/pdf')).toBe(false);
    expect(acceptsFile(mk('image/*'), 'me.png', 'image/png')).toBe(true);
  });
});
