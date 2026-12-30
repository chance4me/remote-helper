/**
 * Verification emails (Auto bid): pick the confirm link or the one-time code out of an email,
 * and match new emails to the job that is waiting for one. Pure functions (tested without a browser).
 */

export interface MailSummary {
  /** Stable id of the list item (Outlook conversation id or the list item label): used to open it. */
  key: string;
  from: string;
  subject: string;
  preview: string;
  /**
   * This one message: its time + a fingerprint of what the list shows. A conversation keeps its `key` when a new
   * email joins it ("Resend", the same subject from another site), but its newest message, and so this, changes.
   */
  stamp?: string;
  /** When it arrived (ms), when the list shows a full date. */
  at?: number;
}

/** The id one email is remembered by (seen / used): the conversation plus its newest message. */
export function mailId(m: Pick<MailSummary, 'key' | 'stamp'>): string {
  return m.stamp ? `${m.key}|${m.stamp}` : m.key;
}

export interface MailBody extends MailSummary {
  text: string;
  links: Array<{ href: string; text: string }>;
}

export interface WaitingFor {
  /** Job-site host ("acme.wd5.myworkdayjobs.com"). */
  host: string;
  company: string;
  kind: 'link' | 'code';
}

/** ATS mail domains: emails come from these even when the job site is the company's own subdomain. */
const ATS_WORDS = ['workday', 'myworkday', 'greenhouse', 'lever', 'icims', 'smartrecruiters', 'ashby', 'jobvite', 'taleo', 'oracle', 'successfactors', 'bamboohr', 'jazzhr', 'recruitee', 'workable', 'breezy', 'teamtailor', 'paylocity', 'adp', 'ultipro', 'ukg', 'dayforce', 'avature', 'phenom', 'eightfold'];

const VERIFY_WORDS = /\b(verif\w*|confirm\w*|activat\w*|validat\w*|one[- ]time|passcode|security code|access code|sign[- ]?in code|log[- ]?in code|otp|code)\b/i;
const LINK_WORDS = /verif|confirm|activat|validat|registration|register|token|account|email|signup|sign-up|password/i;
const BAD_LINK = /unsubscribe|privacy|terms|preferences|help|support|facebook|twitter|linkedin\.com|instagram|youtube|apple\.com|google\.com\/maps|mailto:|tel:|\.(png|jpe?g|gif)(\?|$)/i;

/** "acme.wd5.myworkdayjobs.com" -> ["acme", "myworkdayjobs"]: words that may appear in the sender / link. */
export function hostWords(host: string): string[] {
  const parts = host.toLowerCase().replace(/^www\./, '').split('.');
  const out = new Set<string>();
  for (const p of parts.slice(0, -1)) if (p.length >= 3 && !/^(wd\d+|careers?|jobs?|apply|boards?|job-boards|recruiting|hire|app|portal|eu|us)$/.test(p)) out.add(p);
  return [...out];
}

/** Registrable-ish domain: "acme.wd5.myworkdayjobs.com" -> "myworkdayjobs.com". */
export function baseDomain(host: string): string {
  const parts = host.toLowerCase().split('.').filter(Boolean);
  if (parts.length <= 2) return parts.join('.');
  const two = parts.slice(-2).join('.');
  return /^(co|com|org|net|gov|ac)\.[a-z]{2}$/.test(two) ? parts.slice(-3).join('.') : two;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** How well an email fits a job that waits for an email (0 = not at all). */
export function mailScore(mail: MailSummary, w: WaitingFor): number {
  const all = norm(`${mail.from} ${mail.subject} ${mail.preview}`);
  let n = 0;
  if (VERIFY_WORDS.test(`${mail.subject} ${mail.preview}`)) n += 3;
  const company = norm(w.company);
  if (company && company.length >= 3 && all.includes(company)) n += 4;
  else if (company) {
    const first = company.split(' ')[0]!;
    if (first.length >= 4 && all.includes(first)) n += 2;
  }
  for (const word of hostWords(w.host)) if (all.includes(word)) n += 2;
  if (ATS_WORDS.some((a) => all.includes(a))) n += 1;
  return n;
}

/** Is this new email a verification email at all (enough to consider it)? */
export function looksLikeVerification(mail: MailSummary): boolean {
  return VERIFY_WORDS.test(`${mail.subject} ${mail.preview}`) || /welcome|account|sign ?up|registration|candidate/i.test(mail.subject);
}

/**
 * The one-time code in an email: 4–8 digits, or 5–8 letters+digits (with at least one digit), close to
 * words like "code" / "verification". Dates, years, phone numbers and zip codes are skipped.
 * Letters only (Greenhouse's 8-character security code) only when alone on its line right after "code".
 * `length`: the number of characters the site's code boxes take (preferred).
 */
export function extractCode(text: string, length?: number): string | null {
  const t = text.replace(/ /g, ' ');
  const cands: Array<{ code: string; score: number }> = [];
  const re = /(?<![\w-])([A-Z0-9]{4,8}|\d{3}[ -]\d{3})(?![\w-])/gi;
  for (let m = re.exec(t); m; m = re.exec(t)) {
    const raw = m[1]!;
    const code = raw.replace(/[ -]/g, '');
    const lettersOnly = !/\d/.test(code);
    if (lettersOnly && (code.length < 6 || /^[A-Z]?[a-z]+$/.test(code))) continue; // plain words
    if (/^(19|20)\d\d$/.test(code)) continue; // a year
    if (/^[A-Z]+\d{1,2}$/i.test(code) && code.length <= 5) continue; // "PST8", "Q4"
    const before = t.slice(Math.max(0, m.index - 120), m.index).toLowerCase();
    const after = t.slice(m.index + raw.length, m.index + raw.length + 40).toLowerCase();
    let score = 0;
    if (/code|passcode|otp|one[- ]time|verification|verify|pin\b|security/.test(before)) score += 5;
    if (/code|passcode|otp|one[- ]time|verification|verify/.test(after)) score += 2;
    if (/^\d{6}$/.test(code)) score += 2;
    else if (/^\d{4,8}$/.test(code)) score += 1;
    else if (/[A-Z]/.test(code) && /\d/.test(code)) score += 1;
    // alone on its line (codes are usually shown big, by themselves)
    const lineStart = t.lastIndexOf('\n', m.index) + 1;
    const lineEnd = t.indexOf('\n', m.index);
    const line = t.slice(lineStart, lineEnd < 0 ? undefined : lineEnd).trim();
    if (line === raw) score += 3;
    // letters only: alone on its line after "code", or written right after "…code…:" with exactly the length the
    // site's code boxes take (never a lower-case word)
    const afterColon = !!length && code.length === length && !/^[a-z]+$/.test(code) && /\b(code|passcode)\b[^\n.]{0,80}[:：]\s*$/i.test(t.slice(Math.max(0, m.index - 120), m.index));
    if (lettersOnly && !((line === raw && /code|passcode/.test(before.slice(-80))) || afterColon)) continue;
    if (length) score += code.length === length ? 3 : -3;
    if (/\$|usd|%|phone|tel|fax|zip|suite|street|ave\b/.test(`${before.slice(-20)} ${after.slice(0, 10)}`)) score -= 4;
    if (score >= 4) cands.push({ code, score });
  }
  cands.sort((a, b) => b.score - a.score);
  return cands[0]?.code ?? null;
}

/** The confirm / verify / activate link of an email, preferring links to the job site or its ATS. */
/**
 * A link to ANOTHER company's site on the same job platform: Workday "osv-cfainstitute.wd5.myworkdayjobs.com" while
 * this job is on "verramobility.wd1.myworkdayjobs.com" (an earlier application's email, 2026-12-07: it was opened in
 * this job's tab, "Invalid Token"). Never this job's email.
 */
export function otherTenantLink(href: string, jobHost: string): boolean {
  let h = '';
  try {
    h = new URL(href).hostname.toLowerCase();
  } catch {
    return false;
  }
  const re = /^([a-z0-9-]+)\.wd\d+\.myworkday(jobs|site)\.com$/;
  const a = re.exec(h);
  const b = re.exec((jobHost ?? '').toLowerCase());
  return !!a && !!b && a[1] !== b[1];
}

export function extractLink(mail: Pick<MailBody, 'links' | 'text'>, host: string): string | null {
  const site = baseDomain(host);
  const words = hostWords(host);
  let best: { href: string; score: number } | null = null;
  const all = allLinks(mail);
  for (const l of all) {
    let href = l.href.trim();
    if (!/^https?:\/\//i.test(href) || BAD_LINK.test(href)) continue;
    // a cut-off copy of a longer address in the same email (a hyperlink on the first line of a wrapped one): the whole one is used
    if (all.some((o) => o.href.trim().length > href.length && o.href.trim().startsWith(href))) continue;
    // Outlook "safe links" wrap the real address
    const wrapped = href.match(/safelinks\.protection\.outlook\.com\/.*[?&]url=([^&]+)/i);
    if (wrapped) href = decodeURIComponent(wrapped[1]!);
    let u: URL;
    try {
      u = new URL(href);
    } catch {
      continue;
    }
    if (otherTenantLink(u.toString(), host)) continue;
    const text = `${l.text} ${u.pathname} ${u.search}`.toLowerCase();
    let score = 0;
    if (LINK_WORDS.test(text)) score += 3;
    if (/verify|confirm|activate|validate/.test(l.text.toLowerCase())) score += 4;
    if (baseDomain(u.hostname) === site) score += 4;
    else if (words.some((w) => u.hostname.includes(w))) score += 3;
    else if (ATS_WORDS.some((a) => u.hostname.includes(a))) score += 2;
    if (/click here|here|link/.test(l.text.toLowerCase()) && LINK_WORDS.test(u.pathname + u.search)) score += 1;
    if (/token|code=|key=|ticket|t=|[?&]id=/.test(u.search.toLowerCase())) score += 1;
    if (score >= 5 && (!best || score > best.score)) best = { href: u.toString(), score };
  }
  return best?.href ?? null;
}

/** Words of a company name without "Inc", "LLC", "The"…: "The Sayari Group, Inc." -> ["sayari", "group"]. */
function companyWords(name: string): string[] {
  return norm(name)
    .split(' ')
    .filter((w) => w && !/^(the|inc|llc|ltd|corp|corporation|co|company|plc|gmbh|limited|incorporated)$/.test(w));
}

/**
 * The company an email says it is for, as its subject words it: Greenhouse "Security code for your application to
 * Sayari", "Thank you for applying to Acme", "your interest in Acme". The text right after those words (the list may
 * add the time or the first words of the email behind it: only its start counts). Null = the email names none.
 */
/**
 * Words that are a platform, a mailbox or a department — never the employer's own name. A sender called
 * "Workday" / "noreply@myjobs.adp.com" says nothing about which company the email is for.
 */
const PLATFORM_WORD =
  /^(adp|myjobs|workday|myworkday|myworkdayjobs|greenhouse|lever|ashby|ashbyhq|icims|taleo|oracle|successfactors|sap|sf|ukg|ultipro|kronos|paylocity|dayforce|ceridian|smartrecruiters|jobvite|workable|breezy|recruitee|teamtailor|pinpoint|gem|comeet|recruiterflow|careerplug|gohire|bamboohr|bamboo|jazzhr|applytojob|jobdiva|rippling|phenom|eightfold|avature|brassring|kenexa|silkroad|clearcompany|hirevue|indeed|linkedin|ziprecruiter|glassdoor|monster|careerbuilder|jobright|noreply|no|donotreply|do|not|reply|notification|notifications|talent|acquisition|career|careers|recruiting|recruitment|recruiter|recruiters|hr|human|resources|hiring|job|jobs|team|support|mail|email|info|admin|service|services|system|candidate|candidates|applicant|applicants|application|applications|portal|important|urgent|reminder|action|required|fwd|re|com|net|org|io|co|inc|llc|www|outlook|gmail|email)$/i;

/** The brand a sender or a subject puts in front of "Careers" / "Talent Acquisition" ("Rheem Careers" → "Rheem"). */
export function brandOf(text: string | null | undefined): string | null {
  const t = String(text ?? '')
    .replace(/<[^>]*>/g, ' ')
    // the address itself says nothing ("noreply@myworkday.com Acme Careers" -> "Acme Careers")
    .replace(/\S+@\S+/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const m = /([A-Za-z][\w&.'-]*(?: [A-Za-z][\w&.'-]*){0,3}) (careers?|talent acquisition|talent team|recruiting|recruitment|recruiting team|hiring team|human resources|hr|jobs)\b/i.exec(t);
  if (!m) return null;
  // "Important Rheem Careers …": the filler words in front of the brand are dropped
  const words = companyWords(m[1]!).filter((w, i, all) => all.slice(i).some((x) => !PLATFORM_WORD.test(x)));
  const brand = words.filter((w) => !PLATFORM_WORD.test(w));
  return brand.length ? brand.join(' ') : null;
}

export function mailCompany(mail: Pick<MailSummary, 'subject'> & { from?: string }): string | null {
  // (never "interest in …" / "application for …": what follows can be the role, not the company)
  const m = /\b(?:application|applying|applied|apply)\s+(?:to|at|with)\s+(?:the\s+)?([^\n|]{2,80})/i.exec(mail.subject);
  const raw = (m?.[1] ?? '').trim();
  // "application to the Senior Engineer role at Acme": the company is after "at"
  const at = /\b(?:role|position|job|opening|opportunity)\s+(?:at|with)\s+(?:the\s+)?([^\n|]{2,80})/i.exec(raw);
  const said = (at?.[1] ?? raw).trim();
  if (said) return said;
  // the employer's own brand in the sender or in front of the subject ("Rheem Careers", "Important Rheem Careers
  // Confirm your identity"): Rheem's ADP code email was typed into a Marco Technologies ADP form (2026-12-30)
  return brandOf(mail.from) ?? brandOf(mail.subject);
}

/**
 * Does the email fit this job's company? true = it names this company, false = it names ANOTHER company (its code
 * must never be typed for this job: several Greenhouse codes for different companies come from the same sender),
 * null = it names none (decided by the other signs).
 */
export function mailFitsCompany(mail: Pick<MailSummary, 'subject'> & { from?: string }, company: string): boolean | null {
  const named = mailCompany(mail);
  if (!named) return null;
  const want = companyWords(company);
  const got = companyWords(named);
  if (!want.length || !got.length) return null;
  // the first word of the name decides ("Sayari" for "Sayari Labs"); the list may put the time / the email's first
  // words behind the name, so only its start counts
  if (want[0] === got[0]) return true;
  // "CrowdStrike" vs "Crowd Strike", "OpenAI" vs "Open AI": the same letters run together
  return got.join('').startsWith(want.join(''));
}

/** Pick the job (among those waiting) this email belongs to, or null. */
export function matchWaiting<T extends WaitingFor>(mail: MailSummary, waiting: T[]): T | null {
  if (!waiting.length || !looksLikeVerification(mail)) return null;
  // an email that names another company is never one of these jobs' emails
  waiting = waiting.filter((w) => mailFitsCompany(mail, w.company) !== false);
  if (!waiting.length) return null;
  const scored = waiting.map((w) => ({ w, s: mailScore(mail, w) })).sort((a, b) => b.s - a.s);
  if (scored[0]!.s >= 5) return scored[0]!.w;
  // only one job is waiting: any new verification email is most likely its one
  if (waiting.length === 1 && scored[0]!.s >= 3) return scored[0]!.w;
  return null;
}


/** URLs written as plain text in the email ("Copy and paste this link: https://…"), with the words before them. */
export function textLinks(text: string): Array<{ href: string; text: string }> {
  const out: Array<{ href: string; text: string }> = [];
  const t = String(text ?? '');
  for (const m of t.matchAll(/https?:\/\/[^\s<>"')\]]+/g)) {
    let raw = m[0];
    // a long address the email broke over several lines (plain-text emails wrap at ~76 letters): a line that is
    // nothing but address letters (no space) right after it is its rest ("…/external/a" + "ctivate/35yb…")
    let end = (m.index ?? 0) + raw.length;
    let line = end - (t.lastIndexOf('\n', m.index ?? 0) + 1); // how long the line with the address part is
    for (let i = 0; i < 6; i++) {
      const rest = /^\r?\n[ \t]*([A-Za-z0-9\-._~%!$&*+,;=:@/?#[\]]{2,})[ \t]*(?=\r?\n|$)/.exec(t.slice(end));
      // only a long line was broken (a short one ended where the address ends); a new address, or a word that
      // ends a sentence, is not a rest
      // ("…link: https://…/abc." ends a sentence; "Thanks" / "Regards," on the next line are words, not address)
      if (!rest || line < 60 || /[.,;:!?]$/.test(raw) || /^https?:/i.test(rest[1]!) || /^[A-Z][a-z]+[.,!]?$/.test(rest[1]!) || (/[.!?]$/.test(rest[1]!) && !/[/=&%]/.test(rest[1]!))) break;
      raw += rest[1];
      end += rest[0].length;
      line = rest[0].replace(/^\r?\n/, '').length;
    }
    const href = raw.replace(/[.,;:!?]+$/, '');
    const before = t.slice(Math.max(0, (m.index ?? 0) - 80), m.index ?? 0).replace(/\s+/g, ' ').trim();
    out.push({ href, text: before });
  }
  return out;
}

/** Hyperlinks and plain-text links of an email, each address once (hyperlinks first). */
export function allLinks(mail: Pick<MailBody, 'links' | 'text'>): Array<{ href: string; text: string }> {
  const seen = new Set<string>();
  const out: Array<{ href: string; text: string }> = [];
  for (const l of [...mail.links, ...textLinks(mail.text)]) {
    const k = l.href.trim();
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(l);
  }
  return out;
}

// ---------------------------------------------------------------- DeepSeek help (link addresses stay private)

export interface MaskedMail {
  subject: string;
  from: string;
  /** The email text with every address replaced by [LINK n]. */
  text: string;
  links: Array<{ n: number; href: string; text: string; domain: string }>;
}

/**
 * The email for DeepSeek with every link address replaced by [LINK 1], [LINK 2]… (only the link text and its
 * domain are shown): the one-time verification address never leaves the browser.
 */
export function maskMail(mail: Pick<MailBody, 'links' | 'text' | 'subject' | 'from'>, maxText = 3000): MaskedMail {
  const links = allLinks(mail)
    .filter((l) => /^https?:\/\//i.test(l.href.trim()) && !/mailto:|tel:/i.test(l.href))
    .slice(0, 25)
    .map((l, i) => {
      let domain = '';
      try {
        domain = new URL(l.href.trim()).hostname.replace(/^www\./, '');
      } catch {
        /* keep empty */
      }
      return { n: i + 1, href: l.href.trim(), text: l.text.replace(/\s+/g, ' ').trim().slice(0, 80), domain };
    });
  let text = String(mail.text ?? '');
  for (const l of links) text = text.split(l.href).join(`[LINK ${l.n}]`);
  text = text.replace(/https?:\/\/[^\s<>"')\]]+/g, '[LINK]').replace(/\s+\n/g, '\n').slice(0, maxText);
  return { subject: mail.subject, from: mail.from, text, links };
}

/** The question for DeepSeek: which [LINK n] verifies the email, or what is the code. */
export function mailQuestion(m: MaskedMail, kind: 'link' | 'code'): string {
  return (
    `This is an email from a job site after I created an account or applied. ` +
    (kind === 'code' ? 'What is the verification / security code in it? ' : 'Which link confirms / verifies my email or activates my account? ') +
    `Link addresses are hidden as [LINK n]. Reply ONLY with JSON: {"link": <number or null>, "code": "<the code or null>"}.\n\n` +
    `From: ${m.from}\nSubject: ${m.subject}\n\n${m.text}\n\nLinks:\n` +
    (m.links.map((l) => `[LINK ${l.n}] "${l.text || '(no text)'}" on ${l.domain || '?'}`).join('\n') || '(none)')
  );
}

/** DeepSeek's reply → the real link (from its number) and / or the code. */
export function readMailReply(reply: Record<string, unknown> | null | undefined, m: MaskedMail): { link?: string; code?: string } | null {
  if (!reply) return null;
  const out: { link?: string; code?: string } = {};
  const n = Number(String(reply.link ?? '').replace(/\D/g, ''));
  const l = m.links.find((x) => x.n === n);
  if (l) out.link = l.href;
  const code = String(reply.code ?? '').trim();
  // letters only (Greenhouse's 8-character code): only when the email really shows it
  const shown = code.length >= 6 && m.text.includes(code);
  if (code && !/^(null|none|n\/a)$/i.test(code) && /^[A-Z0-9-]{4,12}$/i.test(code) && (/\d/.test(code) || shown)) out.code = code.replace(/-/g, '');
  return out.link || out.code ? out : null;
}
