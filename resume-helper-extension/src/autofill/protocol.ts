/** Messages of the autofill feature (side panel ⇄ background ⇄ page script in each frame). */
import type { FieldAnswer, RecipeData } from 'resume-helper-shared';
import type { FillAnswer, FillResult } from './filler';
import type { PageAction } from './page-kind';
import type { ScannedField } from './reader';

/** Which job + profile a browser tab is applying for. */
export interface TabLink {
  jobId: string;
  profileId: string;
  title: string;
  company: string;
  profileName?: string;
}

/** A field as the panel shows it: page field + where it lives + what happened. */
export interface PanelField extends ScannedField {
  frameId: number;
  /** Local id inside its frame ("f3"). `id` is "<frameId>:f3". */
  localId: string;
  answer?: FieldAnswer;
  fill?: FillResult;
  /** Upload field: the file Autofill page put there (click the row to see it). */
  attached?: { kind: 'resume' | 'cover'; fileName: string };
  /**
   * The box is not on the page any more (the site redrew or removed it) and its step went on without it, so it
   * cannot "need you": counting it said "1 need you" on a Sourcewell application that was complete and submitted
   * (Workday, 2026-12-29).
   */
  gone?: boolean;
}

export interface AutofillState {
  tabId: number;
  url: string;
  link: TabLink | null;
  phase: 'idle' | 'reading' | 'asking' | 'filling' | 'done' | 'error';
  message: string;
  log: Array<{ at: number; text: string }>;
  fields: PanelField[];
  updatedAt: number;
}

/** Side panel -> background. */
export type AutofillPanelMessage =
  | { type: 'af-open'; jobId: string; profileId: string; url: string; title: string; company: string; profileName?: string }
  | { type: 'af-state' }
  | { type: 'af-link'; link: TabLink | null }
  | { type: 'af-scan' }
  | { type: 'af-fill-page' }
  | { type: 'af-stop' }
  | { type: 'af-focus'; id: string }
  | { type: 'af-train'; on: boolean }
  | { type: 'af-done'; markApplied: boolean }
  | { type: 'af-show-chat' }
  | { type: 'af-cover-generate' }
  | { type: 'af-cover-attach'; text: string }
  | { type: 'af-preview'; id: string }
  /** Print a finished resume (from its JSON) to PDF and show it in a preview tab. */
  | { type: 'af-resume-pdf'; resumeId: string };

/** The preview page (extension tab) -> background: the file to show. */
export interface PreviewDataMessage {
  type: 'af-preview-data';
  token: string;
}

/** Page script -> background. */
export type AutofillPageMessage =
  | { type: 'af-hello'; url: string; top: boolean }
  | { type: 'af-tooltip-data' }
  | { type: 'af-generate'; field: ScannedField }
  | { type: 'af-learn'; items: Array<{ question: string; kind: ScannedField['kind']; answer: string }> }
  | { type: 'af-trusted'; op: 'click'; x: number; y: number }
  | { type: 'af-trusted'; op: 'insertText'; text: string }
  | { type: 'af-trusted'; op: 'keys'; text: string }
  | { type: 'af-recipe-save'; url: string; data: RecipeData; scope: 'host' | 'platform' }
  | { type: 'af-recipe-load'; url: string };

/** Background -> page script (one frame). */
export type AutofillFrameMessage =
  /** `skip`: signatures of fields already answered in this run (their dropdowns are not opened again); `harvest: false` = no dropdown is opened. */
  | { type: 'af-frame-scan'; recipes: RecipeData[]; skip?: string[]; harvest?: boolean }
  | { type: 'af-frame-fill'; answers: FillAnswer[]; trusted: boolean }
  | { type: 'af-frame-mark'; marks: Array<{ id: string; status: FillResult['status'] | 'none'; note?: string }> }
  | { type: 'af-frame-clear' }
  | { type: 'af-frame-focus'; id: string }
  | { type: 'af-frame-train'; on: boolean; recipes: RecipeData[] }
  | { type: 'af-frame-attach'; kind: 'resume' | 'cover'; fileName: string; base64: string; mime: string; text?: string; localId?: string }
  | { type: 'af-frame-next' }
  | { type: 'af-frame-collect' }
  | { type: 'af-frame-rect'; url: string }
  | { type: 'af-frame-tooltip'; enabled: boolean }
  /** `title`: the job Auto bid applies for (a list of the company's open jobs is then recognized). */
  | { type: 'af-frame-page'; title?: string }
  | { type: 'af-frame-act'; action: PageAction }
  /** Press the application's Submit button once (`dry`: only say whether this frame has it). */
  | { type: 'af-frame-submit'; dry?: boolean }
  /** After Submit: confirmed / code / errors / … (SubmitState). */
  | { type: 'af-frame-submit-state' }
  /** Is a file still uploading on this page (a progress bar / "Uploading…" at an upload box)? */
  | { type: 'af-frame-uploads' }
  /** Before Next / Submit: a required "How did you hear about us?" list still empty gets a choice (answer, else the first). */
  | { type: 'af-frame-source-pick'; trusted: boolean }
  /** Read the options of these "type to search" boxes again, opened without typing (localIds). */
  | { type: 'af-frame-options'; ids: string[] }
  /** Does the page show this text now (an uploaded file's name)? */
  | { type: 'af-frame-shows'; text: string };

export const AF_PAGE_TYPES = new Set(['af-hello', 'af-tooltip-data', 'af-generate', 'af-learn', 'af-trusted', 'af-recipe-save', 'af-recipe-load']);
export const AF_PANEL_TYPES = new Set([
  'af-open',
  'af-state',
  'af-link',
  'af-scan',
  'af-fill-page',
  'af-stop',
  'af-focus',
  'af-train',
  'af-done',
  'af-show-chat',
  'af-cover-generate',
  'af-cover-attach',
  'af-preview',
  'af-resume-pdf'
]);
