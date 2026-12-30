import {
  AlignmentType,
  BorderStyle,
  Document,
  LevelFormat,
  Packer,
  Paragraph,
  TabStopType,
  TextRun,
  type IRunOptions
} from 'docx';
import { richToRuns, type ResumeData } from '../resume';
import { DEFAULT_RESUME_FORMAT, toResumeFormat, type ResumeFormat } from '../resume-formats';
import { buildBlueDocx } from './docx-blue';
import { contactLine } from './html';

const FONT = 'Arial';
const BLUE = '3D6EC0';
// Letter page, 0.4in left/right margins -> content width in twips (1in = 1440)
const CONTENT_WIDTH = Math.round((8.5 - 0.8) * 1440);
const pt = (size: number) => size * 2; // docx uses half-points

function run(text: string, opts: Partial<IRunOptions> = {}): TextRun {
  return new TextRun({ text, font: FONT, size: pt(10), ...opts });
}

function richRuns(text: string): TextRun[] {
  return richToRuns(text).map((r) => run(r.text, { bold: r.bold }));
}

function heading(text: string): Paragraph {
  return new Paragraph({
    alignment: AlignmentType.CENTER,
    spacing: { before: 240, after: 120 },
    border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: '000000', space: 2 } },
    children: [run(text, { bold: true, size: pt(12), color: BLUE })]
  });
}

function bullet(children: TextRun[]): Paragraph {
  return new Paragraph({ numbering: { reference: 'resume-bullets', level: 0 }, spacing: { after: 100 }, children });
}

/** Left text + right-aligned text on one line (company / dates). */
function twoSided(left: TextRun[], right: TextRun[], after = 40): Paragraph {
  return new Paragraph({
    tabStops: [{ type: TabStopType.RIGHT, position: CONTENT_WIDTH }],
    spacing: { after },
    children: [...left, new TextRun({ text: '\t', font: FONT }), ...right]
  });
}

/** The resume as a .docx file in the chosen format (works in the browser, the extension and Node.js). */
export async function buildResumeDocx(data: ResumeData, format: ResumeFormat = DEFAULT_RESUME_FORMAT): Promise<Uint8Array> {
  if (toResumeFormat(format) === 'blue') return buildBlueDocx(data);
  const r = data.resume;
  const children: Paragraph[] = [];

  children.push(
    new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 60 }, children: [run(r.contact.name, { bold: true, size: pt(20), color: BLUE })] })
  );
  if (r.contact.title) {
    children.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 60 }, children: [run(r.contact.title, { size: pt(14) })] }));
  }
  children.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 120 }, children: [run(contactLine(data))] }));

  children.push(heading('Professional Summary'));
  for (const b of r.professional_summary_bullets) children.push(bullet(richRuns(b)));

  children.push(heading('Skills'));
  for (const [group, value] of Object.entries(r.skills)) {
    children.push(bullet([run(`${group}: `, { bold: true }), ...richRuns(value)]));
  }

  children.push(heading('Professional Experience'));
  for (const job of r.experience) {
    const left = job.location ? `${job.company}, ${job.location}` : job.company;
    children.push(twoSided([run(left, { bold: true })], [run(job.period, { bold: true })]));
    children.push(twoSided([run(job.title, { bold: true, italics: true })], [run(job.remote_text, { italics: true })], 80));
    for (const b of job.bullets) children.push(bullet(richRuns(b)));
    children.push(new Paragraph({ spacing: { after: 80 }, children: [] }));
  }

  if (r.education.length) {
    children.push(heading('Education'));
    for (const e of r.education) {
      children.push(twoSided([run(e.institution, { bold: true })], [run(e.period, { bold: true })]));
      if (e.degree) children.push(new Paragraph({ spacing: { after: 160 }, children: [run(e.degree)] }));
    }
  }

  const doc = new Document({
    creator: 'Resume Helper',
    title: `${r.contact.name} Resume`,
    styles: { default: { document: { run: { font: FONT, size: pt(10) } } } },
    numbering: {
      config: [
        {
          reference: 'resume-bullets',
          levels: [
            {
              level: 0,
              format: LevelFormat.BULLET,
              text: '•',
              alignment: AlignmentType.LEFT,
              style: { paragraph: { indent: { left: 360, hanging: 220 } } }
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
            margin: { top: 720, bottom: 720, left: 576, right: 576 }
          }
        },
        children
      }
    ]
  });
  return new Uint8Array(await Packer.toArrayBuffer(doc));
}
