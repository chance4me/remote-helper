/* The "blue" resume format as a .docx (the same look as template-blue.ts). A DOCX cannot carry the web fonts:
   Word uses Montserrat / Roboto when they are installed, else a similar font. */
import { AlignmentType, BorderStyle, Document, LevelFormat, LineRuleType, Packer, Paragraph, TabStopType, TextRun, type IRunOptions } from 'docx';
import { richToRuns, type ResumeData } from '../resume';
import { blueContactLine } from './html';

const BODY_FONT = 'Roboto';
const HEAD_FONT = 'Montserrat';
const DARK_BLUE = '1F4E79';
const BULLET_BLUE = '4468B1';
const GREY = '555555';
const tw = (points: number) => Math.round(points * 20); // twips
const hp = (points: number) => points * 2; // half-points
// Letter, 42pt left/right margins
const CONTENT_WIDTH = 12240 - 2 * tw(42);
const LINE = { line: tw(13.45), lineRule: LineRuleType.AT_LEAST };

function run(text: string, opts: Partial<IRunOptions> = {}): TextRun {
  return new TextRun({ text, font: BODY_FONT, size: hp(10), color: GREY, ...opts });
}

function richRuns(text: string): TextRun[] {
  return richToRuns(text).map((r) => run(r.text, { bold: r.bold }));
}

/** A section heading; `before`: the space above it (8pt more after the last job, as in the PDF). */
function heading(text: string, before = tw(1)): Paragraph {
  return new Paragraph({
    keepNext: true,
    spacing: { before, after: tw(5.9), line: tw(13.4), lineRule: LineRuleType.AT_LEAST },
    border: { bottom: { style: BorderStyle.SINGLE, size: 4, color: DARK_BLUE, space: 1 } },
    children: [new TextRun({ text: text.toUpperCase(), font: HEAD_FONT, bold: true, size: hp(11), color: DARK_BLUE })]
  });
}

function bullet(children: TextRun[], keepNext = false): Paragraph {
  return new Paragraph({ numbering: { reference: 'blue-bullets', level: 0 }, alignment: AlignmentType.JUSTIFIED, keepLines: true, keepNext, spacing: LINE, children });
}

/** Bold left text + right-aligned text on one line (title / dates). */
function twoSided(left: string, right: string, before = 0): Paragraph {
  return new Paragraph({
    keepNext: true,
    tabStops: [{ type: TabStopType.RIGHT, position: CONTENT_WIDTH }],
    spacing: { ...LINE, before },
    children: [run(left, { bold: true }), run('\t'), run(right)]
  });
}

const plain = (text: string, keepNext = false) => new Paragraph({ keepNext, spacing: LINE, children: [run(text)] });

export async function buildBlueDocx(data: ResumeData): Promise<Uint8Array> {
  const r = data.resume;
  const children: Paragraph[] = [];

  children.push(
    new Paragraph({
      spacing: { line: tw(26.8), lineRule: LineRuleType.AT_LEAST },
      children: [new TextRun({ text: r.contact.name, font: HEAD_FONT, bold: true, size: hp(22), color: DARK_BLUE })]
    })
  );
  if (r.contact.title) {
    children.push(new Paragraph({ spacing: { before: tw(2), line: tw(15.5), lineRule: LineRuleType.AT_LEAST }, children: [run(r.contact.title, { bold: true, size: hp(12) })] }));
  }
  const contact = blueContactLine(data);
  if (contact) children.push(new Paragraph({ spacing: { ...LINE, before: tw(2) }, children: [run(contact)] }));

  r.professional_summary_bullets.forEach((line, i) => {
    children.push(new Paragraph({ alignment: AlignmentType.JUSTIFIED, spacing: { ...LINE, before: i === 0 ? tw(10) : 0 }, children: richRuns(line) }));
  });

  children.push(heading('Skills'));
  for (const [group, value] of Object.entries(r.skills)) children.push(bullet([run(`${group}: `, { bold: true }), ...richRuns(value)]));

  children.push(heading('Experience'));
  r.experience.forEach((job, i) => {
    children.push(twoSided(job.title, job.period, i === 0 ? 0 : tw(8)));
    const where = [job.company, job.location].filter(Boolean).join(', ') + (job.remote_text ? ` ${job.remote_text}` : '');
    children.push(plain(where, true));
    job.bullets.forEach((b) => children.push(bullet(richRuns(b))));
  });

  if (r.education.length) {
    children.push(heading('Education', tw(9)));
    for (const e of r.education) {
      if (e.degree) {
        children.push(twoSided(e.degree, e.period));
        children.push(plain(e.institution));
      } else {
        children.push(twoSided(e.institution, e.period));
      }
    }
  }

  const doc = new Document({
    creator: 'Resume Helper',
    title: `${r.contact.name} Resume`,
    styles: { default: { document: { run: { font: BODY_FONT, size: hp(10), color: GREY } } } },
    numbering: {
      config: [
        {
          reference: 'blue-bullets',
          levels: [
            {
              level: 0,
              format: LevelFormat.BULLET,
              text: '\u25CF',
              alignment: AlignmentType.LEFT,
              style: {
                run: { color: BULLET_BLUE, font: BODY_FONT },
                paragraph: { indent: { left: tw(36), hanging: tw(18) } }
              }
            }
          ]
        }
      ]
    },
    sections: [
      {
        properties: {
          page: {
            size: { width: 12240, height: 15840 }, // Letter
            margin: { top: tw(41), bottom: tw(42), left: tw(42), right: tw(42) }
          }
        },
        children
      }
    ]
  });
  return new Uint8Array(await Packer.toArrayBuffer(doc));
}
